import type { OAuthErrorKind, ShikimoriErrorCode } from './errors.ts';

/** Поля лог-записи; значения проходят шлюз редактирования (redactFields). */
export type ShikimoriLogFields = Readonly<Record<string, unknown>>;

/** Диагностика для человека; отсутствующие методы — no-op. */
export interface ShikimoriLogger {
  debug?(message: string, fields?: ShikimoriLogFields): void;
  info?(message: string, fields?: ShikimoriLogFields): void;
  warn?(message: string, fields?: ShikimoriLogFields): void;
  error?(message: string, fields?: ShikimoriLogFields): void;
}

/** Логгер по умолчанию: все уровни молчат. */
export const noopLogger: ShikimoriLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

// Секреты в события не попадают вовсе: полей для токенов, кодов
// авторизации и query string в объединении нет; `code` — код ошибки библиотеки.
export type ShikimoriEvent =
  | {
      readonly type: 'request_queued';
      readonly callId: string;
      readonly operationName?: string | undefined;
      readonly priority: 'user' | 'interactive' | 'background';
    }
  | {
      readonly type: 'request_start';
      readonly callId: string;
      readonly attempt: number;
      readonly operationName?: string | undefined;
      readonly priority: 'user' | 'interactive' | 'background';
      readonly waitedMs: number;
      readonly auth: 'anonymous' | 'token';
    }
  | {
      readonly type: 'request_end';
      readonly callId: string;
      readonly attempt: number;
      readonly status: number;
      readonly durationMs: number;
      readonly outcome: 'ok' | 'graphql_error' | 'retryable' | 'fatal';
      readonly code?: ShikimoriErrorCode | undefined;
      readonly backendHint?: 'django' | 'native' | null | undefined;
    }
  | {
      readonly type: 'request_retry';
      readonly callId: string;
      readonly attempt: number;
      readonly delayMs: number;
      readonly code: ShikimoriErrorCode;
      readonly strategy: 'backoff' | 'rate_limit_pause' | 'auth_refresh';
    }
  | {
      readonly type: 'rate_limited';
      readonly pauseMs: number;
      readonly requestedMs: number;
      readonly source: 'retry_after' | 'fallback';
      readonly consecutive: number;
      readonly retryAfterMs?: number | undefined;
    }
  | { readonly type: 'auth_refresh_start' }
  | {
      readonly type: 'auth_refresh_end';
      readonly ok: boolean;
      readonly kind?: OAuthErrorKind | undefined;
    }
  | { readonly type: 'reauth_required' }
  | {
      readonly type: 'oauth_call';
      readonly grant: 'authorization_code' | 'refresh_token' | 'revoke';
      readonly status?: number | undefined;
      readonly ok: boolean;
      readonly durationMs: number;
      readonly kind?: OAuthErrorKind | undefined;
    };
