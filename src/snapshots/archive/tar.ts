// Потоковый писатель ustar-архива. Заголовок побайтово равен выводу
// `tar --format=ustar -b 1 --owner=0 --group=0 --numeric-owner --mtime=@0 --mode=644`.

import { ShikimoriSnapshotError } from '../../errors.ts';
import type { ArchiveEntry } from './format.ts';

/** Размер блока tar: заголовок и паддинг кратны этому числу октетов. */
export const TAR_BLOCK_BYTES = 512;
/** Потолок длины имени записи в октетах UTF-8 (поле name без prefix). */
export const TAR_NAME_MAX_BYTES = 100;
/** Потолок размера записи: 11 восьмеричных цифр поля size. */
export const TAR_ENTRY_MAX_BYTES: number = 8 ** 11 - 1;

const MODE_OCTAL = 0o644;
const UID_OCTAL = 0;
const GID_OCTAL = 0;
const MTIME_UNIX = 0;

function limitError(): ShikimoriSnapshotError {
  return new ShikimoriSnapshotError({ kind: 'archive_limit' });
}

// Числовое поле: length − 1 восьмеричная цифра с ведущими нулями, последний
// октет — NUL (Buf.alloc уже заполнен нулями).
function writeOctalField(header: Buffer, offset: number, length: number, value: number): void {
  header.write(value.toString(8).padStart(length - 1, '0'), offset, 'ascii');
}

/**
 * Заголовок ustar (512 октетов) для регулярного файла; имя длиннее лимита,
 * с NUL внутри или размер сверх поля size — ShikimoriSnapshotError
 * (kind 'archive_limit') до записи данных.
 */
export function tarHeader(name: string, size: number): Buffer {
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > TAR_NAME_MAX_BYTES || nameBytes.includes(0)) {
    throw limitError();
  }
  if (!Number.isSafeInteger(size) || size < 0 || size > TAR_ENTRY_MAX_BYTES) {
    throw limitError();
  }
  const header = Buffer.alloc(TAR_BLOCK_BYTES);
  header.write(name, 0, TAR_NAME_MAX_BYTES, 'utf8');
  writeOctalField(header, 100, 8, MODE_OCTAL);
  writeOctalField(header, 108, 8, UID_OCTAL);
  writeOctalField(header, 116, 8, GID_OCTAL);
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, MTIME_UNIX);
  header[156] = 0x30; // typeflag '0' — регулярный файл
  header.write('ustar', 257, 'ascii');
  header.write('00', 263, 'ascii');
  // Контрольная сумма охватывает весь готовый заголовок при поле chksum,
  // заполненном пробелами
  header.fill(0x20, 148, 156);
  let checksum = 0;
  for (const byte of header) {
    checksum += byte;
  }
  header.write(checksum.toString(8).padStart(6, '0'), 148, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

/**
 * Чистый поток tar: на запись — заголовок, данные и паддинг NUL до кратного
 * 512 (запись размера 0 — только заголовок); в конце два нулевых блока без
 * паддинга до записи 10 240 октетов.
 */
export async function* tarChunks(entries: AsyncIterable<ArchiveEntry>): AsyncGenerator<Buffer> {
  for await (const entry of entries) {
    yield tarHeader(entry.name, entry.data.length);
    if (entry.data.length > 0) {
      yield entry.data;
      const padding = (TAR_BLOCK_BYTES - (entry.data.length % TAR_BLOCK_BYTES)) % TAR_BLOCK_BYTES;
      if (padding > 0) {
        yield Buffer.alloc(padding);
      }
    }
  }
  yield Buffer.alloc(TAR_BLOCK_BYTES);
  yield Buffer.alloc(TAR_BLOCK_BYTES);
}
