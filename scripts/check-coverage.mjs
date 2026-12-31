import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const LINE_THRESHOLD = 0.9;
const BRANCH_THRESHOLD = 0.85;
const FUNCTION_THRESHOLD = 0.9;

// Для файлов без записи в lcov: import, реэкспорт и объявления только из типов
// стираются компилятором и не порождают строк кода в рантайме, поэтому Node не даёт
// по ним записей DA.
const IMPORT_LINE = /^import\s[^;]*;$/;
const EXPORT_FROM_LINE = /^export\s[^;]*\bfrom\s+['"][^'"]*['"];$/;

// Начало схлопываемой инструкции: `import …`, `export {`/`export *` (в т.ч.
// `export type {`; `export const`/`export function` многострочными не бывают
// реэкспортом) либо объявление только из типов: `interface`, `type`, `declare`.
const IMPORT_EXPORT_START = /^(?:import\s|export\s*(?:type\s*)?[{*])/;
const TYPE_START = /^(?:export\s+)?(?:declare\b|interface\b|type\s(?!{))/;

// Эти объявления закрываются `}` без `;`; прочие (`type … = …;`, `declare const …;`)
// заканчиваются `;`.
const BRACE_TERMINATED_START =
  /^(?:export\s+)?(?:interface\b|declare\s+(?:(?:abstract\s+)?class|module|global)\b)/;

/**
 * @typedef {Object} FileCoverage
 * @property {string} file
 * @property {number} linesFound
 * @property {number} linesHit
 * @property {number} branchesFound
 * @property {number} branchesHit
 * @property {number} functionsFound
 * @property {number} functionsHit
 */

/**
 * @typedef {Object} Statement
 * @property {string} first первая строка инструкции — заменяет её целиком
 * @property {string} text накопленный текст инструкции
 * @property {number} scanned позиция, до которой текст уже просканирован
 * @property {number} depth вложенность `{` и `(`
 * @property {string} quote открытый строковый литерал (`'`, `"` или `` ` ``)
 * @property {string} comment открытый комментарий (`//` или `/*`)
 * @property {boolean} braceTerminated тело закрывается `}` без `;`
 */

/** @param {string} sourceFile */
function toRelativeSourceFile(sourceFile) {
  const normalized = sourceFile.replaceAll('\\', '/');
  return relative(root, resolve(root, normalized)).replaceAll('\\', '/');
}

/** @param {string} lcovContent */
function parseRecords(lcovContent) {
  /** @type {FileCoverage[]} */
  const files = [];
  for (const record of lcovContent.split('end_of_record')) {
    /** @type {string | undefined} */
    let sourceFile;
    let linesFound = 0;
    let linesHit = 0;
    let branchesFound = 0;
    let branchesHit = 0;
    let functionsFound = 0;
    let functionsHit = 0;
    for (const line of record.split('\n')) {
      if (line.startsWith('SF:')) {
        sourceFile = line.slice(3);
      } else if (line.startsWith('DA:')) {
        const hits = Number(line.slice(3).split(',')[1]);
        linesFound += 1;
        if (hits > 0) {
          linesHit += 1;
        }
      } else if (line.startsWith('BRDA:')) {
        const taken = line.slice(5).split(',')[3];
        branchesFound += 1;
        if (taken !== undefined && taken !== '-' && Number(taken) > 0) {
          branchesHit += 1;
        }
      } else if (line.startsWith('FN:')) {
        functionsFound += 1;
      } else if (line.startsWith('FNDA:')) {
        if (Number(line.slice(5).split(',')[0]) > 0) {
          functionsHit += 1;
        }
      }
    }
    if (sourceFile === undefined) {
      continue;
    }
    const relativeFile = toRelativeSourceFile(sourceFile);
    if (relativeFile.startsWith('src/') && !relativeFile.startsWith('src/generated/')) {
      files.push({
        file: relativeFile,
        linesFound,
        linesHit,
        branchesFound,
        branchesHit,
        functionsFound,
        functionsHit,
      });
    }
  }
  return files;
}

/**
 * Досканирует текст инструкции с позиции `scanned`.
 * @param {Statement} statement
 * @returns {boolean} инструкция закрыта
 */
function isStatementClosed(statement) {
  const { text } = statement;
  for (let index = statement.scanned; index < text.length; index += 1) {
    const char = text[index];
    if (statement.comment === '//') {
      if (char === '\n') {
        statement.comment = '';
      }
    } else if (statement.comment === '/*') {
      if (char === '*' && text[index + 1] === '/') {
        statement.comment = '';
        index += 1;
      }
    } else if (statement.quote !== '') {
      if (char === '\\') {
        index += 1;
      } else if (char === statement.quote) {
        statement.quote = '';
      }
    } else if (char === '/' && text[index + 1] === '/') {
      statement.comment = '//';
      index += 1;
    } else if (char === '/' && text[index + 1] === '*') {
      statement.comment = '/*';
      index += 1;
    } else if (char === "'" || char === '"' || char === '`') {
      statement.quote = char;
    } else if (char === '{' || char === '(') {
      statement.depth += 1;
    } else if (char === '}' || char === ')') {
      statement.depth -= 1;
      // Тело interface (или `declare module`/`declare global`) не заканчивается `;`.
      if (statement.depth === 0 && char === '}' && statement.braceTerminated) {
        return true;
      }
    } else if (char === ';' && statement.depth <= 0) {
      return true;
    }
  }
  statement.scanned = text.length;
  return false;
}

/**
 * Инструкции `import …;`, `export … from '…';` и объявления только из типов
 * (`interface`, `type`, `declare`) заменяются своей первой строкой — иначе
 * построчные регулярки ниже считают тело инструкции исполнимыми строками.
 * Конец инструкции — `;` на нулевой глубине скобок, а для `interface`/`declare module`
 * вместо него — `}`, закрывающий последнюю скобку. Состояние — глубина `{`/`(`,
 * открытая строка и открытый комментарий.
 * @param {string} content
 */
function collapseStatements(content) {
  /** @type {Statement | undefined} */
  let statement;
  const collapsed = [];
  for (const line of content.split(/\r?\n/)) {
    if (statement === undefined) {
      const trimmed = line.trim();
      if (!IMPORT_EXPORT_START.test(trimmed) && !TYPE_START.test(trimmed)) {
        collapsed.push(line);
        continue;
      }
      statement = {
        first: line,
        text: line,
        scanned: 0,
        depth: 0,
        quote: '',
        comment: '',
        braceTerminated: BRACE_TERMINATED_START.test(trimmed),
      };
    } else {
      statement.text = `${statement.text}\n${line}`;
    }
    if (isStatementClosed(statement)) {
      collapsed.push(statement.first);
      statement = undefined;
    }
  }
  if (statement !== undefined) {
    collapsed.push(statement.first);
  }
  return collapsed.join('\n');
}

/**
 * Исполнимые строки файла без записи в lcov: непустые, не только комментарий,
 * не import, не реэкспорт и не объявление только из типов (в т.ч. многострочные).
 * @param {string} content
 */
function countExecutableLines(content) {
  let executable = 0;
  let inBlockComment = false;
  for (const rawLine of collapseStatements(content).split(/\r?\n/)) {
    let line = rawLine.trim();
    if (inBlockComment) {
      const end = line.indexOf('*/');
      if (end === -1) {
        continue;
      }
      inBlockComment = false;
      line = line.slice(end + 2).trim();
    }
    if (line.startsWith('/*')) {
      const end = line.indexOf('*/', 2);
      if (end === -1) {
        inBlockComment = true;
        continue;
      }
      line = line.slice(end + 2).trim();
    }
    // конец блочного комментария, открывшегося не в начале строки
    if (line.startsWith('*/')) {
      line = line.slice(2).trim();
    }
    if (
      line === '' ||
      line.startsWith('//') ||
      // продолжение блочного комментария — `* текст`; `*name(` — generator-метод
      line === '*' ||
      line.startsWith('* ') ||
      IMPORT_LINE.test(line) ||
      EXPORT_FROM_LINE.test(line) ||
      IMPORT_EXPORT_START.test(line) ||
      TYPE_START.test(line)
    ) {
      continue;
    }
    executable += 1;
  }
  return executable;
}

/** @param {string} dir @param {string[]} acc */
function collectTsFiles(dir, acc) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const entryPath = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      collectTsFiles(entryPath, acc);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      acc.push(entryPath);
    }
  }
  return acc;
}

/** Barrel или файл только из типов. @param {FileCoverage} entry */
function hasNoExecutableLines(entry) {
  return entry.linesFound === 0 && entry.branchesFound === 0 && entry.functionsFound === 0;
}

/** @param {number} hit @param {number} found */
function ratio(hit, found) {
  return found === 0 ? 1 : hit / found;
}

/** @param {number} value */
function percent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

const lcovPath = process.argv[2];
if (lcovPath === undefined) {
  console.error('usage: node scripts/check-coverage.mjs <lcov-file>');
  process.exitCode = 1;
} else {
  try {
    const recorded = parseRecords(readFileSync(lcovPath, 'utf8'));
    const recordedFiles = new Set(recorded.map((entry) => entry.file));
    // lcov содержит только файлы, загруженные тестами; остальное из src/** считаем непокрытым
    const srcDir = resolve(root, 'src');
    const unrecorded = (
      existsSync(srcDir) ? collectTsFiles(srcDir, []).map(toRelativeSourceFile) : []
    ).filter(
      (file) =>
        file.startsWith('src/') && !file.startsWith('src/generated/') && !recordedFiles.has(file),
    );
    const files = [
      ...recorded,
      ...unrecorded.map((file) => ({
        file,
        linesFound: countExecutableLines(readFileSync(resolve(root, file), 'utf8')),
        linesHit: 0,
        branchesFound: 0,
        branchesHit: 0,
        functionsFound: 0,
        functionsHit: 0,
      })),
    ].sort((a, b) => a.file.localeCompare(b.file));
    if (files.length === 0) {
      console.error(
        'no coverage records for src/** and no src/**/*.ts (excluding src/generated/**)',
      );
      process.exitCode = 1;
    } else {
      // файлы без исполнимых строк (barrel, только типы) в пороги не входит — попадание
      // в lcov не влияет
      const counted = files.filter((entry) => !hasNoExecutableLines(entry));
      const totals = counted.reduce(
        (acc, entry) => ({
          linesFound: acc.linesFound + entry.linesFound,
          linesHit: acc.linesHit + entry.linesHit,
          branchesFound: acc.branchesFound + entry.branchesFound,
          branchesHit: acc.branchesHit + entry.branchesHit,
          functionsFound: acc.functionsFound + entry.functionsFound,
          functionsHit: acc.functionsHit + entry.functionsHit,
        }),
        {
          linesFound: 0,
          linesHit: 0,
          branchesFound: 0,
          branchesHit: 0,
          functionsFound: 0,
          functionsHit: 0,
        },
      );
      for (const entry of files) {
        if (hasNoExecutableLines(entry)) {
          console.log(
            `${entry.file}: lines 0.0%, branches 0.0%, functions 0.0% (no executable lines)`,
          );
        } else {
          console.log(
            `${entry.file}: lines ${percent(ratio(entry.linesHit, entry.linesFound))}` +
              `, branches ${percent(ratio(entry.branchesHit, entry.branchesFound))}` +
              `, functions ${percent(ratio(entry.functionsHit, entry.functionsFound))}`,
          );
        }
      }
      console.log(
        `total (src/**, excl. src/generated/**): lines ${percent(ratio(totals.linesHit, totals.linesFound))}` +
          `, branches ${percent(ratio(totals.branchesHit, totals.branchesFound))}` +
          `, functions ${percent(ratio(totals.functionsHit, totals.functionsFound))}`,
      );
      console.log(
        `thresholds: lines >= ${percent(LINE_THRESHOLD)}, branches >= ${percent(BRANCH_THRESHOLD)}` +
          `, functions >= ${percent(FUNCTION_THRESHOLD)}`,
      );
      const lineRatio = ratio(totals.linesHit, totals.linesFound);
      const branchRatio = ratio(totals.branchesHit, totals.branchesFound);
      const functionRatio = ratio(totals.functionsHit, totals.functionsFound);
      if (
        lineRatio < LINE_THRESHOLD ||
        branchRatio < BRANCH_THRESHOLD ||
        functionRatio < FUNCTION_THRESHOLD
      ) {
        console.error(
          `coverage below thresholds: lines ${percent(lineRatio)}, branches ${percent(branchRatio)}` +
            `, functions ${percent(functionRatio)}`,
        );
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(
      `cannot read ${lcovPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
