// Полный GraphQL-парсер не используется: строковые документы читает лёгкий
// сканер, поведение идентично при установленном и отсутствующем peer-пакете graphql.

import { ShikimoriArgumentError, ShikimoriDependencyError } from '../errors.ts';
import type { TypedDocument, TypedDocumentLike, TypedDocumentNodeLike } from './typed-document.ts';

type OperationKind = 'query' | 'mutation' | 'subscription';

/** Операция, найденная сканером в строковом документе. */
export interface ScannedOperation {
  readonly kind: OperationKind;
  readonly name: string | null;
}

/** Документ после нормализации: текст, тип и имя выбранной операции. */
export interface NormalizedDocument {
  readonly query: string;
  readonly kind: OperationKind;
  readonly name: string | null;
}

function isNameStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function isDocumentNode(value: object): value is TypedDocumentNodeLike {
  return (value as { kind?: unknown }).kind === 'Document';
}

function isDocumentStringLike(value: object): value is TypedDocumentLike {
  return !isDocumentNode(value);
}

function isNameChar(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

function readName(query: string, start: number): string {
  let end = start;
  while (end < query.length && isNameChar(query[end] ?? '')) {
    end += 1;
  }
  return query.slice(start, end);
}

/** Индекс после закрывающей кавычки строкового литерала (`"` или `'`). */
function skipString(query: string, start: number): number {
  const quote = query[start];
  let index = start + 1;
  while (index < query.length) {
    const char = query[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === quote || char === '\n') {
      return index + 1;
    }
    index += 1;
  }
  return index;
}

/** Индекс после закрывающих `"""` блочной строки с учётом экранирования `\"""`. */
function skipBlockString(query: string, start: number): number {
  let index = start + 3;
  while (index < query.length) {
    if (query.startsWith('\\"""', index)) {
      index += 4;
      continue;
    }
    if (query.startsWith('"""', index)) {
      return index + 3;
    }
    index += 1;
  }
  return index;
}

/** Индекс после конца строки (комментарий `#` до перевода строки). */
function skipLineComment(query: string, start: number): number {
  const end = query.indexOf('\n', start);
  return end === -1 ? query.length : end + 1;
}

function isTrivia(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === ',';
}

/** Пропуск пробелов, запятых, комментариев и литералов; возвращает первый значимый символ. */
function skipTrivia(query: string, start: number): number {
  let index = start;
  while (index < query.length) {
    const char = query[index] ?? '';
    if (isTrivia(char)) {
      index += 1;
      continue;
    }
    if (char === '#') {
      index = skipLineComment(query, index);
      continue;
    }
    if (query.startsWith('"""', index)) {
      index = skipBlockString(query, index);
      continue;
    }
    if (char === '"' || char === "'") {
      index = skipString(query, index);
      continue;
    }
    return index;
  }
  return index;
}

/** Индекс после сбалансированной по `{}` группы, начинающейся в `start`. */
function skipSelectionSet(query: string, start: number): number {
  let depth = 0;
  let index = start;
  while (index < query.length) {
    const char = query[index] ?? '';
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    } else if (char === '#') {
      index = skipLineComment(query, index);
      continue;
    } else if (query.startsWith('"""', index)) {
      index = skipBlockString(query, index);
      continue;
    } else if (char === '"' || char === "'") {
      index = skipString(query, index);
      continue;
    }
    index += 1;
  }
  return index;
}

/**
 * Индекс начала selection set операции: после имени, определений переменных и
 * директив. Внутренние группы `( … )` и `{ … }` (input-объекты в дефолтах)
 * пропускаются целиком.
 */
function skipOperationHeader(query: string, start: number): number {
  let index = skipTrivia(query, start);
  let parenDepth = 0;
  let braceDepth = 0;
  while (index < query.length) {
    const char = query[index] ?? '';
    if (parenDepth === 0 && braceDepth === 0 && char === '{') {
      return index;
    }
    if (char === '(') {
      parenDepth += 1;
    } else if (char === ')') {
      parenDepth -= 1;
    } else if (char === '{') {
      braceDepth += 1;
    } else if (char === '}') {
      braceDepth -= 1;
    } else if (char === '#') {
      index = skipLineComment(query, index);
      continue;
    } else if (query.startsWith('"""', index)) {
      index = skipBlockString(query, index);
      continue;
    } else if (char === '"' || char === "'") {
      index = skipString(query, index);
      continue;
    }
    index += 1;
  }
  return index;
}

/**
 * Есть ли обращение к переменной `$name` вне строковых литералов и комментариев.
 * Смотрится весь текст документа: переменная может использоваться только во
 * фрагменте, на который ссылается операция.
 */
function hasVariableToken(query: string, name: string): boolean {
  let index = 0;
  while (index < query.length) {
    const char = query[index] ?? '';
    if (isTrivia(char)) {
      index += 1;
      continue;
    }
    if (char === '#') {
      index = skipLineComment(query, index);
      continue;
    }
    if (query.startsWith('"""', index)) {
      index = skipBlockString(query, index);
      continue;
    }
    if (char === '"' || char === "'") {
      index = skipString(query, index);
      continue;
    }
    if (char === '$' && readName(query, index + 1) === name) {
      return true;
    }
    index += 1;
  }
  return false;
}

/**
 * Мини-сканер операций строкового документа: ключевые слова внутри
 * строк, комментариев и вложенных блоков операциями не считаются. Анонимная
 * форма `{ … }` — операция `query` без имени; фрагменты пропускаются.
 */
export function scanOperations(query: string): readonly ScannedOperation[] {
  const operations: ScannedOperation[] = [];
  let index = 0;
  while (index < query.length) {
    const char = query[index] ?? '';
    if (isTrivia(char)) {
      index += 1;
      continue;
    }
    if (char === '#') {
      index = skipLineComment(query, index);
      continue;
    }
    if (query.startsWith('"""', index)) {
      index = skipBlockString(query, index);
      continue;
    }
    if (char === '"' || char === "'") {
      index = skipString(query, index);
      continue;
    }
    if (char === '{') {
      index = skipSelectionSet(query, index);
      operations.push({ kind: 'query', name: null });
      continue;
    }
    if (isNameStart(char)) {
      const word = readName(query, index);
      const after = query[index + word.length] ?? '';
      const isKeyword = after === '' || !isNameChar(after);
      if (isKeyword && (word === 'query' || word === 'mutation' || word === 'subscription')) {
        const headerStart = index + word.length;
        const nameStart = skipTrivia(query, headerStart);
        const nameChar = query[nameStart] ?? '';
        let name: string | null = null;
        let afterName = nameStart;
        if (isNameStart(nameChar) && nameStart > headerStart) {
          const candidate = readName(query, nameStart);
          const boundary = query[nameStart + candidate.length] ?? '';
          if (boundary === '' || !isNameChar(boundary)) {
            name = candidate;
            afterName = nameStart + candidate.length;
          }
        }
        const selectionStart = skipOperationHeader(query, afterName);
        index = skipSelectionSet(query, selectionStart);
        operations.push({ kind: word, name });
        continue;
      }
      if (isKeyword && word === 'fragment') {
        const typeStart = skipOperationHeader(query, index + word.length);
        index = skipSelectionSet(query, typeStart);
        continue;
      }
      index += word.length;
      continue;
    }
    index += 1;
  }
  return operations;
}

/**
 * Выбор операции: `operationName ?? единственная`; несколько операций
 * без `operationName`, отсутствие нужной операции и пустой документ —
 * `ShikimoriArgumentError`; выбранный `subscription` — тоже.
 */
export function selectOperation(
  operations: readonly ScannedOperation[],
  operationName: string | undefined,
): ScannedOperation {
  if (operations.length === 0) {
    throw new ShikimoriArgumentError();
  }
  let selected: ScannedOperation | undefined;
  if (operationName === undefined) {
    if (operations.length > 1) {
      throw new ShikimoriArgumentError();
    }
    selected = operations[0];
  } else {
    selected = operations.find(
      (operation) => operation.name === operationName && operation.kind !== 'subscription',
    );
  }
  if (selected === undefined || selected.kind === 'subscription') {
    throw new ShikimoriArgumentError();
  }
  return selected;
}

/**
 * Страж переменных для helper'ов: подстановку переменных делает helper,
 * поэтому документ обязан обращаться к каждой из них; токены внутри строковых
 * литералов и комментариев не считаются.
 */
export function requireVariableTokens(
  query: string,
  names: readonly string[],
  purpose: string,
): void {
  const missing = names.filter((name) => !hasVariableToken(query, name));
  if (missing.length === 0) {
    return;
  }
  const list = missing.map((name) => `$${name}`).join(' and ');
  throw new ShikimoriArgumentError(
    {},
    `${purpose} document must use the ${list} variable${missing.length > 1 ? 's' : ''}`,
  );
}

/**
 * Документ к строке и выбранной операции: нормализация текста, скан операций и
 * выбор по `operationName`. `DocumentNode` печатается через
 * ленивый `import('graphql')`; без пакета — `ShikimoriDependencyError`.
 * Строкоподобный объект читается через `toString()`.
 *
 * TVariables = never — приёмник любого TypedDocument<R, V>: параметры
 * контравариантны, а never присваивается всему.
 */
export async function normalizeDocument(
  document: TypedDocument<unknown, never>,
  operationName: string | undefined,
): Promise<NormalizedDocument> {
  let query: string;
  if (typeof document === 'string') {
    query = document;
  } else if (typeof document === 'object' && document !== null && isDocumentNode(document)) {
    // catch ловит только отказ загрузки peer-пакета; ошибки print не
    // маскируются. ASTNode выводится из сигнатуры print — тип-импорт не нужен.
    const graphqlModule = await import('graphql').catch(() => {
      throw new ShikimoriDependencyError();
    });
    query = graphqlModule.print(document as Parameters<typeof graphqlModule.print>[0]);
  } else if (typeof document === 'object' && document !== null && isDocumentStringLike(document)) {
    query = document.toString();
  } else {
    throw new ShikimoriArgumentError();
  }
  if (typeof query !== 'string' || query.trim() === '') {
    throw new ShikimoriArgumentError();
  }
  const selected = selectOperation(scanOperations(query), operationName);
  return { query, kind: selected.kind, name: selected.name };
}
