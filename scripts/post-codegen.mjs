// Пост-обработка вывода @graphql-codegen: чистый модуль без CLI. Режимы записи
// и проверки строят одно и то же ожидаемое дерево — сырой gql.ts на диск не
// попадает.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Вывод generate(): относительное имя файла и содержимое.
 * @typedef {Object} GeneratedFile
 * @property {string} filename
 * @property {string} content
 */

/** Единственный разрешённый `.js`-спецификатор: в runtime его никто не грузит. */
export const INDEX_CONTENT = "export * from './graphql.js';\n";

// Позиция модульного спецификатора: `from '…'` или `import('…')`.
const RELATIVE_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.\.?\/[^'"]*)\2/g;

const DECORATION_IMPORT =
  /import\s+type\s+\{\s*DocumentTypeDecoration\s*\}\s+from\s+(['"])@graphql-typed-document-node\/core\1;?/;
const LOCAL_DECORATION_IMPORT =
  "import type { DocumentTypeDecoration } from '../graphql/typed-document.ts';";

const BARE_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*)(['"])(?!\.|\.{2}\/|\/)[^'"]+\2/;

// Описания из SDL попадают в JSDoc вывода как есть: директива ts-ignore /
// ts-expect-error / eslint из враждебной схемы подавила бы проверку типов
// потребителя или сломала сборку — кодогенерация падает, ничего не пишется.
// Плагин печатает описание и однострочно («/** ts-… */»), и строками
// продолжения (« * ts-…»), ловим обе формы.
const HOSTILE_DIRECTIVE = /^\s*(?:\*|\/\*\*)\s*@(ts-|eslint)/m;

/**
 * В относительных импортах без расширения ставит `.js` (в `from './x'` и `import('./x')`).
 * @param {string} content
 * @returns {string}
 */
export function fixRelativeImports(content) {
  /**
   * @param {string} match
   * @param {string} prefix
   * @param {string} quote
   * @param {string} specifier
   */
  const replaceSpecifier = (match, prefix, quote, specifier) => {
    const baseName = specifier.split('/').at(-1) ?? specifier;
    // уже с расширением (.js/.ts/…) — не трогаем: локальный импорт декорации — .ts
    return baseName.includes('.') ? match : `${prefix}${quote}${specifier}.js${quote}`;
  };
  return content.replace(RELATIVE_SPECIFIER, replaceSpecifier);
}

/**
 * Заменяет импорт DocumentTypeDecoration из @graphql-typed-document-node/core
 * локальным типом: публикуемые декларации не ссылаются на внешние пакеты.
 * @param {string} content
 * @returns {string}
 */
export function localizeDecorationImport(content) {
  const replaced = content.replace(DECORATION_IMPORT, LOCAL_DECORATION_IMPORT);
  if (replaced.includes('@graphql-typed-document-node')) {
    throw new Error(
      'unexpected @graphql-typed-document-node reference: only the DocumentTypeDecoration import is known',
    );
  }
  return replaced;
}

/**
 * Применяет фиксы к одному файлу вывода.
 * @param {string} content
 * @returns {string}
 */
function processContent(content) {
  return localizeDecorationImport(fixRelativeImports(content));
}

/**
 * Ожидаемое дерево src/generated: выбрасывает gql.ts (overloads для graphql()
 * не нужны — документы лежат в .graphql), заменяет index.ts, правит импорты.
 * Бросает ошибку, если после обработки остался bare-спецификатор.
 * @param {readonly GeneratedFile[]} files
 * @returns {Map<string, string>} имя файла как в выводе generate() → содержимое
 */
export function postProcessGeneratedFiles(files) {
  /** @type {Map<string, string>} */
  const result = new Map();
  for (const file of [...files].sort((a, b) => a.filename.localeCompare(b.filename))) {
    const relativeName = file.filename.replaceAll('\\', '/');
    const baseName = relativeName.split('/').at(-1) ?? relativeName;
    if (baseName === 'gql.ts') {
      continue;
    }
    if (baseName === 'index.ts') {
      result.set(relativeName, INDEX_CONTENT);
      continue;
    }
    const content = processContent(file.content);
    if (HOSTILE_DIRECTIVE.test(content)) {
      throw new Error(`hostile JSDoc directive (ts-*/eslint) in generated ${relativeName}`);
    }
    result.set(relativeName, content);
  }
  for (const [name, content] of result) {
    if (BARE_SPECIFIER.test(content)) {
      throw new Error(`bare module specifier left in ${name} after post-processing`);
    }
  }
  return result;
}

/**
 * Файлы каталога рекурсивно.
 * @param {string} dir
 * @returns {Map<string, string>} относительный posix-путь → содержимое
 */
export function readTree(dir) {
  /** @type {Map<string, string>} */
  const files = new Map();
  /**
   * @param {string} current
   * @param {string} prefix
   */
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const name = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(path, name);
      } else if (entry.isFile()) {
        files.set(name, readFileSync(path, 'utf8'));
      }
    }
  };
  walk(dir, '');
  return files;
}

/**
 * Расхождение деревьев: missing — ожидается, но отсутствует; extra — есть,
 * но не ожидается; changed — содержимое отличается.
 * @param {Map<string, string>} expected
 * @param {Map<string, string>} actual
 * @returns {{ missing: string[], extra: string[], changed: string[] }}
 */
export function diffTrees(expected, actual) {
  const missing = [...expected.keys()].filter((name) => !actual.has(name));
  const extra = [...actual.keys()].filter((name) => !expected.has(name));
  const changed = [...expected.keys()].filter(
    (name) => actual.has(name) && actual.get(name) !== expected.get(name),
  );
  return { missing, extra, changed };
}
