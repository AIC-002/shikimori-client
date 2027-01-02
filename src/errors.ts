import type { GraphQLErrorItem } from './types.ts';

/** Стабильный код ошибки библиотеки. */
export type ShikimoriErrorCode =
  | 'invalid_argument'
  | 'dependency_missing'
  | 'client_closed'
  | 'network_error'
  | 'timeout'
  | 'rate_limited'
  | 'server_error'
  | 'http_error'
  | 'forbidden'
  | 'unexpected_redirect'
  | 'invalid_response'
  | 'unauthorized'
  | 'graphql_error'
  | 'oauth_error'
  | 'snapshot_error';

/** Класс ошибки OAuth-вызова. */
export type OAuthErrorKind =
  | 'reauth_required'
  | 'invalid_grant'
  | 'invalid_client'
  | 'rejected'
  | 'access_denied'
  | 'state_mismatch'
  | 'rate_limited'
  | 'server_error'
  | 'network_error'
  | 'timeout'
  | 'invalid_response'
  | 'unexpected_status';

/**
 * Контекст ошибки — только фактология запроса. Тексты `message` статичны, тело
 * ответа, токены и query string сюда не попадают; `url` — origin + path.
 */
interface ShikimoriErrorContext {
  url?: string | undefined;
  attempts?: number | undefined;
  status?: number | undefined;
  requestId?: string | undefined;
  backendHint?: 'django' | 'native' | null | undefined;
  retryAfterMs?: number | undefined;
  cause?: unknown;
}

interface ShikimoriErrorInfo extends ShikimoriErrorContext {
  code: ShikimoriErrorCode;
  retryable: boolean;
}

/** Контекст транспортных ошибок: `cause` — ошибка, отвергнувшая запрос. */
interface ShikimoriTransportContext extends ShikimoriErrorContext {
  cause: unknown;
}

/** Базовый класс всех ошибок библиотеки; код и ретраебельность фиксированы классом. */
export abstract class ShikimoriError extends Error {
  readonly code: ShikimoriErrorCode;
  readonly retryable: boolean;
  readonly url: string | undefined;
  readonly attempts: number | undefined;
  readonly status: number | undefined;
  readonly requestId: string | undefined;
  readonly backendHint: 'django' | 'native' | null | undefined;
  readonly retryAfterMs: number | undefined;

  protected constructor(message: string, info: ShikimoriErrorInfo) {
    super(message, { cause: info.cause });
    this.name = new.target.name;
    this.code = info.code;
    this.retryable = info.retryable;
    this.url = info.url;
    this.attempts = info.attempts;
    this.status = info.status;
    this.requestId = info.requestId;
    this.backendHint = info.backendHint;
    this.retryAfterMs = info.retryAfterMs;
  }
}

/** Нарушение контракта аргументов вызова (invalid_argument). */
export class ShikimoriArgumentError extends ShikimoriError {
  // message — только статический текст-подсказка, без значений аргументов
  constructor(context: ShikimoriErrorContext = {}, message = 'Invalid argument') {
    super(message, { ...context, code: 'invalid_argument', retryable: false });
  }
}

/** Опциональная зависимость `graphql` отсутствует (dependency_missing). */
export class ShikimoriDependencyError extends ShikimoriError {
  constructor(context: ShikimoriErrorContext = {}) {
    super('Required dependency is missing', {
      ...context,
      code: 'dependency_missing',
      retryable: false,
    });
  }
}

/** Операция после close() клиента или планировщика (client_closed). */
export class ShikimoriClientClosedError extends ShikimoriError {
  constructor(context: ShikimoriErrorContext = {}) {
    super('Client is closed', { ...context, code: 'client_closed', retryable: false });
  }
}

/** Общий предок ошибок транспорта; `cause` — отвергнувший fetch. */
export abstract class ShikimoriTransportError extends ShikimoriError {}

/** Сетевой сбой: соединение, DNS, TLS, обрыв тела (network_error). */
export class ShikimoriNetworkError extends ShikimoriTransportError {
  constructor(context: ShikimoriTransportContext) {
    super('Network request failed', { ...context, code: 'network_error', retryable: true });
  }
}

/** Таймаут попытки — заголовков или тела (timeout). */
export class ShikimoriTimeoutError extends ShikimoriTransportError {
  constructor(context: ShikimoriTransportContext) {
    super('Request timed out', { ...context, code: 'timeout', retryable: true });
  }
}

/** HTTP 429 (rate_limited); пауза/потолок — в `retryAfterMs` и контексте. */
export class ShikimoriRateLimitError extends ShikimoriError {
  constructor(context: ShikimoriErrorContext = {}) {
    super('Rate limit exceeded', { ...context, code: 'rate_limited', retryable: true });
  }
}

/** HTTP 5xx, включая HTML-заглушки Cloudflare (server_error). */
export class ShikimoriServerError extends ShikimoriError {
  constructor(context: ShikimoriErrorContext = {}) {
    super('Server error', { ...context, code: 'server_error', retryable: true });
  }
}

const HTTP_ERROR_MESSAGES: Readonly<
  Record<'http_error' | 'forbidden' | 'unexpected_redirect', string>
> = {
  http_error: 'Unexpected HTTP response status',
  forbidden: 'Request forbidden',
  unexpected_redirect: 'Unexpected redirect',
};

/** HTTP 4xx и непроследованные 3xx; один класс на три кода. */
export class ShikimoriHttpError extends ShikimoriError {
  constructor({
    code,
    message,
    ...context
  }: {
    code: 'http_error' | 'forbidden' | 'unexpected_redirect';
    message?: string | undefined;
  } & ShikimoriErrorContext) {
    // message — только статический текст-подсказка (403/404/405), без тела ответа
    super(message ?? HTTP_ERROR_MESSAGES[code], { ...context, code, retryable: false });
  }
}

/** Ответ не является валидным GraphQL JSON (invalid_response). */
export class ShikimoriInvalidResponseError extends ShikimoriError {
  constructor(context: ShikimoriErrorContext = {}) {
    super('Invalid response body', { ...context, code: 'invalid_response', retryable: false });
  }
}

/** Нет токена, 401 после refresh или до I/O (unauthorized). */
export class ShikimoriAuthError extends ShikimoriError {
  readonly reauthRequired: boolean;

  constructor({ reauthRequired, ...context }: { reauthRequired: boolean } & ShikimoriErrorContext) {
    super('Authorization required', { ...context, code: 'unauthorized', retryable: false });
    this.reauthRequired = reauthRequired;
  }
}

/** Ошибки самого GraphQL-ответа (graphql_error); фаза — по наличию ключа data. */
export class ShikimoriGraphQLError extends ShikimoriError {
  readonly phase: 'request' | 'execution';
  readonly errors: readonly GraphQLErrorItem[];
  readonly data: unknown;
  readonly hint: 'depth_exceeded' | 'result_budget_exceeded' | null;

  constructor({
    phase,
    errors,
    data,
    hint,
    ...context
  }: {
    phase: 'request' | 'execution';
    errors: readonly GraphQLErrorItem[];
    data: unknown;
    hint: 'depth_exceeded' | 'result_budget_exceeded' | null;
  } & ShikimoriErrorContext) {
    super('GraphQL operation failed', { ...context, code: 'graphql_error', retryable: false });
    this.phase = phase;
    this.errors = errors;
    this.data = data;
    this.hint = hint;
  }
}

/** Ошибка вызова OAuth; временность — в `temporary`, без ретраев. */
export class ShikimoriOAuthError extends ShikimoriError {
  readonly kind: OAuthErrorKind;
  readonly temporary: boolean;
  readonly oauthError: string | undefined;
  readonly errorDescription: string | undefined;

  constructor({
    kind,
    temporary,
    oauthError,
    errorDescription,
    ...context
  }: {
    kind: OAuthErrorKind;
    temporary: boolean;
    oauthError?: string | undefined;
    errorDescription?: string | undefined;
  } & ShikimoriErrorContext) {
    super('OAuth request failed', { ...context, code: 'oauth_error', retryable: false });
    this.kind = kind;
    this.temporary = temporary;
    this.oauthError = oauthError;
    this.errorDescription = errorDescription;
  }
}

/**
 * Род сбоя операций снапшотов; ретраебельность есть только у `io`.
 * `format_limit` — превышены ограничения формата файла: глубина вложенности
 * или размер. `manifest_corrupt` и `manifest_unsupported` относятся к любому
 * файлу форматов снапшотов — манифесту, файлу тайтла и файлу франшизы.
 */
export type SnapshotErrorKind =
  | 'io'
  | 'manifest_unsupported'
  | 'manifest_corrupt'
  | 'projection_mismatch'
  | 'archive_limit'
  | 'format_limit';

/** Файловая операция, на которой сорвался прогон снапшотов. */
export type SnapshotOperation = 'mkdir' | 'readdir' | 'read' | 'write' | 'rename' | 'archive';

/**
 * Ошибка операций снапшотов (snapshot_error): `kind` — род сбоя, `path` —
 * абсолютный путь без секретов, `operation` — файловая операция.
 */
export class ShikimoriSnapshotError extends ShikimoriError {
  readonly kind: SnapshotErrorKind;
  readonly path: string | undefined;
  readonly operation: SnapshotOperation | undefined;

  constructor({
    kind,
    path,
    operation,
    ...context
  }: {
    kind: SnapshotErrorKind;
    path?: string | undefined;
    operation?: SnapshotOperation | undefined;
  } & ShikimoriErrorContext) {
    super('Snapshot operation failed', {
      ...context,
      code: 'snapshot_error',
      retryable: kind === 'io',
    });
    this.kind = kind;
    this.path = path;
    this.operation = operation;
  }
}

/**
 * Первый строковой `code` по цепочке `cause`: узлы ShikimoriError пропускаются
 * (их `code` — код библиотеки), учитываются системные коды первопричины
 * (ECONNRESET, UND_ERR_* и т.п.); сама ошибка без системного кода → undefined.
 */
export function systemErrorCode(error: unknown): string | undefined {
  const seen = new WeakSet<object>();
  let current: unknown = error;
  while (typeof current === 'object' && current !== null) {
    if (seen.has(current)) {
      return undefined;
    }
    seen.add(current);
    if (!(current instanceof ShikimoriError)) {
      const code: unknown = (current as { readonly code?: unknown }).code;
      if (typeof code === 'string') {
        return code;
      }
    }
    current = (current as { readonly cause?: unknown }).cause;
  }
  return undefined;
}
