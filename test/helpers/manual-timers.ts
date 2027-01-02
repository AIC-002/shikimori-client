// Ручные часы для шва Timers: tick() детерминированно двигает интервалы
// планировщика, паузы ретраев rename и значение now() (время fetchedAt).

import assert from 'node:assert/strict';

import type { Timers } from '../../src/internal/timers.ts';

interface ManualHandle {
  callback: () => void;
  fireAt: number;
  ref(): void;
  unref(): void;
}

/** Ручные часы: ни одного реального таймера, всё — по tick(). */
export class ManualTimers implements Timers {
  private handles: ManualHandle[] = [];
  private nowMs: number;

  constructor(options: { now?: number } = {}) {
    this.nowMs = options.now ?? 0;
  }

  setTimeout(callback: () => void, ms: number): NodeJS.Timeout {
    const handle: ManualHandle = {
      callback,
      fireAt: this.nowMs + ms,
      ref() {},
      unref() {},
    };
    this.handles.push(handle);
    return handle as unknown as NodeJS.Timeout;
  }

  clearTimeout(handle: NodeJS.Timeout): void {
    const index = this.handles.indexOf(handle as unknown as ManualHandle);
    if (index !== -1) {
      this.handles.splice(index, 1);
    }
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) {
        // Прерывание пробрасывает signal.reason как есть — значение может быть не Error
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        reject(signal.reason);
        return;
      }
      const handle: ManualHandle = {
        callback: () => {
          if (signal !== undefined) {
            signal.removeEventListener('abort', onAbort);
          }
          resolve();
        },
        fireAt: this.nowMs + ms,
        ref() {},
        unref() {},
      };
      const onAbort = (): void => {
        this.clearTimeout(handle as unknown as NodeJS.Timeout);
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- signal.reason как есть
        reject(signal?.reason);
      };
      this.handles.push(handle);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  now(): number {
    return this.nowMs;
  }

  /** Число незакрытых таймеров и пауз — факт для ожидания без чтения часов. */
  get pending(): number {
    return this.handles.length;
  }

  tick(ms: number): void {
    this.nowMs += ms;
    for (const handle of [...this.handles]) {
      if (this.handles.includes(handle) && handle.fireAt <= this.nowMs) {
        this.clearTimeout(handle as unknown as NodeJS.Timeout);
        handle.callback();
      }
    }
  }
}

// Прогон клиентских таймеров ручными часами: обмены по loopback и запись файлов
// идут в реальном времени между тиками, ожидания — только по tick(). Потолок
// итераций велик: на зелёном пути цикл выходит по факту settle, а медленный
// диск CI (антивирус, индексатор) может растянуть I/O на сотни тысяч тиков.
export async function settleByManualTicks<T>(
  timers: ManualTimers,
  pending: Promise<T>,
): Promise<T> {
  let settled = false;
  pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let attempt = 0; attempt < 1_000_000 && !settled; attempt += 1) {
    timers.tick(1);
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  assert.ok(settled, 'operation did not settle under manual ticks');
  return pending;
}
