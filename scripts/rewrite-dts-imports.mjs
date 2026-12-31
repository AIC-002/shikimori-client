// tsc с rewriteRelativeImportExtensions переписывает «.ts»-спецификаторы только
// в JS-emit; в декларациях они остаются (TypeScript 6.0), а в публикуемом dist
// допустимы только «.js». Скрипт заменяет расширения относительных импортов в
// dist/**/*.d.ts после каждой сборки: его вызывают `pnpm build` и pack-smoke.

import { readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXTENSION_MAP = new Map([
  ['.ts', '.js'],
  ['.mts', '.mjs'],
  ['.cts', '.cjs'],
  ['.tsx', '.js'],
]);

// Позиция модульного спецификатора в декларации: `from '…'` или `import('…')`.
const SPECIFIER_PATTERN = /(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.\.?\/[^'"]+)\2/g;

/**
 * @param {string} specifier
 * @returns {string}
 */
function rewriteExtension(specifier) {
  for (const [from, to] of EXTENSION_MAP) {
    if (specifier.endsWith(from)) {
      return `${specifier.slice(0, -from.length)}${to}`;
    }
  }
  return specifier;
}

/**
 * @param {string} file
 * @returns {boolean} true, если файл изменён
 */
function rewriteFile(file) {
  const source = readFileSync(file, 'utf8');
  /**
   * @param {string} match
   * @param {string} prefix
   * @param {string} quote
   * @param {string} specifier
   */
  const replaceSpecifier = (match, prefix, quote, specifier) => {
    const replacement = rewriteExtension(specifier);
    return replacement === specifier ? match : `${prefix}${quote}${replacement}${quote}`;
  };
  const rewritten = source.replace(SPECIFIER_PATTERN, replaceSpecifier);
  if (rewritten !== source) {
    writeFileSync(file, rewritten);
    return true;
  }
  return false;
}

/**
 * @param {string} directory
 * @returns {string[]}
 */
function listDeclarationFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listDeclarationFiles(path));
    } else if (entry.name.endsWith('.d.ts')) {
      files.push(path);
    }
  }
  return files;
}

/**
 * Заменяет расширения относительных импортов в декларациях каталога dist.
 * @param {string} distDir
 * @returns {number} число изменённых файлов
 */
export function rewriteDtsImports(distDir) {
  let changed = 0;
  for (const file of listDeclarationFiles(distDir)) {
    if (rewriteFile(file)) {
      changed += 1;
    }
  }
  return changed;
}

// Сравнение по реальным путям с обеих сторон: скрипт может быть вызван через
// junction/симлинк, а ESM-загрузчик сохраняет регистр буквы диска из argv[1],
// тогда как native-realpath возвращает каноническую прописную.
function invokedAsScript() {
  if (process.argv[1] === undefined) {
    return false;
  }
  try {
    return (
      realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))
    );
  } catch {
    // argv[1] не читается как путь к файлу — скриптом не является
    return false;
  }
}

if (invokedAsScript()) {
  const distDir = join(fileURLToPath(new URL('..', import.meta.url)), 'dist');
  console.log(`rewrite-dts-imports: ${rewriteDtsImports(distDir)} file(s) updated`);
}
