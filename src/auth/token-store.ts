/**
 * Ответ token-эндпоинта в форме библиотеки: `expiresAt` считается по часам
 * сервера — `created_at × 1000 + expires_in × 1000`; без `expires_in` — null.
 * Кастомного `toJSON()` нет: сериализация хранилища потребителя работает как
 * с обычным объектом.
 */
export interface TokenSet {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly scope: string;
  readonly refreshToken?: string | undefined;
  readonly expiresAt: number | null;
}

/**
 * Хранилище токенов; реализации потребителя могут писать на диск. Объект из
 * `save()` не мутировать, `load()` должен возвращать свежий объект: `TokenSet`
 * становится внутренним состоянием `ShikimoriAuth` как есть.
 */
export interface TokenStore {
  load(): Promise<TokenSet | null>;
  save(tokens: TokenSet): Promise<void>;
  clear(): Promise<void>;
}

/** Хранилище в памяти: без персистентности; для тестов и коротких сессий. */
export class MemoryTokenStore implements TokenStore {
  private current: TokenSet | null = null;

  load(): Promise<TokenSet | null> {
    return Promise.resolve(this.current === null ? null : { ...this.current });
  }

  save(tokens: TokenSet): Promise<void> {
    this.current = { ...tokens };
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.current = null;
    return Promise.resolve();
  }
}
