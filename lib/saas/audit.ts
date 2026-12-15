import type { SaasDb } from './accounts';

/**
 * U16-e: who touched student learning data, and when.
 *
 * Reading results, changing a mark, opening accounts from a roster and
 * flipping a test seat all change what a school knows about its students.
 * They are recorded here so a school can reconstruct them later without
 * keeping answers or contact details in a second place: `detail` holds counts
 * and identifiers, never names, emails or answers.
 */
export const AUDIT_ACTIONS = [
  'results.read',
  'answer.review',
  'roster.import',
  'seat.set',
  'knowledge.merge',
  'knowledge.review',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export async function ensureAuditSchema(db: SaasDb): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS saas_audit_events (
      id text PRIMARY KEY,
      org_id text NOT NULL REFERENCES saas_orgs(id),
      actor_id text NOT NULL REFERENCES saas_users(id),
      action text NOT NULL,
      target_id text NOT NULL DEFAULT '',
      detail jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT saas_audit_events_action_chk CHECK (action IN
        ('results.read', 'answer.review', 'roster.import', 'seat.set', 'knowledge.merge', 'knowledge.review'))
    )
  `);
  // Older installs carry a named constraint with fewer allowed actions; swap
  // it for the current list whenever its definition does not include the
  // newest action. No-op when already current.
  await db.query(`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'saas_audit_events_action_chk'
           AND pg_get_constraintdef(oid) LIKE '%knowledge.review%'
      ) THEN
        ALTER TABLE saas_audit_events DROP CONSTRAINT IF EXISTS saas_audit_events_action_chk;
        ALTER TABLE saas_audit_events DROP CONSTRAINT IF EXISTS saas_audit_events_action_check;
        ALTER TABLE saas_audit_events ADD CONSTRAINT saas_audit_events_action_chk
          CHECK (action IN
            ('results.read', 'answer.review', 'roster.import', 'seat.set', 'knowledge.merge', 'knowledge.review'));
      END IF;
    END $$;
  `);
  await db.query(
    'CREATE INDEX IF NOT EXISTS saas_audit_events_org_idx ON saas_audit_events (org_id, created_at DESC)',
  );
}

export async function recordAuditEvent(
  db: SaasDb,
  event: {
    orgId: string;
    actorId: string;
    action: AuditAction;
    targetId?: string;
    detail?: Record<string, number | string | boolean>;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO saas_audit_events (id, org_id, actor_id, action, target_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      `ae_${crypto.randomUUID()}`,
      event.orgId,
      event.actorId,
      event.action,
      event.targetId ?? '',
      JSON.stringify(event.detail ?? {}),
    ],
  );
}

/**
 * Read the trail. `null` means "not yours to read": only a school
 * administrator may audit the school, so the caller maps it to a 403 rather
 * than this module throwing an error it would have to import (and cycle).
 */
export async function listAuditEvents(
  db: SaasDb,
  actor: { userId: string; orgId: string },
  limit = 100,
) {
  const admin = await db.query<{ role: string }>(
    'SELECT role FROM saas_memberships WHERE org_id = $1 AND user_id = $2',
    [actor.orgId, actor.userId],
  );
  if (admin.rows[0]?.role !== 'org_admin') return null;
  const capped = Math.min(Math.max(Math.trunc(limit), 1), 500);
  const found = await db.query<{
    id: string;
    actor_id: string;
    actor_name: string | null;
    action: AuditAction;
    target_id: string;
    detail: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT a.id, a.actor_id, u.display_name AS actor_name, a.action, a.target_id,
            a.detail, a.created_at
       FROM saas_audit_events a
       LEFT JOIN saas_users u ON u.id = a.actor_id
      WHERE a.org_id = $1
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $2`,
    [actor.orgId, capped],
  );
  return found.rows.map((row) => ({
    id: row.id,
    actorId: row.actor_id,
    // Who did it matters more than the id: an administrator reads this list to
    // account for actions, not to look up UUIDs.
    actorName: row.actor_name ?? '',
    action: row.action,
    targetId: row.target_id,
    detail: row.detail,
    createdAt: new Date(row.created_at).getTime(),
  }));
}
