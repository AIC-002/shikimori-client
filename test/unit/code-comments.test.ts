// Пакет отгружает комментарии и TSDoc из src/** потребителю, у которого нет SPEC.md
// и DECISIONS.md, — ссылки на внутренние документы в поставляемом коде запрещены.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

type CommentViolation = {
  file: string;
  line: number;
  fragment: string;
  position: number;
};

type ScopeFile = {
  display: string;
  absolute: string;
  scriptKind: ts.ScriptKind;
};

const root = fileURLToPath(new URL('../..', import.meta.url));

const MAX_FRAGMENT_LENGTH = 120;

// Требования владельца проекта к тексту комментариев поставляемого кода.
// Семейства идентификаторов требований перечислены по таблицам SPEC.md (D-0034).
const PATTERNS: readonly RegExp[] = [
  /§/gu,
  /\bD-\d{4}\b/g,
  /\b(?:API|DOC|RTY|AUTH|SCH|ERR|OBS)-\d+\b/gu,
  // JS \b опирается на ASCII \w и вокруг кириллицы не работает — границы заданы явно.
  /(?<![\p{L}\p{N}_])стади(?:ею|ей|ями|ям|ях|я|и|ю|е|й)(?![\p{L}\p{N}_])/giu,
];

/** Относительные пути файлов области с разделителем «/», в лексикографическом порядке. */
function listRelativePaths(dir: string, extension: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

/** Файлы одной области; непустота области проверяется самим тестом. */
function scopeFiles(dir: string, extension: string, prefix: string, exclude?: string): ScopeFile[] {
  return listRelativePaths(dir, extension)
    .filter((entry) => exclude === undefined || !entry.startsWith(exclude))
    .map((entry) => ({
      display: `${prefix}/${entry}`,
      absolute: join(dir, ...entry.split('/')),
      scriptKind: extension === '.ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS,
    }));
}

/** Корневой конфиг: отсутствие файла — падение, а не тихий зелёный. */
function rootScopeFile(name: string): ScopeFile {
  const absolute = join(root, name);
  assert.ok(existsSync(absolute), `root config file ${name} is missing`);
  return {
    display: name,
    absolute,
    scriptKind: name.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  };
}

/** Кусок комментария с совпадением: пробельные последовательности схлопнуты, длина ограничена. */
function commentFragment(comment: string, matchStart: number, matchLength: number): string {
  const from = Math.max(0, matchStart - 60);
  const to = Math.min(comment.length, matchStart + matchLength + 55);
  const collapsed = comment.slice(from, to).replace(/\s+/gu, ' ').trim();
  const escaped = escapeControlChars(collapsed);
  const body =
    escaped.length > MAX_FRAGMENT_LENGTH ? escaped.slice(0, MAX_FRAGMENT_LENGTH) : escaped;
  const prefix = from > 0 ? '…' : '';
  const suffix = to < comment.length ? '…' : '';
  return `${prefix}${body}${suffix}`;
}

function escapeControlChar(char: string): string {
  if (char === '\t') return '\\t';
  if (char === '\n') return '\\n';
  if (char === '\r') return '\\r';
  return `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`;
}

function escapeControlChars(text: string): string {
  let escaped = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    escaped += code <= 0x1f || code === 0x7f ? escapeControlChar(char) : char;
  }
  return escaped;
}

/** Совпадения ищутся только в тексте trivia-комментариев: строки и код не совпадают. */
function collectCommentMatches(
  file: ScopeFile,
  source: ts.SourceFile,
  comment: string,
  commentStart: number,
): CommentViolation[] {
  const matches: CommentViolation[] = [];
  for (const pattern of PATTERNS) {
    for (const match of comment.matchAll(pattern)) {
      const offset = match.index ?? 0;
      const { line } = source.getLineAndCharacterOfPosition(commentStart + offset);
      matches.push({
        file: file.display,
        line: line + 1,
        fragment: commentFragment(comment, offset, match[0].length),
        position: commentStart + offset,
      });
    }
  }
  return matches;
}

/** Комментарии файла по trivia-токенам сканера typescript по тексту того же файла. */
function collectViolations(file: ScopeFile): CommentViolation[] {
  const text = readFileSync(file.absolute, 'utf8');
  const source = ts.createSourceFile(
    file.absolute,
    text,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    file.scriptKind,
  );
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    text,
  );
  const violations: CommentViolation[] = [];
  // Сырой сканер лишён грамматики: `}` подстановки шаблона он отдаёт как обычную
  // CloseBraceToken — без пересканирования хвост шаблона съедает код с комментариями.
  const substitutionBraces: number[] = [];
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    const braces = substitutionBraces.at(-1);
    if (token === ts.SyntaxKind.CloseBraceToken && braces === 0) {
      token = scanner.reScanTemplateToken(false);
      if (token === ts.SyntaxKind.TemplateTail) {
        substitutionBraces.pop();
      }
    } else {
      if (token === ts.SyntaxKind.OpenBraceToken && braces !== undefined) {
        substitutionBraces[substitutionBraces.length - 1] = braces + 1;
      } else if (token === ts.SyntaxKind.CloseBraceToken && braces !== undefined) {
        substitutionBraces[substitutionBraces.length - 1] = braces - 1;
      } else if (token === ts.SyntaxKind.TemplateHead) {
        substitutionBraces.push(0);
      } else if (token === ts.SyntaxKind.TemplateTail) {
        substitutionBraces.pop();
      } else if (
        token === ts.SyntaxKind.SingleLineCommentTrivia ||
        token === ts.SyntaxKind.MultiLineCommentTrivia
      ) {
        violations.push(
          ...collectCommentMatches(file, source, scanner.getTokenText(), scanner.getTokenStart()),
        );
      }
    }
    token = scanner.scan();
  }
  return violations;
}

function byFileAndPosition(a: CommentViolation, b: CommentViolation): number {
  if (a.file !== b.file) {
    return a.file < b.file ? -1 : 1;
  }
  return a.position - b.position;
}

/** Сообщение провала: сводка по областям и полный список «файл:строка: фрагмент». */
function violationReport(violations: readonly CommentViolation[]): string {
  const byArea = { src: 0, scripts: 0, root: 0 };
  for (const violation of violations) {
    if (violation.file.startsWith('src/')) {
      byArea.src += 1;
    } else if (violation.file.startsWith('scripts/')) {
      byArea.scripts += 1;
    } else {
      byArea.root += 1;
    }
  }
  const header =
    `${violations.length} comment fragment(s) reference internal project documents ` +
    `(src: ${byArea.src}, scripts: ${byArea.scripts}, root: ${byArea.root}):`;
  const lines = violations.map(
    (violation) => `${violation.file}:${violation.line}: ${violation.fragment}`,
  );
  return [header, ...lines].join('\n');
}

test('comments in shipped sources do not reference internal project documents', () => {
  const srcFiles = scopeFiles(join(root, 'src'), '.ts', 'src', 'generated/');
  const scriptsFiles = scopeFiles(join(root, 'scripts'), '.mjs', 'scripts');
  const rootFiles = [rootScopeFile('codegen.ts'), rootScopeFile('eslint.config.js')];
  assert.ok(srcFiles.length > 0, 'src scope is empty: the guard has nothing to scan');
  assert.ok(scriptsFiles.length > 0, 'scripts scope is empty: the guard has nothing to scan');

  const violations = [...srcFiles, ...scriptsFiles, ...rootFiles]
    .flatMap(collectViolations)
    .sort(byFileAndPosition);

  assert.deepEqual(violations, [], violationReport(violations));
});
