// Типовые тесты стадии 4 (§6.3): ShikimoriAuth присваиваем AuthProvider,
// client.oauth — ShikimoriOAuth; публичный подпуть "./oauth" типизируется.
// Файл проверяется только `tsc --project test/types/tsconfig.json`, не раннером.

import type { AuthProvider } from '../../src/auth/provider.ts';
import type { AuthStatus } from '../../src/auth/oauth-auth.ts';
import type { TokenSet, TokenStore } from '../../src/auth/token-store.ts';
import type { ShikimoriClient } from '../../src/client.ts';
import type {
  OAuthClientCredentials,
  PendingAuthorization,
  ShikimoriOAuth,
  ShikimoriOAuthOptions,
  ShikimoriScope,
} from '../../src/public/oauth.ts';
import { MemoryTokenStore, SHIKIMORI_SCOPES, ShikimoriAuth } from '../../src/public/oauth.ts';

declare const client: ShikimoriClient;
declare const oauth: ShikimoriOAuth;

// ShikimoriAuth структурно удовлетворяет AuthProvider (client.auth)
const provider: AuthProvider = null as unknown as ShikimoriAuth;
const refresh: ((options?: { signal?: AbortSignal }) => Promise<string>) | undefined =
  provider.refresh?.bind(provider);
void refresh;

// client.oauth — привязанный ShikimoriOAuth
const bound: ShikimoriOAuth = client.oauth;

const credentials: OAuthClientCredentials = { clientId: 'id' };
const confidential: OAuthClientCredentials = { clientId: 'id', clientSecret: 'secret' };

const options: ShikimoriOAuthOptions = {
  userAgent: 'consumer/1.0',
  baseUrl: 'https://shikimori.example',
  timeoutMs: 15_000,
  unrefTimers: true,
};
void options;

const store: TokenStore = new MemoryTokenStore();
const auth: ShikimoriAuth = new ShikimoriAuth({
  oauth,
  credentials,
  tokenStore: store,
  refreshSkewMs: 60_000,
  refreshRecovery: 'confidential',
});

const status: AuthStatus = auth.status;
const tokens: TokenSet | null = auth.tokens;
const token: string | null = auth.currentAccessToken;
const pending: PendingAuthorization = auth.beginAuthorization({
  redirectUri: 'http://127.0.0.1:8500/login',
  scopes: ['user_rates'],
});
const completed: Promise<TokenSet> = auth.completeAuthorization(pending, { code: 'code' });
const access: Promise<string | null> = auth.getAccessToken({ signal: AbortSignal.abort() });
const revoked: Promise<void> = auth.revoke();
void [status, tokens, token, completed, access, revoked, bound, confidential];

const scope: ShikimoriScope = SHIKIMORI_SCOPES.userRates;
const scopes: readonly ShikimoriScope[] = Object.values(SHIKIMORI_SCOPES);
void [scope, scopes];
