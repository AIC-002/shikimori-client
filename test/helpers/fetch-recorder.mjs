// Рекордер живых скриптов (не тест): подключается через `--import` ДО старта
// скрипта, подменяет globalThis.fetch и записывает каждый вызов (URL, заголовки)
// строкой JSON в файл из FETCH_RECORDER_OUT. Настоящая сеть не используется:
// тело ответа — файл из FETCH_RECORDER_BODY, возвращается с BOM и CRLF — так
// покрывается нормализация снимка.

import { appendFileSync, readFileSync } from 'node:fs';

/** @param {string | undefined} value @param {string} name @returns {string} */
function requireEnv(value, name) {
  if (value === undefined || value === '') {
    throw new Error(`fetch-recorder requires ${name}`);
  }
  return value;
}

const outputPath = requireEnv(process.env.FETCH_RECORDER_OUT, 'FETCH_RECORDER_OUT');
const bodyPath = process.env.FETCH_RECORDER_BODY;

/** @param {string | undefined} path @returns {string} */
function readBodyFile(path) {
  return path === undefined ? '' : readFileSync(path, 'utf8');
}

/**
 * @param {string | URL | Request} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
function recordedFetch(input, init) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const headers =
    init?.headers instanceof Headers
      ? Object.fromEntries([...init.headers])
      : (init?.headers ?? {});
  appendFileSync(outputPath, `${JSON.stringify({ url, headers })}\n`);
  const body = `\uFEFF${readBodyFile(bodyPath).replaceAll('\n', '\r\n')}`;
  return Promise.resolve(new Response(body, { status: 200 }));
}

globalThis.fetch = recordedFetch;
