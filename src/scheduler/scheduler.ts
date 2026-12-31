// Расписание строится только на таймерах, часы не читаются вовсе — шаг
// системных часов назад не замораживает запросы.

import { ShikimoriArgumentError, ShikimoriClientClosedError } from '../errors.ts';
import { defaultTimers, type Timers } from '../internal/timers.ts';
import { fallbackPause, RATE_LIMIT_DEFAULTS, RETRY_AFTER_GRACE_MS } from '../transport/retry.ts';
import type { Priority, RateLimitOptions } from '../types.ts';

const PRIORITY_LEVELS: readonly Priority[] = ['user', 'interactive', 'background'];
const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;

/** Опции конструктора планировщика: RateLimitOptions + unrefTimers. */
export type SchedulerOptions = RateLimitOptions & { unrefTimers?: boolean };

/** Ждущий в очереди уровня; снимается стартом, close() или прерыванием сигнала. */
interface Waiter {
  readonly signal: AbortSignal | undefined;
  readonly onAbort: () => void;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
}

function setTimerRef(handle: NodeJS.Timeout, keep: boolean): void {
  if (keep) {
    handle.ref();
  } else {
    handle.unref();
  }
}

/**
 * Планировщик: бюджет лимитов общий на IP — один планировщик на все запросы
 * всех клиентов, которые ему переданы. Каждый старт HTTP-запроса
 * проходит через `acquire()`; 429 останавливает все старты.
 */
export class ShikimoriScheduler {
  private readonly timers: Timers;
  private readonly unrefTimers: boolean;
  private readonly budgetSecond: number;
  private readonly budgetMinute: number;
  private readonly minIntervalMs: number;
  private readonly pauseMs: number;
  private readonly pauseEscalation: number;
  private readonly maxPauseMs: number;

  private readonly queues: Record<Priority, Waiter[]> = {
    user: [],
    interactive: [],
    background: [],
  };
  private readonly expiryTimers = new Set<NodeJS.Timeout>();
  private readonly pauseTimers = new Set<NodeJS.Timeout>();
  private spacingTimer: NodeJS.Timeout | undefined;
  private inSecond = 0;
  private inMinute = 0;
  private consecutive = 0;
  private closed = false;
  private pumping = false;

  /**
   * @param timers внутренний шов для тестов (подмена таймеров), не часть публичного
   *   контракта; @internal
   */
  constructor(options: SchedulerOptions | undefined = {}, timers?: Timers) {
    const {
      requestsPerSecond = RATE_LIMIT_DEFAULTS.requestsPerSecond,
      requestsPerMinute = RATE_LIMIT_DEFAULTS.requestsPerMinute,
      headroom = RATE_LIMIT_DEFAULTS.headroom,
      minIntervalMs = RATE_LIMIT_DEFAULTS.minIntervalMs,
      pauseMs = RATE_LIMIT_DEFAULTS.pauseMs,
      pauseEscalation = RATE_LIMIT_DEFAULTS.pauseEscalation,
      maxPauseMs = RATE_LIMIT_DEFAULTS.maxPauseMs,
    } = options;
    const numbers = [
      requestsPerSecond,
      requestsPerMinute,
      headroom,
      minIntervalMs,
      pauseMs,
      pauseEscalation,
      maxPauseMs,
    ];
    if (
      numbers.some((value) => !Number.isFinite(value)) ||
      requestsPerSecond < 1 ||
      requestsPerMinute < 1 ||
      headroom < 0 ||
      headroom >= 1 ||
      minIntervalMs < 0 ||
      pauseMs <= 0 ||
      pauseEscalation < 1 ||
      maxPauseMs <= 0
    ) {
      // Единственный синхронный выброс в планировщике.
      throw new ShikimoriArgumentError();
    }
    this.timers = timers ?? defaultTimers;
    this.unrefTimers = options.unrefTimers === true;
    // Бюджет не меньше единицы: иначе floor(limit × (1 − headroom)) обнулил бы окно.
    this.budgetSecond = Math.max(1, Math.floor(requestsPerSecond * (1 - headroom)));
    this.budgetMinute = Math.max(1, Math.floor(requestsPerMinute * (1 - headroom)));
    this.minIntervalMs = minIntervalMs;
    this.pauseMs = pauseMs;
    this.pauseEscalation = pauseEscalation;
    this.maxPauseMs = maxPauseMs;
  }

  /** Слот старта; резолв — разрешение начать HTTP-запрос. */
  acquire(priority: Priority = 'interactive', signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) {
      // Прерывание пробрасывается как есть — значение может быть не Error,
      // поэтому правило отключено адресно. Проверка раньше closed:
      // reason вызывающего не должен затеняться client_closed.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject(signal.reason);
    }
    if (this.closed) {
      return Promise.reject(new ShikimoriClientClosedError());
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        signal,
        resolve,
        reject,
        onAbort: () => {
          this.removeWaiter(waiter);
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- см. выше: signal.reason как есть
          reject(signal?.reason);
          this.refreshWakeRefs();
        },
      };
      if (signal !== undefined) {
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queues[priority].push(waiter);
      this.pump();
    });
  }

  /** Глобальная пауза; не укорачивает активную паузу. */
  noteRateLimited(retryAfterMs?: number): {
    pauseMs: number;
    requestedMs: number;
    source: 'retry_after' | 'fallback';
    consecutive: number;
  } {
    this.consecutive += 1;
    let requestedMs: number;
    let source: 'retry_after' | 'fallback';
    if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      requestedMs = retryAfterMs + RETRY_AFTER_GRACE_MS;
      source = 'retry_after';
    } else {
      ({ requestedMs } = fallbackPause({
        consecutive: this.consecutive,
        pauseMs: this.pauseMs,
        pauseEscalation: this.pauseEscalation,
        maxPauseMs: this.maxPauseMs,
      }));
      source = 'fallback';
    }
    const pauseMs = Math.min(requestedMs, this.maxPauseMs);
    // Пауза — набор таймеров, а не один дедлайн: новый 429 добавляет
    // таймер и не сдвигает существующий, так что ответ на уже летящий запрос
    // не может укоротить предписанную сервером паузу.
    const handle = this.timers.setTimeout(() => {
      this.pauseTimers.delete(handle);
      this.pump();
    }, pauseMs);
    this.pauseTimers.add(handle);
    this.refreshWakeRefs();
    return { pauseMs, requestedMs, source, consecutive: this.consecutive };
  }

  /** Любой исход, кроме 429: сбрасывает счётчик подряд идущих 429. */
  noteResponseOk(): void {
    this.consecutive = 0;
  }

  get size(): number {
    return this.queues.user.length + this.queues.interactive.length + this.queues.background.length;
  }

  /** Отклоняет ждущих, очищает таймеры; действует на все клиенты планировщика. */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const level of PRIORITY_LEVELS) {
      for (const waiter of this.queues[level]) {
        if (waiter.signal !== undefined) {
          waiter.signal.removeEventListener('abort', waiter.onAbort);
        }
        waiter.reject(new ShikimoriClientClosedError());
      }
      this.queues[level].length = 0;
    }
    if (this.spacingTimer !== undefined) {
      this.timers.clearTimeout(this.spacingTimer);
      this.spacingTimer = undefined;
    }
    for (const handle of this.pauseTimers) {
      this.timers.clearTimeout(handle);
    }
    this.pauseTimers.clear();
    for (const handle of this.expiryTimers) {
      this.timers.clearTimeout(handle);
    }
    this.expiryTimers.clear();
    this.inSecond = 0;
    this.inMinute = 0;
    this.consecutive = 0;
  }

  /** Единственная точка решения; защита от повторного входа — pumping. */
  private pump(): void {
    if (this.pumping) {
      return;
    }
    this.pumping = true;
    try {
      while (
        this.pauseTimers.size === 0 &&
        this.spacingTimer === undefined &&
        this.inSecond < this.budgetSecond &&
        this.inMinute < this.budgetMinute
      ) {
        const waiter = this.dequeue();
        if (waiter === undefined) {
          break;
        }
        this.startWaiter(waiter);
      }
    } finally {
      this.pumping = false;
      this.refreshWakeRefs();
    }
  }

  private dequeue(): Waiter | undefined {
    for (const level of PRIORITY_LEVELS) {
      const waiter = this.queues[level].shift();
      if (waiter !== undefined) {
        return waiter;
      }
    }
    return undefined;
  }

  private removeWaiter(waiter: Waiter): void {
    for (const level of PRIORITY_LEVELS) {
      const queue = this.queues[level];
      const index = queue.indexOf(waiter);
      if (index !== -1) {
        queue.splice(index, 1);
        return;
      }
    }
  }

  private startWaiter(waiter: Waiter): void {
    this.inSecond += 1;
    this.inMinute += 1;
    this.armWindowExpiry(SECOND_MS, () => {
      this.inSecond -= 1;
    });
    this.armWindowExpiry(MINUTE_MS, () => {
      this.inMinute -= 1;
    });
    if (this.minIntervalMs > 0) {
      this.spacingTimer = this.timers.setTimeout(() => {
        this.spacingTimer = undefined;
        this.pump();
      }, this.minIntervalMs);
    }
    if (waiter.signal !== undefined) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
    }
    waiter.resolve();
  }

  private armWindowExpiry(ms: number, onExpire: () => void): void {
    const handle = this.timers.setTimeout(() => {
      this.expiryTimers.delete(handle);
      onExpire();
      this.pump();
    }, ms);
    // Окна — только учёт: их срабатывание не должно держать event loop.
    handle.unref();
    this.expiryTimers.add(handle);
  }

  // Таймеры пробуждения (spacing, паузы) держат ref, пока есть хоть один
  // ждущий и не задан unrefTimers; при опустевшей очереди переводятся в unref.
  private refreshWakeRefs(): void {
    const keep = this.size > 0 && !this.unrefTimers;
    if (this.spacingTimer !== undefined) {
      setTimerRef(this.spacingTimer, keep);
    }
    for (const handle of this.pauseTimers) {
      setTimerRef(handle, keep);
    }
  }
}
