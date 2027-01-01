// Стражи релиза и заметки для GitHub Release: версия package.json и верхний
// раздел CHANGELOG.md обязаны совпадать, тег версии не должен существовать.
// CLI: node scripts/release-check.mjs [--root <dir>] [--repo <owner>/<name>]
//          [--out <file>] [--github-output <file>]
// Коды выхода: 0 — успех, 1 — страж, 2 — ошибка окружения.

import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sanitizeText } from './schema-snapshot.mjs';

// Канонический semver с semver.org: приставка «v» и ведущие нули запрещены
const VERSION_CORE_PATTERN = '(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)';
const PRERELEASE_PATTERN =
  '(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?';
const SEMVER_PATTERN = `${VERSION_CORE_PATTERN}${PRERELEASE_PATTERN}(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?`;

// Заголовок версии: от одного до шести «#», после — только semver
const VERSION_HEADING_RE = new RegExp(`^(#{1,6})\\s+(${SEMVER_PATTERN})\\s*$`);

// Релизная версия — без build metadata: Changesets такие версии не выпускает,
// а «+» в пути git/matching-refs не кодируется
const RELEASE_SEMVER_RE = new RegExp(`^(?:${VERSION_CORE_PATTERN}${PRERELEASE_PATTERN})$`);

// Диагностика (stderr gh, пути ОС) длиннее живых строк SDL — свой предел sanitizeText
const MAX_ERROR_CODEPOINTS = 2000;

/** Расхождение релизного содержимого (версия, CHANGELOG, тег) — код выхода 1. */
class GuardError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = 'GuardError';
  }
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} raw
 * @param {string} source
 * @returns {unknown}
 */
function parseJson(raw, source) {
  try {
    return /** @type {unknown} */ (JSON.parse(raw));
  } catch (cause) {
    throw new Error(`${source} contains invalid JSON: ${errorMessage(cause)}`, { cause });
  }
}

/**
 * @param {string} path
 * @param {string} label
 * @returns {string}
 */
function readTextFile(path, label) {
  try {
    return readFileSync(path, 'utf8');
  } catch (cause) {
    throw new Error(`cannot read ${label} at ${path}: ${errorMessage(cause)}`, { cause });
  }
}

/**
 * Уровень ATX-заголовка строки (1–6) или 0 для обычного текста.
 * @param {string} line
 * @returns {number}
 */
function headingLevelOf(line) {
  const match = /^#{1,6}(?=\s|$)/.exec(line);
  return match === null ? 0 : match[0].length;
}

/**
 * Тело верхнего раздела CHANGELOG: первый заголовок версии обязан равняться
 * версии пакета; тело тянется до заголовка уровня не выше найденного.
 * @param {string} text
 * @param {string} version
 * @returns {string}
 */
export function extractReleaseNotes(text, version) {
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  const headingIndex = lines.findIndex((line) => VERSION_HEADING_RE.test(line));
  if (headingIndex === -1) {
    throw new GuardError(`changelog has no version headings (package version is ${version})`);
  }
  const headingMatch = VERSION_HEADING_RE.exec(lines[headingIndex] ?? '');
  const headingVersion = headingMatch?.[2] ?? '';
  const headingLevel = (headingMatch?.[1] ?? '#').length;
  if (headingVersion !== version) {
    throw new GuardError(
      `changelog top section is ${headingVersion}, package.json version is ${version}`,
    );
  }
  let end = lines.length;
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const level = headingLevelOf(lines[index] ?? '');
    if (level > 0 && level <= headingLevel) {
      end = index;
      break;
    }
  }
  const body = lines
    .slice(headingIndex + 1, end)
    .join('\n')
    .trim();
  if (body === '') {
    throw new GuardError(`changelog section for ${version} is empty`);
  }
  return body;
}

/**
 * @typedef {Object} GhRunResult
 * @property {number | null} status
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * @typedef {(args: readonly string[]) => GhRunResult} GhRunner
 */

/**
 * @param {unknown} ref
 * @returns {string}
 */
function refName(ref) {
  if (typeof ref === 'object' && ref !== null && 'ref' in ref && typeof ref.ref === 'string') {
    return ref.ref;
  }
  return '';
}

/**
 * Существует ли тег: endpoint отдаёт refs по префиксу тега, поэтому совпадать
 * обязан полный ref «refs/tags/<tag>».
 * @param {GhRunner} runGh
 * @param {string} repo
 * @param {string} tag
 * @returns {boolean}
 */
export function tagExists(runGh, repo, tag) {
  // тег приходит от вызывающего и кодируется для пути API целиком
  const result = runGh(['api', `repos/${repo}/git/matching-refs/tags/${encodeURIComponent(tag)}`]);
  if (result.status !== 0) {
    const detail = [result.stderr.trim(), result.stdout.trim()].find((part) => part !== '');
    const code = result.status === null ? '' : ` (exit code ${result.status})`;
    throw new Error(`gh api for tag ${tag}${code} failed: ${detail ?? 'no output'}`);
  }
  const refs = parseJson(result.stdout, 'gh api response');
  if (!Array.isArray(refs)) {
    throw new Error('gh api response is not a JSON array of refs');
  }
  return refs.some((ref) => refName(ref) === `refs/tags/${tag}`);
}

/**
 * @param {readonly string[]} args
 * @returns {GhRunResult}
 */
function runGhCli(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  // Причину сбоя запуска (нет gh в PATH и т. п.) spawnSync отдаёт в error, а не в stderr
  const spawnCause = result.error === undefined ? '' : result.error.message;
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: [result.stderr, spawnCause]
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .join('\n'),
  };
}

/**
 * @typedef {Object} CliOptions
 * @property {string} root
 * @property {string | undefined} repo
 * @property {string | undefined} out
 * @property {string | undefined} githubOutput
 */

/**
 * @param {string} flag
 * @param {string | undefined} value
 * @returns {string}
 */
function requireValue(flag, value) {
  if (value === undefined || value === '') {
    throw new Error(`${flag} requires a non-empty value`);
  }
  return value;
}

/**
 * @param {readonly string[]} argv
 * @param {string | undefined} defaultRoot корень вместо process.cwd() (шов для тестов)
 * @returns {CliOptions}
 */
function parseArgs(argv, defaultRoot) {
  /** @type {CliOptions} */
  const options = {
    root: defaultRoot ?? process.cwd(),
    repo: undefined,
    out: undefined,
    githubOutput: undefined,
  };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (flag === undefined) {
      break;
    }
    const value = requireValue(flag, argv[index + 1]);
    if (flag === '--root') {
      options.root = value;
    } else if (flag === '--repo') {
      options.repo = value;
    } else if (flag === '--out') {
      options.out = value;
    } else if (flag === '--github-output') {
      options.githubOutput = value;
    } else {
      throw new Error(
        `unknown argument ${flag}; supported: --root, --repo, --out, --github-output`,
      );
    }
  }
  return options;
}

/**
 * @param {string} root
 * @returns {string}
 */
function readPackageVersion(root) {
  const path = join(root, 'package.json');
  const parsed = parseJson(readTextFile(path, 'package.json'), 'package.json');
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`package.json at ${path}: root is not an object`);
  }
  if (!('version' in parsed) || typeof parsed.version !== 'string') {
    throw new Error(`package.json at ${path}: "version" is missing or not a string`);
  }
  const version = parsed.version;
  if (!RELEASE_SEMVER_RE.test(version)) {
    throw new GuardError(
      `package.json version ${version} is not a strict semver without build metadata`,
    );
  }
  return version;
}

/**
 * @param {string} outPath
 * @param {string} notes
 */
function writeNotes(outPath, notes) {
  try {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${notes}\n`);
  } catch (cause) {
    throw new Error(`cannot write release notes to ${outPath}: ${errorMessage(cause)}`, {
      cause,
    });
  }
}

// Формат GITHUB_OUTPUT GitHub Actions: построчно «key=value»
/**
 * @param {string} outputPath
 * @param {string} version
 */
function appendVersionOutput(outputPath, version) {
  try {
    appendFileSync(outputPath, `version=${version}\n`);
  } catch (cause) {
    throw new Error(`cannot write version output to ${outputPath}: ${errorMessage(cause)}`, {
      cause,
    });
  }
}

/**
 * @typedef {Object} CliDeps
 * @property {(args: readonly string[]) => GhRunResult} [runGh] проверка тега вместо spawnSync gh
 * @property {string} [root] корень по умолчанию вместо process.cwd()
 * @property {(message: string) => void} [print] приёмник stdout
 * @property {(message: string) => void} [printError] приёмник stderr
 */

/**
 * @param {string} message
 */
function printStdout(message) {
  console.log(message);
}

/**
 * @param {string} message
 */
function printStderr(message) {
  console.error(message);
}

/**
 * Контракт CLI: флаги --root, --repo, --out, --github-output; код выхода 0 —
 * успех, 1 — страж, 2 — ошибка окружения; диагностика уходит в printError.
 * @param {readonly string[]} argv
 * @param {Partial<CliDeps>} [deps]
 * @returns {number} код выхода
 */
export function runCli(argv, deps = {}) {
  const print = deps.print ?? printStdout;
  const printError = deps.printError ?? printStderr;
  try {
    const options = parseArgs(argv, deps.root);
    const version = readPackageVersion(options.root);
    const changelog = readTextFile(join(options.root, 'CHANGELOG.md'), 'CHANGELOG.md');
    const notes = extractReleaseNotes(changelog, version);
    if (
      options.repo !== undefined &&
      tagExists(deps.runGh ?? runGhCli, options.repo, `v${version}`)
    ) {
      throw new GuardError(`tag v${version} already exists in ${options.repo}`);
    }
    if (options.out === undefined) {
      print(notes);
    } else {
      writeNotes(options.out, notes);
      print(`release notes for v${version} written to ${options.out}`);
    }
    if (options.githubOutput !== undefined) {
      appendVersionOutput(options.githubOutput, version);
    }
    return 0;
  } catch (error) {
    // версия приходит из package.json, репозиторий — из argv: печать экранируется целиком
    printError(`release-check: ${sanitizeText(errorMessage(error), MAX_ERROR_CODEPOINTS)}`);
    return error instanceof GuardError ? 1 : 2;
  }
}

// Сравнение по реальным путям с обеих сторон: скрипт может быть вызван через
// junction/симлинк, а ESM-загрузчик сохраняет регистр буквы диска из argv[1].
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
  process.exitCode = runCli(process.argv.slice(2));
}
