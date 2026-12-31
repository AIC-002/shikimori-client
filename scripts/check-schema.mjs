// Проверка снимка SDL: --file <path> — офлайн-сравнение, без аргументов —
// живой режим (SHIKIMORI_LIVE=1 и SHIKIMORI_USER_AGENT, до любого I/O).
// Коды выхода: 0 — совпало, 1 — отличается, 2 — ошибка.

import { readFileSync } from 'node:fs';

import {
  SNAPSHOT_PATH,
  compareSdl,
  fetchSdl,
  requireLiveEnv,
  sanitizeText,
} from './schema-snapshot.mjs';

/**
 * @param {import('./schema-snapshot.mjs').SdlComparison} comparison
 * @returns {number} код выхода
 */
function report(comparison) {
  if (comparison.equal) {
    console.log(
      `schema snapshot is up to date (${comparison.snapshotScalars} scalars,` +
        ` ${comparison.snapshotDeprecated} @deprecated)`,
    );
    return 0;
  }
  const diff = comparison.firstDiff;
  const where =
    diff === undefined
      ? ''
      : ` at line ${diff.line}: ${sanitizeText(diff.snapshot)} -> ${sanitizeText(diff.live)}`;
  console.log(`schema snapshot differs${where}`);
  console.log(
    `scalars: ${comparison.snapshotScalars} -> ${comparison.liveScalars};` +
      ` @deprecated: ${comparison.snapshotDeprecated} -> ${comparison.liveDeprecated}`,
  );
  console.log('next: pnpm schema:fetch && pnpm codegen');
  return 1;
}

async function main() {
  const fileFlag = process.argv.indexOf('--file');
  let liveText;
  if (fileFlag !== -1) {
    const path = process.argv[fileFlag + 1];
    if (path === undefined || path === '') {
      throw new Error('--file requires a path');
    }
    liveText = readFileSync(path, 'utf8');
  } else {
    const { userAgent } = requireLiveEnv(process.env);
    liveText = await fetchSdl(userAgent);
  }
  return report(compareSdl(readFileSync(SNAPSHOT_PATH, 'utf8'), liveText));
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`check-schema: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
