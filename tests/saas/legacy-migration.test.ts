import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { ensureSaasSchema, type SaasDb } from '@/lib/saas/accounts';
import { createCourseVersion, listCourseChapters, listCourseVersions } from '@/lib/saas/courses';

/**
 * Minimal pre-U03 fixture: legacy lessons and course codes already exist, but
 * course structure/version tables and lesson course links do not.
 */
const LEGACY_SQL = `
CREATE TABLE saas_orgs (
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas_users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas_memberships (
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  role text NOT NULL CHECK (role IN ('org_admin', 'teacher', 'student')),
  PRIMARY KEY (org_id, user_id)
);
CREATE TABLE saas_sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES saas_users(id),
  org_id text NOT NULL REFERENCES saas_orgs(id),
  expires_at timestamptz NOT NULL
);
CREATE TABLE saas_wallets (
  org_id text PRIMARY KEY REFERENCES saas_orgs(id),
  balance_milli_yuan bigint NOT NULL CHECK (balance_milli_yuan >= 0)
);
CREATE TABLE saas_ledger (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  kind text NOT NULL,
  cost_milli_yuan bigint NOT NULL,
  retail_milli_yuan bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas_class_groups (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  name text NOT NULL,
  admin_user_id text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saas_course_codes (
  code text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  class_group_id text NOT NULL REFERENCES saas_class_groups(id),
  stage_id text NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, stage_id)
);
CREATE TABLE saas_lessons (
  stage_id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  class_group_id text NOT NULL REFERENCES saas_class_groups(id),
  title text NOT NULL,
  created_by text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO saas_orgs (id, name) VALUES ('org-legacy', '旧学校');
INSERT INTO saas_users (id, email, password_hash) VALUES ('user-legacy', 'legacy@school.test', 'hash');
INSERT INTO saas_memberships (org_id, user_id, role) VALUES ('org-legacy', 'user-legacy', 'teacher');
INSERT INTO saas_wallets (org_id, balance_milli_yuan) VALUES ('org-legacy', 1000);
INSERT INTO saas_class_groups (id, org_id, name, admin_user_id)
  VALUES ('class-legacy', 'org-legacy', '旧班级', 'user-legacy');
INSERT INTO saas_lessons (stage_id, org_id, class_group_id, title, created_by)
  VALUES ('stage-legacy', 'org-legacy', 'class-legacy', '旧课时', 'user-legacy');
INSERT INTO saas_course_codes (code, org_id, class_group_id, stage_id, title)
  VALUES ('OLDCODE1', 'org-legacy', 'class-legacy', 'stage-legacy', '旧课时');
`;

const database = new PGlite();
const adapt = (connection: Pick<PGlite, 'query'>): SaasDb => ({
  query: async <T>(sql: string, params?: readonly unknown[]) =>
    connection.query<T>(sql, params ? [...params] : []),
  transaction: (fn) =>
    connection === database ? database.transaction((tx) => fn(adapt(tx))) : fn(adapt(connection)),
});
const db = adapt(database);

describe('pre-U03 legacy database migration drill', () => {
  it('maps legacy lessons to deterministic courses, chapters, offerings and teams idempotently', async () => {
    await database.exec(LEGACY_SQL);
    await ensureSaasSchema(db);
    const suffix = createHash('md5').update('stage-legacy').digest('hex');
    expect(suffix).toHaveLength(32);

    const course = await db.query<Record<string, unknown>>(
      'SELECT id, org_id, title, grade, subject, status FROM saas_courses WHERE id = $1',
      [`c_${suffix}`],
    );
    expect(course.rows[0]).toMatchObject({
      id: `c_${suffix}`,
      org_id: 'org-legacy',
      title: '旧课时',
      status: 'active',
    });
    const chapter = await db.query<Record<string, unknown>>(
      'SELECT id, course_id, title, order_index FROM saas_course_chapters WHERE course_id = $1',
      [`c_${suffix}`],
    );
    expect(chapter.rows).toEqual([
      { id: `ch_${suffix}`, course_id: `c_${suffix}`, title: '课程内容', order_index: 0 },
    ]);
    const offering = await db.query<Record<string, unknown>>(
      'SELECT id, org_id, course_id, class_group_id, status FROM saas_offerings WHERE id = $1',
      [`of_${suffix}`],
    );
    expect(offering.rows[0]).toEqual({
      id: `of_${suffix}`,
      org_id: 'org-legacy',
      course_id: `c_${suffix}`,
      class_group_id: 'class-legacy',
      status: 'active',
    });
    const team = await db.query<Record<string, unknown>>(
      'SELECT course_id, user_id, role FROM saas_course_team WHERE course_id = $1',
      [`c_${suffix}`],
    );
    expect(team.rows).toEqual([
      { course_id: `c_${suffix}`, user_id: 'user-legacy', role: 'owner' },
    ]);
    const lesson = await db.query<Record<string, unknown>>(
      'SELECT stage_id, course_id, chapter_id, offering_id FROM saas_lessons WHERE stage_id = $1',
      ['stage-legacy'],
    );
    expect(lesson.rows[0]).toEqual({
      stage_id: 'stage-legacy',
      course_id: `c_${suffix}`,
      chapter_id: `ch_${suffix}`,
      offering_id: `of_${suffix}`,
    });
    const code = await db.query<Record<string, unknown>>(
      'SELECT offering_id FROM saas_course_codes WHERE code = $1',
      ['OLDCODE1'],
    );
    expect(code.rows[0]).toEqual({ offering_id: `of_${suffix}` });

    // Running the schema setup again must not create duplicate mappings.
    await ensureSaasSchema(db);
    expect(
      (
        await db.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM saas_courses WHERE id = $1',
          [`c_${suffix}`],
        )
      ).rows[0].count,
    ).toBe('1');
    expect(
      (
        await db.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM saas_offerings WHERE id = $1',
          [`of_${suffix}`],
        )
      ).rows[0].count,
    ).toBe('1');

    // A migrated legacy course can immediately use the new version snapshots.
    const actor = { userId: 'user-legacy', orgId: 'org-legacy' };
    expect((await listCourseChapters(db, actor, `c_${suffix}`)).map((row) => row.title)).toEqual([
      '课程内容',
    ]);
    const version = await createCourseVersion(db, actor, `c_${suffix}`, {
      changeSummary: '迁移后首版',
    });
    expect(version.snapshot.lessons).toEqual([
      expect.objectContaining({ stageId: 'stage-legacy', title: '旧课时' }),
    ]);
    expect(await listCourseVersions(db, actor, `c_${suffix}`)).toHaveLength(1);
    await database.close();
  });
});
