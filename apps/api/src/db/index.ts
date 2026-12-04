import { AsyncLocalStorage } from 'node:async_hooks';
import { asc, eq } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from './schema.js';

export type Database = DrizzleD1Database<typeof schema>;

const dbStorage = new AsyncLocalStorage<Database>();

export function createD1Database(d1: D1Database): Database {
  return drizzle(d1, { schema });
}

export function runWithDb<T>(d1: D1Database, fn: () => T): T {
  const db = createD1Database(d1);
  return dbStorage.run(db, fn);
}

export function getDb(): Database {
  const db = dbStorage.getStore();
  if (!db) {
    throw new Error('D1 database binding is not initialized in the current request context');
  }
  return db;
}

/**
 * FR-AUTH-005: On existing installations, promote the oldest account to admin if none exists.
 */
export async function ensureOldestAdmin(db: Database = getDb()): Promise<void> {
  const existingAdmin = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.role, 'admin'))
    .limit(1);

  if (existingAdmin.length > 0) return;

  const [oldest] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .orderBy(asc(schema.users.createdAt))
    .limit(1);

  if (oldest) {
    await db
      .update(schema.users)
      .set({ role: 'admin', driveAccessStatus: 'approved', updatedAt: new Date() })
      .where(eq(schema.users.id, oldest.id));
  }
}
