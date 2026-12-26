import type { MiddlewareHandler } from 'hono';
import { getClientIp, type HonoAppEnv } from '../types/hono.js';

/**
 * Lightweight per-colo rate limit backed by Cloudflare Cache API (fails open in Node/Vitest tests).
 * shortcut: Cache API is per-PoP and non-atomic under bursts; use a Workers Rate Limiting binding or Durable Object for strict global enforcement.
 */
export function rateLimit(options: {
  bucket: string;
  maxRequests: number;
  windowSeconds: number;
}): MiddlewareHandler<HonoAppEnv> {
  return async (c, next) => {
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    const cache = cacheStorage?.default;
    if (!cache) {
      return next();
    }

    const ip = getClientIp(c) ?? 'unknown';
    const windowId = Math.floor(Date.now() / (options.windowSeconds * 1000));
    const cacheKey = new Request(
      `https://rate-limit.internal/${encodeURIComponent(options.bucket)}/${encodeURIComponent(ip)}/${windowId}`,
    );

    try {
      const hit = await cache.match(cacheKey);
      const count = hit ? Number.parseInt(await hit.text(), 10) || 0 : 0;
      if (count >= options.maxRequests) {
        c.header('Retry-After', String(options.windowSeconds));
        return c.json(
          {
            success: false,
            error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again shortly.' },
          },
          429,
        );
      }

      await cache.put(
        cacheKey,
        new Response(String(count + 1), {
          headers: { 'Cache-Control': `public, max-age=${options.windowSeconds}` },
        }),
      );
    } catch {
      // Fail open if Cache API is unavailable
    }

    return next();
  };
}
