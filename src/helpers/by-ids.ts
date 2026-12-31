import { ShikimoriArgumentError, ShikimoriGraphQLError } from '../errors.ts';
import { normalizeDocument, requireVariableTokens } from '../graphql/document.ts';
import type { TypedDocument } from '../graphql/typed-document.ts';
import type { ByIdsResult, ByIdsSettings, IdsVariables, RequestOptions } from '../types.ts';
import type { Requester } from './requester.ts';

const DEFAULT_CHUNK_SIZE = 50;
const ID_PATTERN = /^\d+$/;

interface NormalizedIds {
  readonly valid: string[];
  readonly invalid: string[];
}

function normalizeIds(ids: readonly (string | number)[]): NormalizedIds {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seenValid = new Set<string>();
  const seenInvalid = new Set<string>();
  for (const id of ids) {
    // Числа приводятся к строке; валидны только строки из цифр — нецелые
    // и небезопасные числа в цифры не разворачиваются.
    const text = String(id);
    if (ID_PATTERN.test(text)) {
      if (!seenValid.has(text)) {
        seenValid.add(text);
        valid.push(text);
      }
    } else if (!seenInvalid.has(text)) {
      seenInvalid.add(text);
      invalid.push(text);
    }
  }
  return { valid, invalid };
}

async function runChunk<TResult, TVariables extends IdsVariables, TItem>(
  requester: Requester,
  document: TypedDocument<TResult, TVariables>,
  settings: ByIdsSettings<TResult, TVariables, TItem>,
  options: RequestOptions,
  chunk: readonly string[],
  received: Map<string, TItem>,
): Promise<void> {
  const ids = settings.format === 'list' ? [...chunk] : chunk.join(',');
  let result: TResult;
  try {
    result = await requester.request(
      document,
      { ...settings.variables, ids } as TVariables,
      options,
    );
  } catch (error) {
    if (
      settings.adaptive !== false &&
      chunk.length > 1 &&
      error instanceof ShikimoriGraphQLError &&
      error.hint === 'result_budget_exceeded'
    ) {
      // Формула бюджета результата неизвестна: чанк делится на две половины
      // (floor/ceil), каждая выполняется как новый запрос, не повтор; рекурсивно
      // до длины 1 — одиночный id с бюджетной ошибкой пробрасывается.
      const half = Math.floor(chunk.length / 2);
      await runChunk(requester, document, settings, options, chunk.slice(0, half), received);
      await runChunk(requester, document, settings, options, chunk.slice(half), received);
      return;
    }
    throw error;
  }
  // extract → null/undefined: приватные данные читаются анонимно молча пустыми
  for (const item of settings.extract(result) ?? []) {
    const id = settings.getId(item);
    if (!received.has(id)) {
      received.set(id, item);
    }
  }
}

/**
 * Загружает элементы по id чанками по `chunkSize` (по умолчанию 50),
 * последовательно, каждый — обычный request() через планировщик (по умолчанию
 * с приоритетом 'background', signal пробрасывается как есть). `items` — в
 * порядке запрошенных валидных id; `missing` — запрошенные, но не полученные;
 * `invalid` — нецифровые id, не отправлявшиеся на сервер.
 */
export async function byIds<TResult, TVariables extends IdsVariables, TItem>(
  requester: Requester,
  document: TypedDocument<TResult, TVariables>,
  ids: readonly (string | number)[],
  settings: ByIdsSettings<TResult, TVariables, TItem>,
): Promise<ByIdsResult<TItem>> {
  const chunkSize = settings.chunkSize ?? DEFAULT_CHUNK_SIZE;
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new ShikimoriArgumentError();
  }
  // Тип IdsVariables обязателен, но defineDocument — утверждение, не проверка
  const normalized = await normalizeDocument(document, undefined);
  requireVariableTokens(normalized.query, ['ids'], 'byIds');
  const { valid, invalid } = normalizeIds(ids);
  const options: RequestOptions = {
    priority: settings.priority ?? 'background',
    signal: settings.signal,
  };
  const received = new Map<string, TItem>();
  for (let index = 0; index < valid.length; index += chunkSize) {
    await runChunk(
      requester,
      document,
      settings,
      options,
      valid.slice(index, index + chunkSize),
      received,
    );
  }
  const items: TItem[] = [];
  const missing: string[] = [];
  for (const id of valid) {
    const item = received.get(id);
    if (item === undefined) {
      missing.push(id);
    } else {
      items.push(item);
    }
  }
  return { items, missing, invalid };
}
