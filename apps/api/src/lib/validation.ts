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
