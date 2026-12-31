import type { AuthProvider } from './auth/provider.ts';
import type { ShikimoriEvent, ShikimoriLogger } from './observability.ts';
import type { ShikimoriScheduler } from './scheduler/scheduler.ts';

/**
 * Элемент массива `errors` GraphQL-ответа; неизвестные ключи игнорируются.
 */
export interface GraphQLErrorItem {
  message: string;
  readonly path?: readonly (string | number)[] | undefined;
  readonly locations?: readonly { line: number; column: number }[] | undefined;
  readonly extensions?: Readonly<Record<string, unknown>> | undefined;
}

/** Приоритет запроса: строгий порядок `user` > `interactive` > `background`. */
export type Priority = 'user' | 'interactive' | 'background';

/** Конфигурация лимитов планировщика; по умолчанию — RATE_LIMIT_DEFAULTS. */
export interface RateLimitOptions {
  requestsPerSecond?: number | undefined; // 5
  requestsPerMinute?: number | undefined; // 90
  headroom?: number | undefined; // 0.2 → бюджеты floor(limit × (1 − headroom)) = 4 и 72
  minIntervalMs?: number | undefined; // 1_000 — минимальный интервал между стартами
  pauseMs?: number | undefined; // 10_000 — пауза при 429 без Retry-After
  pauseEscalation?: number | undefined; // 2 — множитель за каждый подряд идущий 429
  maxPauseMs?: number | undefined; // 60_000
}

/** Backoff ретраев; по умолчанию — BACKOFF_DEFAULTS из transport/retry. */
export interface BackoffOptions {
  initialMs?: number | undefined; // 500
  multiplier?: number | undefined; // 2
  maxDelayMs?: number | undefined; // 8_000
  jitter?: 'additive' | 'full' | 'none' | undefined; // 'additive'
}

/** Политика GraphQL-ошибок: 'none' — бросает при любой GraphQL-ошибке. */
export type ErrorPolicy = 'none' | 'all';

/** Требование токена: 'required' — ошибка до I/O без токена. */
export type AuthRequirement = 'auto' | 'required';

/** Опции конструктора клиента; валидируются и замораживаются. */
export interface ShikimoriClientOptions {
  readonly userAgent: string; // обязателен, непустой
  readonly baseUrl?: string | undefined; // 'https://shikimori.io'; http(s); префикс пути разрешён
  readonly graphqlEndpoint?: string | undefined; // '/api/v3/titles/graphql'; допустим '/api/graphql'
  readonly auth?: AuthProvider | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined; // инъекция (тесты, прокси, обёртки)
  readonly scheduler?: ShikimoriScheduler | undefined; // общий на несколько клиентов; rateLimit игнорируется
  readonly rateLimit?: RateLimitOptions | undefined; // для собственного планировщика клиента
  readonly allowInsecureHttp?: boolean | undefined; // false: http:-baseUrl вне loopback отклоняется
  readonly timeoutMs?: number | undefined; // 30_000, на попытку
  readonly retries?: number | undefined; // 3, после первой попытки
  readonly backoff?: BackoffOptions | undefined;
  readonly logger?: ShikimoriLogger | undefined; // по умолчанию — молчаливый
  readonly onEvent?: ((event: ShikimoriEvent) => void) | undefined;
  readonly unrefTimers?: boolean | undefined; // false; true — для долгоживущих процессов
  readonly random?: (() => number) | undefined; // источник jitter, по умолчанию Math.random
}

/** Опции одного вызова. */
export interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly priority?: Priority | undefined; // 'interactive'
  readonly baseUrl?: string | undefined; // переопределение на один запрос
  readonly timeoutMs?: number | undefined;
  readonly retries?: number | undefined;
  readonly deadlineMs?: number | undefined; // весь вызов; по истечении — ShikimoriTimeoutError
  readonly errorPolicy?: ErrorPolicy | undefined; // 'none'
  readonly auth?: AuthRequirement | undefined; // 'auto'
  readonly headers?: Readonly<Record<string, string>> | undefined; // без user-agent/authorization
  readonly operationName?: string | undefined;
}

/**
 * Переменные документа пагинации: helper подставляет `page` и `limit` сам,
 * документ обязан объявлять обе — с необязательными значениями.
 */
export interface PageVariables {
  page?: number | null | undefined;
  limit?: number | null | undefined;
}

/** Переменные документа батча: helper подставляет `ids` для каждого чанка. */
export interface IdsVariables {
  ids: unknown;
}

/** Настройки paginate: от типа переменных документа не зависят. */
export interface PaginateSettings<TResult, TItem> {
  /** Страница из результата; null/undefined — пустая страница. */
  readonly extract: (result: TResult) => readonly TItem[] | null | undefined;
  /** Целое > 0 и ≤ 50; подставляется в переменную limit. */
  readonly limit: number;
  readonly startPage?: number | undefined; // 1; целое ≥ 1
  readonly maxPages?: number | undefined; // целое ≥ 1; без ограничения
  readonly priority?: Priority | undefined; // 'background'
  readonly signal?: AbortSignal | undefined;
}

/** Настройки byIds. */
export interface ByIdsSettings<TResult, TVariables extends object, TItem> {
  readonly extract: (result: TResult) => readonly TItem[] | null | undefined;
  readonly getId: (item: TItem) => string;
  readonly format?: 'comma' | 'list' | undefined; // 'comma': $ids: String!; 'list': $ids: [ID!]!
  /** Прочие переменные документа; `ids` дополняется helper'ом на каждый чанк. */
  readonly variables: Omit<TVariables, 'ids'>;
  readonly chunkSize?: number | undefined; // 50; целое > 0
  readonly priority?: Priority | undefined; // 'background'
  readonly signal?: AbortSignal | undefined;
  readonly adaptive?: boolean | undefined; // true — делить чанк при бюджетной ошибке
}

/** Ответ «как есть»: не зависит от errorPolicy, не бросает на GraphQL-ошибках. */
export interface RawResponse<TResult> {
  readonly data: TResult | null;
  readonly errors: readonly GraphQLErrorItem[] | null;
  readonly status: number;
  readonly headers: Headers;
  readonly attempts: number;
}

/** Результат byIds. */
export interface ByIdsResult<TItem> {
  readonly items: TItem[]; // в порядке запрошенных id
  readonly missing: string[]; // запрошено, но не получено
  readonly invalid: string[]; // нецифровые id — не отправлялись
}
