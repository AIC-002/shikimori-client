import test from 'node:test';
import assert from 'node:assert/strict';

import {
  type OAuthErrorKind,
  type ShikimoriErrorCode,
  type SnapshotErrorKind,
  ShikimoriArgumentError,
  ShikimoriAuthError,
  ShikimoriClientClosedError,
  ShikimoriDependencyError,
  ShikimoriError,
  ShikimoriGraphQLError,
  ShikimoriHttpError,
  ShikimoriInvalidResponseError,
  ShikimoriNetworkError,
  ShikimoriOAuthError,
  ShikimoriRateLimitError,
  ShikimoriServerError,
  ShikimoriSnapshotError,
  ShikimoriTimeoutError,
  ShikimoriTransportError,
  systemErrorCode,
} from '../../src/errors.ts';
import type { GraphQLErrorItem } from '../../src/types.ts';

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const ERROR_CODE_VALUES = [
  'invalid_argument',
  'dependency_missing',
  'client_closed',
  'network_error',
  'timeout',
  'rate_limited',
  'server_error',
  'http_error',
  'forbidden',
  'unexpected_redirect',
  'invalid_response',
  'unauthorized',
  'graphql_error',
  'oauth_error',
  'snapshot_error',
] as const;

const OAUTH_KIND_VALUES = [
  'reauth_required',
  'invalid_grant',
  'invalid_client',
  'rejected',
  'access_denied',
  'state_mismatch',
  'rate_limited',
  'server_error',
  'network_error',
  'timeout',
  'invalid_response',
  'unexpected_status',
] as const;

const SNAPSHOT_KIND_VALUES = [
  'io',
  'manifest_unsupported',
  'manifest_corrupt',
  'projection_mismatch',
  'archive_limit',
  'format_limit',
] as const;

interface ErrorCase {
  error: ShikimoriError;
  name: string;
  code: ShikimoriErrorCode;
  retryable: boolean;
  transport: boolean;
}

const CAUSE = new Error('underlying');

function buildCases(): ErrorCase[] {
  const context = {
    url: 'https://shikimori.one/api/v3',
    attempts: 3,
    status: 429,
    requestId: 'req-1',
    backendHint: 'django' as const,
    retryAfterMs: 12_000,
    cause: CAUSE,
  };
  return [
    {
      error: new ShikimoriArgumentError(context),
      name: 'ShikimoriArgumentError',
      code: 'invalid_argument',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriDependencyError(context),
      name: 'ShikimoriDependencyError',
      code: 'dependency_missing',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriClientClosedError(context),
      name: 'ShikimoriClientClosedError',
      code: 'client_closed',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriNetworkError(context),
      name: 'ShikimoriNetworkError',
      code: 'network_error',
      retryable: true,
      transport: true,
    },
    {
      error: new ShikimoriTimeoutError(context),
      name: 'ShikimoriTimeoutError',
      code: 'timeout',
      retryable: true,
      transport: true,
    },
    {
      error: new ShikimoriRateLimitError(context),
      name: 'ShikimoriRateLimitError',
      code: 'rate_limited',
      retryable: true,
      transport: false,
    },
    {
      error: new ShikimoriServerError(context),
      name: 'ShikimoriServerError',
      code: 'server_error',
      retryable: true,
      transport: false,
    },
    {
      error: new ShikimoriHttpError({ code: 'http_error', ...context }),
      name: 'ShikimoriHttpError',
      code: 'http_error',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriHttpError({ code: 'forbidden', ...context }),
      name: 'ShikimoriHttpError',
      code: 'forbidden',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriHttpError({ code: 'unexpected_redirect', ...context }),
      name: 'ShikimoriHttpError',
      code: 'unexpected_redirect',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriInvalidResponseError(context),
      name: 'ShikimoriInvalidResponseError',
      code: 'invalid_response',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriAuthError({ reauthRequired: true, ...context }),
      name: 'ShikimoriAuthError',
      code: 'unauthorized',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriGraphQLError({
        phase: 'execution',
        errors: [],
        data: null,
        hint: null,
        ...context,
      }),
      name: 'ShikimoriGraphQLError',
      code: 'graphql_error',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriOAuthError({ kind: 'rate_limited', temporary: true, ...context }),
      name: 'ShikimoriOAuthError',
      code: 'oauth_error',
      retryable: false,
      transport: false,
    },
    {
      error: new ShikimoriSnapshotError({
        kind: 'io',
        path: '/tmp/snapshots/5114.shiki',
        operation: 'write',
        ...context,
      }),
      name: 'ShikimoriSnapshotError',
      code: 'snapshot_error',
      retryable: true,
      transport: false,
    },
  ];
}

test('U15: name, code, retryable, instanceof chain and context fields', () => {
  for (const { error, name, code, retryable, transport } of buildCases()) {
    assert.equal(error.name, name);
    assert.equal(error.code, code);
    assert.equal(error.retryable, retryable);
    assert.ok(error instanceof Error, `${name} extends Error`);
    assert.ok(error instanceof ShikimoriError, `${name} extends ShikimoriError`);
    assert.equal(
      error instanceof ShikimoriTransportError,
      transport,
      `${name} transport membership`,
    );
    assert.equal(error.cause, CAUSE);
    assert.equal(error.url, 'https://shikimori.one/api/v3');
    assert.equal(error.attempts, 3);
    assert.equal(error.status, 429);
    assert.equal(error.requestId, 'req-1');
    assert.equal(error.backendHint, 'django');
    assert.equal(error.retryAfterMs, 12_000);
  }
});

test('U15: errors work without context', () => {
  const bare = [
    new ShikimoriArgumentError(),
    new ShikimoriDependencyError(),
    new ShikimoriClientClosedError(),
    new ShikimoriRateLimitError(),
    new ShikimoriServerError(),
    new ShikimoriInvalidResponseError(),
    new ShikimoriHttpError({ code: 'http_error' }),
    new ShikimoriSnapshotError({ kind: 'manifest_corrupt' }),
  ];
  for (const error of bare) {
    assert.equal(error.url, undefined);
    assert.equal(error.attempts, undefined);
    assert.equal(error.status, undefined);
    assert.equal(error.requestId, undefined);
    assert.equal(error.backendHint, undefined);
    assert.equal(error.retryAfterMs, undefined);
    assert.equal(error.cause, undefined);
  }
});

test('U15: messages are static and carry no context values', () => {
  const secretUrl = 'https://shikimori.one/api/graphql?access_token=leak';
  const error = new ShikimoriRateLimitError({ url: secretUrl, attempts: 2, status: 429 });
  assert.equal(error.message.includes('leak'), false);
  assert.equal(error.message.includes('429'), false);
  assert.equal(error.message, new ShikimoriRateLimitError().message);
  assert.equal(new ShikimoriHttpError({ code: 'forbidden' }).message, 'Request forbidden');
  assert.equal(
    new ShikimoriHttpError({ code: 'unexpected_redirect' }).message,
    'Unexpected redirect',
  );
  assert.equal(
    new ShikimoriSnapshotError({ kind: 'io', path: '/tmp/snapshots' }).message,
    'Snapshot operation failed',
  );
});

test('U15: ShikimoriAuthError reauthRequired', () => {
  assert.equal(new ShikimoriAuthError({ reauthRequired: true }).reauthRequired, true);
  assert.equal(new ShikimoriAuthError({ reauthRequired: false }).reauthRequired, false);
});

test('U15: ShikimoriGraphQLError carries phase, errors, data and hint', () => {
  const items: GraphQLErrorItem[] = [
    {
      message: 'Query result budget exceeded',
      path: ['animes'],
      locations: [{ line: 3, column: 7 }],
    },
  ];
  const error = new ShikimoriGraphQLError({
    phase: 'execution',
    errors: items,
    data: null,
    hint: 'result_budget_exceeded',
  });
  assert.equal(error.phase, 'execution');
  assert.deepEqual(error.errors, items);
  assert.equal(error.data, null);
  assert.equal(error.hint, 'result_budget_exceeded');

  const request = new ShikimoriGraphQLError({
    phase: 'request',
    errors: items,
    data: undefined,
    hint: null,
  });
  assert.equal(request.phase, 'request');
  assert.equal(request.hint, null);
});

test('U15: ShikimoriOAuthError carries kind, temporary, oauthError, errorDescription', () => {
  const error = new ShikimoriOAuthError({
    kind: 'rate_limited',
    temporary: true,
    oauthError: 'temporarily_unavailable',
    errorDescription: 'Slow down',
  });
  assert.equal(error.kind, 'rate_limited');
  assert.equal(error.temporary, true);
  assert.equal(error.oauthError, 'temporarily_unavailable');
  assert.equal(error.errorDescription, 'Slow down');

  const bare = new ShikimoriOAuthError({ kind: 'invalid_client', temporary: false });
  assert.equal(bare.oauthError, undefined);
  assert.equal(bare.errorDescription, undefined);
});

test('U15: systemErrorCode walks the cause chain', () => {
  const deep = Object.assign(new Error('deep'), { code: 'ECONNRESET' });
  const middle = new Error('middle', { cause: deep });
  const top = new Error('top', { cause: middle });
  assert.equal(systemErrorCode(top), 'ECONNRESET');
  assert.equal(systemErrorCode(deep), 'ECONNRESET');
  assert.equal(systemErrorCode(new Error('plain')), undefined);
  assert.equal(systemErrorCode('not an error'), undefined);
  assert.equal(systemErrorCode(undefined), undefined);
});

test('U15: systemErrorCode skips library errors, reads the system cause chain', () => {
  const network = new ShikimoriNetworkError({
    cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
  });
  assert.equal(systemErrorCode(network), 'ECONNRESET');

  const timeout = new ShikimoriTimeoutError({
    cause: Object.assign(new Error('socket'), { code: 'UND_ERR_SOCKET' }),
  });
  assert.equal(systemErrorCode(new ShikimoriNetworkError({ cause: timeout })), 'UND_ERR_SOCKET');

  assert.equal(
    systemErrorCode(new ShikimoriNetworkError({ cause: new Error('no code') })),
    undefined,
  );
  assert.equal(systemErrorCode(new ShikimoriArgumentError()), undefined);
});

test('U15: systemErrorCode terminates on cyclic cause chains', () => {
  const first = new Error('first');
  const second = new Error('second', { cause: first });
  first.cause = second;
  assert.equal(systemErrorCode(first), undefined);
});

test('U28: class-to-code snapshot covers the code set exactly', () => {
  const samples = buildCases().map(({ error, name, code }) => ({
    name,
    code: error.code,
    declared: code,
  }));
  assert.equal(samples.length, 15);
  for (const { name, code, declared } of samples) {
    assert.equal(code, declared, `${name} code matches the declared table`);
  }
  const pairs = new Set(samples.map(({ name, code }) => `${name} -> ${code}`));
  assert.equal(pairs.size, 15, 'each class-to-code pair occurs exactly once');

  const produced = new Set(samples.map(({ code }) => code));
  assert.deepEqual([...produced].sort(), [...ERROR_CODE_VALUES].sort());

  const typeSnapshot: Equals<ShikimoriErrorCode, (typeof ERROR_CODE_VALUES)[number]> = true;
  assert.equal(typeSnapshot, true);
});

test('U28: OAuthErrorKind is exactly the SPEC set', () => {
  assert.equal(new Set(OAUTH_KIND_VALUES).size, 12);
  const typeSnapshot: Equals<OAuthErrorKind, (typeof OAUTH_KIND_VALUES)[number]> = true;
  assert.equal(typeSnapshot, true);
  for (const kind of OAUTH_KIND_VALUES) {
    assert.equal(new ShikimoriOAuthError({ kind, temporary: false }).kind, kind);
  }
});

test('U28: SnapshotErrorKind is exactly the declared set and retryable only for io', () => {
  assert.equal(new Set(SNAPSHOT_KIND_VALUES).size, 6);
  const typeSnapshot: Equals<SnapshotErrorKind, (typeof SNAPSHOT_KIND_VALUES)[number]> = true;
  assert.equal(typeSnapshot, true);
  for (const kind of SNAPSHOT_KIND_VALUES) {
    const error = new ShikimoriSnapshotError({ kind });
    assert.equal(error.kind, kind);
    assert.equal(error.retryable, kind === 'io');
    assert.equal(error.path, undefined);
    assert.equal(error.operation, undefined);
  }
  const withContext = new ShikimoriSnapshotError({
    kind: 'manifest_corrupt',
    path: '/tmp/snapshots/manifest.json',
    operation: 'read',
    cause: CAUSE,
  });
  assert.equal(withContext.path, '/tmp/snapshots/manifest.json');
  assert.equal(withContext.operation, 'read');
  assert.equal(withContext.retryable, false);
  assert.equal(withContext.cause, CAUSE);
});
