import type { WebhookEventType } from '@akaidrive/shared';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import { getEnv } from '../config/env.js';
import { getDb, type Database } from '../db/index.js';
import { webhookDeliveries, webhooks } from '../db/schema.js';
import { decryptSecret } from '../lib/crypto.js';

const MAX_WEBHOOK_URL_LENGTH = 2048;
const WEBHOOK_TIMEOUT_MS = 5000;
const MAX_DELIVERIES_PER_WEBHOOK = 50;
const MAX_ERROR_LENGTH = 500;
const encoder = new TextEncoder();

export type WebhookRow = typeof webhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

export type WebhookUrlValidation =
  | { ok: true; url: URL }
  | { ok: false; reason: string };

function isBlockedIpv4(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved
  return false;
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
    Number.parseInt(match[4], 10),
  ];
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null;
  return [octets[0], octets[1], octets[2], octets[3]];
}

function parseIpv6Groups(rawIpv6: string): number[] | null {
  if (!rawIpv6 || rawIpv6.includes('%')) return null;

  let working = rawIpv6.toLowerCase();
  const lastColon = working.lastIndexOf(':');
  if (lastColon >= 0 && working.slice(lastColon + 1).includes('.')) {
    const ipv4 = parseIpv4Octets(working.slice(lastColon + 1));
    if (!ipv4) return null;
    const high = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const low = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const parseSegmentList = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseSegmentList(halves[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(halves[0]);
  const right = parseSegmentList(halves[1]);
  if (!left || !right) return null;
  const zeroCount = 8 - (left.length + right.length);
  if (zeroCount < 1) return null;
  return [...left, ...new Array<number>(zeroCount).fill(0), ...right];
}

function isBlockedIpv6(rawIpv6: string): boolean {
  const g = parseIpv6Groups(rawIpv6);
  if (!g) return true; // Reject malformed IPv6 literals defensively.

  const isAllZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // :: unspecified or ::1 loopback
  if (isAllZeroPrefix && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) {
    return true;
  }
  // ::/96 deprecated IPv4-compatible IPv6
  if (isAllZeroPrefix && g[5] === 0) {
    return true;
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6 — validate embedded IPv4
  if (isAllZeroPrefix && g[5] === 0xffff) {
    const a = (g[6] >> 8) & 0xff;
    const b = g[6] & 0xff;
    const c = (g[7] >> 8) & 0xff;
    const d = g[7] & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }
  // 64:ff9b::/96 NAT64 well-known prefix — validate embedded IPv4
  if (
    g[0] === 0x0064 &&
    g[1] === 0xff9b &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0
  ) {
    const a = (g[6] >> 8) & 0xff;
    const b = g[6] & 0xff;
    const c = (g[7] >> 8) & 0xff;
    const d = g[7] & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }
  // 2002::/16 6to4 embeds an IPv4 address in groups 1 and 2
  if (g[0] === 0x2002) {
    const a = (g[1] >> 8) & 0xff;
    const b = g[1] & 0xff;
    const c = (g[2] >> 8) & 0xff;
    const d = g[2] & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }
  // 2001::/32 Teredo tunneling
  if (g[0] === 0x2001 && g[1] === 0x0000) return true;
  // 2001:db8::/32 documentation prefix
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  // 100::/64 discard-only prefix
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // fc00::/7 unique local (includes fd00::/8)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // fec0::/10 deprecated site-local
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 multicast
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}

function isObfuscatedNumericHost(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length === 0 || parts.length > 4) return false;
  return parts.every((part) => /^(?:0x[0-9a-f]+|\d+)$/i.test(part));
}

export function validateWebhookUrl(rawUrl: string): WebhookUrlValidation {
  if (typeof rawUrl !== 'string') {
    return { ok: false, reason: 'Webhook URL must be a string' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_WEBHOOK_URL_LENGTH) {
    return { ok: false, reason: 'Webhook URL is empty or too long' };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid webhook URL' };
  }

  if (url.protocol !== 'https:') {
    return { ok: false, reason: 'Webhook URL must use HTTPS' };
  }

  if (url.username || url.password) {
    return { ok: false, reason: 'Webhook URL must not include credentials' };
  }

  const normalizedHost = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!normalizedHost) {
    return { ok: false, reason: 'Webhook URL hostname is missing' };
  }

  if (
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost') ||
    normalizedHost.endsWith('.local') ||
    normalizedHost.endsWith('.internal')
  ) {
    return { ok: false, reason: 'Webhook URL cannot target local or internal hosts' };
  }

  if (normalizedHost.startsWith('[') && normalizedHost.endsWith(']')) {
    const ipv6 = normalizedHost.slice(1, -1);
    if (isBlockedIpv6(ipv6)) {
      return { ok: false, reason: 'Webhook URL cannot target private or reserved IPv6 addresses' };
    }
    return { ok: true, url };
  }

  const ipv4 = parseIpv4Octets(normalizedHost);
  if (ipv4) {
    if (isBlockedIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3])) {
      return { ok: false, reason: 'Webhook URL cannot target private or reserved IPv4 addresses' };
    }
    return { ok: true, url };
  }

  if (isObfuscatedNumericHost(normalizedHost)) {
    return { ok: false, reason: 'Webhook URL cannot use obfuscated numeric IP literals' };
  }

  return { ok: true, url };
}

export async function signWebhookPayload(
  timestampSec: number,
  bodyJson: string,
  secret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestampSec}.${bodyJson}`),
  );
  const hex = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, '0')).join('');
  return `t=${timestampSec},v1=${hex}`;
}

function truncateError(value: string): string {
  return value.length > MAX_ERROR_LENGTH ? `${value.slice(0, MAX_ERROR_LENGTH - 3)}...` : value;
}

async function recordAndPruneDelivery(
  db: Database,
  delivery: {
    id: string;
    webhookId: string;
    event: WebhookEventType;
    status: 'success' | 'failure';
    responseCode: number | null;
    errorMessage: string | null;
    durationMs: number;
    createdAt: Date;
  },
): Promise<WebhookDeliveryRow> {
  const [inserted] = await db.insert(webhookDeliveries).values(delivery).returning();

  await db
    .update(webhooks)
    .set({
      lastStatusCode: delivery.responseCode,
      lastDeliveredAt: delivery.createdAt,
      updatedAt: delivery.createdAt,
    })
    .where(eq(webhooks.id, delivery.webhookId));

  const keepSubquery = db
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, delivery.webhookId))
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .limit(MAX_DELIVERIES_PER_WEBHOOK);

  await db
    .delete(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.webhookId, delivery.webhookId),
        notInArray(webhookDeliveries.id, keepSubquery),
      ),
    );

  return (
    inserted ?? {
      id: delivery.id,
      webhookId: delivery.webhookId,
      event: delivery.event,
      status: delivery.status,
      responseCode: delivery.responseCode,
      errorMessage: delivery.errorMessage,
      durationMs: delivery.durationMs,
      createdAt: delivery.createdAt,
    }
  );
}

export async function deliverWebhook(
  hook: WebhookRow,
  event: WebhookEventType,
  data: Record<string, unknown>,
  db: Database = getDb(),
): Promise<WebhookDeliveryRow> {
  const deliveryId = crypto.randomUUID();
  const startedAt = Date.now();
  const now = new Date(startedAt);
  let status: 'success' | 'failure' = 'failure';
  let responseCode: number | null = null;
  let errorMessage: string | null = null;

  try {
    const valid = validateWebhookUrl(hook.url);
    if (!valid.ok) {
      errorMessage = truncateError(`Blocked webhook URL: ${valid.reason}`);
    } else {
      const secret = await decryptSecret(hook.secretEncrypted, getEnv().ENCRYPTION_KEY);
      const timestampSec = Math.floor(startedAt / 1000);
      const bodyJson = JSON.stringify({
        id: deliveryId,
        event,
        timestamp: now.toISOString(),
        data,
      });
      const signature = await signWebhookPayload(timestampSec, bodyJson, secret);

      const res = await fetch(valid.url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'AkaiDrive-Webhooks/1.0',
          'X-AkaiDrive-Event': event,
          'X-AkaiDrive-Delivery': deliveryId,
          'X-AkaiDrive-Signature': signature,
        },
        body: bodyJson,
        redirect: 'manual',
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });

      await res.body?.cancel().catch(() => undefined);

      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        responseCode = res.status > 0 ? res.status : null;
        errorMessage = 'Redirects are not followed for security reasons';
      } else if (res.ok) {
        status = 'success';
        responseCode = res.status;
      } else {
        responseCode = res.status;
        errorMessage = `HTTP ${res.status}`;
      }
    }
  } catch (err) {
    errorMessage = truncateError(err instanceof Error ? err.message : String(err));
  }

  const durationMs = Math.max(0, Date.now() - startedAt);
  return recordAndPruneDelivery(db, {
    id: deliveryId,
    webhookId: hook.id,
    event,
    status,
    responseCode,
    errorMessage,
    durationMs,
    createdAt: new Date(),
  });
}

export async function dispatchWebhookEvent(
  userId: string,
  event: WebhookEventType,
  data: Record<string, unknown>,
  db: Database = getDb(),
): Promise<number> {
  try {
    const hooks = await db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.userId, userId), eq(webhooks.isEnabled, true)));

    const matching = hooks.filter(
      (hook) => hook.isEnabled && Array.isArray(hook.eventsJson) && hook.eventsJson.includes(event),
    );
    if (matching.length === 0) return 0;

    await Promise.allSettled(matching.map((hook) => deliverWebhook(hook, event, data, db)));
    return matching.length;
  } catch (err) {
    console.error(
      `Failed to dispatch webhook event "${event}" for user ${userId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return 0;
  }
}
