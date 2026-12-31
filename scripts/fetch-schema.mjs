// Обновление снимка SDL: только живой режим (SHIKIMORI_LIVE=1 и
// SHIKIMORI_USER_AGENT). Тело ответа со статусом 200 проверяется как схема
// GraphQL до записи, снимок читается до запроса — невалидный ответ его не
// тронет. Коды выхода: 0 — записано или не изменилось, 2 — ошибка.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Kind в graphql 17 — и тип, и namespace: в JS-файле доступен только как
// свойство namespace-импорта
import * as graphql from 'graphql';

import {
  SNAPSHOT_PATH,
  fetchSdl,
  normalizeSdl,
  requireLiveEnv,
  sanitizeText,
} from './schema-snapshot.mjs';

/**
 * Тело живого ответа обязано быть схемой GraphQL: операции и фрагменты,
 * отсутствие корневого Query и пустой документ — не схема.
 * @param {string} live
 * @returns {void}
 */
function validateSchemaDocument(live) {
  try {
    const documentAST = graphql.parse(live);
    if (
      documentAST.definitions.some(
        (definition) =>
          definition.kind === graphql.Kind.OPERATION_DEFINITION ||
          definition.kind === graphql.Kind.FRAGMENT_DEFINITION,
      )
    ) {
      throw new Error('executable definitions present');
    }
    const schema = graphql.buildASTSchema(documentAST);
    const queryType = schema.getQueryType();
    if (queryType === undefined || queryType === null) {
      throw new Error('no Query root type');
    }
    // Структуры мало: корень-скаляр или поле неизвестного типа разбираются и
    // строятся, но схемой не работают
    const problems = graphql.validateSchema(schema);
    if (problems.length > 0) {
      throw new Error(problems.map((problem) => problem.message).join('; '));
    }
  } catch (cause) {
    throw new Error(
      `response is not a valid GraphQL schema: ${sanitizeText(
        cause instanceof Error ? cause.message : String(cause),
      )}`,
      { cause },
    );
  }
}

async function updateSnapshot() {
  const { userAgent } = requireLiveEnv(process.env);
  const current = existsSync(SNAPSHOT_PATH) ? readFileSync(SNAPSHOT_PATH, 'utf8') : null;
  const live = normalizeSdl(await fetchSdl(userAgent));
  validateSchemaDocument(live);
  const bytes = Buffer.byteLength(live, 'utf8');
  if (current !== null && current === live) {
    console.log(`unchanged (${bytes} bytes); next: pnpm codegen`);
    return;
  }
  mkdirSync(dirname(SNAPSHOT_PATH), { recursive: true });
  // Запись через файл-соседа и rename в том же каталоге: сбой посреди записи
  // усекает временный файл, а не существующий снимок
  const tempPath = `${SNAPSHOT_PATH}.tmp`;
  try {
    writeFileSync(tempPath, live);
    renameSync(tempPath, SNAPSHOT_PATH);
  } finally {
    try {
      rmSync(tempPath, { force: true, recursive: true });
    } catch {
      // Неудачная уборка не должна заслонять ошибку rename
    }
  }
  console.log(`updated (${bytes} bytes); next: pnpm codegen`);
}

try {
  await updateSnapshot();
} catch (error) {
  console.error(`fetch-schema: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
