// U17 (§6.1): разбор колбэка — code из URL, сверка state, access_denied,
// ручной ввод кода (OOB). Покрывает AUTH-5.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPendingAuthorization,
  parseAuthorizationCallback,
} from '../../src/oauth/authorize.ts';
import { ShikimoriArgumentError, ShikimoriOAuthError } from '../../src/errors.ts';

const REQUEST = {
  baseUrl: 'http://127.0.0.1:8500',
  clientId: 'test-client-id',
  redirectUri: 'http://127.0.0.1:8500/login',
  scopes: ['user_rates'],
} as const;

function makePending(): ReturnType<typeof createPendingAuthorization> {
  return createPendingAuthorization(REQUEST);
}

test('U17: code is extracted from the callback URL', () => {
  const pending = makePending();
  const { code } = parseAuthorizationCallback(pending, {
    callbackUrl: `http://127.0.0.1:8500/login?code=test-auth-code&state=${pending.state}`,
  });
  assert.equal(code, 'test-auth-code');
});

test('U17: mismatched state is rejected as state_mismatch', () => {
  const pending = makePending();
  assert.throws(
    () =>
      parseAuthorizationCallback(pending, {
        callbackUrl: `http://127.0.0.1:8500/login?code=test-auth-code&state=other-state`,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriOAuthError);
      assert.equal(error.kind, 'state_mismatch');
      assert.equal(error.temporary, false);
      // C1: url колбэка атакуем и не заполняется даже origin+path (ERR-2)
      assert.equal(error.url, undefined);
      return true;
    },
  );
});

test('U17: state of different length does not throw from timingSafeEqual', () => {
  const pending = makePending();
  // timingSafeEqual бросает RangeError на несовпадающих длинах — сверка не должна
  assert.throws(
    () =>
      parseAuthorizationCallback(pending, {
        callbackUrl: 'http://127.0.0.1:8500/login?code=test-auth-code&state=short',
      }),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriOAuthError);
      assert.equal(error.kind, 'state_mismatch');
      return true;
    },
  );
});

test('U17: missing state in the callback is a state_mismatch', () => {
  const pending = makePending();
  assert.throws(
    () =>
      parseAuthorizationCallback(pending, {
        callbackUrl: 'http://127.0.0.1:8500/login?code=test-auth-code',
      }),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriOAuthError);
      assert.equal(error.kind, 'state_mismatch');
      return true;
    },
  );
});

test('U17: error=access_denied is reported as access_denied', () => {
  const pending = makePending();
  assert.throws(
    () =>
      parseAuthorizationCallback(pending, {
        callbackUrl: `http://127.0.0.1:8500/login?error=access_denied&state=${pending.state}`,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriOAuthError);
      assert.equal(error.kind, 'access_denied');
      assert.equal(error.temporary, false);
      return true;
    },
  );
});

test('U17: a foreign error parameter is rejected, a missing code too', () => {
  const pending = makePending();
  assert.throws(
    () =>
      parseAuthorizationCallback(pending, {
        callbackUrl: `http://127.0.0.1:8500/login?error=server_error&state=${pending.state}`,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriOAuthError);
      assert.equal(error.kind, 'rejected');
      assert.equal(error.oauthError, 'server_error');
      return true;
    },
  );
  assert.throws(
    () =>
      parseAuthorizationCallback(pending, {
        callbackUrl: `http://127.0.0.1:8500/login?state=${pending.state}`,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ShikimoriOAuthError);
      assert.equal(error.kind, 'rejected');
      return true;
    },
  );
});

test('U17: manual { code } input (OOB) skips the state check', () => {
  const pending = makePending();
  const { code } = parseAuthorizationCallback(pending, { code: 'test-oob-code' });
  assert.equal(code, 'test-oob-code');
});

test('U17: invalid inputs are argument errors', () => {
  const pending = makePending();
  assert.throws(() => parseAuthorizationCallback(pending, { code: '' }), ShikimoriArgumentError);
  assert.throws(
    () => parseAuthorizationCallback(pending, { callbackUrl: 'not a url' }),
    ShikimoriArgumentError,
  );
});
