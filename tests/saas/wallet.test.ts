import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, registerOrgAdmin, type SaasDb } from '@/lib/saas/accounts';
import { readWallet } from '@/lib/saas/wallet';

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);
let actor: { orgId: string; userId: string };

beforeAll(async () => {
  await ensureSaasSchema(db);
  actor = (
    await registerOrgAdmin(
      db,
      { email: 'wallet@school.test', password: 'test-password', orgName: '钱包学校' },
      1000,
    )
  ).principal;
  await db.query(
    "INSERT INTO saas_class_groups (id, org_id, name, admin_user_id) VALUES ('class-1', $1, '一班', $2)",
    [actor.orgId, actor.userId],
  );
  await db.query(
    "INSERT INTO saas_lessons (stage_id, org_id, class_group_id, title, created_by) VALUES ('stage-9', $1, 'class-1', '分数入门', $2)",
    [actor.orgId, actor.userId],
  );
  await db.query(
    `INSERT INTO saas_ledger (id, org_id, kind, cost_milli_yuan, retail_milli_yuan, stage_id)
     VALUES ('ledger-1', $1, 'llm', 40, 80, 'stage-9')`,
    [actor.orgId],
  );
});

afterAll(async () => {
  await database.close();
});

it('shows which lesson a generation debit belongs to', async () => {
  const wallet = await readWallet(db, actor.orgId, actor.userId);
  expect(wallet.entries.find((entry) => entry.stageId === 'stage-9')).toMatchObject({
    kind: 'llm',
    amountMilliYuan: 80,
    lessonTitle: '分数入门',
  });
});
