// Снимок SDL: чистые функции сравнения/нормализации и тонкая живая часть —
// ровно один GET, без следования редиректам. Сравнение — по нормализованным
// текстам (BOM, CRLF → LF, завершающий перевод строки): text=auto eol=lf
// делает байты рабочего дерева зависимыми от ОС.

/** @typedef {Object} SdlLineDiff @property {number} line @property {string} snapshot @property {string} live */

/**
 * @typedef {Object} SdlComparison
 * @property {boolean} equal
 * @property {SdlLineDiff | undefined} firstDiff
 * @property {number} snapshotScalars
 * @property {number} liveScalars
 * @property {number} snapshotDeprecated
 * @property {number} liveDeprecated
 */

export const SDL_URL = 'https://shikimori.io/api/doc/graphql/schema.graphql';
export const SNAPSHOT_PATH = 'schema/shikimori.schema.graphql';
export const MAX_SDL_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;

/**
 * BOM и CRLF снимаются, текст завершается единственным переводом строки.
 * @param {string} text
 * @returns {string}
 */
export function normalizeSdl(text) {
  const withoutBom = text.startsWith('\uFEFF') ? text.slice(1) : text;
  return `${withoutBom.replaceAll('\r\n', '\n').trimEnd()}\n`;
}

const MAX_DIAGNOSTIC_CODEPOINTS = 200;

// Формат-символы Unicode (bidi, нулевой ширины, разделители строк и абзацев)
// визуально подменяют текст диагностики — экранируются наряду с управляющими
const FORMAT_SYMBOL = /[\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * Живой текст недоверен: C0/C1/DEL и символы формата Unicode экранируются в
 * текстовую форму, строка обрезается по code points — ни одна управляющая
 * последовательность терминала не доходит до stdout.
 * @param {string} text
 * @param {number} [limit] предел в code points
 * @returns {string}
 */
export function sanitizeText(text, limit = MAX_DIAGNOSTIC_CODEPOINTS) {
  const truncated = [...text].slice(0, limit);
  let result = '';
  for (const ch of truncated) {
    const code = ch.codePointAt(0) ?? 0;
    const escape = code <= 0x1f || (code >= 0x7f && code <= 0x9f) || FORMAT_SYMBOL.test(ch);
    result += escape ? `\\u{${code.toString(16).toUpperCase().padStart(2, '0')}}` : ch;
  }
  return result;
}

/**
 * @param {string} text
 * @returns {number}
 */
function countScalars(text) {
  return text.split('\n').filter((line) => /^scalar\s+\w/.test(line)).length;
}

/**
 * @param {string} text
 * @returns {number}
 */
function countDeprecated(text) {
  return (text.match(/@deprecated/g) ?? []).length;
}

/**
 * Сравнение нормализованных текстов снимка и живого SDL с диагностикой:
 * первая отличающаяся строка и количества скаляров/@deprecated по сторонам.
 * @param {string} snapshotText
 * @param {string} liveText
 * @returns {SdlComparison}
 */
export function compareSdl(snapshotText, liveText) {
  const snapshot = normalizeSdl(snapshotText);
  const live = normalizeSdl(liveText);
  const snapshotLines = snapshot.split('\n');
  const liveLines = live.split('\n');
  /** @type {SdlLineDiff | undefined} */
  let firstDiff;
  const lines = Math.max(snapshotLines.length, liveLines.length);
  for (let index = 0; index < lines; index += 1) {
    if (snapshotLines[index] !== liveLines[index]) {
      firstDiff = {
        line: index + 1,
        snapshot: snapshotLines[index] ?? '<eof>',
        live: liveLines[index] ?? '<eof>',
      };
      break;
    }
  }
  return {
    equal: snapshot === live,
    firstDiff,
    snapshotScalars: countScalars(snapshot),
    liveScalars: countScalars(live),
    snapshotDeprecated: countDeprecated(snapshot),
    liveDeprecated: countDeprecated(live),
  };
}

// Значение заголовка undici принимает только из HTAB и U+0020–U+007E — та же
// форма, которую сама библиотека требует от userAgent клиента.
const MAX_USER_AGENT_LENGTH = 256;

/**
 * @param {string} value
 * @returns {boolean}
 */
function isAcceptableUserAgent(value) {
  if (value.length === 0 || value.length > MAX_USER_AGENT_LENGTH) {
    return false;
  }
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code !== 0x09 && (code < 0x20 || code > 0x7e)) {
      return false;
    }
  }
  return true;
}

/**
 * Живой режим — только явным намерением: SHIKIMORI_LIVE ровно '1' и непустой
 * SHIKIMORI_USER_AGENT допустимой формы (значений по умолчанию нет), проверка
 * до любого I/O.
 * @param {Record<string, string | undefined>} env
 * @returns {{ userAgent: string }}
 */
export function requireLiveEnv(env) {
  if (env.SHIKIMORI_LIVE !== '1') {
    throw new Error('live mode requires SHIKIMORI_LIVE=1');
  }
  const userAgent = env.SHIKIMORI_USER_AGENT;
  if (userAgent === undefined || userAgent.trim() === '') {
    throw new Error('live mode requires a non-empty SHIKIMORI_USER_AGENT');
  }
  if (!isAcceptableUserAgent(userAgent)) {
    throw new Error(
      `SHIKIMORI_USER_AGENT must be 1-${MAX_USER_AGENT_LENGTH} printable ASCII characters (HTAB allowed)`,
    );
  }
  return { userAgent };
}

/**
 * Ровно один GET SDL: без следования редиректам, с таймаутом и пределом
 * размера; статус обязан быть 200.
 * @param {string} userAgent
 * @param {typeof globalThis.fetch} [fetchImpl]
 * @returns {Promise<string>}
 */
export async function fetchSdl(userAgent, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(SDL_URL, {
    method: 'GET',
    redirect: 'manual',
    headers: { 'user-agent': userAgent, accept: 'text/plain, application/graphql' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`SDL endpoint answered HTTP ${response.status}`);
  }
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_SDL_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`SDL body declares ${declared} bytes, limit is ${MAX_SDL_BYTES}`);
  }
  // @types/node даёт нетипизированный ReadableStream — чанки типизируются явно
  /** @type {import('node:stream/web').ReadableStreamDefaultReader<Uint8Array> | undefined} */
  const reader = response.body?.getReader();
  if (reader === undefined) {
    throw new Error('SDL endpoint returned no body');
  }
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > MAX_SDL_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`SDL body exceeds ${MAX_SDL_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
