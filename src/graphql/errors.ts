// Классификация только по устойчивым признакам — наличию ключа `data` и
// точным текстам двух серверных сообщений.

import type { GraphQLErrorItem } from '../types.ts';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizePath(value: unknown): readonly (string | number)[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const path: (string | number)[] = [];
  for (const item of value) {
    if (typeof item === 'string' || typeof item === 'number') {
      path.push(item);
    } else {
      return undefined;
    }
  }
  return path;
}

function normalizeLocations(
  value: unknown,
): readonly { line: number; column: number }[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const locations: { line: number; column: number }[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) {
      return undefined;
    }
    const { line, column } = item;
    if (typeof line !== 'number' || typeof column !== 'number') {
      return undefined;
    }
    locations.push({ line, column });
  }
  return locations;
}

/**
 * Элементы массива `errors` с валидной формой; элементы без строкового
 * `message` пропускаются. Не массив или ни одного валидного элемента → null.
 */
export function normalizeGraphQLErrorItems(value: unknown): readonly GraphQLErrorItem[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const items: GraphQLErrorItem[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry) || typeof entry.message !== 'string') {
      continue;
    }
    const path = normalizePath(entry.path);
    const locations = normalizeLocations(entry.locations);
    const extensions = isPlainObject(entry.extensions) ? entry.extensions : undefined;
    items.push({
      message: entry.message,
      ...(path !== undefined ? { path } : {}),
      ...(locations !== undefined ? { locations } : {}),
      ...(extensions !== undefined ? { extensions } : {}),
    });
  }
  return items.length > 0 ? items : null;
}

/** Фаза ошибки — по наличию ключа `data`, а не по `path`. */
export function detectPhase(body: Record<string, unknown>): 'request' | 'execution' {
  return 'data' in body ? 'execution' : 'request';
}

/**
 * Подсказка по точному совпадению сообщений — единственное разрешённое
 * сопоставление по тексту.
 */
export function detectHint(
  errors: readonly GraphQLErrorItem[],
): 'depth_exceeded' | 'result_budget_exceeded' | null {
  for (const item of errors) {
    if (item.message === 'Query depth exceeds 5') {
      return 'depth_exceeded';
    }
    if (item.message === 'Query result budget exceeded') {
      return 'result_budget_exceeded';
    }
  }
  return null;
}
