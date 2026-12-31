// Типовые тесты helper'ов стадии 3b (§6.3): вывод TItem из extract, обязательные
// переменные документа, документы без page/limit и ids, ByIdsResult, скаляры.
// Файл проверяется только `tsc --project test/types/tsconfig.json`, не раннером.

import type { ByIdsResult, ShikimoriClient } from '../../src/index.ts';
import { animeKindList, defineDocument, seasonList } from '../../src/index.ts';
import type { AnimeKind, Season } from '../../src/index.ts';

declare const client: ShikimoriClient;

// Тождество типов, а не только присваиваемость.
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

interface AnimesResult {
  animes: { id: string; name: string }[];
}
interface PagedVariables {
  page?: number | null | undefined;
  limit?: number | null | undefined;
  order: string;
}
interface IdsVariables {
  ids: string;
  limit: number;
}

const paged = defineDocument<AnimesResult, PagedVariables>(
  'query A($page: Int, $limit: Int, $order: String) { animes(page: $page, limit: $limit, order: $order) { id name } }',
);
const byIdsDoc = defineDocument<AnimesResult, IdsVariables>(
  'query B($ids: String!, $limit: Int) { animes(ids: $ids, limit: $limit) { id name } }',
);

// TItem выводится из extract: страницы — элементы animes
const pages: AsyncIterable<{ id: string; name: string }[]> = client.paginate(
  paged,
  { order: 'id' },
  {
    extract: (result) => result.animes,
    limit: 50,
  },
);
void pages;

// TItem выводится из extract в byIds; ByIdsResult типизирован
const batch: Promise<ByIdsResult<{ id: string; name: string }>> = client.byIds(byIdsDoc, ['1', 2], {
  extract: (result) => result.animes,
  getId: (item) => item.id,
  variables: { limit: 50 },
});
void batch;

const resultShape: Equals<
  ByIdsResult<{ id: string }>,
  { readonly items: { id: string }[]; readonly missing: string[]; readonly invalid: string[] }
> = true;
void resultShape;

// Обязательные прочие переменные документа требуются
// @ts-expect-error переменная order не передана
client.paginate(paged, {}, { extract: (result) => result.animes, limit: 50 });
void client.byIds(byIdsDoc, ['1'], {
  extract: (result) => result.animes,
  getId: (item: { id: string; name: string }) => item.id,
  // @ts-expect-error переменная limit не передана
  variables: {},
});

// Документ без page/limit: типы дают лишь слабую проверку (отсутствие общих
// свойств с PageVariables — документ с одной из переменных проходит); гарантию
// даёт runtime-страж $page/$limit при первом next().
const noPaging = defineDocument<AnimesResult, { ids: string }>(
  'query C($ids: String!) { animes(ids: $ids) { id name } }',
);
// @ts-expect-error документ не объявляет page/limit
client.paginate(noPaging, { ids: '1' }, { extract: (result) => result.animes, limit: 50 });

// Документ без ids не принимается byIds
// @ts-expect-error документ не объявляет ids
void client.byIds(paged, ['1'], {
  extract: (result) => result.animes,
  getId: (item: { id: string; name: string }) => item.id,
  variables: { order: 'id' },
});

// Скаляры-списки: литеральные union и сезонные шаблоны
const kind: AnimeKind = 'tv';
const kinds: string = animeKindList([kind, '!movie']);
const seasons: string = seasonList(['summer_2017', '2016', '2014_2016', '199x', 'fall']);
const season: Season = 'winter_2020';
// @ts-expect-error неизвестное значение вида
animeKindList(['teleport']);
// @ts-expect-error 'autumn' — не имя сезона в снимке
seasonList(['autumn_2016']);
// Сезон — только задокументированные формы: год 19xx/20xx, диапазон, три цифры и x
// @ts-expect-error год — цифры столетия, без дробной части
seasonList(['1.5']);
// @ts-expect-error знак не входит
seasonList(['-1']);
// @ts-expect-error экспоненциальная запись не входит
seasonList(['1e3']);
// @ts-expect-error декада — три цифры и x, не две
seasonList(['99']);
// @ts-expect-error год вне 19xx/20xx
seasonList(['2100']);
void [kinds, seasons, season];
