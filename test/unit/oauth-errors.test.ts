// U18 (§6.1): разбор TokenSet (expiresAt, null без expires_in) и соответствие
// ответов OAuth → ShikimoriOAuthError по таблице §5.10 — из JSON-тела, только из
// заголовка WWW-Authenticate, ни того ни другого. Все 12 kind, флаги temporary.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ShikimoriInvalidResponseError,
  ShikimoriNetworkError,
  ShikimoriTimeoutError,
} from '../../src/errors.ts';
import {
  oauthErrorFromResponse,
  oauthErrorFromThrown,
  parseTokenSet,
  redactSecrets,
} from '../../src/oauth/errors.ts';

const CONTEXT = { url: 'http://127.0.0.1:1/oauth/token', attempts: 1 } as const;

function classify(
  body: string,
  status: number,
  grant: 'authorization_code' | 'refresh_token' | 'revoke' = 'refresh_token',
  headers: Readonly<Record<string, string>> = {},
): ReturnType<typeof oauthErrorFromResponse> {
  return oauthErrorFromResponse({
    grant,
    status,
    headers: new Headers(headers),
    text: body,
    now: 0,
    context: CONTEXT,
  });
}

test('U18: TokenSet parsing — expiresAt from server clock, null without expires_in', () => {
  const set = parseTokenSet(
    '{"access_token":"at","token_type":"Bearer","expires_in":86400,"scope":"user_rates","created_at":1798761600,"refresh_token":"rt"}',
    CONTEXT,
  );
  assert.deepEqual(set, {
    accessToken: 'at',
    tokenType: 'Bearer',
    scope: 'user_rates',
    refreshToken: 'rt',
    expiresAt: (1798761600 + 86400) * 1000,
  });

  const withoutExpiry = parseTokenSet(
    '{"access_token":"at","token_type":"Bearer","scope":"","created_at":1798761600}',
    CONTEXT,
  );
  assert.equal(withoutExpiry.expiresAt, null);
  assert.equal(withoutExpiry.refreshToken, undefined);

  // RFC 6750: тип токена регистронезависим
  const lowerType = parseTokenSet('{"access_token":"at","token_type":"bearer"}', CONTEXT);
  assert.equal(lowerType.tokenType, 'Bearer');
  assert.equal(lowerType.scope, '');

  // AUTH-7: нет кастомного toJSON — сериализация хранилища потребителя работает
  assert.equal(typeof (set as { toJSON?: unknown }).toJSON, 'undefined');
  assert.deepEqual(JSON.parse(JSON.stringify(set)), {
    accessToken: 'at',
    tokenType: 'Bearer',
    scope: 'user_rates',
    refreshToken: 'rt',
    expiresAt: (1798761600 + 86400) * 1000,
  });
});

test('U18: 2xx body of the wrong shape is invalid_response', () => {
  for (const body of [
    'not json at all',
    '[1,2,3]',
    '{"token_type":"Bearer"}',
    '{"access_token":42}',
    '{"access_token":"at","expires_in":"soon"}',
    '{"access_token":"at","expires_in":10}',
    '{"access_token":"at","token_type":"mac"}',
    // B2: токен вне b64token RFC 6750 (CR/LF/NUL/пробел) не доходит до заголовка
    '{"access_token":"at\\r\\nX-Injected: 1","token_type":"Bearer"}',
    '{"access_token":"at\\u0000evil","token_type":"Bearer"}',
    '{"access_token":"has space","token_type":"Bearer"}',
    // C3: неположительное и дробное expires_in ломают заблаговременный refresh
    '{"access_token":"at","expires_in":-86400,"created_at":1798761600}',
    '{"access_token":"at","expires_in":1.5,"created_at":1798761600}',
    '{"access_token":"at","expires_in":0,"created_at":1798761600}',
    // I1: верхняя граница длины токена
    `{"access_token":"${'a'.repeat(8193)}","token_type":"Bearer","scope":""}`,
  ]) {
    assert.throws(
      () => parseTokenSet(body, CONTEXT),
      (error: unknown) => {
        assert.ok(error instanceof Error, `body: ${body}`);
        assert.equal((error as { kind?: string }).kind, 'invalid_response');
        return true;
      },
      `body: ${body}`,
    );
  }
});

test('C3: upper bound for expires_in is not imposed', () => {
  // верхняя граница не задаётся: огромное значение остаётся валидным
  const set = parseTokenSet(
    '{"access_token":"at","token_type":"Bearer","expires_in":1e308,"created_at":1}',
    CONTEXT,
  );
  assert.equal(set.expiresAt, Infinity);
});

test('I1: access token of exactly 8192 characters is still valid', () => {
  const set = parseTokenSet(
    `{"access_token":"${'a'.repeat(8192)}","token_type":"Bearer","scope":""}`,
    CONTEXT,
  );
  assert.equal(set.accessToken.length, 8192);
});

test('L1: refresh_token with control characters or lone surrogates is invalid_response', () => {
  for (const body of [
    '{"access_token":"at","token_type":"Bearer","refresh_token":"rt\\r\\nX-Injected: 1"}',
    '{"access_token":"at","token_type":"Bearer","refresh_token":"rt\\u0000evil"}',
    '{"access_token":"at","token_type":"Bearer","refresh_token":"rt\\uD800"}',
  ]) {
    assert.throws(
      () => parseTokenSet(body, CONTEXT),
      (error: unknown) => {
        assert.equal((error as { kind?: string }).kind, 'invalid_response', `body: ${body}`);
        return true;
      },
      `body: ${body}`,
    );
  }
  // спаренные суррогаты (эмодзи) валидны
  const set = parseTokenSet(
    '{"access_token":"at","token_type":"Bearer","refresh_token":"rt\\ud83d\\ude00"}',
    CONTEXT,
  );
  assert.equal(set.refreshToken, 'rt😀');
});

test('L1: redactSecrets survives a lone surrogate in the secret', () => {
  const secret = 'rt\uD800';
  // URIError от encodeURIComponent на непарном суррогате не должен ломать машину
  // состояний: raw-вариант затирается строковой заменой, well-formed — кодировками
  assert.equal(redactSecrets(`saw ${secret} end`, [secret]), 'saw [REDACTED] end');
  assert.equal(redactSecrets('saw rt\uFFFD x', [secret]), 'saw [REDACTED] x');
  assert.equal(redactSecrets('no secrets here', [secret]), 'no secrets here');
});

test('I3: invisible and formatting Unicode is stripped from server text', () => {
  const error = classify(
    '{"error":"invalid_request","error_description":"a\u00adb\u200bc\u200dd\u2028e\u2029f\u202eg\u2066h\u2069i\ufeffj\u{e0041}k"}',
    400,
  );
  assert.equal(error.errorDescription, 'abcdefghijk');
});

test('I3: truncation at 512 keeps surrogate pairs whole', () => {
  const error = classify(
    `{"error":"invalid_request","error_description":"${'a'.repeat(511)}\u{1F600}"}`,
    400,
  );
  const description = error.errorDescription ?? '';
  assert.ok(description.isWellFormed(), 'description must not end in a lone surrogate');
  assert.equal([...description].length, 512);
});

test('N2: bidi and annotation Cf controls from the full Unicode sweep are stripped', () => {
  const error = classify(
    '{"error":"invalid_request","error_description":"a\u0600b\u061Cc\uFFF9d\u08E2e\u180Ef"}',
    400,
  );
  assert.equal(error.errorDescription, 'abcdef');
});

test('N2: variation selectors and invisible fillers stay in server text', () => {
  const error = classify(
    '{"error":"invalid_request","error_description":"❤\uFE0F x\u034Fy\u3164z\u2800w"}',
    400,
  );
  assert.equal(error.errorDescription, '❤\uFE0F x\u034Fy\u3164z\u2800w');
});

test('N2: a lone surrogate in server text is repaired after filtering', () => {
  const error = classify('{"error":"invalid_request","error_description":"ok\uD800"}', 400);
  assert.equal(error.errorDescription, 'ok\uFFFD');
});

test('N2: 512 code points with a surrogate pair at the boundary stays well-formed', () => {
  const error = classify(
    `{"error":"invalid_request","error_description":"${'a'.repeat(511)}\u{1F600}\uD800"}`,
    400,
  );
  const description = error.errorDescription ?? '';
  assert.ok(description.isWellFormed(), 'description must not end in a lone surrogate');
  assert.equal([...description].length, 512);
});

test('N7: an empty refresh_token in the token body is invalid_response', () => {
  assert.throws(
    () => parseTokenSet('{"access_token":"at","token_type":"Bearer","refresh_token":""}', CONTEXT),
    (error: unknown) => (error as { kind?: string }).kind === 'invalid_response',
  );
});

test('N7: the filtered form of a secret is redacted from server text', () => {
  // фильтр описания вырезает форматные символы: эхо «abcdef» пережило бы затирание
  assert.equal(redactSecrets('saw abcdef end', ['abc\u200Bdef']), 'saw [REDACTED] end');
  // сервер может вернуть percent-кодирование в другом регистре hex
  assert.equal(redactSecrets('saw rt%ef%bf%bd x', ['rt\uD800']), 'saw [REDACTED] x');
  assert.equal(redactSecrets('saw rt%EF%BF%BD x', ['rt\uD800']), 'saw [REDACTED] x');
  // секрет из одних форматных символов: пустой вариант не затирает весь текст
  assert.equal(redactSecrets('kept text', ['\u200B']), 'kept text');
});

test('U18: 400 invalid_grant on refresh → reauth_required; on code exchange → invalid_grant', () => {
  const body = '{"error":"invalid_grant","error_description":"grant is gone"}';
  const refreshError = classify(body, 400, 'refresh_token');
  assert.equal(refreshError.kind, 'reauth_required');
  assert.equal(refreshError.temporary, false);
  assert.equal(refreshError.oauthError, 'invalid_grant');
  assert.equal(refreshError.errorDescription, 'grant is gone');
  assert.equal(refreshError.status, 400);

  const codeError = classify(body, 400, 'authorization_code');
  assert.equal(codeError.kind, 'invalid_grant');
  assert.equal(codeError.temporary, false);
});

test('U18: 401 → invalid_client (configuration error), not temporary', () => {
  const error = classify('{"error":"invalid_client","error_description":"unknown client"}', 401);
  assert.equal(error.kind, 'invalid_client');
  assert.equal(error.temporary, false);
  assert.equal(error.oauthError, 'invalid_client');
});

test('U18: 400 invalid_request / unsupported_grant_type / unknown codes → rejected', () => {
  for (const code of ['invalid_request', 'unsupported_grant_type', 'invalid_scope', 'whatever']) {
    const error = classify(`{"error":"${code}"}`, 400);
    assert.equal(error.kind, 'rejected', code);
    assert.equal(error.temporary, false, code);
  }
});

test('U18: 429 → rate_limited with raw Retry-After, temporary', () => {
  const error = classify('{"error":"..."}', 429, 'refresh_token', { 'retry-after': '7' });
  assert.equal(error.kind, 'rate_limited');
  assert.equal(error.temporary, true);
  // сырое значение без запаса: запас добавляет планировщик (D-0018)
  assert.equal(error.retryAfterMs, 7_000);
});

test('U18: 5xx → server_error, temporary', () => {
  for (const status of [500, 502, 503]) {
    const error = classify('<html>oops</html>', status);
    assert.equal(error.kind, 'server_error', String(status));
    assert.equal(error.temporary, true, String(status));
  }
});

test('U18: 3xx and other statuses → unexpected_status', () => {
  for (const status of [301, 302, 404, 403]) {
    const error = classify('', status);
    assert.equal(error.kind, 'unexpected_status', String(status));
    assert.equal(error.temporary, false, String(status));
  }
});

test('U18: details come from WWW-Authenticate when the body carries none', () => {
  const error = classify('', 400, 'refresh_token', {
    'www-authenticate':
      'Bearer realm="Doorkeeper", error="invalid_grant", error_description="the grant is invalid"',
  });
  assert.equal(error.oauthError, 'invalid_grant');
  assert.equal(error.errorDescription, 'the grant is invalid');
});

test('A3: WWW-Authenticate quoted-string escapes are unfolded (RFC 7235)', () => {
  const error = classify('', 400, 'refresh_token', {
    'www-authenticate':
      'Bearer realm="Doorkeeper", error="invalid_grant", error_description="grant \\"gone\\" \\\\ sorry"',
  });
  // экранированные кавычки не обрезают значение и разворачиваются
  assert.equal(error.oauthError, 'invalid_grant');
  assert.equal(error.errorDescription, 'grant "gone" \\ sorry');
});

test('B6: control characters, length and code format are enforced on server text', () => {
  const error = classify(
    '{"error":"bad\\r\\nerror","error_description":"line1\\r\\nline2\\u001b[2J\\u0007\\u0000end"}',
    400,
  );
  // код ошибки не проходит фильтр идентификатора — классификация по статусу
  assert.equal(error.oauthError, undefined);
  assert.equal(error.kind, 'rejected');
  assert.equal(error.errorDescription, 'line1line2[2Jend');

  const long = classify(
    `{"error":"invalid_request","error_description":"${'a'.repeat(600)}"}`,
    400,
  );
  assert.equal(long.errorDescription?.length, 512);
  // eslint-disable-next-line no-control-regex -- проверка самого фильтра B6
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(long.errorDescription ?? ''));

  // валидный код проходит без изменений
  assert.equal(
    classify('{"error":"invalid_grant"}', 400, 'refresh_token').oauthError,
    'invalid_grant',
  );
});

test('B3: redactSecrets wipes encoded variants of a secret, not just the raw value', () => {
  const secret = 'p+ss&word="x"\\y%z';
  const percentEncoded = encodeURIComponent(secret);
  assert.notEqual(percentEncoded, secret);
  assert.equal(redactSecrets(`saw ${percentEncoded}`, [secret]), 'saw [REDACTED]');
  // форма URLSearchParams
  const form = new URLSearchParams();
  form.set('v', secret);
  assert.equal(redactSecrets(`saw ${form.toString().slice(2)}`, [secret]), 'saw [REDACTED]');
  // JSON-экранирование
  assert.equal(
    redactSecrets(`saw ${JSON.stringify(secret).slice(1, -1)}`, [secret]),
    'saw [REDACTED]',
  );
  // исходное значение — как раньше
  assert.equal(redactSecrets(`saw ${secret}`, [secret]), 'saw [REDACTED]');
  assert.equal(redactSecrets('no secrets here', [secret]), 'no secrets here');
});

test('U18: neither body nor header — kind still by status, details undefined', () => {
  const error = classify('', 400);
  assert.equal(error.kind, 'rejected');
  assert.equal(error.oauthError, undefined);
  assert.equal(error.errorDescription, undefined);
});

test('U18: JSON body takes precedence over WWW-Authenticate', () => {
  const error = classify('{"error":"invalid_grant"}', 400, 'refresh_token', {
    'www-authenticate': 'Bearer realm="Doorkeeper", error="invalid_request"',
  });
  assert.equal(error.oauthError, 'invalid_grant');
});

test('U18: thrown attempt errors map to network_error/timeout, temporary', () => {
  const networkError = oauthErrorFromThrown(
    new ShikimoriNetworkError({ cause: new Error('ECONNRESET'), url: CONTEXT.url, attempts: 1 }),
    CONTEXT,
  );
  assert.equal(networkError?.kind, 'network_error');
  assert.equal(networkError?.temporary, true);

  const timeoutError = oauthErrorFromThrown(
    new ShikimoriTimeoutError({ cause: undefined, url: CONTEXT.url, attempts: 1 }),
    CONTEXT,
  );
  assert.equal(timeoutError?.kind, 'timeout');
  assert.equal(timeoutError?.temporary, true);
});

test('U18: caller abort and foreign errors are not mapped (API-9)', () => {
  const reason = new Error('caller aborted');
  assert.equal(oauthErrorFromThrown(reason, CONTEXT), undefined);
  assert.equal(oauthErrorFromThrown(new TypeError('client closed'), CONTEXT), undefined);
});

test('N3: a body-limit failure is classified by the status it carries (D-0019)', () => {
  const rateLimited = oauthErrorFromThrown(
    new ShikimoriInvalidResponseError({
      url: CONTEXT.url,
      attempts: 1,
      status: 429,
      retryAfterMs: 2_000,
    }),
    CONTEXT,
  );
  assert.equal(rateLimited?.kind, 'rate_limited');
  assert.equal(rateLimited?.temporary, true);
  assert.equal(rateLimited?.status, 429);
  assert.equal(rateLimited?.retryAfterMs, 2_000);

  const other = oauthErrorFromThrown(
    new ShikimoriInvalidResponseError({ url: CONTEXT.url, attempts: 1, status: 200 }),
    CONTEXT,
  );
  assert.equal(other?.kind, 'invalid_response');
  assert.equal(other?.temporary, false);
});

test('OBS: a secret echo crossing the 512 boundary is redacted before truncation', () => {
  const secret = 'S'.repeat(40);
  const error = oauthErrorFromResponse({
    grant: 'refresh_token',
    status: 400,
    headers: new Headers(),
    text: `{"error":"invalid_request","error_description":"${'x'.repeat(500)}${secret}"}`,
    now: 0,
    context: { ...CONTEXT, secrets: [secret] },
  });
  const description = error.errorDescription ?? '';
  assert.ok(!description.includes('SSS'), `secret fragment leaked: ${description.slice(-16)}`);
  assert.ok([...description].length <= 512);
});

test('U18: all 12 OAuthErrorKind values are produced by the table', () => {
  const kinds = new Set<string>();
  kinds.add(classify('{"error":"invalid_grant"}', 400, 'refresh_token').kind);
  kinds.add(classify('{"error":"invalid_grant"}', 400, 'authorization_code').kind);
  kinds.add(classify('{"error":"invalid_client"}', 401).kind);
  kinds.add(classify('{"error":"invalid_request"}', 400).kind);
  kinds.add('access_denied'); // колбэк: oauth-authorize.test.ts U17
  kinds.add('state_mismatch'); // колбэк: oauth-authorize.test.ts U17
  kinds.add(classify('', 429).kind);
  kinds.add(classify('', 500).kind);
  kinds.add(
    oauthErrorFromThrown(
      new ShikimoriNetworkError({ cause: new Error('x'), url: CONTEXT.url, attempts: 1 }),
      CONTEXT,
    )!.kind,
  );
  kinds.add(
    oauthErrorFromThrown(
      new ShikimoriTimeoutError({ cause: undefined, url: CONTEXT.url, attempts: 1 }),
      CONTEXT,
    )!.kind,
  );
  let invalidResponseKind = '';
  try {
    parseTokenSet('nope', CONTEXT);
  } catch (error) {
    invalidResponseKind = (error as { kind: string }).kind;
  }
  kinds.add(invalidResponseKind);
  kinds.add(classify('', 302).kind);
  assert.deepEqual([...kinds].sort(), [
    'access_denied',
    'invalid_client',
    'invalid_grant',
    'invalid_response',
    'network_error',
    'rate_limited',
    'reauth_required',
    'rejected',
    'server_error',
    'state_mismatch',
    'timeout',
    'unexpected_status',
  ]);
});

test('U18: redactSecrets wipes known secret values from server text', () => {
  assert.equal(
    redactSecrets('rejected rt-1 and cid secret rt-1', ['rt-1']),
    'rejected [REDACTED] and cid secret [REDACTED]',
  );
  // более длинные секреты затираются раньше — вложенный секрет не остаётся
  assert.equal(
    redactSecrets('value abcdef and abc', ['abcdef', 'abc']),
    'value [REDACTED] and [REDACTED]',
  );
  assert.equal(redactSecrets('abc', []), 'abc');
});
