// Классификация только по HTTP-статусу и устойчивым признакам тела; часы не
// читаются — `now` приходит параметром, как и контекст фактов (url, номер попытки).

import {
  ShikimoriAuthError,
  ShikimoriError,
  ShikimoriGraphQLError,
  ShikimoriHttpError,
  ShikimoriInvalidResponseError,
  ShikimoriNetworkError,
  ShikimoriRateLimitError,
  ShikimoriServerError,
  ShikimoriTimeoutError,
} from '../errors.ts';
import { detectHint, detectPhase, normalizeGraphQLErrorItems } from '../graphql/errors.ts';
import type { GraphQLErrorItem } from '../types.ts';
import { parseRetryAfter } from './retry.ts';

/** Контекст фактов для ошибки классификации; `url` — origin + path без query. */
export interface RequestContext {
  readonly url: string;
  readonly attempts: number;
  readonly now: number;
}

/** Контекст ошибки ShikimoriError: без `now` — время не часть фактов ошибки. */
type ErrorContext = Pick<RequestContext, 'url' | 'attempts'>;

/** Общие поля исхода попытки: статус (0 — ответа не было) и диагностические заголовки. */
interface OutcomeBase {
  readonly status: number;
  readonly requestId: string | undefined;
  readonly backendHint: 'django' | 'native' | null;
}

interface OkOutcome extends OutcomeBase {
  readonly kind: 'ok';
  readonly data: unknown;
  readonly errors: readonly GraphQLErrorItem[] | null;
  readonly headers: Headers;
}

interface GraphQLErrorOutcome extends OutcomeBase {
  readonly kind: 'graphql_error';
  readonly error: ShikimoriGraphQLError;
  readonly headers: Headers;
}

/** 401 с любым телом; окончательность решает цикл запроса. */
interface UnauthorizedOutcome extends OutcomeBase {
  readonly kind: 'unauthorized';
  readonly error: ShikimoriAuthError;
}

interface RateLimitedOutcome extends OutcomeBase {
  readonly kind: 'rate_limited';
  readonly error: ShikimoriRateLimitError;
  readonly retryAfterMs: number | undefined;
}

interface RetryableOutcome extends OutcomeBase {
  readonly kind: 'retryable';
  readonly error: ShikimoriError;
  readonly retryAfterMs: number | undefined;
}

interface FatalOutcome extends OutcomeBase {
  readonly kind: 'fatal';
  readonly error: ShikimoriError;
}

export type Outcome =
  | OkOutcome
  | GraphQLErrorOutcome
  | UnauthorizedOutcome
  | RateLimitedOutcome
  | RetryableOutcome
  | FatalOutcome;

/** `X-Request-Id`, если пришёл. */
export function readRequestId(headers: Headers): string | undefined {
  const value = headers.get('x-request-id');
  return value === null || value === '' ? undefined : value;
}

/** `ab_test=django|native` из Set-Cookie — диагностика, не контракт. */
export function readBackendHint(headers: Headers): 'django' | 'native' | null {
  for (const cookie of headers.getSetCookie()) {
    const match = /^ab_test=(django|native)\b/.exec(cookie.trim());
    if (match !== null) {
      return match[1] === 'django' ? 'django' : 'native';
    }
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Подсказки для статусов, где частая причина — конфигурация клиента. */
function httpErrorMessage(status: number): string | undefined {
  if (status === 403) {
    return 'Request forbidden (check the userAgent option)';
  }
  if (status === 404 || status === 405) {
    return 'Unexpected HTTP response status (check baseUrl and graphqlEndpoint)';
  }
  return undefined;
}

/**
 * Статус + прочитанное тело → исход попытки. 2xx классифицируется по форме
 * GraphQL-ответа; синтаксическая ошибка JSON — invalid_response, прочая ошибка
 * чтения — network_error.
 */
export function classifyResponse(input: {
  status: number;
  headers: Headers;
  text: string;
  context: RequestContext;
}): Outcome {
  const { status, headers, text, context } = input;
  const facts: ErrorContext & {
    status: number;
    requestId: string | undefined;
    backendHint: 'django' | 'native' | null;
  } = {
    url: context.url,
    attempts: context.attempts,
    status,
    requestId: readRequestId(headers),
    backendHint: readBackendHint(headers),
  };
  const base = { status, requestId: facts.requestId, backendHint: facts.backendHint };

  if (status === 401) {
    return {
      kind: 'unauthorized',
      ...base,
      error: new ShikimoriAuthError({ reauthRequired: false, ...facts }),
    };
  }

  if (status === 429) {
    // Retry-After разбирается один раз; now приходит параметром
    const retryAfterMs = parseRetryAfter(headers.get('retry-after'), context.now) ?? undefined;
    return {
      kind: 'rate_limited',
      ...base,
      error: new ShikimoriRateLimitError({ ...facts, retryAfterMs }),
      retryAfterMs,
    };
  }

  if (status === 403) {
    return {
      kind: 'fatal',
      ...base,
      error: new ShikimoriHttpError({
        code: 'forbidden',
        message: httpErrorMessage(403),
        ...facts,
      }),
    };
  }

  if (status >= 500) {
    // Retry-After учитывается только у 503: пауза + обычная обработка 5xx
    const retryAfterMs =
      status === 503
        ? (parseRetryAfter(headers.get('retry-after'), context.now) ?? undefined)
        : undefined;
    return {
      kind: 'retryable',
      ...base,
      error: new ShikimoriServerError({ ...facts, retryAfterMs }),
      retryAfterMs,
    };
  }

  if (status >= 300 && status < 400) {
    return {
      kind: 'fatal',
      ...base,
      error: new ShikimoriHttpError({ code: 'unexpected_redirect', ...facts }),
    };
  }

  if (status < 200 || status >= 300) {
    return {
      kind: 'fatal',
      ...base,
      error: new ShikimoriHttpError({
        code: 'http_error',
        message: httpErrorMessage(status),
        ...facts,
      }),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    // Полностью прочитанное тело; SyntaxError → invalid_response, иначе network
    if (error instanceof SyntaxError) {
      return { kind: 'fatal', ...base, error: new ShikimoriInvalidResponseError(facts) };
    }
    return {
      kind: 'retryable',
      ...base,
      error: new ShikimoriNetworkError({ cause: error, ...facts }),
      retryAfterMs: undefined,
    };
  }

  if (!isPlainObject(parsed)) {
    return { kind: 'fatal', ...base, error: new ShikimoriInvalidResponseError(facts) };
  }

  const errors = normalizeGraphQLErrorItems(parsed.errors);
  if (errors !== null) {
    return {
      kind: 'graphql_error',
      ...base,
      error: new ShikimoriGraphQLError({
        phase: detectPhase(parsed),
        errors,
        data: 'data' in parsed ? parsed.data : null,
        hint: detectHint(errors),
        ...facts,
      }),
      headers,
    };
  }
  if ('data' in parsed) {
    return { kind: 'ok', ...base, data: parsed.data, errors: null, headers };
  }
  return { kind: 'fatal', ...base, error: new ShikimoriInvalidResponseError(facts) };
}

/**
 * Сбой попытки без ответа: таймаут и сеть ретраятся, прочие ошибки библиотеки
 * фатальны, чужая ошибка оборачивается в сетевую (защита от утечки из fetch).
 */
export function classifyThrown(error: unknown, context: ErrorContext): Outcome {
  const base = { status: 0, requestId: undefined, backendHint: null };
  if (error instanceof ShikimoriTimeoutError || error instanceof ShikimoriNetworkError) {
    return { kind: 'retryable', ...base, error, retryAfterMs: undefined };
  }
  if (error instanceof ShikimoriError) {
    return { kind: 'fatal', ...base, error };
  }
  return {
    kind: 'retryable',
    ...base,
    error: new ShikimoriNetworkError({
      cause: error,
      url: context.url,
      attempts: context.attempts,
    }),
    retryAfterMs: undefined,
  };
}
