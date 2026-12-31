// Единственный путь значений в логи и события.

export const REDACTED = '[REDACTED]';

// Нормализация ключа: нижний регистр без «_» и «-» — покрывает snake/camel/kebab.
const REDACTED_KEY_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'token',
  'accesstoken',
  'refreshtoken',
  'clientsecret',
  'codeverifier',
  'codechallenge',
  'state',
  'password',
  'apikey',
  'secret',
]);

const HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  'content-type',
  'content-length',
  'retry-after',
  'x-request-id',
  'cf-ray',
  'server',
  'date',
]);

const MAX_DEPTH = 10;
const CIRCULAR = '[Circular]';
const TRUNCATED = '[Truncated]';
const OBJECT = '[Object]';
const FUNCTION = '[Function]';

function normalizeKeyName(key: string): string {
  return key.toLowerCase().replaceAll('_', '').replaceAll('-', '');
}

function isPlainObject(value: object): boolean {
  const prototype: object | null = Object.getPrototypeOf(value) as object | null;
  return prototype === null || prototype === Object.prototype;
}

// `ancestors` хранит только предков текущей ветки: тот же объект в другой ветке —
// не цикл и редактируется повторно.
function redactValue(value: unknown, ancestors: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'function') {
    return FUNCTION;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  // Не-простые объекты не раскрываются — секрет внутри экземпляра не должен
  // утекать через ссылку; исключение — Date как ISO-строка.
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (!isPlainObject(value) && !Array.isArray(value)) {
    return OBJECT;
  }
  if (ancestors.has(value)) {
    return CIRCULAR;
  }
  if (depth >= MAX_DEPTH) {
    return TRUNCATED;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, ancestors, depth + 1));
    }
    const redacted: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      redacted[key] = REDACTED_KEY_NAMES.has(normalizeKeyName(key))
        ? REDACTED
        : redactValue(item, ancestors, depth + 1);
    }
    return redacted;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Копия значения с затёртыми секретными ключами; поле `code` не затирается.
 * Не-простые объекты и функции заменяются маркерами, `Date` — ISO-строкой.
 */
export function redactFields(value: unknown): unknown {
  return redactValue(value, new WeakSet<object>(), 0);
}

/** Заголовки ответа по allowlist; всё прочее (в т.ч. Authorization) отбрасывается. */
export function redactHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, name) => {
    const normalized = name.toLowerCase();
    if (HEADER_ALLOWLIST.has(normalized)) {
      result[normalized] = value;
    }
  });
  return result;
}
