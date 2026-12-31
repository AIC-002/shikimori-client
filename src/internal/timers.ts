// Глобальные функции таймеров берутся в момент вызова: mock.timers подменяет
// их уже после импорта модуля, ссылки нельзя захватывать при импорте.

export interface Timers {
  setTimeout(callback: () => void, ms: number): NodeJS.Timeout;
  clearTimeout(handle: NodeJS.Timeout): void;
  sleep(ms: number, signal?: AbortSignal, options?: { unref?: boolean }): Promise<void>;
  now(): number;
}

function sleepWithGlobalTimers(
  ms: number,
  signal?: AbortSignal,
  options?: { unref?: boolean },
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal !== undefined && signal.aborted) {
      // Прерывание пробрасывает signal.reason как есть — значение может быть
      // не Error, поэтому правило отключено адресно.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      reject(signal.reason);
      return;
    }
    let onAbort: (() => void) | undefined;
    const timer = globalThis.setTimeout(() => {
      if (onAbort !== undefined && signal !== undefined) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    // Сон backoff — таймер прогресса запроса: держит event loop (ref),
    // кроме режима unrefTimers: true.
    if (options?.unref === true) {
      timer.unref();
    } else {
      timer.ref();
    }
    if (signal !== undefined) {
      onAbort = (): void => {
        globalThis.clearTimeout(timer);
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- см. выше: signal.reason как есть
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export const defaultTimers: Timers = {
  setTimeout(callback, ms) {
    return globalThis.setTimeout(callback, ms);
  },
  clearTimeout(handle) {
    globalThis.clearTimeout(handle);
  },
  sleep(ms, signal, options) {
    return sleepWithGlobalTimers(ms, signal, options);
  },
  now() {
    return Date.now();
  },
};
