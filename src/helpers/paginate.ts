import { ShikimoriArgumentError } from '../errors.ts';
import { normalizeDocument, requireVariableTokens } from '../graphql/document.ts';
import type { TypedDocument } from '../graphql/typed-document.ts';
import type { PageVariables, PaginateSettings, RequestOptions } from '../types.ts';
import type { Requester } from './requester.ts';

// Серверный максимум limit списковых полей; contests — меньше, но
// paginate ориентирован на списки каталога.
const MAX_LIMIT = 50;

/**
 * Страницы списка подряд, каждая — отдельный request() через планировщик
 * (по умолчанию с приоритетом 'background', signal пробрасывается как есть).
 * Короткая (< limit) и пустая страницы завершают итерацию; `extract`,
 * вернувший null/undefined, считается пустой страницей. Валидация настроек —
 * при первом next(), невалидные дают rejected promise.
 */
export async function* paginate<TResult, TVariables extends PageVariables, TItem>(
  requester: Requester,
  document: TypedDocument<TResult, TVariables>,
  variables: Omit<TVariables, 'page' | 'limit'>,
  settings: PaginateSettings<TResult, TItem>,
): AsyncGenerator<TItem[]> {
  const limit = settings.limit;
  const startPage = settings.startPage ?? 1;
  const maxPages = settings.maxPages;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ShikimoriArgumentError();
  }
  if (!Number.isInteger(startPage) || startPage < 1) {
    throw new ShikimoriArgumentError();
  }
  if (maxPages !== undefined && (!Number.isInteger(maxPages) || maxPages < 1)) {
    throw new ShikimoriArgumentError();
  }
  // Страж документа: без $limit сервер молча применит дефолт 2, без $page
  // будет отдавать одну и ту же страницу — типовая защита тут не работает.
  const normalized = await normalizeDocument(document, undefined);
  requireVariableTokens(normalized.query, ['page', 'limit'], 'paginate');
  const options: RequestOptions = {
    priority: settings.priority ?? 'background',
    signal: settings.signal,
  };
  let page = startPage;
  let emitted = 0;
  for (;;) {
    const result = await requester.request(
      document,
      { ...variables, page, limit } as TVariables,
      options,
    );
    const items = settings.extract(result) ?? [];
    if (items.length > limit) {
      // Сервер молча обрезает превышающий максимум limit: страница длиннее
      // settings.limit означает документ, затребовавший больше настроек, — остановка
      // «по короткой странице» молча теряла бы данные.
      throw new ShikimoriArgumentError();
    }
    if (items.length === 0) {
      return;
    }
    yield [...items];
    emitted += 1;
    if (items.length < limit || (maxPages !== undefined && emitted >= maxPages)) {
      return;
    }
    page += 1;
  }
}
