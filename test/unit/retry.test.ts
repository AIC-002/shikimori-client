import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BACKOFF_DEFAULTS,
  type BackoffConfig,
  RATE_LIMIT_DEFAULTS,
  type RateLimitConfig,
  RETRY_AFTER_GRACE_MS,
  type FallbackPause,
  type JitterMode,
  computeBackoffDelay,
  fallbackPause,
  parseRetryAfter,
} from '../../src/transport/retry.ts';

test('U9: backoff sequence for attempts 0..2 with injected random', () => {
  const random = (): number => 0.5;
  assert.equal(computeBackoffDelay({ attempt: 0, random }), 750);
  assert.equal(computeBackoffDelay({ attempt: 1, random }), 1_500);
  assert.equal(computeBackoffDelay({ attempt: 2, random }), 3_000);
});

test('U9: exact lower boundary at random = 0', () => {
  const random = (): number => 0;
  assert.deepEqual(
    [0, 1, 2].map((attempt) => computeBackoffDelay({ attempt, random })),
    [500, 1_000, 2_000],
  );
});

test('U9: upper boundary approaches 2x base as random approaches 1', () => {
  const random = (): number => 0.999_999_999_999;
  for (const attempt of [0, 1, 2]) {
    const base = 500 * 2 ** attempt;
    const delay = computeBackoffDelay({ attempt, random });
    assert.ok(delay < base * 2, `delay ${delay} must stay below ${base * 2}`);
    assert.ok(delay >= base * 2 - 1, `delay ${delay} must approach ${base * 2}`);
  }
});

test('U9: delay is capped at maxDelayMs', () => {
  for (const jitter of ['additive', 'full', 'none'] as JitterMode[]) {
    const backoff: BackoffConfig = { ...BACKOFF_DEFAULTS, jitter };
    for (const value of [0.5, 0.99]) {
      assert.equal(
        computeBackoffDelay({ attempt: 5, backoff, random: () => value }),
        8_000,
        `jitter=${jitter}, random=${value}`,
      );
    }
  }
});

test('U9: jitter modes', () => {
  const none: BackoffConfig = { ...BACKOFF_DEFAULTS, jitter: 'none' };
  assert.equal(computeBackoffDelay({ attempt: 2, backoff: none, random: () => 0.9 }), 2_000);

  const full: BackoffConfig = { ...BACKOFF_DEFAULTS, jitter: 'full' };
  assert.equal(computeBackoffDelay({ attempt: 2, backoff: full, random: () => 0 }), 0);
  assert.equal(computeBackoffDelay({ attempt: 2, backoff: full, random: () => 0.5 }), 1_000);
  const almostOne = computeBackoffDelay({
    attempt: 2,
    backoff: full,
    random: () => 0.999_999_999_999,
  });
  assert.ok(almostOne < 2_000 && almostOne >= 1_999);
});

test('U9: custom backoff config and default random source', () => {
  const backoff: BackoffConfig = {
    initialMs: 100,
    multiplier: 3,
    maxDelayMs: 1_000,
    jitter: 'none',
  };
  assert.equal(computeBackoffDelay({ attempt: 0, backoff }), 100);
  assert.equal(computeBackoffDelay({ attempt: 2, backoff }), 900);
  assert.equal(computeBackoffDelay({ attempt: 4, backoff }), 1_000);

  const delay = computeBackoffDelay({ attempt: 0 });
  assert.ok(delay >= 500 && delay < 1_000, `default random keeps delay in [500, 1000): ${delay}`);
});

test('U9: non-integer or negative attempt throws RangeError', () => {
  for (const attempt of [-1, 1.5, Number.NaN]) {
    assert.throws(() => computeBackoffDelay({ attempt }), RangeError);
  }
});

test('U9/U10: default values match SPEC', () => {
  assert.deepEqual(BACKOFF_DEFAULTS, {
    initialMs: 500,
    multiplier: 2,
    maxDelayMs: 8_000,
    jitter: 'additive',
  });
  const rateLimit: RateLimitConfig = RATE_LIMIT_DEFAULTS;
  assert.deepEqual(rateLimit, {
    requestsPerSecond: 5,
    requestsPerMinute: 90,
    headroom: 0.2,
    minIntervalMs: 1_000,
    pauseMs: 10_000,
    pauseEscalation: 2,
    maxPauseMs: 60_000,
  });
  assert.equal(RETRY_AFTER_GRACE_MS, 500);
});

test('U10: delta-seconds parse into the raw delay, without grace', () => {
  const now = 1_000_000;
  assert.equal(parseRetryAfter('5', now), 5_000);
  assert.equal(parseRetryAfter('0', now), 0);
});

test('U10: future HTTP-date parses into the remaining time, without grace', () => {
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const value = new Date(now + 6_000).toUTCString();
  assert.equal(parseRetryAfter(value, now), 6_000);
});

test('U10: past, invalid, malformed and missing values return null', () => {
  const now = Date.UTC(2026, 5, 1);
  assert.equal(parseRetryAfter(new Date(now - 60_000).toUTCString(), now), null);
  assert.equal(parseRetryAfter('soon', now), null);
  assert.equal(parseRetryAfter('-3', now), null);
  assert.equal(parseRetryAfter('1.5', now), null);
  assert.equal(parseRetryAfter('', now), null);
  assert.equal(parseRetryAfter(null, now), null);
});

test('U10: huge but finite values pass through, non-finite become null', () => {
  assert.equal(parseRetryAfter('99999999999999', 0), 99_999_999_999_999 * 1_000);
  assert.equal(parseRetryAfter('9'.repeat(400), 0), null);
});

test('U11: fallback pause escalates by consecutive rate limits', () => {
  const params = { pauseMs: 10_000, pauseEscalation: 2, maxPauseMs: 60_000 };
  assert.deepEqual(fallbackPause({ ...params, consecutive: 1 }), {
    requestedMs: 10_000,
    pauseMs: 10_000,
  });
  assert.deepEqual(fallbackPause({ ...params, consecutive: 2 }), {
    requestedMs: 20_000,
    pauseMs: 20_000,
  });
  assert.deepEqual(fallbackPause({ ...params, consecutive: 3 }), {
    requestedMs: 40_000,
    pauseMs: 40_000,
  });
  assert.deepEqual(fallbackPause({ ...params, consecutive: 4 }), {
    requestedMs: 80_000,
    pauseMs: 60_000,
  });
  const escalated: FallbackPause = fallbackPause({ ...params, consecutive: 10 });
  assert.equal(escalated.requestedMs, 10_000 * 2 ** 9);
  assert.equal(escalated.pauseMs, 60_000);

  assert.deepEqual(
    fallbackPause({ pauseMs: 1_000, pauseEscalation: 3, maxPauseMs: 2_500, consecutive: 2 }),
    { requestedMs: 3_000, pauseMs: 2_500 },
  );
});

test('U11: consecutive below 1 throws RangeError', () => {
  const params = { pauseMs: 10_000, pauseEscalation: 2, maxPauseMs: 60_000 };
  assert.throws(() => fallbackPause({ ...params, consecutive: 0 }), RangeError);
  assert.throws(() => fallbackPause({ ...params, consecutive: 1.5 }), RangeError);
});
