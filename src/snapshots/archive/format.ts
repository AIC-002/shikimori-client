// Контракт архивного формата: поток записей → сжатый поток в приёмник.
// Реализация не знает про файловую систему; память ограничена одной записью.

/** Запись архива: имя файла внутри архива и его байты целиком. */
export interface ArchiveEntry {
  readonly name: string;
  readonly data: Buffer;
}

/** Приёмник байтов архива; записи идут по порядку, backpressure — через Promise. */
export interface ByteSink {
  write(chunk: Buffer): Promise<void>;
}

/** Итог записи архива: число записей, размер архива и несжатого потока. */
export interface ArchiveStats {
  readonly entries: number;
  readonly bytes: number;
  readonly unpackedBytes: number;
}

/**
 * @internal — потоковый архивный формат; тесты подменяют реализацию,
 * упаковщик папки работает с любой.
 */
export interface ArchiveFormat {
  /** Расширение файла архива с точкой. */
  readonly extension: string;
  write(
    entries: AsyncIterable<ArchiveEntry>,
    sink: ByteSink,
    signal?: AbortSignal,
  ): Promise<ArchiveStats>;
}
