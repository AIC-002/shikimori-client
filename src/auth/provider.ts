/** Источник access-токена; `null` — анонимно. */
export interface AuthProvider {
  /** null = анонимно; может обновить токен заранее, в своём слоте 'user'. */
  getAccessToken(options?: { signal?: AbortSignal }): Promise<string | null>;
  /** Без I/O. */
  readonly currentAccessToken: string | null;
  /** Не больше одного раза на запрос после 401. */
  refresh?(options?: { signal?: AbortSignal }): Promise<string>;
}

/** Токен без обновления: подходит для ключей API и тестов. */
export class StaticAuthProvider implements AuthProvider {
  readonly currentAccessToken: string | null;

  constructor(token: string) {
    this.currentAccessToken = token;
  }

  getAccessToken(): Promise<string | null> {
    return Promise.resolve(this.currentAccessToken);
  }
}
