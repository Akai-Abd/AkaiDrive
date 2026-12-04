import { eq } from 'drizzle-orm';
import { getEnv, scheduleBackground } from '../config/env.js';
import type { Database } from '../db/index.js';
import { users } from '../db/schema.js';

function parseSenderName(fromHeader: string): string {
  const match = fromHeader.trim().match(/^(.+?)\s*<[^<>]+>$/);
  if (!match) return 'AkaiDrive';
  return match[1].replace(/^["']|["']$/g, '').trim() || 'AkaiDrive';
}

export async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  const env = getEnv();

  if (env.MAIL_WEBHOOK_URL) {
    const res = await fetch(env.MAIL_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: env.MAIL_WEBHOOK_SECRET,
        fromName: parseSenderName(env.EMAIL_FROM),
        to,
        subject,
        text,
      }),
      redirect: 'follow',
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Mail webhook error (${res.status}): ${detail}`);
    }
    const raw = await res.text().catch(() => '');
    let parsed: { ok?: boolean; error?: string } | null = null;
    try {
      parsed = JSON.parse(raw) as { ok?: boolean; error?: string };
    } catch {
      throw new Error(`Mail webhook returned non-JSON response (${res.status})`);
    }
    if (!parsed || parsed.ok !== true) {
      throw new Error(`Mail webhook rejected: ${parsed?.error || 'unexpected response'}`);
    }
    return true;
  }

  if (env.NODE_ENV !== 'production') {
    console.info(`[mailer:dev] To=${to} Subject="${subject}"\n${text}`);
    return true;
  }
  return false;
}

export function notifyAdmins(db: Database, subject: string, text: string): void {
  const job = db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.role, 'admin'))
    .then((admins) => Promise.allSettled(admins.map((a) => sendMail(a.email, subject, text))));
  scheduleBackground(job);
}
