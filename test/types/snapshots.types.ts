// Типовые тесты подпута ./snapshots: формы публичных типов проверяются только
// компилятором (tsc --project test/types/tsconfig.json), раннер файл не запускает.

import {
  ANIME_PROJECTIONS,
  ANIME_SNAPSHOT_EXTENSION,
  ANIME_SNAPSHOT_FORMAT,
  ANIME_SNAPSHOT_FORMAT_VERSION,
  ANIME_SNAPSHOT_MANIFEST_FORMAT,
  ANIME_SNAPSHOT_MANIFEST_VERSION,
  FRANCHISE_SNAPSHOT_FILE_PREFIX,
  FRANCHISE_SNAPSHOT_FORMAT,
  FRANCHISE_SNAPSHOT_FORMAT_VERSION,
} from '../../src/public/snapshots.ts';
import type { AnimeCard, AnimeCharacters, AnimeDetails } from '../../src/public/operations.ts';
import type {
  AnimeArchiveOptions,
  AnimeArchiveResult,
  AnimeIdSource,
  AnimeProjection,
  AnimeSnapshotAbsent,
  AnimeSnapshotEntry,
  AnimeSnapshotEnvelope,
  AnimeSnapshotFailed,
  AnimeSnapshotManifest,
  AnimeSnapshotManifestEntry,
  AnimeSnapshotOptions,
  AnimeSnapshotResult,
  AnimeSnapshotStored,
  FranchiseSnapshotEnvelope,
  FranchiseSnapshotMissing,
  FranchiseSnapshotOptions,
  FranchiseSnapshotResult,
  FranchiseSnapshotStatus,
  FranchiseSnapshotStored,
  ShikimoriSnapshots,
} from '../../src/public/snapshots.ts';

function* syncIds(): Generator<number> {
  yield 1;
}

async function* asyncIds(): AsyncGenerator<number> {
  yield await Promise.resolve(2);
}

declare function takeIds(source: AnimeIdSource): void;
declare const snapshots: ShikimoriSnapshots;
declare const result: AnimeSnapshotResult;

takeIds([1, 2, 3]);
takeIds(['5114', '1']);
takeIds(syncIds());
takeIds(asyncIds());

const projection: AnimeProjection = 'details';
const charactersProjection: AnimeProjection = 'characters';
const projectionsList: readonly AnimeProjection[] = ANIME_PROJECTIONS;
const run: Promise<AnimeSnapshotResult> = snapshots.anime([1, 2], { dir: '/tmp/snapshots' });
const withAllOptions: Promise<AnimeSnapshotResult> = snapshots.anime(['1'], {
  dir: '/tmp/snapshots',
  projection: 'card',
  priority: 'background',
  signal: undefined,
  onProgress: (progress) => {
    const total: number = progress.total;
    void total;
  },
});

// сужение entries по status
const entry: AnimeSnapshotEntry | undefined = result.entries[0];
let stored: AnimeSnapshotStored | undefined;
let failed: AnimeSnapshotFailed | undefined;
let absent: AnimeSnapshotAbsent | undefined;
if (entry?.status === 'written' || entry?.status === 'unchanged') {
  stored = entry;
} else if (entry?.status === 'failed') {
  failed = entry;
} else if (entry?.status === 'missing' || entry?.status === 'skipped') {
  absent = entry;
}

const fullOptions: AnimeSnapshotOptions = {
  dir: '/tmp/snapshots',
  projection: 'details',
  priority: 'user',
  signal: undefined,
  onProgress: undefined,
  archive: undefined,
};
const minimalOptions: AnimeSnapshotOptions = { dir: '/tmp/snapshots' };
const archiveOptions: AnimeArchiveOptions = { path: undefined, signal: undefined };
const archiveResult: AnimeArchiveResult | undefined = result.archive;

const envelope: AnimeSnapshotEnvelope = {
  format: ANIME_SNAPSHOT_FORMAT,
  formatVersion: ANIME_SNAPSHOT_FORMAT_VERSION,
  id: 5114,
  projection,
  fetchedAt: '2027-01-01T12:00:00.000Z',
  data: { id: '5114', name: 'Fullmetal Alchemist: Brotherhood' },
};
const typedEnvelope: AnimeSnapshotEnvelope<AnimeDetails> | undefined = undefined;
const charactersEnvelope: AnimeSnapshotEnvelope<AnimeCharacters> | undefined = undefined;
const manifestEntry: AnimeSnapshotManifestEntry = {
  id: 5114,
  file: `5114${ANIME_SNAPSHOT_EXTENSION}`,
  sha256: 'e'.repeat(64),
  bytes: 100,
  fetchedAt: '2027-01-01T12:00:00.000Z',
};
const manifest: AnimeSnapshotManifest = {
  format: ANIME_SNAPSHOT_MANIFEST_FORMAT,
  formatVersion: ANIME_SNAPSHOT_MANIFEST_VERSION,
  generatedAt: '2027-01-01T12:00:00.000Z',
  generator: 'shikimori-client/0.1.0',
  projection: 'details',
  count: 1,
  entries: [manifestEntry],
};

// опция archive: true — путь по умолчанию, строка — явный путь
const withArchiveFlag: AnimeSnapshotOptions = { dir: '/tmp/snapshots', archive: true };
const withArchivePath: AnimeSnapshotOptions = { dir: '/tmp/snapshots', archive: '/tmp/a.tar.gz' };
// @ts-expect-error archive — только true или строка
const withArchiveFalse: AnimeSnapshotOptions = { dir: '/tmp/snapshots', archive: false };
const hasArchiveMethod: 'archive' extends keyof ShikimoriSnapshots ? true : false = true;
const archiveCall: Promise<AnimeArchiveResult> = snapshots.archive('/tmp/snapshots');
const archiveCallWithOptions: Promise<AnimeArchiveResult> = snapshots.archive('/tmp/snapshots', {
  path: '/tmp/a.tar.gz',
  signal: undefined,
});

// снапшот франшизы: вызов, опции и сужение результата по status
const hasFranchiseMethod: 'franchise' extends keyof ShikimoriSnapshots ? true : false = true;
const franchiseRun: Promise<FranchiseSnapshotResult> = snapshots.franchise('frieren', {
  dir: '/tmp/snapshots',
});
const franchiseAllOptions: FranchiseSnapshotOptions = {
  dir: '/tmp/snapshots',
  censored: false,
  priority: 'user',
  signal: undefined,
};
// @ts-expect-error censored — только boolean
const franchiseBadCensored: FranchiseSnapshotOptions = { dir: '/tmp/snapshots', censored: 'no' };
const franchiseStatus: FranchiseSnapshotStatus = 'written';
let franchiseStored: FranchiseSnapshotStored | undefined;
let franchiseMissing: FranchiseSnapshotMissing | undefined;
declare const franchiseResult: FranchiseSnapshotResult;
if (franchiseResult.status === 'written' || franchiseResult.status === 'unchanged') {
  franchiseStored = franchiseResult;
} else if (franchiseResult.status === 'missing') {
  franchiseMissing = franchiseResult;
}
const franchiseEnvelope: FranchiseSnapshotEnvelope = {
  format: FRANCHISE_SNAPSHOT_FORMAT,
  formatVersion: FRANCHISE_SNAPSHOT_FORMAT_VERSION,
  franchise: 'frieren',
  censored: null,
  fetchedAt: '2027-01-01T12:00:00.000Z',
  data: { animes: [] },
};
const franchiseTypedEnvelope: FranchiseSnapshotEnvelope<AnimeCard> | undefined = undefined;
const franchisePrefix: string = FRANCHISE_SNAPSHOT_FILE_PREFIX;

void [
  projection,
  charactersProjection,
  projectionsList,
  run,
  withAllOptions,
  withArchiveFlag,
  withArchivePath,
  withArchiveFalse,
  hasArchiveMethod,
  archiveCall,
  archiveCallWithOptions,
  hasFranchiseMethod,
  franchiseRun,
  franchiseAllOptions,
  franchiseBadCensored,
  franchiseStatus,
  franchiseStored,
  franchiseMissing,
  franchiseEnvelope,
  franchiseTypedEnvelope,
  franchisePrefix,
  stored,
  failed,
  absent,
  fullOptions,
  minimalOptions,
  archiveOptions,
  archiveResult,
  envelope,
  typedEnvelope,
  charactersEnvelope,
  manifest,
];
