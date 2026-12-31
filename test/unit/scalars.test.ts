// U35 (§6.1): скаляры-списки — listFilter, idsString и сверка литеральных
// union обёрток с описаниями скаляров снимка SDL.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ShikimoriArgumentError } from '../../src/errors.ts';
import {
  ANIME_KINDS,
  ANIME_STATUSES,
  DURATIONS,
  MANGA_KINDS,
  MANGA_STATUSES,
  MYLIST_VALUES,
  ORIGINS,
  RATINGS,
  SEASON_NAMES,
  animeKindList,
  animeStatusList,
  durationList,
  idsString,
  listFilter,
  mangaKindList,
  mangaStatusList,
  mylistList,
  originList,
  ratingList,
  seasonList,
} from '../../src/helpers/scalars.ts';
import type { Season } from '../../src/helpers/scalars.ts';

const sdlPath = fileURLToPath(new URL('../../schema/shikimori.schema.graphql', import.meta.url));
const sdl = readFileSync(sdlPath, 'utf8');

/** Описание каждого скаляра — блок """…""" (в одну или много строк) перед `scalar`. */
function scalarDescriptions(source: string): Map<string, string> {
  const descriptions = new Map<string, string>();
  const lines = source.split('\n');
  let block: string[] | undefined;
  let pending: string | undefined;
  for (const line of lines) {
    if (block !== undefined) {
      if (line.trim() === '"""') {
        pending = block.join('\n');
        block = undefined;
      } else {
        block.push(line);
      }
      continue;
    }
    if (line.startsWith('"""')) {
      if (line.endsWith('"""') && line.length > 6) {
        pending = line.slice(3, -3);
      } else {
        block = [];
      }
      continue;
    }
    if (line.startsWith('"') && line.endsWith('"') && line.length > 2) {
      pending = line.slice(1, -1);
      continue;
    }
    const scalar = /^scalar\s+([A-Za-z]\w*)/.exec(line);
    if (scalar && pending !== undefined) {
      descriptions.set(scalar[1] ?? '', pending);
      pending = undefined;
    }
  }
  return descriptions;
}

/** Значения в обратных кавычках описания; `!` из преамбулы «Add `!`…» отбрасывается. */
function backtickValues(description: string): string[] {
  return [...description.matchAll(/`([^`]+)`/g)]
    .map((match) => match[1] ?? '')
    .filter((token) => token !== '!');
}

test('U35: listFilter соединяет через запятую без пробелов и сохраняет негацию', () => {
  assert.equal(listFilter(['tv', '!movie']), 'tv,!movie');
  assert.equal(listFilter(['!ongoing']), '!ongoing');
  assert.equal(listFilter([]), '');
});

test('U35: idsString приводит числа к строке и режет по запятой', () => {
  assert.equal(idsString([5114, '2', 3]), '5114,2,3');
  assert.equal(idsString(['1']), '1');
  assert.equal(idsString([]), '');
});

test('U35: idsString бросает синхронный ShikimoriArgumentError на нецифровом id', () => {
  for (const ids of [['abc'], [1.5], [-1], [Number.NaN]]) {
    assert.throws(() => idsString(ids), ShikimoriArgumentError);
  }
});

test('U35: литеральные union обёрток совпадают с описаниями скаляров снимка', () => {
  const byScalar: Readonly<Record<string, readonly string[]>> = {
    AnimeKindString: ANIME_KINDS,
    AnimeStatusString: ANIME_STATUSES,
    DurationString: DURATIONS,
    MangaKindString: MANGA_KINDS,
    MangaStatusString: MANGA_STATUSES,
    MylistString: MYLIST_VALUES,
    OriginString: ORIGINS,
    RatingString: RATINGS,
  };
  const descriptions = scalarDescriptions(sdl);
  for (const [scalar, values] of Object.entries(byScalar)) {
    const description = descriptions.get(scalar);
    assert.ok(description !== undefined, `SDL description of ${scalar} not found`);
    // Порядок обязателен: значения union скопированы «как в описании» (DOC-11)
    assert.deepEqual(
      backtickValues(description),
      [...values],
      `${scalar}: union values diverge from the SDL snapshot`,
    );
  }
});

test('U35: сезонные обёртки покрывают примеры-шаблоны SeasonString', () => {
  const descriptions = scalarDescriptions(sdl);
  const description = descriptions.get('SeasonString');
  assert.ok(description !== undefined, 'SDL description of SeasonString not found');
  const examples = backtickValues(description);
  assert.ok(examples.length > 0, 'SeasonString description has no examples');
  // Описание SeasonString приводит шаблоны, а не значения: каждый пример обязан
  // ложиться на формы Season — имя сезона (с годом), год 19xx/20xx, диапазон,
  // десятилетие из трёх цифр и x.
  for (const example of examples) {
    assert.match(
      example,
      /^(?:(?:winter|spring|summer|fall)(?:_(?:19|20)\d{2})?|(?:19|20)\d{2}(?:_(?:19|20)\d{2})?|\d{3}x)$/,
      `example ${example} does not fit the Season forms`,
    );
  }
  assert.deepEqual([...SEASON_NAMES], ['winter', 'spring', 'summer', 'fall']);
  assert.equal(seasonList(examples as readonly Season[]), examples.join(','));
});

test('U35: типизированные обёртки формируют строки-фильтры сервера', () => {
  assert.equal(animeKindList(['tv', '!movie']), 'tv,!movie');
  assert.equal(animeStatusList(['ongoing', '!anons']), 'ongoing,!anons');
  assert.equal(durationList(['S', '!F']), 'S,!F');
  assert.equal(mangaKindList(['manga', 'manhwa']), 'manga,manhwa');
  assert.equal(mangaStatusList(['!discontinued']), '!discontinued');
  assert.equal(mylistList(['watching', 'completed']), 'watching,completed');
  assert.equal(originList(['original', '!music']), 'original,!music');
  assert.equal(ratingList(['g', '!rx']), 'g,!rx');
});
