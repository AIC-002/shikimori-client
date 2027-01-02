// Единственный читатель часов транспортного цикла — этот файл: `now` для
// разбора Retry-After и длительности событий.

import type { AuthProvider } from './auth/provider.ts';
import {
  ShikimoriArgumentError,
  ShikimoriAuthError,
  ShikimoriClientClosedError,
  ShikimoriError,
  ShikimoriRateLimitError,
  ShikimoriServerError,
  ShikimoriTimeoutError,
} from './errors.ts';
import type { ShikimoriErrorCode } from './errors.ts';
import { normalizeDocument } from './graphql/document.ts';
import type { TypedDocument } from './graphql/typed-document.ts';
import { byIds } from './helpers/by-ids.ts';
import { paginate } from './helpers/paginate.ts';
import { defaultTimers } from './internal/timers.ts';
import { redactFields } from './internal/redact.ts';
import type { ShikimoriOAuth } from './oauth/client.ts';
import { createBoundOAuth } from './oauth/client.ts';
import type { ShikimoriEvent, ShikimoriLogFields, ShikimoriLogger } from './observability.ts';
import { noopLogger } from './observability.ts';
import { ShikimoriScheduler } from './scheduler/scheduler.ts';
import { createBoundSnapshots } from './snapshots/client.ts';
import type { ShikimoriSnapshots } from './snapshots/types.ts';
import type {
  BackoffOptions,
  ByIdsResult,
  ByIdsSettings,
  IdsVariables,
  PageVariables,
  PaginateSettings,
  RawResponse,
  RequestOptions,
  ShikimoriClientOptions,
} from './types.ts';
import {
  assertOverridableHeaders,
  isUndiciHeaderValue,
  performAttempt,
} from './transport/attempt.ts';
import { classifyResponse, classifyThrown, type Outcome } from './transport/response.ts';
import { BACKOFF_DEFAULTS, computeBackoffDelay, type BackoffConfig } from './transport/retry.ts';

const DEFAULT_BASE_URL = 'https://shikimori.io';
const DEFAULT_GRAPHQL_ENDPOINT = '/api/v3/titles/graphql';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRIES = 3;
const MAX_AUTH_RETRIES = 2;

// Для IPv6 URL.hostname сохраняет скобки: http://[::1]:1 → '[::1]'
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const BACKOFF_JITTER_MODES: ReadonlySet<string> = new Set(['additive', 'full', 'none']);

type EndOutcome = 'ok' | 'graphql_error' | 'retryable' | 'fatal';

interface CallState {
  readonly controller: AbortController;
  phase: 'waiting' | 'inflight';
  readonly done: Promise<void>;
}

function parseBaseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ShikimoriArgumentError();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ShikimoriArgumentError();
  }
  return url;
}

function isLoopback(url: URL): boolean {
  return LOOPBACK_HOSTS.has(url.hostname);
}

function resolveBackoffConfig(options: BackoffOptions | undefined): BackoffConfig {
  const config: BackoffConfig = {
    initialMs: options?.initialMs ?? BACKOFF_DEFAULTS.initialMs,
    multiplier: options?.multiplier ?? BACKOFF_DEFAULTS.multiplier,
    maxDelayMs: options?.maxDelayMs ?? BACKOFF_DEFAULTS.maxDelayMs,
    jitter: options?.jitter ?? BACKOFF_DEFAULTS.jitter,
  };
  const numbers = [config.initialMs, config.multiplier, config.maxDelayMs];
  if (
    numbers.some((value) => !Number.isFinite(value) || value <= 0) ||
    !BACKOFF_JITTER_MODES.has(config.jitter)
  ) {
    throw new ShikimoriArgumentError();
  }
  return config;
}

/**
 * GraphQL-клиент каталога Shikimori: планирование, ретраи, классификация
 * ответов и типизированные ошибки. Один клиент — один baseUrl; бюджет лимитов
 * общий на IP, поэтому планировщик можно делить между клиентами.
 */
export class ShikimoriClient {
  readonly scheduler: ShikimoriScheduler;
  /** Привязан к клиенту: тот же baseUrl (включая сеттер), планировщик, fetch, UA. */
  readonly oauth: ShikimoriOAuth;
  /** Привязан к клиенту: прогон снапшотов через запросы этого клиента. */
  readonly snapshots: ShikimoriSnapshots;
  auth: AuthProvider | undefined;

  private readonly userAgentValue: string;
  private baseUrlValue: string;
  private readonly graphqlEndpointValue: string;
  private readonly allowInsecureHttpValue: boolean;
  private readonly timeoutMsValue: number;
  private readonly retriesValue: number;
  private readonly backoffConfig: BackoffConfig;
  private readonly ownsScheduler: boolean;
  private readonly fetchOption: typeof globalThis.fetch | undefined;
  private readonly loggerValue: ShikimoriLogger;
  private readonly onEventValue: ((event: ShikimoriEvent) => void) | undefined;
  private readonly randomValue: () => number;
  private readonly unrefTimersValue: boolean;
  private readonly calls = new Set<CallState>();
  private callCounter = 0;
  private closedState = false;
  private warnedInsecureHttp = false;

  constructor(options: ShikimoriClientOptions) {
    const userAgent = typeof options.userAgent === 'string' ? options.userAgent.trim() : '';
    if (userAgent === '' || !isUndiciHeaderValue(userAgent)) {
      throw new ShikimoriArgumentError();
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ShikimoriArgumentError();
    }
    const retries = options.retries ?? DEFAULT_RETRIES;
    if (!Number.isInteger(retries) || retries < 0) {
      throw new ShikimoriArgumentError();
    }
    const graphqlEndpoint = options.graphqlEndpoint ?? DEFAULT_GRAPHQL_ENDPOINT;
    if (typeof graphqlEndpoint !== 'string' || !graphqlEndpoint.startsWith('/')) {
      throw new ShikimoriArgumentError();
    }
    if (options.fetch !== undefined && typeof options.fetch !== 'function') {
      throw new ShikimoriArgumentError();
    }

    // Простые поля — до resolveBaseUrl: он может писать предупреждение в логгер
    this.userAgentValue = userAgent;
    this.allowInsecureHttpValue = options.allowInsecureHttp === true;
    this.loggerValue = options.logger ?? noopLogger;
    this.baseUrlValue = this.resolveBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    this.graphqlEndpointValue = graphqlEndpoint;
    this.timeoutMsValue = timeoutMs;
    this.retriesValue = retries;
    this.backoffConfig = resolveBackoffConfig(options.backoff);
    this.ownsScheduler = options.scheduler === undefined;
    this.scheduler =
      options.scheduler ??
      new ShikimoriScheduler({
        ...options.rateLimit,
        unrefTimers: options.unrefTimers === true,
      });
    this.fetchOption = options.fetch;
    this.onEventValue = options.onEvent;
    this.randomValue = options.random ?? Math.random;
    this.unrefTimersValue = options.unrefTimers === true;
    this.auth = options.auth;
    // client.oauth делит с клиентом планировщик, fetch, userAgent и приёмник
    // событий; baseUrl читается на каждом вызове — сеттер виден сразу
    this.oauth = createBoundOAuth({
      userAgent: this.userAgentValue,
      getBaseUrl: () => this.baseUrlValue,
      fetch: this.fetchOption,
      scheduler: this.scheduler,
      logger: this.loggerValue,
      onEvent: (event) => {
        this.emitEvent(event);
      },
    });
    // client.snapshots ходит запросами через сам клиент; файловая система —
    // своя, у клиента побочных эффектов на диске нет
    this.snapshots = createBoundSnapshots({
      requester: this,
      logger: this.loggerValue,
      timers: defaultTimers,
    });

    if (this.userAgentValue.startsWith('Mozilla/')) {
      this.warnMozillaUa();
    }
    // Опции замораживаются; вложенные объекты — нет (мелкая заморозка)
    Object.freeze(options);
  }

  get baseUrl(): string {
    return this.baseUrlValue;
  }

  set baseUrl(url: string) {
    this.baseUrlValue = this.resolveBaseUrl(url);
  }

  // Строковая перегрузка первой: string входит в объединение TypedDocument, и
  // универсальная перегрузка затенила бы её с выводом TResult = unknown.
  request(
    document: string,
    variables?: object,
    options?: RequestOptions,
  ): Promise<Record<string, unknown>>;
  request<TResult, TVariables extends object>(
    document: TypedDocument<TResult, TVariables>,
    variables: TVariables,
    options?: RequestOptions,
  ): Promise<TResult>;
  request<TResult>(
    document: TypedDocument<TResult, Record<string, never>>,
    options?: RequestOptions,
  ): Promise<TResult>;
  request(
    document: TypedDocument<unknown, never>,
    variables?: object,
    options?: RequestOptions,
  ): Promise<unknown> {
    return this.execute(document, variables, options, false);
  }

  /** Ответ «как есть»: не бросает на GraphQL-ошибках, от политики не зависит. */
  requestRaw<TResult, TVariables extends object>(
    document: TypedDocument<TResult, TVariables>,
    variables: TVariables,
    options?: RequestOptions,
  ): Promise<RawResponse<TResult>>;
  requestRaw(
    document: TypedDocument<unknown, never>,
    variables: object,
    options?: RequestOptions,
  ): Promise<RawResponse<unknown>> {
    return this.execute(document, variables, options, true) as Promise<RawResponse<unknown>>;
  }

  /**
   * Страницы списка: AsyncIterable, каждая страница — обычный request() через
   * планировщик, по умолчанию с приоритетом 'background'. Итерация завершается
   * на короткой (< limit) или пустой странице; `page` и `limit` подставляются
   * helper'ом, документ обязан объявлять обе переменные.
   */
  paginate<TResult, TVariables extends PageVariables, TItem>(
    document: TypedDocument<TResult, TVariables>,
    variables: Omit<TVariables, 'page' | 'limit'>,
    settings: PaginateSettings<TResult, TItem>,
  ): AsyncIterable<TItem[]> {
    return paginate(this, document, variables, settings);
  }

  /**
   * Батч-загрузка по id: дедупликация, последовательные чанки по `chunkSize`
   * и адаптивное деление при превышении бюджета результата.
   * Результат — в порядке запрошенных id; невалидные id не отправляются.
   */
  byIds<TResult, TVariables extends IdsVariables, TItem>(
    document: TypedDocument<TResult, TVariables>,
    ids: readonly (string | number)[],
    settings: ByIdsSettings<TResult, TVariables, TItem>,
  ): Promise<ByIdsResult<TItem>> {
    return byIds(this, document, ids, settings);
  }

  /**
   * Переводит клиент в состояние «закрыт»: новые вызовы отклоняются, ждущие и
   * находящиеся в паузе — тоже; начатые HTTP-попытки не прерываются, кроме
   * `abortInFlight: true`. Promise завершается, когда все полёты закончились.
   * Закрывается только собственный планировщик. Начатый прогон снапшотов
   * отклоняется ошибкой закрытия клиента после текущего запроса.
   */
  async close(closeOptions?: { abortInFlight?: boolean }): Promise<void> {
    const abortInFlight = closeOptions?.abortInFlight === true;
    if (!this.closedState) {
      this.closedState = true;
      if (this.ownsScheduler) {
        this.scheduler.close();
      }
    }
    const snapshot = [...this.calls];
    for (const state of snapshot) {
      if (state.phase === 'waiting' || abortInFlight) {
        state.controller.abort(new ShikimoriClientClosedError());
      }
    }
    await Promise.allSettled(snapshot.map((state) => state.done));
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  private resolveBaseUrl(raw: string): string {
    const url = parseBaseUrl(raw);
    if (url.protocol === 'http:' && !isLoopback(url)) {
      if (!this.allowInsecureHttpValue) {
        throw new ShikimoriArgumentError();
      }
      this.warnInsecureHttpOnce(url);
    }
    let normalized = `${url.origin}${url.pathname}`;
    while (normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }
    return normalized;
  }

  private warnInsecureHttpOnce(url: URL): void {
    if (this.warnedInsecureHttp) {
      return;
    }
    this.warnedInsecureHttp = true;
    this.loggerValue.warn?.(
      'insecure http baseUrl outside loopback: the token travels unencrypted',
      redactFields({ baseUrl: url.origin }) as ShikimoriLogFields,
    );
  }

  // Предупреждение UA естественно однократно: единственный вызов — конструктор
  private warnMozillaUa(): void {
    this.loggerValue.warn?.(
      'userAgent starts with Mozilla/: the API rules forbid masquerading as a browser',
      redactFields({ userAgent: this.userAgentValue }) as ShikimoriLogFields,
    );
  }

  private emitEvent(event: ShikimoriEvent): void {
    if (this.onEventValue === undefined) {
      return;
    }
    try {
      this.onEventValue(event);
    } catch (error) {
      // Ошибка слушателя не должна ронять запрос
      this.loggerValue.error?.(
        'onEvent listener failed',
        redactFields({
          error: error instanceof Error ? error.message : String(error),
        }) as ShikimoriLogFields,
      );
    }
  }

  private emitRequestEnd(params: {
    callId: string;
    attempt: number;
    status: number;
    durationMs: number;
    outcome: EndOutcome;
    code: ShikimoriErrorCode | undefined;
    backendHint: 'django' | 'native' | null;
  }): void {
    const { callId, attempt, status, durationMs, outcome, code, backendHint } = params;
    this.emitEvent({
      type: 'request_end',
      callId,
      attempt,
      status,
      durationMs,
      outcome,
      code,
      backendHint,
    });
  }

  private async execute(
    document: TypedDocument<unknown, never>,
    variables: object | undefined,
    options: RequestOptions | undefined,
    raw: boolean,
  ): Promise<unknown> {
    if (this.closedState) {
      throw new ShikimoriClientClosedError();
    }
    const requestOptions = options ?? {};
    if (requestOptions.headers !== undefined) {
      assertOverridableHeaders(requestOptions.headers);
    }
    const timeoutMs = requestOptions.timeoutMs ?? this.timeoutMsValue;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ShikimoriArgumentError();
    }
    const retries = requestOptions.retries ?? this.retriesValue;
    if (!Number.isInteger(retries) || retries < 0) {
      throw new ShikimoriArgumentError();
    }
    const deadlineMs = requestOptions.deadlineMs;
    if (deadlineMs !== undefined && (!Number.isFinite(deadlineMs) || deadlineMs <= 0)) {
      throw new ShikimoriArgumentError();
    }
    const priority = requestOptions.priority ?? 'interactive';
    const baseUrl =
      requestOptions.baseUrl === undefined
        ? this.baseUrlValue
        : this.resolveBaseUrl(requestOptions.baseUrl);

    // undefined-поля JSON.stringify опускает
    const normalized = await normalizeDocument(document, requestOptions.operationName);
    const operationName = requestOptions.operationName ?? normalized.name ?? undefined;
    const body = JSON.stringify({
      query: normalized.query,
      variables,
      operationName,
    });
    const url = `${baseUrl}${this.graphqlEndpointValue}`;

    const controller = new AbortController();
    const callerSignal = requestOptions.signal;
    const internalSignal =
      callerSignal === undefined
        ? controller.signal
        : AbortSignal.any([controller.signal, callerSignal]);
    let deadlineTimer: NodeJS.Timeout | undefined;
    if (deadlineMs !== undefined) {
      // Дедлайн действует во всех состояниях — очередь, пауза, backoff, полёт
      deadlineTimer = defaultTimers.setTimeout(() => {
        controller.abort(new ShikimoriTimeoutError({ cause: undefined, url }));
      }, deadlineMs);
      // Дедлайн-таймер — учёт, event loop не держит.
      deadlineTimer.unref();
    }

    const callId = `c${(this.callCounter += 1)}`;
    let settleDone: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      settleDone = resolve;
    });
    const state: CallState = { controller, phase: 'waiting', done };
    this.calls.add(state);
    this.emitEvent({
      type: 'request_queued',
      callId,
      operationName,
      priority,
    });

    let attempt = 0;
    let authRetries = 0;
    try {
      for (;;) {
        if (this.closedState) {
          throw new ShikimoriClientClosedError();
        }
        let token: string | null = null;
        if (this.auth !== undefined) {
          // До acquire(): обновление занимает свой слот 'user', токен свежий
          token = await this.auth.getAccessToken();
        }
        if (requestOptions.auth === 'required' && token === null) {
          throw new ShikimoriAuthError({ reauthRequired: true, url });
        }

        const queuedAt = Date.now();
        await this.scheduler.acquire(priority, internalSignal);
        const attemptNumber = attempt + 1;
        const attemptStartedAt = Date.now();
        this.emitEvent({
          type: 'request_start',
          callId,
          attempt: attemptNumber,
          operationName,
          priority,
          waitedMs: attemptStartedAt - queuedAt,
          auth: token === null ? 'anonymous' : 'token',
        });
        state.phase = 'inflight';

        let outcome: Outcome;
        try {
          const result = await performAttempt({
            url,
            body,
            userAgent: this.userAgentValue,
            token,
            extraHeaders: requestOptions.headers,
            timeoutMs,
            signal: internalSignal,
            fetch: this.fetchOption ?? globalThis.fetch,
            timers: defaultTimers,
            attempts: attemptNumber,
          });
          outcome = classifyResponse({
            status: result.status,
            headers: result.headers,
            text: result.text,
            context: { url, attempts: attemptNumber, now: Date.now() },
          });
        } catch (error) {
          if (internalSignal.aborted) {
            // Прерывание пробрасывается как есть — значение может быть не Error
            this.emitRequestEnd({
              callId,
              attempt: attemptNumber,
              status: 0,
              durationMs: Date.now() - attemptStartedAt,
              outcome: 'fatal',
              code: error instanceof ShikimoriError ? error.code : undefined,
              backendHint: null,
            });
            throw internalSignal.reason;
          }
          outcome = classifyThrown(error, { url, attempts: attemptNumber });
        } finally {
          state.phase = 'waiting';
        }

        const durationMs = Date.now() - attemptStartedAt;
        // Ответ получен и не 429 — счётчик подряд идущих 429 сбрасывается
        if (outcome.status !== 0 && outcome.status !== 429) {
          this.scheduler.noteResponseOk();
        }

        switch (outcome.kind) {
          case 'ok': {
            this.emitRequestEnd({
              callId,
              attempt: attemptNumber,
              status: outcome.status,
              durationMs,
              outcome: 'ok',
              code: undefined,
              backendHint: outcome.backendHint,
            });
            if (raw) {
              return {
                data: outcome.data,
                errors: null,
                status: outcome.status,
                headers: outcome.headers,
                attempts: attemptNumber,
              };
            }
            return outcome.data;
          }
          case 'graphql_error': {
            this.emitRequestEnd({
              callId,
              attempt: attemptNumber,
              status: outcome.status,
              durationMs,
              outcome: 'graphql_error',
              code: 'graphql_error',
              backendHint: outcome.backendHint,
            });
            if (raw) {
              return {
                data: outcome.error.data,
                errors: outcome.error.errors,
                status: outcome.status,
                headers: outcome.headers,
                attempts: attemptNumber,
              };
            }
            // 'none' бросает всегда; 'all' — только при data === null
            if (requestOptions.errorPolicy === 'all' && outcome.error.data !== null) {
              return outcome.error.data;
            }
            throw outcome.error;
          }
          case 'unauthorized': {
            const auth = this.auth;
            if (
              auth === undefined ||
              token === null ||
              authRetries >= MAX_AUTH_RETRIES ||
              typeof auth.refresh !== 'function'
            ) {
              this.emitRequestEnd({
                callId,
                attempt: attemptNumber,
                status: outcome.status,
                durationMs,
                outcome: 'fatal',
                code: 'unauthorized',
                backendHint: outcome.backendHint,
              });
              throw ShikimoriClient.finalizeAuthError(outcome.error, auth);
            }
            this.emitRequestEnd({
              callId,
              attempt: attemptNumber,
              status: outcome.status,
              durationMs,
              outcome: 'retryable',
              code: 'unauthorized',
              backendHint: outcome.backendHint,
            });
            if (token !== auth.currentAccessToken) {
              // Токен ротирован параллельным запросом — повтор без refresh
              authRetries += 1;
              this.emitEvent({
                type: 'request_retry',
                callId,
                attempt: attemptNumber,
                delayMs: 0,
                code: 'unauthorized',
                strategy: 'auth_refresh',
              });
              continue;
            }
            // Ошибки refresh пробрасываются как есть, не ретраятся
            await auth.refresh();
            authRetries += 1;
            this.emitEvent({
              type: 'request_retry',
              callId,
              attempt: attemptNumber,
              delayMs: 0,
              code: 'unauthorized',
              strategy: 'auth_refresh',
            });
            continue;
          }
          case 'rate_limited': {
            // Сырое значение из Retry-After: запас добавляет планировщик
            const note = this.scheduler.noteRateLimited(outcome.retryAfterMs ?? undefined);
            this.emitEvent({
              type: 'rate_limited',
              pauseMs: note.pauseMs,
              requestedMs: note.requestedMs,
              source: note.source,
              consecutive: note.consecutive,
              retryAfterMs: outcome.retryAfterMs,
            });
            this.emitRequestEnd({
              callId,
              attempt: attemptNumber,
              status: outcome.status,
              durationMs,
              outcome: 'retryable',
              code: 'rate_limited',
              backendHint: outcome.backendHint,
            });
            // requestedMs > pauseMs ⟺ требуемая пауза обрезана потолком maxPauseMs
            if (
              note.requestedMs > note.pauseMs ||
              normalized.kind === 'mutation' ||
              attempt >= retries
            ) {
              throw new ShikimoriRateLimitError({
                url,
                attempts: attemptNumber,
                status: outcome.status,
                requestId: outcome.requestId,
                backendHint: outcome.backendHint,
                retryAfterMs: note.requestedMs,
              });
            }
            this.emitEvent({
              type: 'request_retry',
              callId,
              attempt: attemptNumber,
              delayMs: note.pauseMs,
              code: 'rate_limited',
              strategy: 'rate_limit_pause',
            });
            attempt += 1;
            continue;
          }
          case 'retryable': {
            let cappedRetryAfterMs: number | undefined;
            if (outcome.retryAfterMs !== undefined) {
              // 503 + Retry-After: глобальная пауза, затем обычная обработка 5xx
              const note = this.scheduler.noteRateLimited(outcome.retryAfterMs);
              this.emitEvent({
                type: 'rate_limited',
                pauseMs: note.pauseMs,
                requestedMs: note.requestedMs,
                source: note.source,
                consecutive: note.consecutive,
                retryAfterMs: outcome.retryAfterMs,
              });
              if (note.requestedMs > note.pauseMs) {
                cappedRetryAfterMs = note.requestedMs;
              }
            }
            this.emitRequestEnd({
              callId,
              attempt: attemptNumber,
              status: outcome.status,
              durationMs,
              outcome: 'retryable',
              code: outcome.error.code,
              backendHint: outcome.backendHint,
            });
            if (cappedRetryAfterMs !== undefined) {
              // Пауза больше потолка — без ретрая; retryAfterMs — запрошенная пауза
              throw new ShikimoriServerError({
                url,
                attempts: attemptNumber,
                status: outcome.status,
                requestId: outcome.requestId,
                backendHint: outcome.backendHint,
                retryAfterMs: cappedRetryAfterMs,
              });
            }
            if (normalized.kind === 'mutation' || attempt >= retries) {
              throw outcome.error;
            }
            const delayMs = computeBackoffDelay({
              attempt,
              backoff: this.backoffConfig,
              random: this.randomValue,
            });
            this.emitEvent({
              type: 'request_retry',
              callId,
              attempt: attemptNumber,
              delayMs,
              code: outcome.error.code,
              strategy: 'backoff',
            });
            await defaultTimers.sleep(delayMs, internalSignal, { unref: this.unrefTimersValue });
            attempt += 1;
            continue;
          }
          case 'fatal': {
            this.emitRequestEnd({
              callId,
              attempt: attemptNumber,
              status: outcome.status,
              durationMs,
              outcome: 'fatal',
              code: outcome.error.code,
              backendHint: outcome.backendHint,
            });
            throw outcome.error;
          }
        }
      }
    } finally {
      if (deadlineTimer !== undefined) {
        defaultTimers.clearTimeout(deadlineTimer);
      }
      this.calls.delete(state);
      settleDone();
    }
  }

  // reauthRequired ставится, когда у провайдера есть статус 'reauth_required'
  // (поле есть у ShikimoriAuth); у прочих провайдеров поле отсутствует.
  private static finalizeAuthError(
    error: ShikimoriAuthError,
    auth: AuthProvider | undefined,
  ): ShikimoriAuthError {
    if ((auth as { status?: unknown } | undefined)?.status === 'reauth_required') {
      return new ShikimoriAuthError({
        reauthRequired: true,
        url: error.url,
        attempts: error.attempts,
        status: error.status,
        requestId: error.requestId,
        backendHint: error.backendHint,
      });
    }
    return error;
  }
}
