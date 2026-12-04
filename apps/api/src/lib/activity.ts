import { getDb, type Database } from '../db/index.js';
import { activities } from '../db/schema.js';

export interface ActivityInput {
  userId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  status: 'success' | 'failure';
  ip?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordActivity(
  input: ActivityInput,
  db: Database = getDb(),
): Promise<void> {
  try {
    await db.insert(activities).values({
      userId: input.userId ?? null,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      status: input.status,
      ip: input.ip ?? null,
      metadata: input.metadata ?? {},
    });
  } catch {
    // Activity logging should not crash the primary operation after completion.
  }
}
