// Независимый от писателя разбор tar и gzip для golden-сравнений: заголовки
// по полям, контрольная сумма, паддинг и терминатор чисел NUL или пробел
// (bsdtar пишет пробел).

import assert from 'node:assert/strict';
import { crc32, inflateRawSync } from 'node:zlib';

/** Разобранная запись tar: поля заголовка и данные. */
export interface TarEntryInfo {
  readonly name: string;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly size: number;
  readonly mtime: number;
  readonly chksum: number;
  readonly typeflag: string;
  readonly magic: string;
  readonly version: string;
  readonly data: Buffer;
}

const BLOCK = 512;

function isZeroBlock(block: Buffer): boolean {
  return block.every((byte) => byte === 0);
}

// Числовое поле: восьмеричные цифры до первого NUL или пробела (bsdtar
// терминирует пробелом, GNU — NUL); пустое поле — ноль.
function parseOctal(field: Buffer): number {
  const terminators = [field.indexOf(0), field.indexOf(0x20)].filter((index) => index !== -1);
  const end = terminators.length === 0 ? field.length : Math.min(...terminators);
  const digits = field.subarray(0, end).toString('ascii');
  assert.match(digits, /^[0-7]*$/u, `tar numeric field is not octal: ${digits}`);
  return digits === '' ? 0 : Number.parseInt(digits, 8);
}

function readString(field: Buffer): string {
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString('utf8');
}

function checksumOf(header: Buffer): number {
  const copy = Buffer.from(header);
  copy.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of copy) {
    sum += byte;
  }
  return sum;
}

/**
 * Разбор tar-потока: записи до двух нулевых блоков; после них байтов быть не
 * должно. Паддинг данных обязан быть нулевым, контрольная сумма — сходиться.
 */
export function readTar(buffer: Buffer): TarEntryInfo[] {
  const entries: TarEntryInfo[] = [];
  let offset = 0;
  while (offset + BLOCK <= buffer.length) {
    const header = buffer.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) {
      const second = buffer.subarray(offset + BLOCK, offset + 2 * BLOCK);
      assert.ok(
        second.length === BLOCK && isZeroBlock(second),
        `tar must end with two zero blocks at offset ${offset}`,
      );
      assert.equal(
        buffer.length,
        offset + 2 * BLOCK,
        `tar must not have bytes after the two zero blocks (offset ${offset})`,
      );
      return entries;
    }
    const chksum = parseOctal(header.subarray(148, 156));
    assert.equal(checksumOf(header), chksum, `tar header checksum mismatch at offset ${offset}`);
    const size = parseOctal(header.subarray(124, 136));
    const dataStart = offset + BLOCK;
    const paddedSize = Math.ceil(size / BLOCK) * BLOCK;
    assert.ok(
      dataStart + paddedSize <= buffer.length,
      `tar entry data overruns the stream at offset ${offset}`,
    );
    const padding = buffer.subarray(dataStart + size, dataStart + paddedSize);
    assert.ok(
      padding.every((byte) => byte === 0),
      `tar data padding is not zero at offset ${offset}`,
    );
    entries.push({
      name: readString(header.subarray(0, 100)),
      mode: parseOctal(header.subarray(100, 108)),
      uid: parseOctal(header.subarray(108, 116)),
      gid: parseOctal(header.subarray(116, 124)),
      size,
      mtime: parseOctal(header.subarray(136, 148)),
      chksum,
      typeflag: header.subarray(156, 157).toString('ascii'),
      magic: header.subarray(257, 262).toString('ascii'),
      version: header.subarray(263, 265).toString('ascii'),
      data: buffer.subarray(dataStart, dataStart + size),
    });
    offset = dataStart + paddedSize;
  }
  assert.fail(`tar stream is truncated or lacks the two zero blocks (offset ${offset})`);
}

/** Разобранный gzip: поля заголовка, deflate-поток и распакованные данные. */
export interface GzipInfo {
  readonly cm: number;
  readonly flg: number;
  readonly mtime: number;
  readonly xfl: number;
  readonly os: number;
  readonly payload: Buffer;
  readonly inflated: Buffer;
  readonly crc32: number;
  readonly isize: number;
}

/** Разбор gzip-контейнера: 10 октетов заголовка, deflate, 8 октетов трейлера. */
export function readGzip(buffer: Buffer): GzipInfo {
  assert.ok(buffer.length > 18, 'gzip stream is too short');
  assert.equal(buffer[0], 0x1f, 'gzip magic byte 0');
  assert.equal(buffer[1], 0x8b, 'gzip magic byte 1');
  const crc32Value = buffer.readUInt32LE(buffer.length - 8);
  const isize = buffer.readUInt32LE(buffer.length - 4);
  const payload = buffer.subarray(10, buffer.length - 8);
  const inflated = inflateRawSync(payload);
  assert.equal(crc32(inflated), crc32Value, 'gzip payload CRC-32 mismatch');
  assert.equal(inflated.length, isize, 'gzip ISIZE does not match uncompressed length');
  return {
    cm: buffer[2] ?? 0,
    flg: buffer[3] ?? 0,
    mtime: buffer.readUInt32LE(4),
    xfl: buffer[8] ?? 0,
    os: buffer[9] ?? 0,
    payload,
    inflated,
    crc32: crc32Value,
    isize,
  };
}
