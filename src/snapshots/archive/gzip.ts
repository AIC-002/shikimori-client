// Контейнер gzip поверх ustar-потока: рамка собирается вручную, сжатие —
// raw deflate уровня по умолчанию. Байты рамки фиксируются стандартом RFC 1952
// и не зависят от сборки zlib; deflate-поток стабилен в пределах версии Node.

import { createDeflateRaw, crc32, constants as zlibConstants } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { ANIME_SNAPSHOT_ARCHIVE_EXTENSION } from '../format.ts';
import { tarChunks } from './tar.ts';
import type { ArchiveEntry, ArchiveFormat, ArchiveStats, ByteSink } from './format.ts';

// CM 8 (deflate), FLG 0, MTIME 0, XFL 0, OS 0xff (unknown)
export const GZIP_HEADER: Buffer = Buffer.from([
  0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff,
]);

/** Трейлер gzip: CRC-32 несжатых данных и их размер по модулю 2^32, оба LE. */
export function gzipTrailer(crc32Value: number, isize: number): Buffer {
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(crc32Value >>> 0, 0);
  trailer.writeUInt32LE(isize >>> 0, 4);
  return trailer;
}

interface TarTally {
  crc32: number;
  size: number;
}

/** Формат .tar.gz: tar-поток → deflate → ручная рамка gzip → приёмник. */
export const TAR_GZ: ArchiveFormat = {
  extension: ANIME_SNAPSHOT_ARCHIVE_EXTENSION,
  async write(
    entries: AsyncIterable<ArchiveEntry>,
    sink: ByteSink,
    signal?: AbortSignal,
  ): Promise<ArchiveStats> {
    signal?.throwIfAborted();
    const tally: TarTally = { crc32: 0, size: 0 };
    let entryCount = 0;
    async function* countEntries(
      source: AsyncIterable<ArchiveEntry>,
    ): AsyncGenerator<ArchiveEntry> {
      for await (const entry of source) {
        entryCount += 1;
        yield entry;
      }
    }
    async function* counted(source: AsyncGenerator<Buffer>): AsyncGenerator<Buffer> {
      for await (const chunk of source) {
        tally.crc32 = crc32(chunk, tally.crc32);
        tally.size = (tally.size + chunk.length) >>> 0;
        yield chunk;
      }
    }
    let bytes = 0;
    try {
      await pipeline(
        Readable.from(counted(tarChunks(countEntries(entries)))),
        createDeflateRaw({ level: zlibConstants.Z_DEFAULT_COMPRESSION }),
        async function* (deflated: AsyncIterable<Buffer>) {
          yield GZIP_HEADER;
          for await (const chunk of deflated) {
            yield chunk;
          }
          // Конец deflate означает конец tar-потока: tally уже финален
          yield gzipTrailer(tally.crc32, tally.size);
        },
        async (source: AsyncIterable<Buffer>) => {
          for await (const chunk of source) {
            bytes += chunk.length;
            await sink.write(chunk);
          }
        },
        { signal },
      );
    } catch (error) {
      // pipeline с signal отклоняет AbortError, а не signal.reason
      if (signal?.aborted === true) {
        throw signal.reason;
      }
      throw error;
    }
    return { entries: entryCount, bytes, unpackedBytes: tally.size };
  },
};
