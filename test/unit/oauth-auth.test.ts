// U19–U21, U32, U34 (§6.1): single-flight refresh, persist-before-resolve,
// заблаговременный refresh по skew, окно восстановления, машина состояний,
// сериализация очередью, сигналы. Часы — Timers.now() под mock.timers
// (apis: setTimeout, Date); сетевых вызовов нет — oauth заменён стабом.

import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';

import { ShikimoriAuth } from '../../src/auth/oauth-auth.ts';
import type { TokenSet, TokenStore } from '../../src/auth/token-store.ts';
import { ShikimoriAuthError, ShikimoriOAuthError } from '../../src/errors.ts';
import { ShikimoriOAuth } from '../../src/oauth/client.ts';
import type { ShikimoriEvent } from '../../src/observability.ts';

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(rounds = 12): Promise<void> {
  for (let depth = 0; depth < rounds; depth += 1) {
    await Promise.resolve();
  }
}

function tokenSet(
  overrides: {
    accessToken?: string;
    refreshToken?: string;
    expiresAt?: number | null;
  } = {},
): TokenSet {
  return {
    accessToken: overrides.accessToken ?? 'access-1',
    tokenType: 'Bearer',
    scope: 'user_rates',
    ...(overrides.refreshToken === undefined ? {} : { refreshToken: overrides.refreshToken }),
    expiresAt: overrides.expiresAt === undefined ? 1_000_000_000_000 : overrides.expiresAt,
  };
}

function networkError(): ShikimoriOAuthError {
  return new ShikimoriOAuthError({ kind: 'network_error', temporary: true });
}

class RecordingStore implements TokenStore {
  loads = 0;
  saveStarted = 0;
  saves: TokenSet[] = [];
  clears = 0;
  saveFailure: Error | undefined;
  private current: TokenSet | null = null;
  private saveGate: Promise<void> | undefined;
  private loadGate: Promise<void> | undefined;

  seed(tokens: TokenSet): void {
    this.current = { ...tokens };
  }

  holdSave(gate: Promise<void>): void {
    this.saveGate = gate;
  }

  holdLoad(gate: Promise<void>): void {
    this.loadGate = gate;
  }

  async load(): Promise<TokenSet | null> {
    this.loads += 1;
    if (this.loadGate !== undefined) {
      await this.loadGate;
    }
    return this.current === null ? null : { ...this.current };
  }

  async save(tokens: TokenSet): Promise<void> {
    this.saveStarted += 1;
    if (this.saveGate !== undefined) {
      await this.saveGate;
    }
    if (this.saveFailure !== undefined) {
      throw this.saveFailure;
    }
    this.saves.push(tokens);
    this.current = { ...tokens };
  }

  clear(): Promise<void> {
    this.clears += 1;
    this.current = null;
    return Promise.resolve();
  }
}

interface RefreshCall {
  readonly refreshToken: string;
  readonly clientSecret: string | undefined;
}

interface StubBehavior {
  refresh?: (call: number) => Promise<TokenSet>;
  exchange?: () => Promise<TokenSet>;
  revoke?: () => Promise<void>;
}

function createStubOAuth(behavior: StubBehavior): {
  oauth: ShikimoriOAuth;
  refreshCalls: RefreshCall[];
  exchangeCalls: { code: string; redirectUri: string; codeVerifier: string }[];
  revokeCalls: { token: string }[];
} {
  const refreshCalls: RefreshCall[] = [];
  const exchangeCalls: { code: string; redirectUri: string; codeVerifier: string }[] = [];
  const revokeCalls: { token: string }[] = [];
  const oauth = {
    beginAuthorization(request: {
      clientId: string;
      redirectUri: string;
      scopes: readonly string[];
    }) {
      return {
        url: 'http://127.0.0.1:8500/oauth/authorize?state=stub-state',
        state: 'stub-state',
        codeVerifier: 'stub-code-verifier',
        codeChallenge: 'stub-code-challenge',
        redirectUri: request.redirectUri,
        scopes: request.scopes,
      };
    },
    // Лёгкая имитация разбора колбэка: код из URL или OOB, сверка state
    async completeAuthorization(
      pending: { state: string; redirectUri: string; codeVerifier: string },
      input: { callbackUrl: string } | { code: string },
      _credentials: unknown,
    ): Promise<TokenSet> {
      const code =
        'code' in input ? input.code : (new URL(input.callbackUrl).searchParams.get('code') ?? '');
      const state =
        'code' in input ? pending.state : new URL(input.callbackUrl).searchParams.get('state');
      if (code === '' || state !== pending.state) {
        throw new ShikimoriOAuthError({ kind: 'state_mismatch', temporary: false });
      }
      exchangeCalls.push({
        code,
        redirectUri: pending.redirectUri,
        codeVerifier: pending.codeVerifier,
      });
      return behavior.exchange ? behavior.exchange() : Promise.resolve(tokenSet());
    },
    async refreshToken(params: { refreshToken: string; clientSecret?: string }): Promise<TokenSet> {
      refreshCalls.push({
        refreshToken: params.refreshToken,
        clientSecret: params.clientSecret,
      });
      if (behavior.refresh === undefined) {
        return Promise.resolve(tokenSet());
      }
      return behavior.refresh(refreshCalls.length);
    },
    async revoke(params: { token: string }): Promise<void> {
      revokeCalls.push({ token: params.token });
      return behavior.revoke ? behavior.revoke() : Promise.resolve();
    },
  };
  return { oauth: oauth as unknown as ShikimoriOAuth, refreshCalls, exchangeCalls, revokeCalls };
}

function createAuth(
  stub: { oauth: ShikimoriOAuth },
  store: TokenStore,
  options: {
    credentials?: { clientId: string; clientSecret?: string };
    refreshSkewMs?: number;
    refreshRecovery?: 'none' | 'confidential';
  } = {},
  events: ShikimoriEvent[] = [],
): ShikimoriAuth {
  return new ShikimoriAuth({
    oauth: stub.oauth,
    credentials: options.credentials ?? { clientId: 'test-client-id' },
    tokenStore: store,
    ...(options.refreshSkewMs === undefined ? {} : { refreshSkewMs: options.refreshSkewMs }),
    ...(options.refreshRecovery === undefined ? {} : { refreshRecovery: options.refreshRecovery }),
    onEvent: (event) => events.push(event),
  });
}

test('U19: N parallel refresh() calls produce exactly one oauth refresh', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const gate = deferred<TokenSet>();
  const stub = createStubOAuth({ refresh: () => gate.promise });
  const events: ShikimoriEvent[] = [];
  const auth = createAuth(stub, store, {}, events);

  const callers = Promise.all([
    auth.refresh(),
    auth.refresh(),
    auth.refresh(),
    auth.refresh(),
    auth.refresh(),
  ]);
  await flush();
  assert.equal(stub.refreshCalls.length, 1);
  assert.equal(store.loads, 1);

  gate.resolve(tokenSet({ accessToken: 'access-2', refreshToken: 'refresh-2' }));
  assert.deepEqual(await callers, ['access-2', 'access-2', 'access-2', 'access-2', 'access-2']);
  assert.equal(store.saves.length, 1);
  assert.equal(auth.currentAccessToken, 'access-2');
  assert.equal(auth.status, 'authorized');
  assert.deepEqual(
    events.map((event) => event.type),
    ['auth_refresh_start', 'auth_refresh_end'],
  );
});

test('U19: new tokens are saved to the store before refresh() resolves', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const gate = deferred<TokenSet>();
  const saveGate = deferred<void>();
  store.holdSave(saveGate.promise);
  const stub = createStubOAuth({ refresh: () => gate.promise });
  const auth = createAuth(stub, store);

  const pending = auth.refresh();
  let state = 'pending';
  void pending.then(
    () => {
      state = 'resolved';
    },
    () => {
      state = 'rejected';
    },
  );
  await flush();
  gate.resolve(tokenSet({ accessToken: 'access-2', refreshToken: 'refresh-2' }));
  await flush();
  // save удерживается промисом хранилища: резолв refresh ждёт его
  assert.equal(store.saveStarted, 1);
  assert.equal(state, 'pending');

  saveGate.resolve();
  await flush();
  assert.equal(state, 'resolved');
  assert.equal(store.saves.length, 1);
  assert.equal(await pending, 'access-2');
});

test('U19: temporary refresh failure keeps tokens untouched (AUTH-3)', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ accessToken: 'access-1', refreshToken: 'refresh-1' }));
  const failure = new ShikimoriOAuthError({ kind: 'server_error', temporary: true });
  const stub = createStubOAuth({ refresh: () => Promise.reject(failure) });
  const events: ShikimoriEvent[] = [];
  const auth = createAuth(stub, store, {}, events);

  const caught = await auth.refresh().then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.equal(caught, failure);
  assert.equal(store.saves.length, 0);
  assert.equal(store.clears, 0);
  assert.equal(auth.currentAccessToken, 'access-1');
  assert.equal(auth.status, 'authorized');
  const end = events.findLast((event) => event.type === 'auth_refresh_end');
  assert.deepEqual(end, { type: 'auth_refresh_end', ok: false, kind: 'server_error' });
});

test('U19: invalid_grant clears the store and rejects every waiter with reauthRequired', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const stub = createStubOAuth({
    refresh: () =>
      Promise.reject(new ShikimoriOAuthError({ kind: 'reauth_required', temporary: false })),
  });
  const events: ShikimoriEvent[] = [];
  const auth = createAuth(stub, store, {}, events);

  const settled = await Promise.allSettled([auth.refresh(), auth.refresh(), auth.refresh()]);
  for (const outcome of settled) {
    assert.equal(outcome.status, 'rejected');
    assert.ok(outcome.reason instanceof ShikimoriAuthError);
    assert.equal(outcome.reason.reauthRequired, true);
  }
  assert.equal(stub.refreshCalls.length, 1);
  assert.equal(store.clears, 1);
  assert.equal(auth.status, 'reauth_required');
  assert.equal(auth.tokens, null);
  // событие reauth_required — один раз на переход
  assert.equal(events.filter((event) => event.type === 'reauth_required').length, 1);
  assert.equal(events.filter((event) => event.type === 'auth_refresh_start').length, 1);
});

test('U20: proactive refresh when expiresAt − now < refreshSkewMs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecordingStore();
  store.seed(tokenSet({ accessToken: 'stale', refreshToken: 'refresh-1', expiresAt: 30_000 }));
  const stub = createStubOAuth({
    refresh: () => Promise.resolve(tokenSet({ accessToken: 'fresh', expiresAt: 10_000_000 })),
  });
  const auth = createAuth(stub, store);

  assert.equal(await auth.getAccessToken(), 'fresh');
  assert.equal(stub.refreshCalls.length, 1);
  assert.equal(auth.currentAccessToken, 'fresh');
});

test('U20: no refresh when the expiry margin is sufficient', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecordingStore();
  store.seed(
    tokenSet({ accessToken: 'fresh-enough', refreshToken: 'refresh-1', expiresAt: 120_000 }),
  );
  const stub = createStubOAuth({
    refresh: () => Promise.resolve(tokenSet({ accessToken: 'renewed' })),
  });
  const auth = createAuth(stub, store);

  assert.equal(await auth.getAccessToken(), 'fresh-enough');
  assert.equal(stub.refreshCalls.length, 0);
});

test('U20: expiresAt null — no proactive refresh', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ accessToken: 'no-expiry', refreshToken: 'refresh-1', expiresAt: null }));
  const stub = createStubOAuth({
    refresh: () => Promise.resolve(tokenSet({ accessToken: 'renewed' })),
  });
  const auth = createAuth(stub, store);

  assert.equal(await auth.getAccessToken(), 'no-expiry');
  assert.equal(stub.refreshCalls.length, 0);
});

test('U21: recovery window — confidential client, no server response, within 30 s, one retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const stub = createStubOAuth({
    refresh: (call) =>
      call === 1
        ? Promise.reject(networkError())
        : Promise.resolve(tokenSet({ accessToken: 'access-2', refreshToken: 'refresh-2' })),
  });
  const auth = createAuth(stub, store, { credentials: { clientId: 'cid', clientSecret: 'sec' } });

  assert.equal(await auth.refresh(), 'access-2');
  assert.equal(stub.refreshCalls.length, 2);
  // повтор — с тем же refresh_token
  assert.deepEqual(
    stub.refreshCalls.map((call) => call.refreshToken),
    ['refresh-1', 'refresh-1'],
  );
  assert.equal(store.saves.length, 1);
});

test('U21: timeout without response is recoverable too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  let calls = 0;
  const stub = createStubOAuth({
    refresh: () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new ShikimoriOAuthError({ kind: 'timeout', temporary: true }))
        : Promise.resolve(tokenSet({ accessToken: 'access-2', refreshToken: 'refresh-2' }));
    },
  });
  const auth = createAuth(stub, store, { credentials: { clientId: 'cid', clientSecret: 'sec' } });

  assert.equal(await auth.refresh(), 'access-2');
  assert.equal(stub.refreshCalls.length, 2);
});

test('U21: later than 30 s from the request start — no retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const stub = createStubOAuth({
    refresh: () => {
      // отказ приходит за пределами окна восстановления
      t.mock.timers.tick(30_001);
      return Promise.reject(networkError());
    },
  });
  const auth = createAuth(stub, store, { credentials: { clientId: 'cid', clientSecret: 'sec' } });

  const caught = await auth.refresh().then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.ok(caught instanceof ShikimoriOAuthError);
  assert.equal(caught.kind, 'network_error');
  assert.equal(stub.refreshCalls.length, 1);
  assert.equal(auth.status, 'authorized');
});

test('U21: public client, server error response and refreshRecovery none — no retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // публичный клиент: окно восстановления выключено по умолчанию
  const publicStore = new RecordingStore();
  publicStore.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const publicStub = createStubOAuth({ refresh: () => Promise.reject(networkError()) });
  const publicAuth = createAuth(publicStub, publicStore);
  await assert.rejects(publicAuth.refresh());
  assert.equal(publicStub.refreshCalls.length, 1);

  // ответ сервера с ошибкой: повтора нет даже у конфиденциального клиента
  const serverStore = new RecordingStore();
  serverStore.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const serverStub = createStubOAuth({
    refresh: () =>
      Promise.reject(new ShikimoriOAuthError({ kind: 'reauth_required', temporary: false })),
  });
  const serverAuth = createAuth(serverStub, serverStore, {
    credentials: { clientId: 'cid', clientSecret: 'sec' },
  });
  await assert.rejects(serverAuth.refresh());
  assert.equal(serverStub.refreshCalls.length, 1);

  // явный refreshRecovery: 'none'
  const disabledStore = new RecordingStore();
  disabledStore.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const disabledStub = createStubOAuth({ refresh: () => Promise.reject(networkError()) });
  const disabledAuth = createAuth(disabledStub, disabledStore, {
    credentials: { clientId: 'cid', clientSecret: 'sec' },
    refreshRecovery: 'none',
  });
  await assert.rejects(disabledAuth.refresh());
  assert.equal(disabledStub.refreshCalls.length, 1);
});

test('U32: fresh provider is anonymous, empty store gives null and single load', async () => {
  const store = new RecordingStore();
  const stub = createStubOAuth({});
  const auth = createAuth(stub, store);

  assert.equal(auth.status, 'anonymous');
  assert.equal(auth.currentAccessToken, null);
  assert.equal(await auth.getAccessToken(), null);
  assert.equal(store.loads, 1);
  assert.equal(stub.refreshCalls.length, 0);
  // повторный вызов не перечитывает хранилище
  await auth.getAccessToken();
  assert.equal(store.loads, 1);
});

test('U32: completeAuthorization saves to the store before resolving, status authorized', async () => {
  const store = new RecordingStore();
  const saveGate = deferred<void>();
  store.holdSave(saveGate.promise);
  const stub = createStubOAuth({
    exchange: () =>
      Promise.resolve(tokenSet({ accessToken: 'access-new', refreshToken: 'refresh-new' })),
  });
  const auth = createAuth(stub, store);
  const pending = auth.beginAuthorization({
    redirectUri: 'http://127.0.0.1:8500/login',
    scopes: ['user_rates'],
  });

  const completing = auth.completeAuthorization(pending, {
    callbackUrl: `http://127.0.0.1:8500/login?code=test-auth-code&state=${pending.state}`,
  });
  let state = 'pending';
  void completing.then(
    () => {
      state = 'resolved';
    },
    () => {
      state = 'rejected';
    },
  );
  await flush();
  assert.equal(stub.exchangeCalls.length, 1);
  assert.equal(stub.exchangeCalls[0]?.code, 'test-auth-code');
  assert.equal(store.saveStarted, 1);
  assert.equal(state, 'pending');
  saveGate.resolve();
  const tokens = await completing;
  assert.equal(state, 'resolved');
  assert.equal(tokens.accessToken, 'access-new');
  assert.equal(store.saves.length, 1);
  assert.equal(auth.status, 'authorized');
  // после authorize хранилище уже известно: повторной загрузки нет
  await auth.getAccessToken();
  assert.equal(store.loads, 0);
});

test('U32: revoke() waits for other operations, revokes refresh_token, clears the store', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const gate = deferred<TokenSet>();
  const stub = createStubOAuth({ refresh: () => gate.promise });
  const auth = createAuth(stub, store);

  const refreshing = auth.refresh();
  const revoking = auth.revoke();
  await flush();
  // revoke ждёт завершения refresh
  assert.equal(stub.revokeCalls.length, 0);
  gate.resolve(tokenSet({ accessToken: 'access-2', refreshToken: 'refresh-2' }));
  await refreshing;
  await revoking;
  // отозван refresh_token (RFC 7009), не access_token
  assert.deepEqual(stub.revokeCalls, [{ token: 'refresh-2' }]);
  assert.equal(store.clears, 1);
  assert.equal(auth.status, 'anonymous');
  assert.equal(auth.tokens, null);
  assert.equal(await auth.getAccessToken(), null);
});

test('U32: revoke falls back to access_token without a refresh token', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ accessToken: 'access-only' }));
  const stub = createStubOAuth({});
  const auth = createAuth(stub, store);

  await auth.revoke();
  assert.deepEqual(stub.revokeCalls, [{ token: 'access-only' }]);
  assert.equal(auth.status, 'anonymous');
  assert.equal(store.clears, 1);
});

test('U32: revoke with an empty store clears state and skips the network call', async () => {
  const store = new RecordingStore();
  const stub = createStubOAuth({});
  const auth = createAuth(stub, store);

  await auth.revoke();
  assert.equal(stub.revokeCalls.length, 0);
  assert.equal(stub.refreshCalls.length, 0);
  assert.equal(store.clears, 1);
  assert.equal(auth.status, 'anonymous');
});

test('U32: reauth_required → authorized after a new authorization; getAccessToken null meanwhile', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const refreshResult: Promise<TokenSet> = Promise.reject(
    new ShikimoriOAuthError({ kind: 'reauth_required', temporary: false }),
  );
  let exchangeResult: TokenSet = tokenSet();
  const stub = createStubOAuth({
    refresh: () => refreshResult,
    exchange: () => Promise.resolve(exchangeResult),
  });
  const auth = createAuth(stub, store);

  await assert.rejects(auth.refresh(), ShikimoriAuthError);
  assert.equal(auth.status, 'reauth_required');
  assert.equal(await auth.getAccessToken(), null);

  const pending = auth.beginAuthorization({
    redirectUri: 'http://127.0.0.1:8500/login',
    scopes: [],
  });
  exchangeResult = tokenSet({
    accessToken: 'access-new',
    refreshToken: 'refresh-new',
    expiresAt: Date.now() + 3_600_000,
  });
  const tokens = await auth.completeAuthorization(pending, { code: 'test-auth-code' });
  assert.equal(tokens.accessToken, 'access-new');
  assert.equal(auth.status, 'authorized');
  assert.equal(await auth.getAccessToken(), 'access-new');
});

test('U34: the caller signal aborts only the waiter, the shared refresh continues', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const gate = deferred<TokenSet>();
  const stub = createStubOAuth({ refresh: () => gate.promise });
  const auth = createAuth(stub, store);

  const controller = new AbortController();
  const aborted = auth.refresh({ signal: controller.signal });
  const patient = auth.refresh();
  await flush();
  assert.equal(stub.refreshCalls.length, 1);

  controller.abort();
  await assert.rejects(aborted);
  gate.resolve(tokenSet({ accessToken: 'access-2', refreshToken: 'refresh-2' }));
  assert.equal(await patient, 'access-2');
  assert.equal(stub.refreshCalls.length, 1);
  assert.equal(auth.currentAccessToken, 'access-2');
});

test('U34: the caller signal does not cancel the shared store load', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ accessToken: 'access-1', refreshToken: 'refresh-1' }));
  const loadGate = deferred<void>();
  store.holdLoad(loadGate.promise);
  const stub = createStubOAuth({});
  const auth = createAuth(stub, store);

  const controller = new AbortController();
  const aborted = auth.getAccessToken({ signal: controller.signal });
  await flush();
  assert.equal(store.loads, 1);

  controller.abort();
  await assert.rejects(aborted);
  // загрузка хранилища продолжается без сигнала вызывающего
  loadGate.resolve();
  assert.equal(await auth.getAccessToken(), 'access-1');
  assert.equal(store.loads, 1);
});

test('A1: completed waits detach their abort listeners from the signal', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1', expiresAt: Date.now() + 3_600_000 }));
  const stub = createStubOAuth({});
  const auth = createAuth(stub, store);
  const controller = new AbortController();
  for (let index = 0; index < 10; index += 1) {
    await auth.getAccessToken({ signal: controller.signal });
  }
  // каждый завершённый вызов снимает свой слушатель: утечки нет
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);

  // ранее прерванный сигнал слушателей не оставляет
  const aborted = new AbortController();
  aborted.abort();
  await auth.getAccessToken({ signal: aborted.signal }).then(
    () => undefined,
    () => undefined,
  );
  assert.equal(getEventListeners(aborted.signal, 'abort').length, 0);
});

test('A2: failing token store save still publishes auth_refresh_end { ok: false }', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const failure = new Error('disk full');
  store.saveFailure = failure;
  const stub = createStubOAuth({
    refresh: () =>
      Promise.resolve(tokenSet({ accessToken: 'access-2', refreshToken: 'refresh-2' })),
  });
  const events: ShikimoriEvent[] = [];
  const auth = createAuth(stub, store, {}, events);

  const caught = await auth.refresh().then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.equal(caught, failure);
  // пара start/end сходится и при неудачном сохранении
  assert.deepEqual(
    events.map((event) => event.type),
    ['auth_refresh_start', 'auth_refresh_end'],
  );
  const end = events[1];
  assert.deepEqual(end, { type: 'auth_refresh_end', ok: false });
});

// Реальный ShikimoriOAuth (не стаб): отказ должен дойти до машины состояний
// через разбор ответа и затирание секретов
test('L1: lone surrogate in the stored refresh token still ends in reauth_required', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'rt\uD800' }));
  const oauth = new ShikimoriOAuth({
    userAgent: 'oauth-auth-test/0',
    fetch: () =>
      Promise.resolve(
        new Response('{"error":"invalid_grant","error_description":"grant is gone"}', {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      ),
  });
  const auth = new ShikimoriAuth({
    oauth,
    credentials: { clientId: 'cid', clientSecret: 'sec' },
    tokenStore: store,
  });
  try {
    const caught = await auth.refresh().then(
      () => undefined,
      (error: unknown) => error,
    );
    // invalid_grant доходит как reauth_required, а не перекрашивается в
    // unexpected_status чужой ошибкой затирания секретов
    assert.ok(caught instanceof ShikimoriAuthError);
    assert.equal(caught.reauthRequired, true);
    assert.equal(store.clears, 1);
    assert.equal(auth.status, 'reauth_required');
    assert.equal(await store.load(), null);
  } finally {
    oauth.close();
  }
});

test('I4: mutating the credentials object after construction does not change requests', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const stub = createStubOAuth({});
  const credentials: { clientId: string; clientSecret?: string | undefined } = {
    clientId: 'cid',
    clientSecret: 'sec',
  };
  const auth = new ShikimoriAuth({
    oauth: stub.oauth,
    credentials,
    tokenStore: store,
    refreshRecovery: 'confidential',
  });
  credentials.clientSecret = undefined;

  await auth.refresh();
  assert.deepEqual(
    stub.refreshCalls.map((call) => call.clientSecret),
    ['sec'],
  );
});

test('N4: tokens getter returns an immutable copy', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const stub = createStubOAuth({});
  const auth = createAuth(stub, store);
  await auth.getAccessToken();

  const tokens = auth.tokens;
  assert.ok(tokens !== null);
  assert.equal(Object.isFrozen(tokens), true);
  try {
    (tokens as { accessToken: string }).accessToken = 'mutated';
  } catch {
    // замороженная копия: присваивание отклоняется — это и есть контракт
  }
  assert.equal(auth.currentAccessToken, 'access-1');
  // два последовательных чтения — разные экземпляры копий
  assert.notEqual(auth.tokens, auth.tokens);
});

test('N4: completeAuthorization returns a frozen copy, not the stored instance', async () => {
  const store = new RecordingStore();
  const stub = createStubOAuth({});
  const auth = createAuth(stub, store);
  const pending = auth.beginAuthorization({
    redirectUri: 'http://127.0.0.1:8500/login',
    scopes: [],
  });
  const tokens = await auth.completeAuthorization(pending, { code: 'test-auth-code' });
  assert.equal(Object.isFrozen(tokens), true);
  assert.deepEqual(tokens, auth.tokens);
  assert.notEqual(tokens, auth.tokens);
  try {
    (tokens as { accessToken: string }).accessToken = 'mutated';
  } catch {
    // замороженная копия: присваивание отклоняется — это и есть контракт
  }
  assert.equal(auth.currentAccessToken, 'access-1');
});

test('N5: completeAuthorization passes a credentials copy to oauth', async () => {
  const store = new RecordingStore();
  const stub = createStubOAuth({ refresh: () => Promise.resolve(tokenSet()) });
  const stubOAuth = stub.oauth as unknown as {
    completeAuthorization: (
      pending: unknown,
      input: unknown,
      credentials: { clientSecret?: string },
    ) => Promise<TokenSet>;
  };
  stubOAuth.completeAuthorization = (_pending, _input, credentials) => {
    credentials.clientSecret = 'injected';
    return Promise.resolve(tokenSet({ refreshToken: 'refresh-1' }));
  };
  const auth = createAuth(stub, store, {
    credentials: { clientId: 'cid', clientSecret: 'sec' },
  });
  const pending = auth.beginAuthorization({
    redirectUri: 'http://127.0.0.1:8500/login',
    scopes: [],
  });
  await auth.completeAuthorization(pending, { code: 'test-auth-code' });
  await auth.refresh();
  assert.deepEqual(
    stub.refreshCalls.map((call) => call.clientSecret),
    ['sec'],
  );
});

test('U32: revoke() rejects with the original error after local cleanup, retry resolves', async () => {
  const store = new RecordingStore();
  store.seed(tokenSet({ refreshToken: 'refresh-1' }));
  const failure = new ShikimoriOAuthError({ kind: 'network_error', temporary: true });
  const stub = createStubOAuth({ revoke: () => Promise.reject(failure) });
  const auth = createAuth(stub, store);

  const caught = await auth.revoke().then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.equal(caught, failure);
  // fail-closed: состояние и хранилище очищены до проброса ошибки
  assert.equal(store.clears, 1);
  assert.equal(auth.status, 'anonymous');
  assert.equal(auth.tokens, null);

  // повторный вызов на пустом хранилище резолвится без сети
  await auth.revoke();
  assert.equal(stub.revokeCalls.length, 1);
  assert.equal(store.clears, 2);
  assert.equal(auth.status, 'anonymous');
});
