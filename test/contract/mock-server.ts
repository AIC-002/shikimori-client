// Сценарный дубль сервера (§6, слой C): node:http, только 127.0.0.1, порт 0.
// Воспроизводит записанные тела обеих реализаций, задержки, чанкование, обрыв
// сокета и усечённый gzip.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  /** Поля тела `application/x-www-form-urlencoded` (OAuth-эндпоинты), иначе undefined. */
  readonly form: Record<string, string> | undefined;
}

export interface MockChunk {
  readonly delayMs?: number | undefined;
  /** Кусок не отправляется, пока промис не разрешён. */
  readonly hold?: Promise<void> | undefined;
  readonly piece: string;
}

export interface MockScenario {
  /** Сценарий без `match` берётся по порядку; с `match` — первый непотреблённый подходящий. */
  readonly match?: ((request: RecordedRequest) => boolean) | undefined;
  readonly status?: number | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | undefined;
  /** Заголовки ответа не отправляются, пока промис не разрешён. */
  readonly hold?: Promise<void> | undefined;
  /** Задержка до заголовков. */
  readonly delayMs?: number | undefined;
  /** Тело по кускам с задержками; с `destroySocket` — обрыв посреди тела. */
  readonly chunks?: readonly MockChunk[] | undefined;
  readonly destroySocket?: boolean | undefined;
  readonly gzip?: boolean | undefined;
  /** Байтов, отрезаемых от конца gzip-тела; обрыв сокета — флагом destroySocket. */
  readonly truncateGzip?: number | undefined;
}

export interface MockServer {
  readonly baseUrl: string;
  readonly requests: RecordedRequest[];
  readonly close: () => Promise<void>;
}

function flattenHeaders(raw: IncomingMessage['headers']): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue;
    }
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
}

// Дубль — окружение теста, а не код под ним: его задержки идут по реальным
// таймерам, захваченным при загрузке модуля, — mock.timers тестов их не трогает.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    realSetTimeout(resolve, ms);
  });
}

async function respond(res: ServerResponse, scenario: MockScenario): Promise<void> {
  if (scenario.hold !== undefined) {
    await scenario.hold;
  }
  await delay(scenario.delayMs ?? 0);
  const status = scenario.status ?? 200;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(scenario.headers ?? {}),
  };

  if (scenario.chunks !== undefined) {
    res.writeHead(status, headers);
    for (const chunk of scenario.chunks) {
      if (chunk.hold !== undefined) {
        await chunk.hold;
      }
      await delay(chunk.delayMs ?? 0);
      res.write(chunk.piece);
    }
    if (scenario.destroySocket === true) {
      res.socket?.destroy();
      return;
    }
    res.end();
    return;
  }

  const text = scenario.body ?? '';
  let payload: Buffer;
  if (scenario.gzip === true || scenario.truncateGzip !== undefined) {
    headers['content-encoding'] = 'gzip';
    const gzipped = gzipSync(Buffer.from(text, 'utf8'));
    payload =
      scenario.truncateGzip === undefined
        ? gzipped
        : gzipped.subarray(0, Math.max(0, gzipped.length - scenario.truncateGzip));
  } else {
    payload = Buffer.from(text, 'utf8');
  }

  res.writeHead(status, headers);
  if (scenario.destroySocket === true) {
    res.write(payload.subarray(0, Math.floor(payload.length / 2)));
    res.socket?.destroy();
    return;
  }
  res.end(payload);
}

/**
 * Поднимает дубль; сценарии потребляются по порядку (или по `match`), все
 * запросы записываются в `requests`.
 */
export async function startMockServer(scenarios: readonly MockScenario[]): Promise<MockServer> {
  const requests: RecordedRequest[] = [];
  const consumed = scenarios.map(() => false);
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const contentType = req.headers['content-type'] ?? '';
      const recorded: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '/',
        headers: flattenHeaders(req.headers),
        body,
        // OAuth-эндпоинты (§3.8) ходят формой; сценарии матчятся по grant_type
        form: contentType.includes('application/x-www-form-urlencoded')
          ? Object.fromEntries(new URLSearchParams(body))
          : undefined,
      };
      requests.push(recorded);
      let index = -1;
      for (let position = 0; position < scenarios.length; position += 1) {
        if (consumed[position]) {
          continue;
        }
        const scenario = scenarios[position];
        if (scenario?.match?.(recorded) ?? true) {
          index = position;
          break;
        }
      }
      const scenario = index === -1 ? undefined : scenarios[index];
      if (scenario === undefined) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('mock: no matching scenario');
        return;
      }
      consumed[index] = true;
      respond(res, scenario).catch(() => {
        res.destroy();
      });
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
