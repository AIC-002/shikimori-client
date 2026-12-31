// Контрактные сценарии подпути ./operations (§5.11): обёртки против дубля
// сервера. Время — шов Timers планировщика (ManualTimers, D-0025): подмена
// глобальных часов калечит таймеры агента undici при реальных обменах по loopback.

import test from 'node:test';
import assert from 'node:assert/strict';

import { StaticAuthProvider } from '../../src/auth/provider.ts';
import { ShikimoriClient } from '../../src/client.ts';
import { ShikimoriAuthError } from '../../src/errors.ts';
import type { Timers } from '../../src/internal/timers.ts';
import { animesOrderedById, animeDetails, currentUser } from '../../src/public/operations.ts';
import { ShikimoriScheduler } from '../../src/scheduler/scheduler.ts';
import { startMockServer } from './mock-server.ts';

interface ManualHandle {
  callback: () => void;
  fireAt: number;
  ref(): void;
  unref(): void;
}

/** Ручные часы для шва Timers планировщика: tick() двигает интервалы детерминированно. */
class ManualTimers implements Timers {
  private handles: ManualHandle[] = [];
  private nowMs = 0;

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

  sleep(): Promise<void> {
    return Promise.reject(new Error('ManualTimers.sleep is not used by the scheduler'));
  }

  now(): number {
    return this.nowMs;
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

// Прогон клиентских таймеров ручными часами: обмены по loopback идут в реальном
// времени между тиками, ожидания — только по tick().
async function settleByManualTicks<T>(timers: ManualTimers, pending: Promise<T>): Promise<T> {
  let settled = false;
  pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let attempt = 0; attempt < 10_000 && !settled; attempt += 1) {
    timers.tick(1);
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
  assert.ok(settled, 'operation did not settle under manual ticks');
  return pending;
}

function clientOn(serverBaseUrl: string): { client: ShikimoriClient; timers: ManualTimers } {
  const timers = new ManualTimers();
  const scheduler = new ShikimoriScheduler({ minIntervalMs: 50 }, timers);
  const client = new ShikimoriClient({
    userAgent: 'shikimori-client-operations-test/0',
    baseUrl: serverBaseUrl,
    scheduler,
    retries: 0,
  });
  return { client, timers };
}

function animesBody(ids: readonly string[]): string {
  return JSON.stringify({ data: { animes: ids.map((id) => ({ id })) } });
}

test('DOC-7: currentUser without a token fails before any request', async () => {
  const server = await startMockServer([]);
  const { client } = clientOn(server.baseUrl);
  try {
    await assert.rejects(() => currentUser(client), ShikimoriAuthError);
    assert.equal(server.requests.length, 0);
  } finally {
    await client.close();
    await server.close();
  }
});

test('DOC-7: currentUser with StaticAuthProvider sends the authorization header', async () => {
  const server = await startMockServer([
    { body: JSON.stringify({ data: { currentUser: { id: '1', nickname: 'user' } } }) },
  ]);
  const { client, timers } = clientOn(server.baseUrl);
  client.auth = new StaticAuthProvider('token-1');
  try {
    const result = await settleByManualTicks(timers, currentUser(client));
    assert.equal(result.currentUser?.id, '1');
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0]?.headers.authorization, 'Bearer token-1');
  } finally {
    await client.close();
    await server.close();
  }
});

test('DOC-8: animesOrderedById iterates pages in id order with document limit', async () => {
  // Полная страница — 50 элементов (limit документа), короткая завершает итерацию
  const fullPage = Array.from({ length: 50 }, (_, index) => String(index + 1));
  const server = await startMockServer([
    { body: animesBody(fullPage) },
    { body: animesBody(['51', '52', '53']) },
  ]);
  const { client, timers } = clientOn(server.baseUrl);
  try {
    const pages: string[][] = [];
    const iteration = (async () => {
      for await (const items of animesOrderedById(client, {})) {
        pages.push(items.map((anime) => anime.id));
      }
    })();
    await settleByManualTicks(timers, iteration);
    assert.deepEqual(pages, [fullPage, ['51', '52', '53']]);
    assert.equal(server.requests.length, 2);

    const first = JSON.parse(server.requests[0]?.body ?? '{}') as {
      operationName?: string;
      variables?: Record<string, unknown>;
    };
    assert.equal(first.operationName, 'AnimesOrderedById');
    assert.equal(first.variables?.order, 'id');
    assert.equal(first.variables?.limit, 50);
    assert.equal(first.variables?.page, 1);
    const second = JSON.parse(server.requests[1]?.body ?? '{}') as {
      variables?: Record<string, unknown>;
    };
    assert.equal(second.variables?.page, 2);
  } finally {
    await client.close();
    await server.close();
  }
});

test('DOC-7/DOC-9: animeDetails with 11 ids — 2 requests, result follows requested order', async () => {
  const server = await startMockServer([
    { body: animesBody(['11', '1', '2', '3', '4', '5', '6', '7', '8', '9']) },
    { body: animesBody(['10']) },
  ]);
  const { client, timers } = clientOn(server.baseUrl);
  try {
    const ids = ['11', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
    const result = await settleByManualTicks(timers, animeDetails(client, ids));
    assert.equal(server.requests.length, 2);
    assert.deepEqual(
      result.items.map((anime) => anime.id),
      ids,
    );
    assert.deepEqual(result.missing, []);
    const first = JSON.parse(server.requests[0]?.body ?? '{}') as {
      variables?: { ids?: string };
    };
    const second = JSON.parse(server.requests[1]?.body ?? '{}') as {
      variables?: { ids?: string };
    };
    assert.equal(first.variables?.ids, '11,1,2,3,4,5,6,7,8,9');
    assert.equal(second.variables?.ids, '10');
  } finally {
    await client.close();
    await server.close();
  }
});
