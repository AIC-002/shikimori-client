// PKCE только S256 (RFC 7636); средства — только node:crypto. Новые
// верификатор и state генерируются на каждую авторизацию.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Пара PKCE: верификатор — 43 символа (256 бит энтропии), challenge — BASE64URL(SHA-256(verifier)). */
export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

export function createPkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString('base64url');
  return {
    codeVerifier,
    codeChallenge: createHash('sha256').update(codeVerifier, 'utf8').digest('base64url'),
  };
}

/** state — 128 бит энтропии. */
export function createState(): string {
  return randomBytes(16).toString('base64url');
}

/**
 * Сравнение строк постоянным временем. Разная длина не бросает (timingSafeEqual
 * бросает RangeError на несовпадающих длинах), а даёт false. Сравниваются
 * code units UTF-16: при перекодировке в UTF-8 непарные суррогаты обеих сторон
 * схлопнулись бы в U+FFFD и совпали.
 */
export function safeEqualValues(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, 'utf16le');
  const right = Buffer.from(actual, 'utf16le');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}
