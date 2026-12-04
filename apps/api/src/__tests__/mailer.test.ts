import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCacheForTest } from '../config/env.js';
import { sendMail } from '../lib/mailer.js';

describe('sendMail', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
    resetEnvCacheForTest();
  });

  it('should send via MAIL_WEBHOOK_URL and reject ok:false or HTML responses', async () => {
    process.env.SESSION_SECRET = 'test-session-secret-123456';
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.MAIL_WEBHOOK_URL = 'https://script.google.com/macros/s/test/exec';
    process.env.MAIL_WEBHOOK_SECRET = 'hook-secret';
    process.env.EMAIL_FROM = 'AkaiDrive <sender@gmail.com>';
    resetEnvCacheForTest();

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const ok = await sendMail('user@example.com', 'Verify', 'Link body');
    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://script.google.com/macros/s/test/exec');
    expect(JSON.parse(String(init.body))).toEqual({
      secret: 'hook-secret',
      fromName: 'AkaiDrive',
      to: 'user@example.com',
      subject: 'Verify',
      text: 'Link body',
    });

    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), { status: 200 }),
    ) as unknown as typeof fetch;

    await expect(sendMail('user@example.com', 'Verify', 'Link body')).rejects.toThrow(
      'Mail webhook rejected: Unauthorized',
    );

    globalThis.fetch = vi.fn(
      async () => new Response('<html>Script function not found: doPost</html>', { status: 200 }),
    ) as unknown as typeof fetch;

    await expect(sendMail('user@example.com', 'Verify', 'Link body')).rejects.toThrow(
      'Mail webhook returned non-JSON response (200)',
    );
  });
});
