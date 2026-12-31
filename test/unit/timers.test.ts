import test from 'node:test';
import assert from 'node:assert/strict';

import { type Timers, defaultTimers } from '../../src/internal/timers.ts';

test('sleep resolves when mocked timers advance past the delay', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let settled = false;
  const sleeping = defaultTimers.sleep(1_000).then(() => {
    settled = true;
  });
  t.mock.timers.tick(999);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await sleeping;
  assert.equal(settled, true);
});

test('sleep rejects with signal.reason and clears the timer on abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const reason = new Error('caller aborted');
  const sleeping = defaultTimers.sleep(1_000, controller.signal);
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  controller.abort(reason);
  await assert.rejects(sleeping, (error: unknown) => error === reason);
  assert.equal(cleared.mock.callCount(), 1);
  t.mock.timers.tick(5_000);
  assert.equal(cleared.mock.callCount(), 1, 'the aborted timer must not fire after being cleared');
});

test('sleep rejects immediately when the signal is already aborted', async () => {
  const controller = new AbortController();
  const reason = new Error('too late');
  controller.abort(reason);
  await assert.rejects(
    defaultTimers.sleep(1_000, controller.signal),
    (error: unknown) => error === reason,
  );
});

test('sleep with a signal resolves when the timer fires first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const sleeping = defaultTimers.sleep(500, controller.signal);
  t.mock.timers.tick(500);
  await sleeping;
  assert.equal(controller.signal.aborted, false);
});

test('setTimeout/clearTimeout delegate to the current globals', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let cleared = false;
  const handle = defaultTimers.setTimeout(() => {
    cleared = true;
  }, 100);
  defaultTimers.clearTimeout(handle);
  t.mock.timers.tick(1_000);
  assert.equal(cleared, false);

  let fired = false;
  defaultTimers.setTimeout(() => {
    fired = true;
  }, 100);
  t.mock.timers.tick(100);
  assert.equal(fired, true);
});

test('now() tracks the global clock at call time', (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  assert.equal(defaultTimers.now(), 0);
  t.mock.timers.tick(1_000);
  assert.equal(defaultTimers.now(), 1_000);
});

test('now() without mocks returns a number close to Date.now()', () => {
  const timers: Timers = defaultTimers;
  const before = Date.now();
  const value = timers.now();
  const after = Date.now();
  assert.equal(typeof value, 'number');
  assert.ok(value >= before && value <= after, `${value} must lie within [${before}, ${after}]`);
});
