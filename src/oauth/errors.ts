// oauthError и errorDescription берутся из JSON-тела, при отсутствии — из
// параметров заголовка WWW-Authenticate (Doorkeeper); серверный текст
// фильтруется (управляющие символы, длина, формат кода) и затирается на
// известные секреты вызова.

import {
  ShikimoriInvalidResponseError,
  ShikimoriNetworkError,
  ShikimoriOAuthError,
  ShikimoriTimeoutError,
} from '../errors.ts';
import type { OAuthErrorKind } from '../errors.ts';
import { isBearerTokenFormat } from '../internal/bearer-token.ts';
import { REDACTED } from '../internal/redact.ts';
import type { TokenSet } from '../auth/token-store.ts';
import { parseRetryAfter } from '../transport/retry.ts';

export type OAuthGrant = 'authorization_code' | 'refresh_token' | 'revoke';

export interface OAuthErrorContext {
  readonly url: string;
  readonly attempts: number;
  /** Статус полученного ответа, если ответ был. */
  readonly status?: number | undefined;
  /** Значения красной зоны этого вызова: затираются в oauthError/errorDescription. */
  readonly secrets?: readonly string[] | undefined;
}

// Управляющие и невидимые Unicode-категории (Cc, Cf, Zl, Zp) не проходят в поля
// ошибки ни в каком виде; невидимые «филлеры» вне этих категорий (вариационные
// селекторы эмодзи, хангыльские филлеры) остаются — они легитимны в живом
// тексте, а источник — доверенный сервер за TLS
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
// eslint-disable-next-line no-control-regex -- проверка наличия управляющих символов и есть цель
const SINGLE_CONTROL_CHAR = /[\u0000-\u001f\u007f-\u009f]/;
const MAX_DESCRIPTION_LENGTH = 512;
const OAUTH_ERROR_CODE = /^[a-z_]{1,64}$/;

// Сервер может вернуть код в другом регистре hex (rt%ef%bf%bd против rt%EF%BF%BD)
const UPPER_HEX = /%[0-9A-F]{2}/g;

function encodedVariants(secret: string): readonly string[] {
  // JSON.parse принимает непарный суррогат в секрете, encodeURIComponent на нём
  // бросает URIError — кодируем well-formed форму
  const wellFormed = secret.toWellFormed();
  const form = new URLSearchParams();
  form.set('v', wellFormed);
  const percent = encodeURIComponent(wellFormed);
  const formEncoded = form.toString().slice(2);
  // Фильтр описания вырезает форматные символы: эхо секрета после фильтра
  // должно переживать затирание так же, как исходное
  const filtered = secret.replaceAll(CONTROL_CHARS, '');
  return [
    secret,
    filtered,
    percent,
    percent.replace(UPPER_HEX, (code) => code.toLowerCase()),
    formEncoded,
    formEncoded.replace(UPPER_HEX, (code) => code.toLowerCase()),
    JSON.stringify(wellFormed).slice(1, -1),
  ];
}

/** Затирает известные секреты в тексте сервера, попавшем в поля ошибки. */
export function redactSecrets(text: string, secrets: readonly string[] | undefined): string {
  const variants = new Set<string>();
  for (const secret of secrets ?? []) {
    if (secret.length > 0) {
      for (const variant of encodedVariants(secret)) {
        // пустой вариант затёр бы весь текст между символами
        if (variant.length > 0) {
          variants.add(variant);
        }
      }
    }
  }
  let result = text;
  for (const variant of [...variants].sort((a, b) => b.length - a.length)) {
    result = result.replaceAll(variant, REDACTED);
  }
  return result;
}

interface ErrorDetails {
  oauthError: string | undefined;
  errorDescription: string | undefined;
}

function unquoteQuotedString(raw: string): string {
  // RFC 7235 quoted-string: пары \" и \\ разворачиваются, прочие \x — как есть
  return raw.replaceAll(/\\(["\\])/g, '$1');
}

function parseWwwAuthenticate(header: string | null): {
  error: string | null;
  description: string | null;
} {
  if (header === null) {
    return { error: null, description: null };
  }
  const quoted = /(?:^|,\s*)error="((?:[^"\\]|\\.)*)"/.exec(header);
  const description = /(?:^|,\s*)error_description="((?:[^"\\]|\\.)*)"/.exec(header);
  return {
    error: quoted === null ? null : unquoteQuotedString(quoted[1] ?? ''),
    description: description === null ? null : unquoteQuotedString(description[1] ?? ''),
  };
}

// Серверный код ошибки — только строчный идентификатор; прочее (в т.ч. тело
// ошибки с переводами строк) отбрасывается, классификация идёт по статусу
function sanitizeOAuthError(value: string): string | undefined {
  return OAUTH_ERROR_CODE.test(value) ? value : undefined;
}

function sanitizeDescription(value: string, secrets: readonly string[] | undefined): string {
  // Затирание — до обрезки: иначе начало секрета на границе 512 оставалось бы
  // в тексте. Обрезка по code points: срез по code units оставил бы одиночный
  // суррогат; toWellFormed чинит непарный суррогат исходного текста
  const filtered = value.replaceAll(CONTROL_CHARS, '');
  return [...redactSecrets(filtered, secrets)]
    .slice(0, MAX_DESCRIPTION_LENGTH)
    .join('')
    .toWellFormed();
}

/** JSON-тело имеет приоритет; при отсутствии полей — параметры WWW-Authenticate. */
function extractErrorDetails(
  headers: Headers,
  text: string,
  secrets: readonly string[] | undefined,
): ErrorDetails {
  let bodyError: string | undefined;
  let bodyDescription: string | undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (typeof record.error === 'string') {
        bodyError = record.error;
      }
      if (typeof record.error_description === 'string') {
        bodyDescription = record.error_description;
      }
    }
  } catch {
    // Тело не JSON — детали берутся из заголовка
  }
  const header = parseWwwAuthenticate(headers.get('www-authenticate'));
  const oauthError = bodyError ?? header.error;
  const errorDescription = bodyDescription ?? header.description;
  return {
    oauthError:
      oauthError === null || oauthError === undefined ? undefined : sanitizeOAuthError(oauthError),
    errorDescription:
      errorDescription === null || errorDescription === undefined
        ? undefined
        : sanitizeDescription(errorDescription, secrets),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Разбор 2xx-тела token-эндпоинта в TokenSet. Тело не той формы — ошибка
 * `invalid_response`.
 */
export function parseTokenSet(text: string, context: OAuthErrorContext): TokenSet {
  const invalid = (): ShikimoriOAuthError =>
    new ShikimoriOAuthError({
      kind: 'invalid_response',
      temporary: false,
      url: context.url,
      attempts: context.attempts,
      ...(context.status === undefined ? {} : { status: context.status }),
    });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (!isPlainObject(parsed)) {
    throw invalid();
  }
  const {
    access_token: accessToken,
    token_type: tokenType,
    scope,
    created_at: createdAt,
    expires_in: expiresIn,
    refresh_token: refreshToken,
  } = parsed;
  if (typeof accessToken !== 'string' || !isBearerTokenFormat(accessToken)) {
    // b64token RFC 6750: CR/LF/NUL в токене не должны доходить ни до заголовка
    // Authorization, ни до диагностики транспорта
    throw invalid();
  }
  if (tokenType !== undefined && typeof tokenType !== 'string') {
    throw invalid();
  }
  // RFC 6750: тип токена регистронезависим; Doorkeeper присылает «Bearer»
  if (tokenType !== undefined && tokenType.toLowerCase() !== 'bearer') {
    throw invalid();
  }
  if (scope !== undefined && typeof scope !== 'string') {
    throw invalid();
  }
  let expiresAt: number | null = null;
  if (expiresIn !== undefined) {
    if (
      typeof expiresIn !== 'number' ||
      !Number.isInteger(expiresIn) ||
      expiresIn <= 0 ||
      typeof createdAt !== 'number' ||
      !Number.isFinite(createdAt)
    ) {
      // неположительное/дробное expires_in ломает заблаговременный refresh
      throw invalid();
    }
    // expiresAt — по часам сервера: поля expires_at в ответе нет
    expiresAt = createdAt * 1000 + expiresIn * 1000;
  }
  if (refreshToken !== undefined) {
    // refresh_token уходит в форму запроса и в затирание секретов: пустая строка,
    // управляющие символы и непарные суррогаты (JSON.parse их принимает) в нём
    // недопустимы
    if (
      typeof refreshToken !== 'string' ||
      refreshToken === '' ||
      SINGLE_CONTROL_CHAR.test(refreshToken) ||
      !refreshToken.isWellFormed()
    ) {
      throw invalid();
    }
  }
  const tokenSet: TokenSet = {
    accessToken,
    tokenType: 'Bearer',
    scope: scope ?? '',
    ...(refreshToken === undefined ? {} : { refreshToken }),
    expiresAt,
  };
  return tokenSet;
}

/**
 * Ответ с неудачным статусом → ShikimoriOAuthError; классификация — по статусу
 * и коду ошибки. `now` — параметром: для разбора Retry-After.
 */
export function oauthErrorFromResponse(input: {
  grant: OAuthGrant;
  status: number;
  headers: Headers;
  text: string;
  now: number;
  context: OAuthErrorContext;
}): ShikimoriOAuthError {
  const { grant, status, headers, text, now, context } = input;
  const secrets = context.secrets;
  const details = extractErrorDetails(headers, text, secrets);
  let kind: OAuthErrorKind;
  let temporary = false;
  let retryAfterMs: number | undefined;
  if (status === 429) {
    kind = 'rate_limited';
    temporary = true;
    retryAfterMs = parseRetryAfter(headers.get('retry-after'), now) ?? undefined;
  } else if (status >= 500) {
    kind = 'server_error';
    temporary = true;
  } else if (status === 401) {
    kind = 'invalid_client';
  } else if (status === 400) {
    if (details.oauthError === 'invalid_grant') {
      // invalid_grant при refresh означает конец grant-а: нужна новая авторизация
      kind = grant === 'refresh_token' ? 'reauth_required' : 'invalid_grant';
    } else {
      kind = 'rejected';
    }
  } else {
    // 3xx не проследуются (redirect: 'manual') и прочие статусы
    kind = 'unexpected_status';
  }
  return new ShikimoriOAuthError({
    kind,
    temporary,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(details.oauthError === undefined
      ? {}
      : { oauthError: redactSecrets(details.oauthError, secrets) }),
    ...(details.errorDescription === undefined
      ? {}
      : { errorDescription: details.errorDescription }),
    url: context.url,
    attempts: context.attempts,
    status,
  });
}

/**
 * Сбой попытки без ответа: таймаут и сеть → временные kind; лимит тела → по
 * полученному статусу (429 → rate_limited с Retry-After, иначе
 * invalid_response). Прочие ошибки (client_closed, аргументы, прерывание
 * вызывающего) → undefined: пробрасываются как есть.
 */
export function oauthErrorFromThrown(
  error: unknown,
  context: OAuthErrorContext,
): ShikimoriOAuthError | undefined {
  if (error instanceof ShikimoriTimeoutError) {
    return new ShikimoriOAuthError({
      kind: 'timeout',
      temporary: true,
      cause: error.cause,
      url: context.url,
      attempts: context.attempts,
    });
  }
  if (error instanceof ShikimoriNetworkError) {
    return new ShikimoriOAuthError({
      kind: 'network_error',
      temporary: true,
      cause: error.cause,
      url: context.url,
      attempts: context.attempts,
    });
  }
  if (error instanceof ShikimoriInvalidResponseError) {
    // лимит тела ответа OAuth-вызова (transport/attempt): статус уже получен,
    // поэтому 429 классифицируется по статусу, как и с прочитанным телом
    const rateLimited = error.status === 429;
    return new ShikimoriOAuthError({
      kind: rateLimited ? 'rate_limited' : 'invalid_response',
      temporary: rateLimited,
      ...(error.status === undefined ? {} : { status: error.status }),
      ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
      url: context.url,
      attempts: context.attempts,
    });
  }
  return undefined;
}
