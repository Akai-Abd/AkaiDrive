import { z } from 'zod';

export const uuidSchema = z.string().uuid();

export function isValidUuid(value: string | undefined | null): value is string {
  return typeof value === 'string' && uuidSchema.safeParse(value).success;
}

export function escapeIlike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function getFileExtension(fileName: string): string {
  const base = fileName.split('/').pop() ?? fileName;
  const idx = base.lastIndexOf('.');
  if (idx <= 0) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function splitFileName(fileName: string): { stem: string; extWithDot: string } {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0) return { stem: fileName, extWithDot: '' };
  return { stem: fileName.slice(0, idx), extWithDot: fileName.slice(idx) };
}

export async function readBodyBounded(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
