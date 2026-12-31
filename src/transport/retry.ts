// Чистые функции ретраев: часы не читаются — HTTP-date разбирается только
// через Date.parse(строка), текущее время приходит параметром now.

export type JitterMode = 'additive' | 'full' | 'none';

/** Конфигурация backoff после подстановки дефолтов и валидации. */
export interface BackoffConfig {
  initialMs: number;
  multiplier: number;
  maxDelayMs: number;
  jitter: JitterMode;
}

export const BACKOFF_DEFAULTS: BackoffConfig = {
  initialMs: 500,
  multiplier: 2,
  maxDelayMs: 8_000,
  jitter: 'additive',
};

/** Конфигурация лимитов планировщика после подстановки дефолтов и валидации. */
export interface RateLimitConfig {
  requestsPerSecond: number;
  requestsPerMinute: number;
  headroom: number;
  minIntervalMs: number;
  pauseMs: number;
  pauseEscalation: number;
  maxPauseMs: number;
}

export const RATE_LIMIT_DEFAULTS: RateLimitConfig = {
  requestsPerSecond: 5,
  requestsPerMinute: 90,
  headroom: 0.2,
  minIntervalMs: 1_000,
  pauseMs: 10_000,
  pauseEscalation: 2,
  maxPauseMs: 60_000,
};

/** Запас к Retry-After, чтобы старт после паузы не попал в то же окно. */
export const RETRY_AFTER_GRACE_MS = 500;

/**
 * Задержка перед повторной попыткой: min(base + jitter, maxDelayMs), где
 * base = initialMs × multiplier^attempt. Jitter: `additive` — U[0, base)
 * прибавляется к base; `full` — вся задержка равномерна на
 * U[0, base); `none` — без случайности.
 */
export function computeBackoffDelay(params: {
  attempt: number;
  backoff?: BackoffConfig | undefined;
  random?: (() => number) | undefined;
}): number {
  const { attempt } = params;
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new RangeError('attempt must be a non-negative integer');
  }
  const config = params.backoff ?? BACKOFF_DEFAULTS;
  const random = params.random ?? Math.random;
  const base = config.initialMs * config.multiplier ** attempt;
  switch (config.jitter) {
    case 'none':
      return Math.min(base, config.maxDelayMs);
    case 'full':
      return Math.min(random() * base, config.maxDelayMs);
    case 'additive':
      return Math.min(base + random() * base, config.maxDelayMs);
  }
}

/**
 * Разбор `Retry-After` в «сырую» задержку: целые неотрицательные секунды →
 * value×1000; HTTP-date позже now → date − now. Прошедшая дата, невалидное
 * значение и не-конечный результат → null. Запас `RETRY_AFTER_GRACE_MS` и потолок
 * применяет планировщик — ровно один раз, поэтому здесь запас не добавляется.
 */
export function parseRetryAfter(value: string | null | undefined, now: number): number | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const delayMs = Number(trimmed) * 1000;
    return Number.isFinite(delayMs) ? delayMs : null;
  }
  const retryAt = Date.parse(trimmed);
  if (Number.isNaN(retryAt) || retryAt <= now) {
    return null;
  }
  return retryAt - now;
}

/** Пауза планировщика при 429 без Retry-After: эскалация и потолок. */
export interface FallbackPause {
  requestedMs: number;
  pauseMs: number;
}

export function fallbackPause(params: {
  consecutive: number;
  pauseMs: number;
  pauseEscalation: number;
  maxPauseMs: number;
}): FallbackPause {
  const { consecutive, pauseMs, pauseEscalation, maxPauseMs } = params;
  if (!Number.isInteger(consecutive) || consecutive < 1) {
    throw new RangeError('consecutive must be an integer >= 1');
  }
  const requestedMs = pauseMs * pauseEscalation ** (consecutive - 1);
  return { requestedMs, pauseMs: Math.min(requestedMs, maxPauseMs) };
}
