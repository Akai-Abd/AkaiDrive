export const MAX_ZIP_FILES = 200;
export const MAX_ZIP_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

const ZIP_VERSION = 20; // 2.0 (data descriptor + UTF-8 flag)
const ZIP_GP_FLAGS = 0x0808; // bit 3: data descriptor, bit 11: UTF-8 filenames
const ZIP_METHOD_STORE = 0;

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_DATA_DESCRIPTOR = 0x08074b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_END_OF_CENTRAL_DIR = 0x06054b50;

const MAX_UINT32 = 0xffffffff;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

const textEncoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Updates a standard IEEE 802.3 CRC-32 accumulator with `chunk`.
 * Pass `0` as the initial `crc` value; the return value is finalized (inverted),
 * and passing it back into subsequent calls yields the same result as hashing
 * the concatenated bytes in a single call.
 */
export function crc32Update(crc: number, chunk: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < chunk.byteLength; i += 1) {
    c = CRC32_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Sanitizes a relative archive entry path.
 * Strips leading `/`, normalizes `\` to `/`, and rejects null bytes, control
 * characters, Windows drive prefixes, empty segments, `.`, and `..`.
 */
export function sanitizeZipEntryPath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new Error('ZIP entry path must be a string');
  }
  if (CONTROL_CHAR_RE.test(rawPath)) {
    throw new Error('ZIP entry path contains invalid control characters');
  }

  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.length === 0) {
    throw new Error('ZIP entry path cannot be empty');
  }
  if (WINDOWS_DRIVE_RE.test(normalized)) {
    throw new Error('ZIP entry path cannot contain a drive prefix');
  }

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg.trim().length === 0 || seg === '.' || seg === '..') {
      throw new Error(`Invalid ZIP entry path segment: "${seg}"`);
    }
  }

  return segments.join('/');
}

/**
 * Makes a single DB-sourced folder or file name safe as a ZIP path segment.
 */
export function sanitizeZipPathSegment(rawName: string, fallback = 'item'): string {
  const cleaned = rawName.replace(/[\\/\x00-\x1f\x7f]/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  if (WINDOWS_DRIVE_RE.test(cleaned)) {
    return cleaned.replace(':', '_');
  }
  return cleaned;
}

/**
 * Builds a safe `.zip` filename suitable for `Content-Disposition`.
 */
export function sanitizeZipDownloadFilename(rawName: string, fallback = 'download'): string {
  const cleaned = rawName
    .replace(/["\\\r\n\x00-\x1f\x7f/]/g, '_')
    .replace(/\.zip$/i, '')
    .trim();
  return `${cleaned || fallback}.zip`;
}

export function buildZipResponseHeaders(rawArchiveName: string): Headers {
  const fileName = sanitizeZipDownloadFilename(rawArchiveName);
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_');
  const headers = new Headers();
  headers.set('Content-Type', 'application/zip');
  headers.set(
    'Content-Disposition',
    `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'no-store');
  return headers;
}

function splitEntryBasename(fileName: string): { stem: string; extWithDot: string } {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0) return { stem: fileName, extWithDot: '' };
  return { stem: fileName.slice(0, idx), extWithDot: fileName.slice(idx) };
}

function deduplicateZipPath(sanitizedPath: string, usedLower: Set<string>): string {
  if (!usedLower.has(sanitizedPath.toLowerCase())) {
    usedLower.add(sanitizedPath.toLowerCase());
    return sanitizedPath;
  }

  const lastSlash = sanitizedPath.lastIndexOf('/');
  const dir = lastSlash >= 0 ? sanitizedPath.slice(0, lastSlash + 1) : '';
  const base = lastSlash >= 0 ? sanitizedPath.slice(lastSlash + 1) : sanitizedPath;
  const { stem, extWithDot } = splitEntryBasename(base);

  let counter = 1;
  while (true) {
    const candidate = `${dir}${stem} (${counter})${extWithDot}`;
    const lower = candidate.toLowerCase();
    if (!usedLower.has(lower)) {
      usedLower.add(lower);
      return candidate;
    }
    counter += 1;
  }
}

function dateToDosDateTime(date?: Date): { dosTime: number; dosDate: number } {
  const d = date && !Number.isNaN(date.getTime()) ? date : new Date(Date.UTC(1980, 0, 1));
  const year = Math.max(1980, Math.min(2107, d.getUTCFullYear()));
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = Math.floor(d.getUTCSeconds() / 2);

  return {
    dosTime: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    dosDate: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
  };
}

function buildLocalFileHeader(nameBytes: Uint8Array, dosTime: number, dosDate: number): Uint8Array {
  const buf = new Uint8Array(30 + nameBytes.byteLength);
  const view = new DataView(buf.buffer);
  view.setUint32(0, SIG_LOCAL_FILE_HEADER, true);
  view.setUint16(4, ZIP_VERSION, true);
  view.setUint16(6, ZIP_GP_FLAGS, true);
  view.setUint16(8, ZIP_METHOD_STORE, true);
  view.setUint16(10, dosTime, true);
  view.setUint16(12, dosDate, true);
  view.setUint32(14, 0, true); // CRC-32 written in Data Descriptor
  view.setUint32(18, 0, true); // Compressed size written in Data Descriptor
  view.setUint32(22, 0, true); // Uncompressed size written in Data Descriptor
  view.setUint16(26, nameBytes.byteLength, true);
  view.setUint16(28, 0, true); // Extra field length
  buf.set(nameBytes, 30);
  return buf;
}

function buildDataDescriptor(crc32: number, sizeBytes: number): Uint8Array {
  const buf = new Uint8Array(16);
  const view = new DataView(buf.buffer);
  view.setUint32(0, SIG_DATA_DESCRIPTOR, true);
  view.setUint32(4, crc32 >>> 0, true);
  view.setUint32(8, sizeBytes >>> 0, true);
  view.setUint32(12, sizeBytes >>> 0, true);
  return buf;
}

interface CentralDirectoryRecord {
  nameBytes: Uint8Array;
  crc32: number;
  sizeBytes: number;
  localHeaderOffset: number;
  dosTime: number;
  dosDate: number;
}

function buildCentralDirectoryHeader(record: CentralDirectoryRecord): Uint8Array {
  const buf = new Uint8Array(46 + record.nameBytes.byteLength);
  const view = new DataView(buf.buffer);
  view.setUint32(0, SIG_CENTRAL_DIR_HEADER, true);
  view.setUint16(4, ZIP_VERSION, true); // Version made by
  view.setUint16(6, ZIP_VERSION, true); // Version needed to extract
  view.setUint16(8, ZIP_GP_FLAGS, true);
  view.setUint16(10, ZIP_METHOD_STORE, true);
  view.setUint16(12, record.dosTime, true);
  view.setUint16(14, record.dosDate, true);
  view.setUint32(16, record.crc32 >>> 0, true);
  view.setUint32(20, record.sizeBytes >>> 0, true);
  view.setUint32(24, record.sizeBytes >>> 0, true);
  view.setUint16(28, record.nameBytes.byteLength, true);
  view.setUint16(30, 0, true); // Extra field length
  view.setUint16(32, 0, true); // File comment length
  view.setUint16(34, 0, true); // Disk number start
  view.setUint16(36, 0, true); // Internal file attributes
  view.setUint32(38, 0, true); // External file attributes
  view.setUint32(42, record.localHeaderOffset >>> 0, true);
  buf.set(record.nameBytes, 46);
  return buf;
}

function buildEndOfCentralDirectory(
  entryCount: number,
  centralDirSize: number,
  centralDirOffset: number,
): Uint8Array {
  const buf = new Uint8Array(22);
  const view = new DataView(buf.buffer);
  view.setUint32(0, SIG_END_OF_CENTRAL_DIR, true);
  view.setUint16(4, 0, true); // Number of this disk
  view.setUint16(6, 0, true); // Disk where central directory starts
  view.setUint16(8, entryCount, true);
  view.setUint16(10, entryCount, true);
  view.setUint32(12, centralDirSize >>> 0, true);
  view.setUint32(16, centralDirOffset >>> 0, true);
  view.setUint16(20, 0, true); // Comment length
  return buf;
}

export interface ZipEntryInput {
  path: string;
  openStream: () => Promise<ReadableStream<Uint8Array>>;
  modifiedAt?: Date;
}

/**
 * Streams a ZIP STORE (method `0`) archive with zero full-file buffering.
 * Tracks exact byte offsets across headers, raw payload chunks, data descriptors,
 * the Central Directory, and the End of Central Directory record.
 */
export function createZipStoreStream(entries: ZipEntryInput[]): ReadableStream<Uint8Array> {
  // Eagerly sanitize and deduplicate all paths before any bytes are emitted.
  const usedLower = new Set<string>();
  const prepared = entries.map((entry) => {
    const cleanPath = deduplicateZipPath(sanitizeZipEntryPath(entry.path), usedLower);
    return {
      nameBytes: textEncoder.encode(cleanPath),
      openStream: entry.openStream,
      ...dateToDosDateTime(entry.modifiedAt),
    };
  });

  if (prepared.length > 0xffff) {
    throw new Error('ZIP32 archive cannot contain more than 65,535 entries');
  }

  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let cancelled = false;

  async function* generateChunks(): AsyncGenerator<Uint8Array, void, void> {
    const centralRecords: CentralDirectoryRecord[] = [];
    let offset = 0;

    for (const entry of prepared) {
      if (cancelled) return;
      if (offset > MAX_UINT32) {
        throw new Error('ZIP archive exceeds ZIP32 4 GiB offset limit');
      }

      const localHeaderOffset = offset;
      const localHeader = buildLocalFileHeader(entry.nameBytes, entry.dosTime, entry.dosDate);
      offset += localHeader.byteLength;
      yield localHeader;

      let crc = 0;
      let entrySize = 0;
      const source = await entry.openStream();
      if (cancelled) {
        await source.cancel().catch(() => undefined);
        return;
      }

      const reader = source.getReader();
      activeReader = reader;
      try {
        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          entrySize += value.byteLength;
          if (entrySize > MAX_UINT32) {
            throw new Error('ZIP entry exceeds ZIP32 4 GiB size limit');
          }
          crc = crc32Update(crc, value);
          offset += value.byteLength;
          yield value;
        }
      } finally {
        activeReader = null;
        reader.releaseLock();
      }

      if (cancelled) return;

      const descriptor = buildDataDescriptor(crc, entrySize);
      offset += descriptor.byteLength;
      yield descriptor;

      centralRecords.push({
        nameBytes: entry.nameBytes,
        crc32: crc,
        sizeBytes: entrySize,
        localHeaderOffset,
        dosTime: entry.dosTime,
        dosDate: entry.dosDate,
      });
    }

    if (cancelled) return;
    if (offset > MAX_UINT32) {
      throw new Error('ZIP archive exceeds ZIP32 4 GiB offset limit');
    }

    const centralDirOffset = offset;
    for (const record of centralRecords) {
      const cdHeader = buildCentralDirectoryHeader(record);
      offset += cdHeader.byteLength;
      yield cdHeader;
    }

    const centralDirSize = offset - centralDirOffset;
    if (centralDirSize > MAX_UINT32) {
      throw new Error('ZIP central directory exceeds ZIP32 4 GiB size limit');
    }

    yield buildEndOfCentralDirectory(centralRecords.length, centralDirSize, centralDirOffset);
  }

  const iterator = generateChunks();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await iterator.next();
        if (cancelled) return;
        if (result.done) {
          controller.close();
          return;
        }
        controller.enqueue(result.value);
      } catch (err) {
        cancelled = true;
        if (activeReader) {
          const r = activeReader;
          activeReader = null;
          await r.cancel(err).catch(() => undefined);
        }
        await iterator.return().catch(() => undefined);
        controller.error(err);
      }
    },
    async cancel(reason) {
      cancelled = true;
      if (activeReader) {
        const r = activeReader;
        activeReader = null;
        await r.cancel(reason).catch(() => undefined);
      }
      await iterator.return().catch(() => undefined);
    },
  });
}
