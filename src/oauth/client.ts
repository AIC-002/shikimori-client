import {
  ShikimoriArgumentError,
  ShikimoriInvalidResponseError,
  ShikimoriOAuthError,
} from '../errors.ts';
import type { OAuthErrorKind } from '../errors.ts';
import type { TokenSet } from '../auth/token-store.ts';
import { defaultTimers } from '../internal/timers.ts';
import { redactFields } from '../internal/redact.ts';
import type { ShikimoriEvent, ShikimoriLogFields, ShikimoriLogger } from '../observability.ts';
import { noopLogger } from '../observability.ts';
import { ShikimoriScheduler } from '../scheduler/scheduler.ts';
import type { AttemptResult } from '../transport/attempt.ts';
import { isUndiciHeaderValue, performHttpAttempt } from '../transport/attempt.ts';
import { parseRetryAfter } from '../transport/retry.ts';
import type { AuthorizationCallbackInput, PendingAuthorization } from './authorize.ts';
import { createPendingAuthorization, parseAuthorizationCallback } from './authorize.ts';
import { createPkcePair } from './pkce.ts';
import type { OAuthGrant } from './errors.ts';
import { oauthErrorFromResponse, oauthErrorFromThrown, parseTokenSet } from './errors.ts';

// Окно колбэка десктопа потребителя; попытка одна при любом таймауте
const DEFAULT_OAUTH_TIMEOUT_MS = 15_000;

// Ответ OAuth-эндпоинта заведомо меньше; больше — не та форма
const OAUTH_MAX_BODY_BYTES = 64 * 1024;

const DEFAULT_BASE_URL = 'https://shikimori.io';

// Для IPv6 URL.hostname сохраняет скобки: http://[::1]:1 → '[::1]'
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Учётные данные приложения; без clientSecret — публичный клиент. */
export interface OAuthClientCredentials {
  readonly clientId: string;
  readonly clientSecret?: string | undefined;
}

/** Опции отдельного вызова: таймаут и сигнал действуют на одну попытку. */
export interface OAuthCallOptions {
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ShikimoriOAuthOptions {
  readonly userAgent: string;
  readonly baseUrl?: string | undefined; // 'https://shikimori.io'; http — только loopback
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly scheduler?: ShikimoriScheduler | undefined; // общий с клиентом; иначе собственный
  readonly unrefTimers?: boolean | undefined; // для собственного планировщика
  readonly timeoutMs?: number | undefined; // 15_000
  readonly logger?: ShikimoriLogger | undefined;
  readonly onEvent?: ((event: ShikimoriEvent) => void) | undefined;
}

/**
 * @internal — привязка `client.oauth`: baseUrl уже валидирован клиентом и
 * читается на каждом вызове (сеттер client.baseUrl виден следующему вызову).
 */
export interface ShikimoriOAuthInternalOptions {
  readonly getBaseUrl?: (() => string) | undefined;
}

/**
 * @internal — создаёт ShikimoriOAuth, привязанный к клиенту: тот же планировщик,
 * fetch, userAgent и приёмник событий.
 */
export function createBoundOAuth(options: {
  userAgent: string;
  getBaseUrl: () => string;
  fetch?: typeof globalThis.fetch | undefined;
  scheduler: ShikimoriScheduler;
  logger?: ShikimoriLogger | undefined;
  onEvent?: ((event: ShikimoriEvent) => void) | undefined;
}): ShikimoriOAuth {
  return new ShikimoriOAuth(
    {
      userAgent: options.userAgent,
      fetch: options.fetch,
      scheduler: options.scheduler,
      logger: options.logger,
      onEvent: options.onEvent,
    },
    { getBaseUrl: options.getBaseUrl },
  );
}

function resolveBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ShikimoriArgumentError({}, 'Invalid argument: baseUrl');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ShikimoriArgumentError({}, 'Invalid argument: baseUrl');
  }
  // http вне loopback запрещён; у OAuth-опции allowInsecureHttp нет
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new ShikimoriArgumentError({}, 'Invalid argument: baseUrl');
  }
  let normalized = `${url.origin}${url.pathname}`;
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function assertCredentials(credentials: OAuthClientCredentials): void {
  if (typeof credentials?.clientId !== 'string' || credentials.clientId === '') {
    throw new ShikimoriArgumentError({}, 'Invalid argument: clientId');
  }
  if (
    credentials.clientSecret !== undefined &&
    (typeof credentials.clientSecret !== 'string' || credentials.clientSecret === '')
  ) {
    throw new ShikimoriArgumentError({}, 'Invalid argument: clientSecret');
  }
}

// http вне loopback запрещён; проверяется на каждом вызове — привязанный
// экземпляр читает baseUrl динамически, критерий loopback не кешируется
function assertLoopbackBaseUrl(raw: string): void {
  const parsed = new URL(raw);
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new ShikimoriArgumentError({}, 'Invalid argument: baseUrl');
  }
}

/**
 * OAuth 2.0 для Шикимори: обмен кода, refresh и revoke. Один вызов —
 * одна HTTP-попытка через слот 'user' планировщика; 429 ставит глобальную паузу.
 */
export class ShikimoriOAuth {
  private readonly userAgentValue: string;
  private readonly baseUrlValue: string;
  private readonly dynamicBaseUrl: (() => string) | undefined;
  private readonly fetchOption: typeof globalThis.fetch | undefined;
  private readonly schedulerValue: ShikimoriScheduler;
  private readonly ownsScheduler: boolean;
  private readonly timeoutMsValue: number;
  private readonly loggerValue: ShikimoriLogger;
  private readonly onEventValue: ((event: ShikimoriEvent) => void) | undefined;

  constructor(options: ShikimoriOAuthOptions, internal?: ShikimoriOAuthInternalOptions) {
    const userAgent = typeof options.userAgent === 'string' ? options.userAgent.trim() : '';
    if (userAgent === '' || !isUndiciHeaderValue(userAgent)) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: userAgent');
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: timeoutMs');
    }
    if (options.fetch !== undefined && typeof options.fetch !== 'function') {
      throw new ShikimoriArgumentError({}, 'Invalid argument: fetch');
    }
    this.userAgentValue = userAgent;
    this.timeoutMsValue = timeoutMs;
    this.dynamicBaseUrl = internal?.getBaseUrl;
    // Привязанный экземпляр доверяет baseUrl клиента — он уже валидирован
    this.baseUrlValue =
      this.dynamicBaseUrl === undefined ? resolveBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL) : '';
    this.ownsScheduler = options.scheduler === undefined;
    this.schedulerValue =
      options.scheduler ?? new ShikimoriScheduler({ unrefTimers: options.unrefTimers === true });
    this.fetchOption = options.fetch;
    this.loggerValue = options.logger ?? noopLogger;
    this.onEventValue = options.onEvent;
  }

  /** Закрывает только собственный планировщик. */
  close(): void {
    if (this.ownsScheduler) {
      this.schedulerValue.close();
    }
  }

  /**
   * Начинает авторизацию: свежие PKCE и state, URL
   * `GET {base}/oauth/authorize`. Синхронно, без I/O.
   */
  beginAuthorization(request: {
    clientId: string;
    redirectUri: string;
    scopes: readonly string[];
  }): PendingAuthorization {
    // Отказ до открытия браузера: поток всё равно оборвался бы на обмене кода
    assertLoopbackBaseUrl(this.baseUrl());
    return createPendingAuthorization({
      baseUrl: this.baseUrl(),
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      scopes: request.scopes,
    });
  }

  /**
   * Завершает авторизацию: сверяет колбэк с pending (state, access_denied) и
   * обменивает код; PKCE — из pending, redirect_uri — байт-в-байт.
   */
  async completeAuthorization(
    pending: PendingAuthorization,
    input: AuthorizationCallbackInput,
    credentials: OAuthClientCredentials,
    options?: OAuthCallOptions,
  ): Promise<TokenSet> {
    const { code } = parseAuthorizationCallback(pending, input);
    return this.exchangeCode(
      {
        clientId: credentials.clientId,
        ...(credentials.clientSecret === undefined
          ? {}
          : { clientSecret: credentials.clientSecret }),
        code,
        redirectUri: pending.redirectUri,
        codeVerifier: pending.codeVerifier,
      },
      options,
    );
  }

  /**
   * Обмен кода авторизации (grant authorization_code). PKCE отправляется всегда,
   * включая конфиденциальных клиентов; без `codeVerifier` генерируется
   * новый — форма никогда не остаётся без code_verifier.
   */
  async exchangeCode(
    params: {
      clientId: string;
      clientSecret?: string | undefined;
      code: string;
      redirectUri: string;
      codeVerifier?: string | undefined;
    },
    options?: OAuthCallOptions,
  ): Promise<TokenSet> {
    assertCredentials(params);
    if (typeof params.code !== 'string' || params.code === '') {
      throw new ShikimoriArgumentError({}, 'Invalid argument: code');
    }
    if (typeof params.redirectUri !== 'string' || params.redirectUri === '') {
      throw new ShikimoriArgumentError({}, 'Invalid argument: redirectUri');
    }
    if (
      params.codeVerifier !== undefined &&
      (typeof params.codeVerifier !== 'string' || params.codeVerifier === '')
    ) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: codeVerifier');
    }
    const codeVerifier = params.codeVerifier ?? createPkcePair().codeVerifier;
    const form: Record<string, string> = {
      grant_type: 'authorization_code',
      client_id: params.clientId,
      redirect_uri: params.redirectUri,
      code: params.code,
      code_verifier: codeVerifier,
    };
    if (params.clientSecret !== undefined) {
      form.client_secret = params.clientSecret;
    }
    return this.requestTokens(
      'authorization_code',
      form,
      [
        params.code,
        codeVerifier,
        ...(params.clientSecret === undefined ? [] : [params.clientSecret]),
      ],
      options,
    );
  }

  /** Обновление токена (grant refresh_token); ротация — на вызывающем. */
  async refreshToken(
    params: { clientId: string; clientSecret?: string | undefined; refreshToken: string },
    options?: OAuthCallOptions,
  ): Promise<TokenSet> {
    assertCredentials(params);
    if (typeof params.refreshToken !== 'string' || params.refreshToken === '') {
      throw new ShikimoriArgumentError({}, 'Invalid argument: refreshToken');
    }
    const form: Record<string, string> = {
      grant_type: 'refresh_token',
      client_id: params.clientId,
      refresh_token: params.refreshToken,
    };
    if (params.clientSecret !== undefined) {
      form.client_secret = params.clientSecret;
    }
    return this.requestTokens(
      'refresh_token',
      form,
      [params.refreshToken, ...(params.clientSecret === undefined ? [] : [params.clientSecret])],
      options,
    );
  }

  /**
   * Отзыв токена (RFC 7009): refresh-токен отзывает весь grant. Успех — 2xx,
   * Doorkeeper возвращает `200 {}`.
   */
  async revoke(
    params: { clientId: string; clientSecret?: string | undefined; token: string },
    options?: OAuthCallOptions,
  ): Promise<void> {
    assertCredentials(params);
    if (typeof params.token !== 'string' || params.token === '') {
      throw new ShikimoriArgumentError({}, 'Invalid argument: token');
    }
    const form: Record<string, string> = {
      token: params.token,
      client_id: params.clientId,
    };
    if (params.clientSecret !== undefined) {
      form.client_secret = params.clientSecret;
    }
    const secrets = [
      params.token,
      ...(params.clientSecret === undefined ? [] : [params.clientSecret]),
    ];
    await this.performOAuthCall(
      'revoke',
      '/oauth/revoke',
      form,
      secrets,
      (url, response) => {
        if (response.status < 200 || response.status >= 300) {
          throw this.responseError('revoke', url, response, secrets);
        }
        return undefined;
      },
      options,
    );
  }

  private baseUrl(): string {
    return this.dynamicBaseUrl === undefined ? this.baseUrlValue : this.dynamicBaseUrl();
  }

  private responseError(
    grant: OAuthGrant,
    url: string,
    response: AttemptResult,
    secrets: readonly string[],
  ): ShikimoriOAuthError {
    return oauthErrorFromResponse({
      grant,
      status: response.status,
      headers: response.headers,
      text: response.text,
      now: defaultTimers.now(),
      context: { url, attempts: 1, secrets },
    });
  }

  private async requestTokens(
    grant: 'authorization_code' | 'refresh_token',
    form: Record<string, string>,
    secrets: readonly string[],
    options: OAuthCallOptions | undefined,
  ): Promise<TokenSet> {
    return this.performOAuthCall(
      grant,
      '/oauth/token',
      form,
      secrets,
      (url, response) => {
        if (response.status < 200 || response.status >= 300) {
          throw this.responseError(grant, url, response, secrets);
        }
        return parseTokenSet(response.text, { url, attempts: 1, status: response.status, secrets });
      },
      options,
    );
  }

  /**
   * Один OAuth-вызов: слот 'user', одна попытка, 429 — глобальная пауза
   * планировщику, любой другой полученный ответ — noteResponseOk.
   */
  private async performOAuthCall<T>(
    grant: OAuthGrant,
    path: string,
    form: Record<string, string>,
    secrets: readonly string[],
    interpret: (url: string, response: AttemptResult) => T,
    options: OAuthCallOptions | undefined,
  ): Promise<T> {
    const url = `${this.baseUrl()}${path}`;
    const startedAt = defaultTimers.now();
    let response: AttemptResult;
    try {
      response = await this.dispatch(url, form, options);
    } catch (error) {
      // Прерывание сигналом вызывающего пробрасывается как есть, даже
      // если reason — транспортная ошибка: маппинг перекрасил бы её в oauth_error
      if (options?.signal?.aborted === true) {
        this.emitOauthCall({ grant, ok: false, startedAt });
        throw options.signal.reason;
      }
      const oauthError =
        error instanceof ShikimoriOAuthError
          ? error
          : oauthErrorFromThrown(error, { url, attempts: 1, secrets });
      this.emitOauthCall({
        grant,
        ok: false,
        startedAt,
        ...(oauthError === undefined ? {} : { kind: oauthError.kind }),
      });
      if (oauthError === undefined) {
        // Чужие ошибки (client_closed, аргументы) идут наружу без перекраски
        throw error;
      }
      throw oauthError;
    }
    try {
      const result = interpret(url, response);
      this.emitOauthCall({ grant, ok: true, startedAt, status: response.status });
      return result;
    } catch (error) {
      const oauthError =
        error instanceof ShikimoriOAuthError
          ? error
          : // Чужая ошибка интерпретации/разбора: ответ получен, но не удалось
            // прочитать — invalid_response, а не unexpected_status
            new ShikimoriOAuthError({
              kind: 'invalid_response',
              temporary: false,
              url,
              attempts: 1,
              status: response.status,
            });
      this.emitOauthCall({
        grant,
        ok: false,
        startedAt,
        status: response.status,
        kind: oauthError.kind,
      });
      throw oauthError;
    }
  }

  private async dispatch(
    url: string,
    form: Record<string, string>,
    options: OAuthCallOptions | undefined,
  ): Promise<AttemptResult> {
    // Секреты OAuth не ходят по открытому каналу даже при allowInsecureHttp у
    // клиента: привязанный экземпляр читает baseUrl динамически, поэтому критерий
    // loopback проверяется на каждом вызове, до любого I/O
    assertLoopbackBaseUrl(url);
    const timeoutMs = options?.timeoutMs ?? this.timeoutMsValue;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: timeoutMs');
    }
    const signal = options?.signal;
    await this.schedulerValue.acquire('user', signal);
    let response: AttemptResult;
    try {
      response = await performHttpAttempt({
        url,
        headers: {
          'user-agent': this.userAgentValue,
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(form).toString(),
        timeoutMs,
        signal,
        fetch: this.fetchOption ?? globalThis.fetch,
        timers: defaultTimers,
        attempts: 1,
        maxBodyBytes: OAUTH_MAX_BODY_BYTES,
      });
    } catch (error) {
      if (error instanceof ShikimoriInvalidResponseError) {
        // Ответ получен, даже когда тело не прочитано: 429 останавливает все
        // старты, прочие статусы сбрасывают счётчик 429
        if (error.status === 429) {
          this.noteRateLimited(error.retryAfterMs);
        } else {
          this.schedulerValue.noteResponseOk();
        }
      }
      throw error;
    }
    if (response.status === 429) {
      // Сырое значение Retry-After: запас добавляет планировщик
      this.noteRateLimited(
        parseRetryAfter(response.headers.get('retry-after'), defaultTimers.now()) ?? undefined,
      );
    } else {
      this.schedulerValue.noteResponseOk();
    }
    return response;
  }

  private noteRateLimited(retryAfterMs: number | undefined): void {
    const note = this.schedulerValue.noteRateLimited(retryAfterMs);
    this.emit({
      type: 'rate_limited',
      pauseMs: note.pauseMs,
      requestedMs: note.requestedMs,
      source: note.source,
      consecutive: note.consecutive,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
  }

  private emitOauthCall(params: {
    grant: OAuthGrant;
    ok: boolean;
    startedAt: number;
    status?: number | undefined;
    kind?: OAuthErrorKind | undefined;
  }): void {
    this.emit({
      type: 'oauth_call',
      grant: params.grant,
      ok: params.ok,
      durationMs: defaultTimers.now() - params.startedAt,
      ...(params.status === undefined ? {} : { status: params.status }),
      ...(params.kind === undefined ? {} : { kind: params.kind }),
    });
  }

  private emit(event: ShikimoriEvent): void {
    if (this.onEventValue === undefined) {
      return;
    }
    try {
      this.onEventValue(event);
    } catch (error) {
      // Ошибка слушателя не должна ронять OAuth-вызов
      this.loggerValue.error?.(
        'onEvent listener failed',
        redactFields({
          error: error instanceof Error ? error.message : String(error),
        }) as ShikimoriLogFields,
      );
    }
  }
}
