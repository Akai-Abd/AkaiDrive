// 8 MiB chunks (256 KiB-aligned for Google Drive resumable uploads) keep server-side streaming well under Workers' 128 MB RAM cap.
export const DEFAULT_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;

export interface ChunkHandlerContext {
  chunk: Uint8Array;
  partNumber: number;
  startByte: number;
  isFinal: boolean;
}

function concatUint8Arrays(chunks: Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function* iterateByteStream(
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  if (Symbol.asyncIterator in source) {
    for await (const piece of source as AsyncIterable<Uint8Array>) {
      yield piece instanceof Uint8Array ? piece : new Uint8Array(piece);
    }
    return;
  }
  const reader = (source as ReadableStream<Uint8Array>).getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) yield value instanceof Uint8Array ? value : new Uint8Array(value);
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Streams a ReadableStream / AsyncIterable into fixed-size chunks in memory without touching local disk.
 */
export async function streamInChunks(
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  chunkSize: number,
  maxBytes: number,
  onChunk: (ctx: ChunkHandlerContext) => Promise<void>,
): Promise<number> {
  if (chunkSize <= 0) throw new Error('chunkSize must be positive');

  let pendingBuffers: Uint8Array[] = [];
  let pendingLength = 0;
  let totalRead = 0;
  let emittedBytes = 0;
  let partNumber = 1;

  const flushExact = async (size: number, isFinal: boolean) => {
    const combined = concatUint8Arrays(pendingBuffers, pendingLength);
    const chunk = combined.subarray(0, size);
    const remainder = combined.subarray(size);

    pendingBuffers = remainder.length > 0 ? [remainder] : [];
    pendingLength = remainder.length;

    await onChunk({
      chunk,
      partNumber,
      startByte: emittedBytes,
      isFinal,
    });

    emittedBytes += chunk.length;
    partNumber += 1;
  };

  for await (const piece of iterateByteStream(source)) {
    totalRead += piece.length;
    if (maxBytes > 0 && totalRead > maxBytes) {
      throw new Error('FILE_TOO_LARGE');
    }

    if (piece.length === 0) continue;
    pendingBuffers.push(piece);
    pendingLength += piece.length;

    while (pendingLength > chunkSize) {
      await flushExact(chunkSize, false);
    }
  }

  if (pendingLength > 0) {
    await flushExact(pendingLength, true);
  } else if (totalRead === 0) {
    await onChunk({
      chunk: new Uint8Array(0),
      partNumber: 1,
      startByte: 0,
      isFinal: true,
    });
  }

  return totalRead;
}
