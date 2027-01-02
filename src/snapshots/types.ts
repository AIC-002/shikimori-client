import type { Priority } from '../types.ts';

/** Идентификатор аниме: число или строка цифр; `'007'` — то же, что `7`. */
export type AnimeId = number | string;

/**
 * Источник идентификаторов прогона: массив, генератор или асинхронная
 * последовательность. Вычитывается целиком; ошибки источника пробрасываются как есть.
 * Отмена наблюдается между элементами источника: источник должен уступать цикл событий.
 */
export type AnimeIdSource = Iterable<AnimeId> | AsyncIterable<AnimeId>;

/** Проекция снапшота: краткая карточка аниме или полная карточка. */
export type AnimeProjection = 'card' | 'details';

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
 * Фасад снапшотов: прогон по источнику id и архивация готовой папки.
 * `anime()` ходит запросами через клиент, к которому привязан; `archive()`
 * работает только с файловой системой.
 */
export interface ShikimoriSnapshots {
  anime(ids: AnimeIdSource, options: AnimeSnapshotOptions): Promise<AnimeSnapshotResult>;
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
