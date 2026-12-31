// U16 (§6.1): PKCE S256 и state — размеры, кодирование URL, точный redirect_uri,
// свежесть на каждую авторизацию. Покрывает AUTH-5, AUTH-6.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { buildAuthorizeUrl, createPendingAuthorization } from '../../src/oauth/authorize.ts';
import { createPkcePair, createState, safeEqualValues } from '../../src/oauth/pkce.ts';

test('U16: code verifier is 43 base64url characters', () => {
  for (let index = 0; index < 8; index += 1) {
    const { codeVerifier } = createPkcePair();
    assert.match(codeVerifier, /^[A-Za-z0-9_-]{43}$/);
  }
});

test('U16: challenge is base64url(sha256(verifier))', () => {
  for (let index = 0; index < 4; index += 1) {
    const { codeVerifier, codeChallenge } = createPkcePair();
    const expected = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
    assert.equal(codeChallenge, expected);
    assert.equal(codeChallenge.length, 43);
  }
});

test('U16: state is 128 bits of base64url and unique per call', () => {
  const states = new Set<string>();
  for (let index = 0; index < 8; index += 1) {
    const state = createState();
    assert.match(state, /^[A-Za-z0-9_-]{22}$/);
    states.add(state);
  }
  assert.equal(states.size, 8);
});

test('U16: authorize URL encodes parameters and scopes as space-separated list', () => {
  const url = buildAuthorizeUrl({
    baseUrl: 'http://127.0.0.1:8500',
    clientId: 'client id+special',
    redirectUri: 'http://127.0.0.1:8500/login',
    scopes: ['user_rates', 'comments'],
    state: 'state-value',
    codeChallenge: 'challenge-value',
  });
  assert.equal(
    url,
    'http://127.0.0.1:8500/oauth/authorize' +
      '?response_type=code' +
      '&client_id=client+id%2Bspecial' +
      '&redirect_uri=http%3A%2F%2F127.0.0.1%3A8500%2Flogin' +
      '&scope=user_rates+comments' +
      '&state=state-value' +
      '&code_challenge=challenge-value' +
      '&code_challenge_method=S256',
  );
  // кодирование — URLSearchParams: разбор возвращает исходные значения
  const parsed = new URL(url).searchParams;
  assert.equal(parsed.get('response_type'), 'code');
  assert.equal(parsed.get('client_id'), 'client id+special');
  assert.equal(parsed.get('scope'), 'user_rates comments');
  assert.equal(parsed.get('code_challenge_method'), 'S256');
});

test('U16: redirect_uri is passed byte-for-byte, without normalization (AUTH-6)', () => {
  for (const redirectUri of [
    'http://localhost:5173/auth/callback/',
    'http://127.0.0.1:8500/login',
    'animemediacenter://oauth/shikimori',
    'https://app.example/callback?next=%2Fplain',
  ]) {
    const url = buildAuthorizeUrl({
      baseUrl: 'https://shikimori.example',
      clientId: 'cid',
      redirectUri,
      scopes: [],
      state: 's',
      codeChallenge: 'c',
    });
    assert.equal(new URL(url).searchParams.get('redirect_uri'), redirectUri);
  }
});

test('U16: PKCE pair and state are regenerated on every authorization', () => {
  const verifiers = new Set<string>();
  const states = new Set<string>();
  for (let index = 0; index < 4; index += 1) {
    const pending = createPendingAuthorization({
      baseUrl: 'http://127.0.0.1:8500',
      clientId: 'cid',
      redirectUri: 'http://127.0.0.1:8500/login',
      scopes: ['topics'],
    });
    verifiers.add(pending.codeVerifier);
    states.add(pending.state);
    // challenge в URL соответствует верификатору pending
    const challengeInUrl = new URL(pending.url).searchParams.get('code_challenge');
    assert.equal(challengeInUrl, pending.codeChallenge);
  }
  assert.equal(verifiers.size, 4);
  assert.equal(states.size, 4);
});

test('U16: safeEqualValues — equal strings, length mismatch does not throw', () => {
  assert.equal(safeEqualValues('abc', 'abc'), true);
  assert.equal(safeEqualValues('abc', 'abd'), false);
  // timingSafeEqual бросает RangeError на разной длине — обёртка обязана вернуть false
  assert.equal(safeEqualValues('abc', 'abcdef'), false);
  assert.equal(safeEqualValues('', ''), true);
  assert.equal(safeEqualValues('abc', ''), false);
});

test('C2: lone surrogates do not collapse to U+FFFD and compare equal', () => {
  // при сравнении UTF-8 обе непарные суррогаты заменились бы на U+FFFD и совпали
  assert.equal(safeEqualValues('\uD800', '\uD801'), false);
  assert.equal(safeEqualValues('\uD800xyz', '\uD801xyz'), false);
  assert.equal(safeEqualValues('\uD800', '\uD800'), true);
  assert.equal(safeEqualValues('a\uD800b', 'a\uD800b'), true);
});
