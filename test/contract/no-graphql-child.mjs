// Дочерний скрипт для C31: DocumentNode при недоступном graphql →
// dependency_missing; печатает исход, не выходя в ненулевой код при ожидаемой
// ошибке. Сеть не нужна: нормализация документа идёт до любого I/O.
import { ShikimoriClient, ShikimoriDependencyError } from '../../src/index.ts';

const client = new ShikimoriClient({
  userAgent: 'shikimori-client-test/0',
  baseUrl: 'http://127.0.0.1:9',
  retries: 0,
  rateLimit: { minIntervalMs: 0 },
});

try {
  await client.request({ kind: 'Document' });
  console.log('unexpected-success');
  process.exitCode = 1;
} catch (error) {
  if (error instanceof ShikimoriDependencyError && error.code === 'dependency_missing') {
    console.log('dependency_missing');
  } else {
    console.log(`unexpected:${String(error)}`);
    process.exitCode = 1;
  }
}
