import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  classifyResponse,
  classifyThrown,
  readBackendHint,
  readRequestId,
} from '../../src/transport/response.ts';
import type {
  ShikimoriAuthError,
  ShikimoriGraphQLError,
  ShikimoriHttpError,
  ShikimoriRateLimitError,
  ShikimoriServerError,
} from '../../src/errors.ts';
import {
  ShikimoriInvalidResponseError,
  ShikimoriNetworkError,
  ShikimoriTimeoutError,
} from '../../src/errors.ts';

const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));

function fixture(name: string): string {
  return readFileSync(`${fixturesDir}${name}`, 'utf8').trim();
}

const CONTEXT = {
  url: 'https://shikimori.io/api/v3/titles/graphql',
  attempts: 1,
  now: 1_700_000_000_000,
};

function classify(
  status: number,
  text: string,
  headers: Record<string, string> = {},
  context = CONTEXT,
): ReturnType<typeof classifyResponse> {
  return classifyResponse({ status, headers: new Headers(headers), text, context });
}

test('U13: 2xx success body yields ok with data', () => {
  const outcome = classify(200, fixture('success-animes.json'));
  assert.equal(outcome.kind, 'ok');
  if (outcome.kind !== 'ok') {
    return;
  }
  assert.equal(outcome.errors, null);
  const animes = (outcome.data as { animes: { id: string }[] }).animes;
  assert.equal(animes[0]?.id, '5114');
});

test('U13: anonymous body has private fields silently empty', () => {
  const outcome = classify(200, fixture('anonymous-current-user.json'));
  assert.equal(outcome.kind, 'ok');
  const expected = JSON.parse(fixture('anonymous-current-user.json')) as {
    data: { currentUser: null };
  };
  assert.deepEqual((outcome as { data: { currentUser: null } }).data, expected.data);
});

test('U13: validation error of implementation A — request phase', () => {
  const outcome = classify(200, fixture('validation-a.json'));
  assert.equal(outcome.kind, 'graphql_error');
  const error = (outcome as { error: ShikimoriGraphQLError }).error;
  assert.equal(error.phase, 'request');
  assert.equal(error.hint, null);
  assert.equal(error.data, null);
  assert.deepEqual(error.errors[0]?.locations, [{ line: 1, column: 35 }]);
  assert.equal(error.errors[0]?.path, undefined);
});

test('U13: validation error of implementation B — request phase despite path', () => {
  const outcome = classify(200, fixture('validation-b.json'));
  assert.equal(outcome.kind, 'graphql_error');
  const error = (outcome as { error: ShikimoriGraphQLError }).error;
  // Фаза по наличию ключа data, а не по path (§5.9)
  assert.equal(error.phase, 'request');
  assert.deepEqual(error.errors[0]?.path, ['query', 'topics']);
  assert.deepEqual(error.errors[0]?.extensions, {
    code: 'undefinedField',
    typeName: 'Query',
    fieldName: 'topics',
  });
});

test('U13: argument and variable coercion errors — request phase', () => {
  for (const name of ['coercion-argument.json', 'coercion-variable.json']) {
    const outcome = classify(200, fixture(name));
    assert.equal(outcome.kind, 'graphql_error');
    assert.equal((outcome as { error: ShikimoriGraphQLError }).error.phase, 'request');
  }
});

test('U13: resolver error with data:null — execution phase', () => {
  const outcome = classify(200, fixture('resolver-invalid-ids.json'));
  assert.equal(outcome.kind, 'graphql_error');
  const error = (outcome as { error: ShikimoriGraphQLError }).error;
  assert.equal(error.phase, 'execution');
  assert.equal(error.data, null);
  assert.deepEqual(error.errors[0]?.path, ['animes']);
});

test('U13: depth and budget errors carry hints', () => {
  const depth = classify(200, fixture('depth-exceeded.json'));
  assert.equal((depth as { error: ShikimoriGraphQLError }).error.hint, 'depth_exceeded');
  const budget = classify(200, fixture('budget-exceeded.json'));
  const budgetError = (budget as { error: ShikimoriGraphQLError }).error;
  assert.equal(budgetError.hint, 'result_budget_exceeded');
  assert.equal(budgetError.phase, 'execution');
  assert.deepEqual(budgetError.errors[0]?.path, ['animes', 26, 'videos', 2, 'kind']);
});

test('U13: partial data with errors — execution phase, data preserved', () => {
  for (const name of ['partial-with-path.json', 'partial-without-path.json']) {
    const outcome = classify(200, fixture(name));
    assert.equal(outcome.kind, 'graphql_error');
    const error = (outcome as { error: ShikimoriGraphQLError }).error;
    assert.equal(error.phase, 'execution');
    const animes = (error.data as { animes: unknown[] }).animes;
    assert.equal(animes.length, 1);
  }
});

test('U13: invalid GraphQL payload is a request-phase GraphQL error', () => {
  const outcome = classify(200, fixture('invalid-payload.json'));
  assert.equal(outcome.kind, 'graphql_error');
  assert.equal((outcome as { error: ShikimoriGraphQLError }).error.phase, 'request');
});

test('U13: 401 with any body is unauthorized', () => {
  const graphqlBody = classify(401, fixture('unauthorized.json'));
  assert.equal(graphqlBody.kind, 'unauthorized');
  const plainBody = classify(401, 'error code: 1010', { 'content-type': 'text/plain' });
  assert.equal(plainBody.kind, 'unauthorized');
  const error = (plainBody as { error: ShikimoriAuthError }).error;
  assert.equal(error.code, 'unauthorized');
  assert.equal(error.status, 401);
  assert.equal(error.url, CONTEXT.url);
});

test('U13: 429 with Retry-After seconds carries raw retryAfterMs', () => {
  const outcome = classify(429, '{"errors":[{"message":"Rate limit"}]}', { 'retry-after': '2' });
  assert.equal(outcome.kind, 'rate_limited');
  assert.equal((outcome as { retryAfterMs: number | undefined }).retryAfterMs, 2_000);
  assert.equal((outcome as { error: ShikimoriRateLimitError }).error.code, 'rate_limited');
});

test('U13: 429 with HTTP-date Retry-After uses now from context', () => {
  const retryAt = new Date(CONTEXT.now + 3_000);
  const outcome = classify(429, '', { 'retry-after': retryAt.toUTCString() });
  assert.equal((outcome as { retryAfterMs: number | undefined }).retryAfterMs, 3_000);
});

test('U13: 429 without header has no retryAfterMs', () => {
  const outcome = classify(429, '');
  assert.equal((outcome as { retryAfterMs: number | undefined }).retryAfterMs, undefined);
});

test('U13: 5xx is retryable ServerError; 503 keeps Retry-After', () => {
  const plain = classify(500, '<html>cloudflare</html>', { 'content-type': 'text/html' });
  assert.equal(plain.kind, 'retryable');
  assert.equal((plain as { error: ShikimoriServerError }).error.code, 'server_error');
  assert.equal((plain as { retryAfterMs: number | undefined }).retryAfterMs, undefined);

  const withRetryAfter = classify(503, 'Service Unavailable', { 'retry-after': '5' });
  assert.equal((withRetryAfter as { retryAfterMs: number | undefined }).retryAfterMs, 5_000);
});

test('U13: 403 text body is forbidden with a static hint message', () => {
  const outcome = classify(403, 'error code: 1010', { 'content-type': 'text/plain' });
  assert.equal(outcome.kind, 'fatal');
  const error = (outcome as { error: ShikimoriHttpError }).error;
  assert.equal(error.code, 'forbidden');
  assert.equal(error.retryable, false);
  assert.match(error.message, /userAgent/);
});

test('U13: other 4xx map to http_error with hints for 404/405', () => {
  const notFound = classify(404, fixture('not-found.json'));
  assert.equal((notFound as { error: ShikimoriHttpError }).error.code, 'http_error');
  assert.match((notFound as { error: ShikimoriHttpError }).error.message, /baseUrl/);

  const method = classify(405, '', { allow: 'POST, OPTIONS' });
  assert.equal((method as { error: ShikimoriHttpError }).error.code, 'http_error');
  assert.match((method as { error: ShikimoriHttpError }).error.message, /graphqlEndpoint/);

  const unprocessable = classify(422, '');
  assert.equal((unprocessable as { error: ShikimoriHttpError }).error.code, 'http_error');
  assert.equal(
    (unprocessable as { error: ShikimoriHttpError }).error.message,
    'Unexpected HTTP response status',
  );
});

test('U13: 3xx is unexpected_redirect', () => {
  const outcome = classify(302, '', { location: 'https://shikimori.one/api/v3/titles/graphql' });
  assert.equal(outcome.kind, 'fatal');
  assert.equal((outcome as { error: ShikimoriHttpError }).error.code, 'unexpected_redirect');
});

test('U13: non-JSON 2xx body is invalid_response', () => {
  const outcome = classify(200, '<html>login page</html>', { 'content-type': 'text/html' });
  assert.equal(outcome.kind, 'fatal');
  assert.equal(
    (outcome as { error: ShikimoriInvalidResponseError }).error.code,
    'invalid_response',
  );
});

test('U13: JSON without data and errors is invalid_response', () => {
  const outcome = classify(200, '{"unexpected": 1}');
  assert.equal(
    (outcome as { error: ShikimoriInvalidResponseError }).error.code,
    'invalid_response',
  );
  const array = classify(200, '[]');
  assert.equal((array as { error: ShikimoriInvalidResponseError }).error.code, 'invalid_response');
});

test('U13: errors without a valid item fall back to data check', () => {
  const withData = classify(200, '{"data":{"a":1},"errors":"broken"}');
  assert.equal(withData.kind, 'ok');
  const withoutData = classify(200, '{"errors":"broken"}');
  assert.equal(
    (withoutData as { error: ShikimoriInvalidResponseError }).error.code,
    'invalid_response',
  );
});

test('U13: backendHint comes from Set-Cookie ab_test; requestId from x-request-id', () => {
  const headers = new Headers({
    'content-type': 'application/json',
    'x-request-id': 'abc-123',
  });
  headers.append('set-cookie', 'ab_test=native; Path=/; Max-Age=31536000; SameSite=Lax');
  headers.append('set-cookie', 'ab_profile=django; Path=/');
  const outcome = classifyResponse({
    status: 200,
    headers,
    text: fixture('success-animes.json'),
    context: CONTEXT,
  });
  assert.equal(outcome.backendHint, 'native');
  assert.equal(outcome.requestId, 'abc-123');

  assert.equal(readBackendHint(headers), 'native');
  assert.equal(readRequestId(headers), 'abc-123');
  assert.equal(readBackendHint(new Headers()), null);
});

test('U13: thrown timeout and network errors are retryable; library errors stay fatal', () => {
  const timeout = classifyThrown(
    new ShikimoriTimeoutError({ cause: undefined, url: CONTEXT.url }),
    CONTEXT,
  );
  assert.equal(timeout.kind, 'retryable');

  const network = classifyThrown(
    new ShikimoriNetworkError({ cause: new Error('ECONNRESET') }),
    CONTEXT,
  );
  assert.equal(network.kind, 'retryable');

  const fatal = classifyThrown(new ShikimoriInvalidResponseError(), CONTEXT);
  assert.equal(fatal.kind, 'fatal');

  const wrapped = classifyThrown(new TypeError('fetch failed'), CONTEXT);
  assert.equal(wrapped.kind, 'retryable');
  assert.equal((wrapped as { error: ShikimoriNetworkError }).error.code, 'network_error');
});

test('U13: soft parsing drops invalid error items and invalid fields', () => {
  const outcome = classify(
    200,
    JSON.stringify({
      errors: [
        42,
        'text',
        null,
        { code: 5 },
        {
          message: 'valid',
          path: [true, 'a'],
          locations: ['x'],
          extensions: 'not-an-object',
        },
      ],
    }),
  );
  assert.equal(outcome.kind, 'graphql_error');
  const error = (outcome as { error: ShikimoriGraphQLError }).error;
  assert.equal(error.errors.length, 1);
  assert.equal(error.errors[0]?.message, 'valid');
  assert.equal(error.errors[0]?.path, undefined);
  assert.equal(error.errors[0]?.locations, undefined);
  assert.equal(error.errors[0]?.extensions, undefined);
});
