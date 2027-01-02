import { resolve } from 'node:path';

import { ShikimoriArgumentError } from '../errors.ts';
import type { Requester } from '../helpers/requester.ts';
import type { Timers } from '../internal/timers.ts';
import type { ShikimoriLogger } from '../observability.ts';
import { defaultArchivePath, packSnapshotDir } from './archive/pack.ts';
import { runFranchiseSnapshot } from './franchise.ts';
import { createNodeFs } from './fs.ts';
import type { SnapshotFs } from './fs.ts';
import { runAnimeSnapshot } from './run.ts';
import type {
  AnimeArchiveOptions,
  AnimeArchiveResult,
  AnimeIdSource,
  AnimeSnapshotOptions,
  AnimeSnapshotResult,
  FranchiseSnapshotOptions,
  FranchiseSnapshotResult,
  ShikimoriSnapshots,
} from './types.ts';

/** Зависимости фабрики подгруппы снапшотов. */
export interface BoundSnapshotsDeps {
  readonly requester: Requester;
  readonly logger: ShikimoriLogger;
  readonly timers: Timers;
  /** Порт файловой системы; по умолчанию — createNodeFs(timers). */
  readonly fs?: SnapshotFs | undefined;
}

/**
 * @internal — создаёт ShikimoriSnapshots, привязанный к клиенту: запросы идут
 * через тот же Requester с его планировщиком и лимитами, записи — в переданный
 * порт файловой системы.
 */
export function createBoundSnapshots(deps: BoundSnapshotsDeps): ShikimoriSnapshots {
  const fs = deps.fs ?? createNodeFs(deps.timers);
  return {
    anime(ids: AnimeIdSource, options: AnimeSnapshotOptions): Promise<AnimeSnapshotResult> {
      return runAnimeSnapshot({
        requester: deps.requester,
        fs,
        timers: deps.timers,
        logger: deps.logger,
        ids,
        options,
      });
    },
    franchise(slug: string, options: FranchiseSnapshotOptions): Promise<FranchiseSnapshotResult> {
      return runFranchiseSnapshot({
        requester: deps.requester,
        fs,
        timers: deps.timers,
        slug,
        options,
      });
    },
    async archive(dir: string, options?: AnimeArchiveOptions): Promise<AnimeArchiveResult> {
      if (typeof dir !== 'string' || dir === '' || dir.includes('\0')) {
        throw new ShikimoriArgumentError(
          {},
          'Archive dir must be a non-empty string without null bytes',
        );
      }
      if (options !== undefined && (typeof options !== 'object' || options === null)) {
        throw new ShikimoriArgumentError({}, 'Archive options must be an object');
      }
      const path = options?.path;
      if (path !== undefined && (typeof path !== 'string' || path === '' || path.includes('\0'))) {
        throw new ShikimoriArgumentError(
          {},
          'Archive path must be a non-empty string without null bytes',
        );
      }
      const signal = options?.signal;
      if (signal !== undefined && !(signal instanceof AbortSignal)) {
        throw new ShikimoriArgumentError({}, 'Archive signal must be an AbortSignal');
      }
      signal?.throwIfAborted();
      const absoluteDir = resolve(dir);
      const output = path !== undefined ? resolve(path) : defaultArchivePath(absoluteDir);
      if (output === undefined) {
        throw new ShikimoriArgumentError(
          {},
          'Archive path must be specified explicitly for a filesystem root',
        );
      }
      return packSnapshotDir({ dir: absoluteDir, output, fs, timers: deps.timers, signal });
    },
  };
}
