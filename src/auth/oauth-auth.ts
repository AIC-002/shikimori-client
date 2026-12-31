import { ShikimoriArgumentError, ShikimoriAuthError, ShikimoriOAuthError } from '../errors.ts';
import { defaultTimers } from '../internal/timers.ts';
import { redactFields } from '../internal/redact.ts';
import type { ShikimoriEvent, ShikimoriLogFields, ShikimoriLogger } from '../observability.ts';
import { noopLogger } from '../observability.ts';
import type { AuthorizationCallbackInput, PendingAuthorization } from '../oauth/authorize.ts';
import type { OAuthClientCredentials, ShikimoriOAuth } from '../oauth/client.ts';
import type { AuthProvider } from './provider.ts';
import type { TokenSet, TokenStore } from './token-store.ts';

export type AuthStatus = 'anonymous' | 'authorized' | 'reauth_required';

const DEFAULT_REFRESH_SKEW_MS = 60_000;
// Повторная попытка тем же секретом клиента допустима в течение 30 секунд
const RECOVERY_WINDOW_MS = 30_000;

// Управляющие символы в client_secret попадут в форму запроса и в затирание
// секретов — туда им нечего делать вовсе
// eslint-disable-next-line no-control-regex -- отклонение управляющих символов и есть цель проверки
const SECRET_CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

export interface ShikimoriAuthOptions {
  readonly oauth: ShikimoriOAuth;
  readonly credentials: OAuthClientCredentials;
  readonly tokenStore: TokenStore;
  readonly refreshSkewMs?: number | undefined; // 60_000; access живёт 86 400 с
  /** 'confidential' (по умолчанию при clientSecret) — с окном восстановления. */
  readonly refreshRecovery?: 'none' | 'confidential' | undefined;
  readonly logger?: ShikimoriLogger | undefined;
  readonly onEvent?: ((event: ShikimoriEvent) => void) | undefined;
}

// Ожидание общего промиса под сигналом вызывающего: прерывается только ожидающий,
// операция продолжается. signal.reason может быть не Error.
function awaitWithSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- signal.reason как есть
      reject(signal.reason);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    // Обработчики вешаются всегда: ранний abort не должен оставить промис
    // необработанным; завершился раньше сигнала — слушатель снимается
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- проброс ошибки операции как есть
        reject(error);
      },
    );
  });
}

/**
 * Провайдер токена на OAuth 2.0: сам обновляет токен заранее,
 * single-flight, переживает отказы без ответа сервера в окне 30 с для
 * конфиденциального клиента.
 */
export class ShikimoriAuth implements AuthProvider {
  // Настоящие приватные поля: перечислимая поверхность экземпляра (inspect,
  // JSON.stringify, spread) не должна выносить токены и client_secret
  #oauth: ShikimoriOAuth;
  #credentials: OAuthClientCredentials;
  #tokenStore: TokenStore;
  #refreshSkewMs: number;
  #recoveryEnabled: boolean;
  #logger: ShikimoriLogger;
  #onEvent: ((event: ShikimoriEvent) => void) | undefined;

  #status: AuthStatus = 'anonymous';
  #tokens: TokenSet | null = null;
  #loaded = false;
  #queueTail: Promise<unknown> = Promise.resolve();
  #inFlight: Promise<string> | undefined;

  constructor(options: ShikimoriAuthOptions) {
    const skew = options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS;
    if (options.oauth === undefined || options.tokenStore === undefined) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: oauth/tokenStore');
    }
    if (typeof options.credentials?.clientId !== 'string' || options.credentials.clientId === '') {
      throw new ShikimoriArgumentError({}, 'Invalid argument: credentials.clientId');
    }
    const secret = options.credentials.clientSecret;
    if (
      secret !== undefined &&
      (typeof secret !== 'string' ||
        secret === '' ||
        SECRET_CONTROL_CHARS.test(secret) ||
        !secret.isWellFormed())
    ) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: credentials.clientSecret');
    }
    if (!Number.isFinite(skew) || skew < 0) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: refreshSkewMs');
    }
    // Окно восстановления определено только для конфиденциального клиента;
    // опечатка в значении не должна молча включать 'none'
    const requestedRecovery = options.refreshRecovery;
    if (
      requestedRecovery !== undefined &&
      requestedRecovery !== 'none' &&
      requestedRecovery !== 'confidential'
    ) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: refreshRecovery');
    }
    // Копия вместо ссылки на объект потребителя: мутации после конструирования
    // не должны менять ни форму запросов, ни признак конфиденциального клиента
    const credentials: OAuthClientCredentials = {
      clientId: options.credentials.clientId,
      ...(secret === undefined ? {} : { clientSecret: secret }),
    };
    const recovery =
      requestedRecovery ?? (credentials.clientSecret !== undefined ? 'confidential' : 'none');
    if (recovery === 'confidential' && credentials.clientSecret === undefined) {
      throw new ShikimoriArgumentError({}, 'Invalid argument: refreshRecovery');
    }
    this.#oauth = options.oauth;
    this.#credentials = credentials;
    this.#tokenStore = options.tokenStore;
    this.#refreshSkewMs = skew;
    this.#recoveryEnabled = recovery === 'confidential';
    this.#logger = options.logger ?? noopLogger;
    this.#onEvent = options.onEvent;
  }

  get status(): AuthStatus {
    return this.#status;
  }

  /** Текущий TokenSet — неизменяемая копия; null — анонимно. */
  get tokens(): TokenSet | null {
    return this.#tokens === null ? null : Object.freeze({ ...this.#tokens });
  }

  get currentAccessToken(): string | null {
    return this.#tokens?.accessToken ?? null;
  }

  /** Начинает авторизацию с clientId из credentials; синхронно, без I/O. */
  beginAuthorization(request: {
    redirectUri: string;
    scopes: readonly string[];
  }): PendingAuthorization {
    return this.#oauth.beginAuthorization({
      clientId: this.#credentials.clientId,
      redirectUri: request.redirectUri,
      scopes: request.scopes,
    });
  }

  /**
   * Завершает авторизацию через очередь операций: TokenSet сохраняется в
   * хранилище до резолва, статус → authorized. Возвращённый
   * TokenSet — неизменяемая копия.
   */
  async completeAuthorization(
    pending: PendingAuthorization,
    input: AuthorizationCallbackInput,
  ): Promise<TokenSet> {
    return this.enqueue(async () => {
      const tokenSet = await this.#oauth.completeAuthorization(pending, input, {
        ...this.#credentials,
      });
      this.#tokens = tokenSet;
      this.#status = 'authorized';
      this.#loaded = true;
      await this.#tokenStore.save(tokenSet);
      return Object.freeze({ ...tokenSet });
    });
  }

  /** null — анонимно: токенов нет или статус reauth_required. */
  async getAccessToken(options?: { signal?: AbortSignal }): Promise<string | null> {
    return awaitWithSignal(this.getAccessTokenShared(), options?.signal);
  }

  /** Single-flight: параллельные вызовы ждут один и тот же refresh. */
  async refresh(options?: { signal?: AbortSignal }): Promise<string> {
    return awaitWithSignal(this.refreshShared(), options?.signal);
  }

  /**
   * Ждёт прочих операций с токенами, отзывает refresh_token (иначе
   * access_token — RFC 7009), очищает хранилище, статус → anonymous.
   *
   * Ограничение: при временном сбое сети отзыв на сервере может не дойти —
   * локально токены всё равно очищаются (fail-closed), повторный вызов на
   * пустом хранилище не отзывает ничего. Ошибка вызова пробрасывается после
   * локальной очистки.
   */
  async revoke(): Promise<void> {
    await this.enqueue(async () => {
      await this.runLoad();
      const tokens = this.#tokens;
      if (tokens === null) {
        this.#status = 'anonymous';
        await this.#tokenStore.clear();
        return;
      }
      const token = tokens.refreshToken ?? tokens.accessToken;
      try {
        await this.#oauth.revoke({ ...this.#credentials, token });
      } finally {
        // Отзыв локально завершается всегда, ошибка сети пробрасывается после
        this.#tokens = null;
        this.#status = 'anonymous';
        await this.#tokenStore.clear();
      }
    });
  }

  private async getAccessTokenShared(): Promise<string | null> {
    if (this.#status === 'reauth_required') {
      return null;
    }
    await this.ensureLoaded();
    if (this.#status !== 'authorized' || this.#tokens === null) {
      return null;
    }
    if (this.needsRefresh(this.#tokens)) {
      try {
        await this.refreshShared();
      } catch (error) {
        // invalid_grant во время проактивного обновления: запрос продолжится анонимно
        if (this.isReauthRequired()) {
          return null;
        }
        throw error;
      }
    }
    return this.#tokens?.accessToken ?? null;
  }

  // Чтение через метод: сужение типа после await не отражает мутации в refresh
  private isReauthRequired(): boolean {
    return this.#status === 'reauth_required';
  }

  private refreshShared(): Promise<string> {
    if (this.#inFlight === undefined) {
      const operation = this.enqueue(() => this.doRefresh());
      this.#inFlight = operation.finally(() => {
        this.#inFlight = undefined;
      });
    }
    return this.#inFlight;
  }

  private async doRefresh(): Promise<string> {
    await this.runLoad();
    const currentRefreshToken = this.#tokens?.refreshToken;
    if (currentRefreshToken === undefined) {
      throw new ShikimoriAuthError({ reauthRequired: true });
    }
    this.emitEvent({ type: 'auth_refresh_start' });
    this.#logger.debug?.('oauth token refresh started');
    const startedAt = defaultTimers.now();
    let tokenSet: TokenSet;
    try {
      tokenSet = await this.refreshWithRecovery(currentRefreshToken, startedAt);
    } catch (error) {
      if (error instanceof ShikimoriOAuthError && error.kind === 'reauth_required') {
        // invalid_grant: grant кончился, хранилище очищается, всем ждущим — отказ
        this.#tokens = null;
        this.#status = 'reauth_required';
        await this.#tokenStore.clear();
        this.emitEvent({ type: 'auth_refresh_end', ok: false, kind: error.kind });
        this.emitEvent({ type: 'reauth_required' });
        this.#logger.warn?.('oauth refresh token was rejected: reauthorization required');
        throw new ShikimoriAuthError({ reauthRequired: true });
      }
      // Временная/прочая ошибка: токены не трогаются
      this.emitEvent({
        type: 'auth_refresh_end',
        ok: false,
        ...(error instanceof ShikimoriOAuthError ? { kind: error.kind } : {}),
      });
      throw error;
    }
    // RFC: сервер может не вернуть новый refresh_token
    const stored: TokenSet =
      tokenSet.refreshToken === undefined
        ? { ...tokenSet, refreshToken: currentRefreshToken }
        : tokenSet;
    this.#tokens = stored;
    this.#status = 'authorized';
    // Сохранить ДО резолва: параллельный запрос начинает повтор с новым токеном
    try {
      await this.#tokenStore.save(stored);
    } catch (error) {
      // Сетевой refresh удался, но пара start/end обязана сойтись и здесь
      this.emitEvent({ type: 'auth_refresh_end', ok: false });
      throw error;
    }
    this.emitEvent({ type: 'auth_refresh_end', ok: true });
    this.#logger.debug?.('oauth token refresh finished');
    return stored.accessToken;
  }

  // Один повтор тем же refresh_token, только конфиденциальный клиент,
  // только отказ без ответа сервера, не позже 30 с от старта запроса
  private async refreshWithRecovery(refreshToken: string, startedAt: number): Promise<TokenSet> {
    try {
      return await this.#oauth.refreshToken({ ...this.#credentials, refreshToken });
    } catch (error) {
      if (!this.isRecoverable(error, startedAt)) {
        throw error;
      }
      return this.#oauth.refreshToken({ ...this.#credentials, refreshToken });
    }
  }

  private isRecoverable(error: unknown, startedAt: number): boolean {
    return (
      this.#recoveryEnabled &&
      error instanceof ShikimoriOAuthError &&
      (error.kind === 'network_error' || error.kind === 'timeout') &&
      defaultTimers.now() - startedAt <= RECOVERY_WINDOW_MS
    );
  }

  private needsRefresh(tokens: TokenSet): boolean {
    return (
      tokens.expiresAt !== null && tokens.expiresAt - defaultTimers.now() < this.#refreshSkewMs
    );
  }

  // Одна очередь на загрузку хранилища, completeAuthorization, refresh
  // и revoke; сами шаги очереди зовут runLoad напрямую (повторная постановка
  // создала бы тупик).
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queueTail.then(operation, operation);
    this.#queueTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private ensureLoaded(): Promise<void> {
    if (this.#loaded) {
      return Promise.resolve();
    }
    return this.enqueue(() => this.runLoad());
  }

  // Single-flight загрузка: хранилище читается один раз за жизнь провайдера
  private async runLoad(): Promise<void> {
    if (this.#loaded) {
      return;
    }
    const tokenSet = await this.#tokenStore.load();
    if (tokenSet !== null) {
      this.#tokens = tokenSet;
      this.#status = 'authorized';
    }
    this.#loaded = true;
  }

  private emitEvent(event: ShikimoriEvent): void {
    if (this.#onEvent === undefined) {
      return;
    }
    try {
      this.#onEvent(event);
    } catch (error) {
      // Ошибка слушателя не должна ронять операцию с токенами
      this.#logger.error?.(
        'onEvent listener failed',
        redactFields({
          error: error instanceof Error ? error.message : String(error),
        }) as ShikimoriLogFields,
      );
    }
  }
}
