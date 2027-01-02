import { ShikimoriArgumentError } from '../errors.ts';
import type { AnimeId, AnimeIdSource } from './types.ts';

const DIGITS_ONLY = /^\d+$/;
const ID_MESSAGE = 'Snapshot id must be a positive safe integer';
const FRANCHISE_SLUG = /^[a-z0-9_]{1,64}$/u;
const FRANCHISE_SLUG_MESSAGE =
  'Franchise slug must be 1-64 characters: lowercase latin letters, digits or underscore';

/** Проверяет слаг франшизы: 1–64 символа `[a-z0-9_]`; не бросает. */
export function isFranchiseSlug(value: unknown): value is string {
  return typeof value === 'string' && FRANCHISE_SLUG.test(value);
}

/** Слаг франшизы или ShikimoriArgumentError с единым текстом-подсказкой. */
export function validateFranchiseSlug(slug: unknown): string {
  if (!isFranchiseSlug(slug)) {
    throw new ShikimoriArgumentError({}, FRANCHISE_SLUG_MESSAGE);
  }
  return slug;
}

/**
 * Полная вычитка источника идентификаторов: валидация каждого значения,
 * дедупликация по числовому значению с сохранением порядка первого вхождения.
 * Перед каждым элементом проверяется отмена: при бросании `for await`/`for of`
 * корректно закрывают источник (выполняется `return()` генератора).
 * Ошибки самого источника пробрасываются как есть; до конца вычитки никаких
 * побочных эффектов.
 */
export async function collectIds(
  source: AnimeIdSource,
  signal?: AbortSignal,
): Promise<readonly number[]> {
  if (source === null || (typeof source !== 'object' && typeof source !== 'function')) {
    throw new ShikimoriArgumentError({}, 'Snapshot id source must be iterable');
  }
  const seen = new Set<number>();
  const ids: number[] = [];
  if (Symbol.asyncIterator in source) {
    for await (const raw of source) {
      signal?.throwIfAborted();
      pushId(ids, seen, raw);
    }
  } else if (Symbol.iterator in source) {
    for (const raw of source) {
      signal?.throwIfAborted();
      pushId(ids, seen, raw);
    }
  } else {
    throw new ShikimoriArgumentError({}, 'Snapshot id source must be iterable');
  }
  if (ids.length === 0) {
    throw new ShikimoriArgumentError({}, 'Snapshot id source must not be empty');
  }
  return ids;
}

function pushId(ids: number[], seen: Set<number>, raw: AnimeId): void {
  const id = validateId(raw);
  if (!seen.has(id)) {
    seen.add(id);
    ids.push(id);
  }
}

function validateId(raw: AnimeId): number {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw new ShikimoriArgumentError({}, ID_MESSAGE);
    }
    return raw;
  }
  if (!DIGITS_ONLY.test(raw)) {
    throw new ShikimoriArgumentError({}, ID_MESSAGE);
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new ShikimoriArgumentError({}, ID_MESSAGE);
  }
  return id;
}
