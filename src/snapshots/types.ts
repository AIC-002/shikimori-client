import type { Priority } from '../types.ts';

/** Идентификатор аниме: число или строка цифр; `'007'` — то же, что `7`. */
export type AnimeId = number | string;

/**
 * Источник идентификаторов прогона: массив, генератор или асинхронная
 * последовательность. Вычитывается целиком; ошибки источника пробрасываются как есть.
 * Отмена наблюдается между элементами источника: источник должен уступать цикл событий.
 */
export type AnimeIdSource = Iterable<AnimeId> | AsyncIterable<AnimeId>;

/**
 * Доступные проекции снапшота аниме:
 * - `'card'` — краткая карточка, AnimeByIds, чанки по 50;
 * - `'details'` — полная карточка, AnimeDetails, чанки по 10;
 * - `'characters'` — роли персонажей без описаний, AnimeCharacters, чанки по 10.
 */
export const ANIME_PROJECTIONS = ['card', 'details', 'characters'] as const;

/** Имя проекции снапшота аниме из списка `ANIME_PROJECTIONS`. */
export type AnimeProjection = (typeof ANIME_PROJECTIONS)[number];

/** Проверяет, является ли значение известной проекцией снапшота; не бросает. */
export function isAnimeProjection(value: unknown): value is AnimeProjection {
  return typeof value === 'string' && (ANIME_PROJECTIONS as readonly string[]).includes(value);
}

/** Итог обработки одного тайтла в прогоне. */
export type AnimeSnapshotStatus = 'written' | 'unchanged' | 'failed' | 'missing' | 'skipped';

/** Событие `onProgress`: исход одного тайтла и счётчики прогона. */
export interface AnimeSnapshotProgress {
  readonly id: number;
  readonly status: AnimeSnapshotStatus;
  /** Обработано тайтлов вместе с текущим. */
  readonly done: number;
  /** Всего тайтлов после дедупликации источника. */
  readonly total: number;
}

/** Тайтл с актуальным файлом снапшота: записан сейчас или уже совпадал на диске. */
export interface AnimeSnapshotStored {
  readonly id: number;
  readonly file: string;
  readonly status: 'written' | 'unchanged';
  readonly fetchedAt: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** Тайтл, обработка которого сорвалась; `error` — исходный сбой. */
export interface AnimeSnapshotFailed {
  readonly id: number;
  readonly file: string;
  readonly status: 'failed';
  readonly error: unknown;
}

/** Тайтл без файла снапшота: сервер не вернул данные (`missing`) или запись пропущена (`skipped`). */
export interface AnimeSnapshotAbsent {
  readonly id: number;
  readonly file: string;
  readonly status: 'missing' | 'skipped';
}

/** Элемент `entries` результата прогона; вид определяется по `status`. */
export type AnimeSnapshotEntry = AnimeSnapshotStored | AnimeSnapshotFailed | AnimeSnapshotAbsent;

/** Счётчики прогона по статусам; сумма равна длине `entries`. */
export interface AnimeSnapshotCounts {
  readonly written: number;
  readonly unchanged: number;
  readonly failed: number;
  readonly missing: number;
  readonly skipped: number;
}

/** Итог архивации папки снапшотов. */
export interface AnimeArchiveResult {
  readonly path: string;
  readonly entries: number;
  readonly bytes: number;
}

/**
 * Итог прогона `snapshots.anime`: записи в порядке запрошенных id; `dir` и
 * `manifestPath` — абсолютные пути папки и манифеста.
 */
export interface AnimeSnapshotResult {
  readonly dir: string;
  readonly manifestPath: string;
  readonly projection: AnimeProjection;
  /** Время прогона, ISO 8601 UTC. */
  readonly fetchedAt: string;
  readonly entries: readonly AnimeSnapshotEntry[];
  readonly counts: AnimeSnapshotCounts;
  /**
   * true — прогон остановлен досрочно после трёх чанков подряд без единого
   * успешного тайтла; необработанные тайтлы получили статус `skipped`.
   */
  readonly stoppedEarly: boolean;
  /** Результат архивации папки; без архивации — undefined. */
  readonly archive: AnimeArchiveResult | undefined;
}

/** Опции `snapshots.anime`; кроме `dir` всё необязательно. */
export interface AnimeSnapshotOptions {
  readonly dir: string;
  readonly projection?: AnimeProjection | undefined;
  readonly priority?: Priority | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((progress: AnimeSnapshotProgress) => void) | undefined;
  /**
   * Архив папки после успешного прогона: `true` — `<dir>.tar.gz` рядом с
   * папкой, строка — явный путь. Архив — аддитивный артефакт: файлы снапшотов
   * и манифест остаются на диске.
   */
  readonly archive?: true | string | undefined;
}

/** Опции `snapshots.archive`; `path` по умолчанию — `<dir>.tar.gz`. */
export interface AnimeArchiveOptions {
  readonly path?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Фасад снапшотов: прогон по источнику id, файл франшизы и архивация готовой
 * папки. `anime()` и `franchise()` ходят запросами через клиент, к которому
 * привязаны; `archive()` работает только с файловой системой.
 */
export interface ShikimoriSnapshots {
  anime(ids: AnimeIdSource, options: AnimeSnapshotOptions): Promise<AnimeSnapshotResult>;
  /**
   * Снапшот франшизы: все тайтлы франшизы одним файлом `franchise-<slug>.shiki`
   * в папке `dir` — карточки участников в порядке сервера (AnimesOrderedById,
   * страницы по 50 до короткой). Слаг — 1–64 символа `[a-z0-9_]`, иначе
   * ошибка аргумента до любого I/O. Файл не входит в `manifest.json` и не
   * зависит от проекции папки. Существующий файл перезаписывается, только если
   * он нашего формата франшизы той же версии и того же слага — иначе ошибка
   * снапшота до запросов; файл проверяется повторно непосредственно перед
   * записью, поэтому чужой файл или файл другой версии, появившийся за время
   * запросов, тоже не перезаписывается. Отмена и закрытие клиента отклоняют
   * вызов исходной причиной, файл остаётся целым или отсутствует. Пустой ответ
   * сервера — `missing` без записи; существующий файл не трогается.
   */
  franchise(slug: string, options: FranchiseSnapshotOptions): Promise<FranchiseSnapshotResult>;
  /**
   * Архив папки снапшотов в `.tar.gz`; папка не меняется.
   * Пустая папка — архив без записей.
   */
  archive(dir: string, options?: AnimeArchiveOptions): Promise<AnimeArchiveResult>;
}

/**
 * Конверт файла снапшота `<id>.shiki`; `data` — данные проекции как есть,
 * `fetchedAt` — время получения данных, ISO 8601 UTC.
 */
export interface AnimeSnapshotEnvelope<TData = unknown> {
  readonly format: 'shikimori-anime-snapshot';
  readonly formatVersion: number;
  readonly id: number;
  readonly projection: AnimeProjection;
  readonly fetchedAt: string;
  readonly data: TData;
}

/** Запись манифеста об одном файле снапшота. */
export interface AnimeSnapshotManifestEntry {
  readonly id: number;
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly fetchedAt: string;
}

/**
 * Манифест папки снапшотов `manifest.json`; записи отсортированы по id,
 * `generator` — имя и версия клиента.
 */
export interface AnimeSnapshotManifest {
  readonly format: 'shikimori-anime-snapshot-manifest';
  readonly formatVersion: number;
  readonly generatedAt: string;
  readonly generator: string;
  readonly projection: AnimeProjection;
  readonly count: number;
  readonly entries: readonly AnimeSnapshotManifestEntry[];
}

/**
 * Конверт файла франшизы `franchise-<slug>.shiki`; `data.animes` — карточки
 * участников в порядке сервера.
 */
export interface FranchiseSnapshotEnvelope<TAnime = unknown> {
  readonly format: 'shikimori-franchise-snapshot';
  readonly formatVersion: number;
  readonly franchise: string;
  /**
   * Переданный серверу фильтр `censored`; `null` — фильтр не задавался
   * (умолчание сервера скрывает тайтлы для взрослых).
   */
  readonly censored: boolean | null;
  readonly fetchedAt: string;
  readonly data: { readonly animes: readonly TAnime[] };
}

/** Опции `snapshots.franchise`; кроме `dir` всё необязательно. */
export interface FranchiseSnapshotOptions {
  readonly dir: string;
  /** Фильтр сервера `censored`; без значения сервер скрывает тайтлы для взрослых. Записывается в конверт. */
  readonly censored?: boolean | undefined;
  readonly priority?: Priority | undefined; // 'background'
  readonly signal?: AbortSignal | undefined;
}

/** Исход файла франшизы: записан, совпал или данных на сервере нет. */
export type FranchiseSnapshotStatus = 'written' | 'unchanged' | 'missing';

/** Файл франшизы с актуальными данными: записан сейчас или уже совпадал на диске. */
export interface FranchiseSnapshotStored {
  readonly dir: string;
  readonly franchise: string;
  /** Абсолютный путь файла. */
  readonly file: string;
  readonly status: 'written' | 'unchanged';
  /** Время получения данных, ISO 8601 UTC; у `unchanged` — из существующего файла. */
  readonly fetchedAt: string;
  /** Число участников в файле. */
  readonly count: number;
  readonly bytes: number;
  readonly sha256: string;
}

/** Франшиза без данных: сервер не вернул ни одного тайтла; файл не записывается. */
export interface FranchiseSnapshotMissing {
  readonly dir: string;
  readonly franchise: string;
  readonly file: string;
  readonly status: 'missing';
  readonly fetchedAt: string;
  readonly count: 0;
}

/** Итог `snapshots.franchise`; вид определяется по `status`. */
export type FranchiseSnapshotResult = FranchiseSnapshotStored | FranchiseSnapshotMissing;
