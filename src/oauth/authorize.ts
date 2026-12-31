// redirect_uri уходит в обмен кода точной строкой без нормализации, state
// сверяется постоянным временем.

import { ShikimoriArgumentError, ShikimoriOAuthError } from '../errors.ts';
import { createPkcePair, createState, safeEqualValues } from './pkce.ts';

/** Scope Шикимори: первые три — самостоятельно, прочие — по запросу. */
export type ShikimoriScope =
  | 'user_rates'
  | 'comments'
  | 'topics'
  | 'email'
  | 'messages'
  | 'content'
  | 'clubs'
  | 'friends'
  | 'ignores';

export const SHIKIMORI_SCOPES = {
  userRates: 'user_rates',
  comments: 'comments',
  topics: 'topics',
  email: 'email',
  messages: 'messages',
  content: 'content',
  clubs: 'clubs',
  friends: 'friends',
  ignores: 'ignores',
} as const;

/** Начатая авторизация: PKCE и state свежие, колбэк сверяется с ними. */
export interface PendingAuthorization {
  readonly url: string;
  readonly state: string;
  readonly codeVerifier: string;
  readonly codeChallenge: string;
  readonly redirectUri: string;
  readonly scopes: readonly string[];
}

/** Ввод завершения авторизации: URL колбэка или код, введённый вручную (OOB). */
export type AuthorizationCallbackInput = { callbackUrl: string } | { code: string };

function assertNonEmptyString(value: unknown, name: string): void {
  if (typeof value !== 'string' || value === '') {
    throw new ShikimoriArgumentError({}, `Invalid argument: ${name}`);
  }
}

/** Собирает URL `GET {base}/oauth/authorize` с S256-challenge. */
export function buildAuthorizeUrl(params: {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  state: string;
  codeChallenge: string;
}): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: params.scopes.join(' '),
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${params.baseUrl}/oauth/authorize?${query.toString()}`;
}

/**
 * Новая авторизация: генерирует PKCE-пару и state, возвращает Pending.
 * Синхронно, без I/O.
 */
export function createPendingAuthorization(request: {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
}): PendingAuthorization {
  assertNonEmptyString(request.baseUrl, 'baseUrl');
  assertNonEmptyString(request.clientId, 'clientId');
  assertNonEmptyString(request.redirectUri, 'redirectUri');
  // Проверка через unknown: Array.isArray сузил бы scopes до any[]
  const rawScopes: unknown = request.scopes;
  if (
    !Array.isArray(rawScopes) ||
    rawScopes.some((scope) => typeof scope !== 'string' || scope === '')
  ) {
    throw new ShikimoriArgumentError({}, 'Invalid argument: scopes');
  }
  const { codeVerifier, codeChallenge } = createPkcePair();
  const state = createState();
  return {
    url: buildAuthorizeUrl({
      baseUrl: request.baseUrl,
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      scopes: request.scopes,
      state,
      codeChallenge,
    }),
    state,
    codeVerifier,
    codeChallenge,
    redirectUri: request.redirectUri,
    scopes: [...request.scopes],
  };
}

/**
 * Разбор колбэка: сначала сверяется state (доверять параметрам колбэка можно
 * только после сверки), затем `error=access_denied`, затем извлекается code.
 * Ввод `{ code }` (OOB) проходит без сверки — код вводит сам пользователь.
 * Ошибки разбора не несут `url`: URL колбэка атакуем и для custom scheme не
 * даёт осмысленного origin.
 */
export function parseAuthorizationCallback(
  pending: PendingAuthorization,
  input: AuthorizationCallbackInput,
): { code: string } {
  if ('callbackUrl' in input) {
    assertNonEmptyString(input.callbackUrl, 'callbackUrl');
    let callback: URL;
    try {
      callback = new URL(input.callbackUrl);
    } catch {
      throw new ShikimoriArgumentError({}, 'Invalid argument: callbackUrl');
    }
    const returnedState = callback.searchParams.get('state') ?? '';
    if (!safeEqualValues(pending.state, returnedState)) {
      throw new ShikimoriOAuthError({ kind: 'state_mismatch', temporary: false });
    }
    const error = callback.searchParams.get('error');
    if (error === 'access_denied') {
      throw new ShikimoriOAuthError({ kind: 'access_denied', temporary: false });
    }
    const code = callback.searchParams.get('code');
    if (code === null || code === '') {
      // код ошибки — только строчный идентификатор, прочее отбрасывается
      throw new ShikimoriOAuthError({
        kind: 'rejected',
        temporary: false,
        ...(error !== null && /^[a-z_]{1,64}$/.test(error) ? { oauthError: error } : {}),
      });
    }
    return { code };
  }
  assertNonEmptyString(input.code, 'code');
  return { code: input.code };
}
