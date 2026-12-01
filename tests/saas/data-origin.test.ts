import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ensureSaasSchema, ensureResultDataOrigin, type SaasDb } from '@/lib/saas/accounts';

const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});

const database = new PGlite();
const db = adapt(database);
beforeAll(() => database.exec('SELECT 1'));
afterAll(() => database.close());

/** Scratch tables shaped like the tables before `data_origin` existed. */
async function legacyTables(): Promise<void> {
  await database.exec(`
    CREATE TABLE saas_lessons (stage_id text PRIMARY KEY);
    CREATE TABLE saas_attendance (
      offering_id text NOT NULL DEFAULT '',
      stage_id text NOT NULL,
      org_id text NOT NULL,
      user_id text NOT NULL,
      is_preview boolean NOT NULL DEFAULT false,
      data_origin text NOT NULL DEFAULT 'formal',
      PRIMARY KEY (stage_id, user_id)
    );
    CREATE TABLE saas_quiz_submissions (
      offering_id text NOT NULL DEFAULT '',
      stage_id text NOT NULL,
      org_id text NOT NULL,
      user_id text NOT NULL,
      scene_id text NOT NULL,
      attempt_id text NOT NULL,
      is_preview boolean NOT NULL DEFAULT false,
      data_origin text NOT NULL DEFAULT 'formal',
      PRIMARY KEY (offering_id, stage_id, user_id, scene_id, attempt_id)
    );
  `);
}

it('keeps records written before the data-origin column marked as teacher preview', async () => {
  await legacyTables();
  await database.query(
    `INSERT INTO saas_attendance (stage_id, org_id, user_id, is_preview) VALUES
       ('stage-1', 'org-1', 'preview-teacher', true),
       ('stage-1', 'org-1', 'real-student', false)`,
  );
  await database.query(
    `INSERT INTO saas_quiz_submissions (stage_id, org_id, user_id, scene_id, attempt_id, is_preview) VALUES
       ('stage-1', 'org-1', 'preview-teacher', 'scene-1', 'attempt-1', true),
       ('stage-1', 'org-1', 'real-student', 'scene-1', 'attempt-2', false)`,
  );

  await ensureResultDataOrigin(db);

  const origins = await db.query<{ user_id: string; origin: string; is_preview: boolean }>(
    'SELECT user_id, data_origin AS origin, is_preview FROM saas_attendance ORDER BY user_id',
  );
  expect(origins.rows).toEqual([
    { user_id: 'preview-teacher', origin: 'teacher_preview', is_preview: true },
    { user_id: 'real-student', origin: 'formal', is_preview: false },
  ]);
  const submissions = await db.query<{ user_id: string; origin: string }>(
    'SELECT user_id, data_origin AS origin FROM saas_quiz_submissions ORDER BY user_id',
  );
  expect(submissions.rows).toEqual([
    { user_id: 'preview-teacher', origin: 'teacher_preview' },
    { user_id: 'real-student', origin: 'formal' },
  ]);
});

it('refuses a row whose preview flag and data origin disagree', async () => {
  await database.query('SELECT 1');
  await expect(
    database.query(
      `INSERT INTO saas_attendance (stage_id, org_id, user_id, is_preview, data_origin)
       VALUES ('stage-1', 'org-1', 'mixed', true, 'formal')`,
    ),
  ).rejects.toThrow(/data_origin_check/);
});

it('creates the data-origin columns and constraint on a fresh schema', async () => {
  const fresh = new PGlite();
  const freshDb = adapt(fresh);
  await ensureSaasSchema(freshDb);
  const columns = await freshDb.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE column_name = 'data_origin' AND table_name IN ('saas_attendance', 'saas_quiz_submissions')
      ORDER BY table_name`,
  );
  expect(columns.rows).toEqual([
    { table_name: 'saas_attendance', column_name: 'data_origin' },
    { table_name: 'saas_quiz_submissions', column_name: 'data_origin' },
  ]);
  const constraints = await freshDb.query<{ conname: string }>(
    `SELECT conname FROM pg_constraint
      WHERE conname IN ('saas_attendance_data_origin_check', 'saas_quiz_submissions_data_origin_check')
      ORDER BY conname`,
  );
  expect(constraints.rows.map((row) => row.conname)).toEqual([
    'saas_attendance_data_origin_check',
    'saas_quiz_submissions_data_origin_check',
  ]);
  const seats = await freshDb.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE column_name = 'is_test' AND table_name = 'saas_memberships'`,
  );
  expect(seats.rows).toHaveLength(1);
  await fresh.close();
});
