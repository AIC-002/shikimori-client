// Ожидание по факту (событие, запись дубля, очередь планировщика), а не по
// времени: поллинг на setImmediate ограничен числом попыток, без чтения часов.

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

// Потолок вращений общий для всех ожиданий: на зелёном пути цикл выходит по
// факту, а медленный I/O раннера (антивирус, индексатор, нагрузка соседних
// тест-файлов) между вращениями тянется на сотни тысяч из них.
export const SPIN_LIMIT = 1_000_000;

export async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < SPIN_LIMIT; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  assert.fail(message);
}

export async function waitForEvent<E extends { type: string }>(
  events: E[],
  type: E['type'],
): Promise<void> {
  await waitFor(() => events.some((event) => event.type === type), `event ${type} did not arrive`);
}

// Прогон клиентских таймеров мок-часами, пока запрос не завершится: сеть между
// тиками идёт в реальном времени, ожидания — только по мок-часам.
export async function settleByTicks(t: TestContext, pending: Promise<unknown>): Promise<unknown> {
  let settled = false;
  pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let attempt = 0; attempt < SPIN_LIMIT && !settled; attempt += 1) {
    t.mock.timers.tick(1);
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  assert.ok(settled, 'request did not settle under mock ticks');
  return pending;
}
