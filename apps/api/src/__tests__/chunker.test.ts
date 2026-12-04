import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { streamInChunks } from '../services/chunker.js';

describe('streamInChunks (zero-disk chunking)', () => {
  it('should emit exact chunk sizes and mark only the last chunk as final', async () => {
    const payload = Buffer.alloc(25, 65);
    const stream = Readable.from([payload.subarray(0, 7), payload.subarray(7, 20), payload.subarray(20)]);

    const received: Array<{ len: number; partNumber: number; startByte: number; isFinal: boolean }> = [];
    const total = await streamInChunks(stream, 10, 100, async (ctx) => {
      received.push({
        len: ctx.chunk.length,
        partNumber: ctx.partNumber,
        startByte: ctx.startByte,
        isFinal: ctx.isFinal,
      });
    });

    expect(total).toBe(25);
    expect(received).toEqual([
      { len: 10, partNumber: 1, startByte: 0, isFinal: false },
      { len: 10, partNumber: 2, startByte: 10, isFinal: false },
      { len: 5, partNumber: 3, startByte: 20, isFinal: true },
    ]);
  });

  it('should handle 0-byte files cleanly', async () => {
    const stream = Readable.from([]);
    const received: number[] = [];
    const total = await streamInChunks(stream, 10, 100, async (ctx) => {
      received.push(ctx.chunk.length);
      expect(ctx.isFinal).toBe(true);
    });
    expect(total).toBe(0);
    expect(received).toEqual([0]);
  });

  it('should abort with FILE_TOO_LARGE when stream exceeds maxBytes', async () => {
    const stream = Readable.from([Buffer.alloc(60), Buffer.alloc(60)]);
    await expect(streamInChunks(stream, 32, 100, async () => undefined)).rejects.toThrow(
      'FILE_TOO_LARGE',
    );
  });

  it('should allow unlimited stream size when maxBytes is 0', async () => {
    const stream = Readable.from([Buffer.alloc(60), Buffer.alloc(60)]);
    const total = await streamInChunks(stream, 32, 0, async () => undefined);
    expect(total).toBe(120);
  });
});
