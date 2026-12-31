// Кодогенерация: generate() в память, та же пост-обработка, побайтовое
// сравнение (--check) или запись изменившегося. Все пути — относительно
// process.cwd(); коды выхода: 0 — совпало/записано, 1 — есть отличия,
// 2 — ошибка генерации.

import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { createContext, generate, parseArgv } from '@graphql-codegen/cli';

import { diffTrees, postProcessGeneratedFiles, readTree } from './post-codegen.mjs';

const GENERATED_DIR = 'src/generated';

/**
 * Ожидаемое дерево src/generated из конфига codegen.ts в текущем каталоге.
 * @returns {Promise<Map<string, string>>} имя файла относительно src/generated → содержимое
 */
async function buildExpectedTree() {
  const context = await createContext(
    parseArgv(['node', 'graphql-codegen', '--config', 'codegen.ts', '--silent']),
  );
  const output = await generate(context, false);
  if (!Array.isArray(output)) {
    throw new Error('codegen returned no file output');
  }
  const processed = postProcessGeneratedFiles(output);
  const expected = new Map();
  for (const [name, content] of processed) {
    const relativeName = name.startsWith(`${GENERATED_DIR}/`)
      ? name.slice(GENERATED_DIR.length + 1)
      : undefined;
    if (relativeName === undefined || relativeName === '') {
      throw new Error(`codegen output outside ${GENERATED_DIR}: ${name}`);
    }
    expected.set(relativeName, content);
  }
  return expected;
}

/**
 * Удаляет опустевшие каталоги внутри src/generated (после удаления лишних файлов).
 * @param {string} directory
 * @returns {void}
 */
function pruneEmptyDirs(directory) {
  if (!existsSync(directory)) {
    return;
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const path = join(directory, entry.name);
      pruneEmptyDirs(path);
      try {
        rmdirSync(path);
      } catch {
        // не опустел (внутри чужие файлы) — оставляем как есть
      }
    }
  }
}

/**
 * Записывает только изменившиеся файлы; лишние удаляет только внутри src/generated.
 * @param {Map<string, string>} expected
 * @returns {number} число перезаписанных файлов
 */
function applyTree(expected) {
  /** @type {Map<string, string>} */
  const actual = existsSync(GENERATED_DIR) ? readTree(GENERATED_DIR) : new Map();
  let written = 0;
  for (const [name, content] of expected) {
    if (actual.get(name) === content) {
      continue;
    }
    const path = join(GENERATED_DIR, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    written += 1;
  }
  let removed = false;
  for (const name of actual.keys()) {
    if (!expected.has(name)) {
      rmSync(join(GENERATED_DIR, name), { force: true });
      removed = true;
    }
  }
  if (removed) {
    pruneEmptyDirs(GENERATED_DIR);
  }
  return written;
}

/**
 * Сравнивает ожидаемое дерево с src/generated.
 * @param {Map<string, string>} expected
 * @returns {boolean} true — есть отличия
 */
function reportDiff(expected) {
  /** @type {Map<string, string>} */
  const actual = existsSync(GENERATED_DIR) ? readTree(GENERATED_DIR) : new Map();
  const { missing, extra, changed } = diffTrees(expected, actual);
  if (missing.length > 0) {
    console.log(`missing:\n${missing.map((name) => `  ${name}`).join('\n')}`);
  }
  if (extra.length > 0) {
    console.log(`stale:\n${extra.map((name) => `  ${name}`).join('\n')}`);
  }
  if (changed.length > 0) {
    console.log(`modified:\n${changed.map((name) => `  ${name}`).join('\n')}`);
  }
  return missing.length + extra.length + changed.length > 0;
}

async function main() {
  const checkMode = process.argv.includes('--check');
  const expected = await buildExpectedTree();
  if (checkMode) {
    if (reportDiff(expected)) {
      console.error(`codegen:check: ${GENERATED_DIR} is out of date; run "pnpm codegen"`);
      process.exitCode = 1;
    }
    return;
  }
  console.log(`codegen: ${applyTree(expected)} file(s) written to ${GENERATED_DIR}`);
}

try {
  await main();
} catch (error) {
  console.error(`codegen: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 2;
}
