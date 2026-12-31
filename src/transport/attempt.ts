// Cookies не хранятся: fetch в Node их не держит.

import {
  ShikimoriArgumentError,
  ShikimoriAuthError,
  ShikimoriError,
  ShikimoriInvalidResponseError,
  ShikimoriNetworkError,
  ShikimoriTimeoutError,
} from '../errors.ts';
import { isBearerTokenFormat } from '../internal/bearer-token.ts';
import type { Timers } from '../internal/timers.ts';
import { parseRetryAfter } from './retry.ts';

const PROTECTED_HEADERS: ReadonlySet<string> = new Set(['user-agent', 'authorization']);

// undici отклоняет имя вне HTTP-token (RFC 9110 tchar) и значение с символом
// вне HTAB / U+0020–U+007E / U+0080–U+00FF уже внутри I/O — как сетевой сбой,
// эхом повторяющий заголовок в сообщении; до fetch они не проходят
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;

/** Значение заголовка, которое undici примет: HTAB, U+0020–U+007E, U+0080–U+00FF. */
export function isUndiciHeaderValue(value: string): boolean {
  return HEADER_VALUE.test(value);
}

/** Пользовательские заголовки не могут переопределить защищённые. */
export function assertOverridableHeaders(headers: Readonly<Record<string, string>>): void {
  if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) {
    // потребитель без типов: иначе Object.entries бросил бы TypeError
    throw new ShikimoriArgumentError();
  }
  for (const [name, value] of Object.entries(headers)) {
    if (PROTECTED_HEADERS.has(name.toLowerCase())) {
      throw new ShikimoriArgumentError();
    }
    if (!HEADER_NAME.test(name) || !HEADER_VALUE.test(value)) {
      throw new ShikimoriArgumentError();
    }
  }
}

export interface HttpAttemptParams {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly timeoutMs: number;
  /** Сигнал вызывающего; без него прерывает только таймаут попытки. */
  readonly signal: AbortSignal | undefined;
  readonly fetch: typeof globalThis.fetch;
  readonly timers: Timers;
  readonly attempts: number;
  /**
   * Лимит тела ответа в байтах; превышение (по content-length или при чтении)
   * — ShikimoriInvalidResponseError. Не задан — тело читается целиком.
   */
  readonly maxBodyBytes?: number | undefined;
}

export interface AttemptResult {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

async function readBodyText(
  response: Response,
  maxBodyBytes: number,
  url: string,
  attempts: number,
  timers: Timers,
): Promise<string> {
  // Статус и Retry-After едут с ошибкой: 429 с непрочитанным телом обязан
  // поставить глобальную паузу, а не выглядеть сетевым сбоем
  const tooLarge = (): ShikimoriInvalidResponseError => {
    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), timers.now());
    return new ShikimoriInvalidResponseError({
      url,
      attempts,
      status: response.status,
      ...(retryAfterMs === null ? {} : { retryAfterMs }),
    });
  };
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    // непрочитанное тело держит сокет до GC
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (response.body === null) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    // явный тип: в @types/node результат read() приходит как any
    const result = (await reader.read()) as { done: boolean; value?: Uint8Array };
    if (result.done) {
      break;
    }
    const value = result.value;
    if (value === undefined) {
      continue;
    }
    received += value.byteLength;
    if (received > maxBodyBytes) {
      // поток обрывается: сервер не решает, сколько памяти займёт чтение
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  // TextDecoder снимает ведущий BOM, как это делает response.text(), на который
  // опирается разбор ответа
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Одна HTTP-попытка с таймаутом на попытку. Прерывание сигнала вызывающего
 * пробрасывает его `reason` как есть; истёкший таймаут — `ShikimoriTimeoutError`;
 * прочий сбой fetch/чтения — `ShikimoriNetworkError` с `cause`.
 */
export async function performHttpAttempt(params: HttpAttemptParams): Promise<AttemptResult> {
  const { url, headers, body, timeoutMs, signal, fetch, timers, attempts, maxBodyBytes } = params;
  const timeoutController = new AbortController();
  const timeoutSignal = timeoutController.signal;
  const timer = timers.setTimeout(() => {
    // Отменяемый таймер вместо AbortSignal.timeout: его нельзя снять
    timeoutController.abort(new ShikimoriTimeoutError({ cause: undefined, url, attempts }));
  }, timeoutMs);
  // Таймауты попыток — учёт, event loop не держат.
  timer.unref();
  const requestSignal =
    signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal]);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: requestSignal,
    });
    const text =
      maxBodyBytes === undefined
        ? await response.text()
        : await readBodyText(response, maxBodyBytes, url, attempts, timers);
    return { status: response.status, headers: response.headers, text };
  } catch (error) {
    if (signal?.aborted === true) {
      // Прерывание вызывающим/дедлайном/close: reason пробрасывается как есть
      throw signal.reason;
    }
    if (timeoutSignal.aborted) {
      throw timeoutSignal.reason;
    }
    // Ошибки самой библиотеки (лимит тела) — не сетевые, не оборачиваются
    if (error instanceof ShikimoriError) {
      throw error;
    }
    throw new ShikimoriNetworkError({ cause: error, url, attempts });
  } finally {
    timers.clearTimeout(timer);
  }
}

export interface AttemptParams {
  readonly url: string;
  readonly body: string;
  readonly userAgent: string;
  readonly token: string | null;
  readonly extraHeaders: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly fetch: typeof globalThis.fetch;
  readonly timers: Timers;
  readonly attempts: number;
}

/**
 * Одна попытка POST GraphQL-запроса: строит заголовки и выполняет переносимую
 * HTTP-попытку.
 */
export async function performAttempt(params: AttemptParams): Promise<AttemptResult> {
  const { url, body, userAgent, token, extraHeaders, timeoutMs, signal, fetch, timers, attempts } =
    params;
  if (token !== null && !isBearerTokenFormat(token)) {
    // Токен приходит из хранилища потребителя: CR/LF в нём undici бы выдала в
    // сообщении об ошибке целиком; отказ до любого I/O, без cause
    throw new ShikimoriAuthError({ reauthRequired: true, url });
  }
  const headers: Record<string, string> = {
    'user-agent': userAgent,
    accept: 'application/json',
    'content-type': 'application/json',
    ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    ...(extraHeaders ?? {}),
  };
  return performHttpAttempt({
    url,
    headers,
    body,
    timeoutMs,
    signal,
    fetch,
    timers,
    attempts,
  });
}
