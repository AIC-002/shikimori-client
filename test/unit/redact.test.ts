import test from 'node:test';
import assert from 'node:assert/strict';

import { REDACTED, redactFields, redactHeaders } from '../../src/internal/redact.ts';
import { noopLogger } from '../../src/observability.ts';

const SECRET_KEYS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'token',
  'access-token',
  'refresh-token',
  'client-secret',
  'code-verifier',
  'code-challenge',
  'state',
  'password',
  'api-key',
  'secret',
] as const;

function camelForm(key: string): string {
  return key
    .split(/[-_]/)
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('');
}

test('U14: every listed key is redacted in any case and notation', () => {
  for (const key of SECRET_KEYS) {
    for (const form of [key, key.toUpperCase(), key.replaceAll('-', '_'), camelForm(key)]) {
      assert.deepEqual(
        redactFields({ [form]: 'leak' }),
        { [form]: REDACTED },
        `key form "${form}" must be redacted`,
      );
    }
  }
});

test('U14: recursion into nested objects and arrays', () => {
  const input = {
    outer: { accessToken: 'leak' },
    list: [{ password: 'leak' }, 'keep', 42, null],
  };
  assert.deepEqual(redactFields(input), {
    outer: { accessToken: REDACTED },
    list: [{ password: REDACTED }, 'keep', 42, null],
  });
});

test('U14: the error code field stays readable', () => {
  const input = {
    code: 'network_error',
    codeVerifier: 'leak',
    nested: { code: 'timeout', state: 'leak' },
  };
  assert.deepEqual(redactFields(input), {
    code: 'network_error',
    codeVerifier: REDACTED,
    nested: { code: 'timeout', state: REDACTED },
  });
});

test('U14: circular structures terminate', () => {
  const input: Record<string, unknown> = { token: 'leak', keep: 'value' };
  input.self = input;
  const redacted = redactFields(input) as Record<string, unknown>;
  assert.equal(redacted.token, REDACTED);
  assert.equal(redacted.keep, 'value');
  assert.equal(redacted.self, '[Circular]');
  assert.doesNotThrow(() => JSON.stringify(redacted));
});

test('U14: primitives pass through unchanged', () => {
  assert.equal(redactFields(42), 42);
  assert.equal(redactFields('text'), 'text');
  assert.equal(redactFields(true), true);
  assert.equal(redactFields(null), null);
  assert.equal(redactFields(undefined), undefined);
});

test('U14: Date becomes an ISO string', () => {
  assert.equal(redactFields(new Date(0)), '1970-01-01T00:00:00.000Z');
});

test('U14: functions become a marker', () => {
  assert.equal(
    redactFields(() => 'leak'),
    '[Function]',
  );
  assert.deepEqual(redactFields({ handler: function save() {} }), {
    handler: '[Function]',
  });
});

test('U14: non-plain objects become a marker without leaking secrets', () => {
  class Custom {
    token = 'leak';
  }
  const cases: unknown[] = [
    new Map([['token', 'leak']]),
    new Set(['leak']),
    new WeakMap<object, unknown>([[{}, 'leak']]),
    new Custom(),
  ];
  for (const value of cases) {
    const redacted = redactFields(value);
    assert.equal(redacted, '[Object]');
    assert.ok(!JSON.stringify(redacted).includes('leak'));
  }
  assert.deepEqual(redactFields({ body: new Custom() }), { body: '[Object]' });
});

test('U14: null-prototype object is treated as plain', () => {
  const input = Object.assign(Object.create(null) as Record<string, unknown>, {
    token: 'leak',
    keep: 'value',
  });
  assert.deepEqual(redactFields(input), { token: REDACTED, keep: 'value' });
});

test('U14: shared subobject in two branches is redacted in both', () => {
  const shared = { token: 'leak', keep: 'value' };
  const input = { first: shared, second: shared };
  const redacted = redactFields(input) as Record<string, unknown>;
  assert.deepEqual(redacted.first, { token: REDACTED, keep: 'value' });
  assert.deepEqual(redacted.second, { token: REDACTED, keep: 'value' });
});

test('U14: input is not mutated', () => {
  const input = { token: 'leak', nested: { secret: 'leak' } };
  redactFields(input);
  assert.equal(input.token, 'leak');
  assert.equal(input.nested.secret, 'leak');
});

test('U14: recursion depth is bounded', () => {
  let value: unknown = { marker: 'deep' };
  for (let index = 0; index < 15; index += 1) {
    value = { level: value };
  }
  let node: unknown = redactFields(value);
  for (let index = 0; index < 10; index += 1) {
    node = (node as { level: unknown }).level;
  }
  assert.equal(node, '[Truncated]');
});

test('U14: headers pass the allowlist only', () => {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'content-length': '123',
    'Retry-After': '5',
    'X-Request-Id': 'req-1',
    'CF-RAY': 'ray-id',
    Server: 'cloudflare',
    Date: 'Mon, 01 Jun 2026 00:00:00 GMT',
    Authorization: 'Bearer leak',
    Cookie: 'session=leak',
    'Set-Cookie': 'session=leak',
    'X-Custom': 'dropped',
  });
  assert.deepEqual(redactHeaders(headers), {
    'content-type': 'application/json',
    'content-length': '123',
    'retry-after': '5',
    'x-request-id': 'req-1',
    'cf-ray': 'ray-id',
    server: 'cloudflare',
    date: 'Mon, 01 Jun 2026 00:00:00 GMT',
  });
});

test('noopLogger stays silent on every level', () => {
  assert.equal(noopLogger.debug?.('message', { code: 'ok' }), undefined);
  assert.equal(noopLogger.info?.('message'), undefined);
  assert.equal(noopLogger.warn?.('message'), undefined);
  assert.equal(noopLogger.error?.('message'), undefined);
});
