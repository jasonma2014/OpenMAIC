/**
 * Organization, membership, session, and wallet tables for SaaS mode.
 *
 * These sit beside the existing stage owner column. An organization id becomes
 * the document owner. The development persistence token is not used once
 * `OPENMAIC_SAAS_ENABLED` is on.
 *
 * Money is milli-yuan, matching `lib/saas/pricing.ts`.
 */
export const SAAS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS saas_orgs (
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_memberships (
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  role text NOT NULL CHECK (role IN ('org_admin', 'teacher', 'student')),
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS saas_sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES saas_users(id),
  org_id text NOT NULL REFERENCES saas_orgs(id),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS saas_wallets (
  org_id text PRIMARY KEY REFERENCES saas_orgs(id),
  balance_milli_yuan bigint NOT NULL CHECK (balance_milli_yuan >= 0)
);

CREATE TABLE IF NOT EXISTS saas_ledger (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  kind text NOT NULL,
  cost_milli_yuan bigint NOT NULL,
  retail_milli_yuan bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_classes (
  code text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  stage_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, stage_id)
);

ALTER TABLE saas_users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE saas_users ADD COLUMN IF NOT EXISTS display_name text;
ALTER TABLE saas_users ADD COLUMN IF NOT EXISTS kind text;
ALTER TABLE saas_users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE saas_users ALTER COLUMN password_hash DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS saas_users_phone_key ON saas_users (phone);

ALTER TABLE saas_orgs ADD COLUMN IF NOT EXISTS join_code text;
CREATE UNIQUE INDEX IF NOT EXISTS saas_orgs_join_code_key ON saas_orgs (join_code);

ALTER TABLE saas_sessions ALTER COLUMN org_id DROP NOT NULL;

UPDATE saas_users u SET
  display_name = COALESCE(NULLIF(u.display_name, ''), split_part(u.email, '@', 1)),
  kind = COALESCE(u.kind, CASE WHEN EXISTS (
    SELECT 1 FROM saas_memberships m WHERE m.user_id = u.id AND m.role IN ('teacher', 'org_admin')
  ) THEN 'teacher' ELSE 'student' END)
WHERE u.email IS NOT NULL AND (u.display_name IS NULL OR u.display_name = '' OR u.kind IS NULL);

UPDATE saas_orgs SET join_code = upper(substr(md5(id), 1, 12)) WHERE join_code IS NULL;


CREATE TABLE IF NOT EXISTS saas_phone_codes (
  id text PRIMARY KEY,
  phone text NOT NULL,
  purpose text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE IF NOT EXISTS saas_join_requests (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  role text NOT NULL CHECK (role IN ('teacher', 'student')),
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS saas_join_requests_one_pending
  ON saas_join_requests (org_id, user_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS saas_class_groups (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  name text NOT NULL,
  admin_user_id text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_course_codes (
  code text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  class_group_id text NOT NULL REFERENCES saas_class_groups(id),
  stage_id text NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, stage_id)
);

CREATE TABLE IF NOT EXISTS saas_lessons (
  stage_id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  class_group_id text NOT NULL REFERENCES saas_class_groups(id),
  title text NOT NULL,
  created_by text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS grade text NOT NULL DEFAULT '';
ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';
ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS textbook text NOT NULL DEFAULT '';
ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS periods text NOT NULL DEFAULT '';
ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS objectives text NOT NULL DEFAULT '';
ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS baseline text NOT NULL DEFAULT '';

-- U03: course structure above the reusable lesson resource. A course owns
-- chapters and teams. A semester offering binds it to a teaching class, and
-- enrollments decide which students may read its shared resources.
CREATE TABLE IF NOT EXISTS saas_departments (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS saas_courses (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  title text NOT NULL,
  grade text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  department_id text REFERENCES saas_departments(id),
  created_by text NOT NULL REFERENCES saas_users(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS saas_course_chapters (
  id text PRIMARY KEY,
  course_id text NOT NULL REFERENCES saas_courses(id),
  title text NOT NULL,
  order_index integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (course_id, order_index)
);

CREATE TABLE IF NOT EXISTS saas_course_team (
  course_id text NOT NULL REFERENCES saas_courses(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  role text NOT NULL CHECK (role IN ('owner', 'teacher', 'assistant')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (course_id, user_id)
);

-- U03: immutable course snapshots. Draft snapshots capture the current course
-- structure at creation time, while publishing freezes one version at a time
-- and keeps older published versions as archived history. Later edits to the
-- current course must never rewrite a saved snapshot.
CREATE TABLE IF NOT EXISTS saas_course_versions (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  course_id text NOT NULL REFERENCES saas_courses(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  snapshot jsonb NOT NULL,
  change_summary text NOT NULL DEFAULT '',
  created_by text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_by text REFERENCES saas_users(id),
  published_at timestamptz,
  archived_at timestamptz,
  UNIQUE (course_id, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS saas_course_versions_one_published
  ON saas_course_versions (course_id) WHERE status = 'published';

CREATE TABLE IF NOT EXISTS saas_terms (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  name text NOT NULL,
  starts_on date,
  ends_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS saas_offerings (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  course_id text NOT NULL REFERENCES saas_courses(id),
  class_group_id text NOT NULL REFERENCES saas_class_groups(id),
  term_id text REFERENCES saas_terms(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('planned', 'active', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (course_id, class_group_id, term_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS saas_offerings_scope_key
  ON saas_offerings (course_id, class_group_id, COALESCE(term_id, ''));

CREATE TABLE IF NOT EXISTS saas_enrollments (
  offering_id text NOT NULL REFERENCES saas_offerings(id),
  student_id text NOT NULL REFERENCES saas_users(id),
  org_id text NOT NULL REFERENCES saas_orgs(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dropped')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (offering_id, student_id)
);

-- U16-d: where an enrollment came from, so a stale roster import can be told
-- apart from a single hand-made enrollment when reconciling.
ALTER TABLE saas_enrollments ADD COLUMN IF NOT EXISTS enrollment_source text NOT NULL DEFAULT 'manual';

-- U16-a: a student account is opened by the school, not by public sign-up. The
-- invite carries the same offering enrollment that grants course access, so
-- accepting it and being enrolled cannot drift apart.
CREATE TABLE IF NOT EXISTS saas_student_invites (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  offering_id text NOT NULL REFERENCES saas_offerings(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_by text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- U06-a: the knowledge points a course is taught from, and the relations
-- between them. Edges cascade with their points so a delete cannot leave a
-- dangling relation behind.
CREATE TABLE IF NOT EXISTS saas_knowledge_points (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  course_id text NOT NULL REFERENCES saas_courses(id) ON DELETE CASCADE,
  chapter_id text REFERENCES saas_course_chapters(id) ON DELETE SET NULL,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  source_ref text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  created_by text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- U06-d/U06-e: one node table, four node kinds. Objectives, questions and
-- ideological elements live in the same graph so a covers/related edge can
-- tie them to knowledge points without a second join table. standard_answer
-- only matters on a question and is snapshotted into every self-assessment
-- at answer time.
ALTER TABLE saas_knowledge_points ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'knowledge';
ALTER TABLE saas_knowledge_points ADD COLUMN IF NOT EXISTS standard_answer text NOT NULL DEFAULT '';

-- U06-b: display order within the course. This is presentation, not pedagogy:
-- the teaching sequence that actually constrains learning lives in chapters and
-- prerequisite edges, and the two are allowed to disagree.
ALTER TABLE saas_knowledge_points ADD COLUMN IF NOT EXISTS order_index integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS saas_knowledge_points_order_idx
  ON saas_knowledge_points (course_id, order_index);

CREATE INDEX IF NOT EXISTS saas_knowledge_points_course_idx
  ON saas_knowledge_points (course_id, created_at);

-- U06-a: which courseware (lesson) teaches which knowledge points, and which
-- chapter a lesson belongs to. A lesson may serve several points and a point
-- may be taught by several lessons. Deleting either side cleans up here.
CREATE TABLE IF NOT EXISTS saas_lesson_knowledge (
  lesson_id text NOT NULL REFERENCES saas_lessons(stage_id) ON DELETE CASCADE,
  point_id text NOT NULL REFERENCES saas_knowledge_points(id) ON DELETE CASCADE,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  PRIMARY KEY (lesson_id, point_id)
);

CREATE TABLE IF NOT EXISTS saas_knowledge_edges (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  course_id text NOT NULL REFERENCES saas_courses(id) ON DELETE CASCADE,
  from_id text NOT NULL REFERENCES saas_knowledge_points(id) ON DELETE CASCADE,
  to_id text NOT NULL REFERENCES saas_knowledge_points(id) ON DELETE CASCADE,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  created_by text NOT NULL REFERENCES saas_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (from_id, to_id, kind)
);

-- U06-d: covers ties an objective or a question to the knowledge points it
-- aims at. The CHECK migration itself lives in KNOWLEDGE_EDGE_KIND_MIGRATION
-- below because this schema is split on semicolons before execution.

-- U06-d: a student's (or teacher preview's) self-assessment against a
-- question. The standard answer is snapshotted here, so later edits to the
-- question never rewrite what the answer was judged against. data_origin
-- keeps preview/test answers out of any formal claim.
CREATE TABLE IF NOT EXISTS saas_question_self_assessments (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  question_id text NOT NULL REFERENCES saas_knowledge_points(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES saas_users(id),
  lesson_id text REFERENCES saas_lessons(stage_id) ON DELETE SET NULL,
  data_origin text NOT NULL CHECK (data_origin IN ('formal', 'teacher_preview', 'test_student')),
  answer text NOT NULL DEFAULT '',
  standard_answer text NOT NULL DEFAULT '',
  rating text NOT NULL CHECK (rating IN ('mastered', 'partial', 'not_yet')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS saas_knowledge_edges_course_idx
  ON saas_knowledge_edges (course_id, created_at);

ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS course_id text REFERENCES saas_courses(id);
ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS chapter_id text REFERENCES saas_course_chapters(id);
ALTER TABLE saas_lessons ADD COLUMN IF NOT EXISTS offering_id text REFERENCES saas_offerings(id);

-- Backfill one course, chapter and offering per pre-U03 lesson. Deterministic
-- ids keep this migration idempotent and preserve every original stage id.
INSERT INTO saas_courses (id, org_id, title, grade, subject, created_by)
SELECT 'c_' || md5(l.stage_id), l.org_id, l.title, l.grade, l.subject, l.created_by
FROM saas_lessons l
WHERE l.course_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM saas_courses c WHERE c.id = 'c_' || md5(l.stage_id));

INSERT INTO saas_course_chapters (id, course_id, title, order_index)
SELECT 'ch_' || md5(l.stage_id), 'c_' || md5(l.stage_id), '课程内容', 0
FROM saas_lessons l
WHERE l.course_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM saas_course_chapters ch WHERE ch.id = 'ch_' || md5(l.stage_id));

INSERT INTO saas_offerings (id, org_id, course_id, class_group_id, status)
SELECT 'of_' || md5(l.stage_id), l.org_id, 'c_' || md5(l.stage_id), l.class_group_id, 'active'
FROM saas_lessons l
WHERE l.course_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM saas_offerings o WHERE o.id = 'of_' || md5(l.stage_id));

INSERT INTO saas_course_team (course_id, user_id, role)
SELECT 'c_' || md5(l.stage_id), l.created_by, 'owner'
FROM saas_lessons l
WHERE l.course_id IS NULL
ON CONFLICT (course_id, user_id) DO NOTHING;

UPDATE saas_lessons l
SET course_id = 'c_' || md5(l.stage_id),
    chapter_id = 'ch_' || md5(l.stage_id),
    offering_id = 'of_' || md5(l.stage_id)
WHERE l.course_id IS NULL;

ALTER TABLE saas_course_codes ADD COLUMN IF NOT EXISTS offering_id text REFERENCES saas_offerings(id);
UPDATE saas_course_codes c
SET offering_id = l.offering_id
FROM saas_lessons l
WHERE l.stage_id = c.stage_id AND l.org_id = c.org_id AND c.offering_id IS NULL;
ALTER TABLE saas_course_codes DROP CONSTRAINT IF EXISTS saas_course_codes_org_id_stage_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS saas_course_codes_offering_key
  ON saas_course_codes (offering_id) WHERE offering_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS saas_course_codes_class_stage_key
  ON saas_course_codes (org_id, class_group_id, stage_id);

CREATE TABLE IF NOT EXISTS saas_wallet_topups (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  request_id text NOT NULL,
  amount_milli_yuan bigint NOT NULL CHECK (amount_milli_yuan > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, request_id)
);

CREATE TABLE IF NOT EXISTS saas_generation_jobs (
  stage_id text PRIMARY KEY REFERENCES saas_lessons(stage_id),
  org_id text NOT NULL REFERENCES saas_orgs(id),
  input jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  progress jsonb NOT NULL,
  error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- U21 personal workspace. Course and school authorization is rechecked on each read.
CREATE TABLE IF NOT EXISTS saas_lesson_activity (
  org_id text NOT NULL REFERENCES saas_orgs(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES saas_users(id) ON DELETE CASCADE,
  stage_id text NOT NULL REFERENCES saas_lessons(stage_id) ON DELETE CASCADE,
  opened_at timestamptz,
  edited_at timestamptz,
  edit_scene text,
  preview_scene text,
  last_mode text,
  starred boolean NOT NULL DEFAULT false,
  checked_at timestamptz,
  PRIMARY KEY (org_id, user_id, stage_id)
);
CREATE INDEX IF NOT EXISTS saas_lesson_recent_idx ON saas_lesson_activity(org_id, user_id, opened_at DESC);

CREATE TABLE IF NOT EXISTS saas_lesson_copies (
  org_id text NOT NULL REFERENCES saas_orgs(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES saas_users(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  source_id text NOT NULL,
  target_class text NOT NULL,
  copy_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id, request_id)
);


-- U02: leases, retries and breakpoints. Existing rows keep working because
-- every column is additive and defaults are inert.
ALTER TABLE saas_generation_jobs ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE saas_generation_jobs ADD COLUMN IF NOT EXISTS lease_token text;
ALTER TABLE saas_generation_jobs ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;
ALTER TABLE saas_generation_jobs ADD COLUMN IF NOT EXISTS credit_bill jsonb;
ALTER TABLE saas_generation_jobs ADD COLUMN IF NOT EXISTS checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE saas_generation_jobs ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE saas_generation_jobs ADD COLUMN IF NOT EXISTS finished_at timestamptz;
-- U02: every model call a lesson caused is attributable to that lesson, so a
-- failed write-back can still be traced in the wallet ledger.
ALTER TABLE saas_ledger ADD COLUMN IF NOT EXISTS stage_id text;

CREATE TABLE IF NOT EXISTS saas_attendance (
  stage_id text NOT NULL REFERENCES saas_lessons(stage_id),
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stage_id, user_id)
);

CREATE TABLE IF NOT EXISTS saas_quiz_submissions (
  stage_id text NOT NULL REFERENCES saas_lessons(stage_id),
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  scene_id text NOT NULL,
  attempt_id text NOT NULL,
  answers jsonb NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stage_id, user_id, scene_id, attempt_id)
);

-- U03: results belong to a teaching offering, not only to the reusable
-- resource stage, so one course taught in two classes keeps grades separate.
-- The empty default keeps rows from an unlinked legacy stage valid.
ALTER TABLE saas_attendance ADD COLUMN IF NOT EXISTS offering_id text NOT NULL DEFAULT '';
ALTER TABLE saas_attendance ADD COLUMN IF NOT EXISTS is_preview boolean NOT NULL DEFAULT false;
-- U16-b: three-way grading. is_preview could only tell a teacher preview from
-- real data while test seats need a third class, so neither can leak into
-- formal statistics. The two columns stay in lockstep through a CHECK
-- constraint that ensureResultDataOrigin adds after backfilling older rows.
-- NOTE: the schema text is split on semicolons, so do not write one in a
-- comment above.
ALTER TABLE saas_attendance ADD COLUMN IF NOT EXISTS data_origin text NOT NULL DEFAULT 'formal';
ALTER TABLE saas_memberships ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;
ALTER TABLE saas_quiz_submissions ADD COLUMN IF NOT EXISTS offering_id text NOT NULL DEFAULT '';
ALTER TABLE saas_quiz_submissions ADD COLUMN IF NOT EXISTS is_preview boolean NOT NULL DEFAULT false;
ALTER TABLE saas_quiz_submissions ADD COLUMN IF NOT EXISTS data_origin text NOT NULL DEFAULT 'formal';

-- U20: Live rounds retain their own question and audience snapshots.
CREATE TABLE IF NOT EXISTS saas_inline_questions (
  stage_id text NOT NULL REFERENCES saas_lessons(stage_id) ON DELETE CASCADE,
  scene_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  page_version text NOT NULL,
  question jsonb NOT NULL,
  updated_by text NOT NULL REFERENCES saas_users(id),
  PRIMARY KEY (stage_id, scene_id)
);

ALTER TABLE saas_inline_questions ALTER COLUMN question DROP NOT NULL;

CREATE TABLE IF NOT EXISTS saas_inline_rounds (
  id text PRIMARY KEY,
  offering_id text NOT NULL REFERENCES saas_offerings(id),
  stage_id text NOT NULL REFERENCES saas_lessons(stage_id),
  scene_id text NOT NULL,
  question_revision integer NOT NULL,
  page_version text NOT NULL,
  question jsonb NOT NULL,
  opened_by text NOT NULL REFERENCES saas_users(id),
  request_id text NOT NULL,
  origin text NOT NULL CHECK (origin IN ('formal', 'test_student')),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'REVEALED', 'VOID')),
  version integer NOT NULL DEFAULT 1,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '30 minutes'),
  closed_at timestamptz,
  revealed_at timestamptz,
  void_reason text,
  UNIQUE (offering_id, opened_by, request_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS saas_inline_one_open_round
  ON saas_inline_rounds(offering_id) WHERE status = 'OPEN';

CREATE TABLE IF NOT EXISTS saas_inline_audience (
  round_id text NOT NULL REFERENCES saas_inline_rounds(id) ON DELETE CASCADE,
  student_id text NOT NULL REFERENCES saas_users(id),
  enrollment_created_at timestamptz NOT NULL,
  PRIMARY KEY (round_id, student_id)
);

CREATE TABLE IF NOT EXISTS saas_inline_submissions (
  round_id text NOT NULL,
  student_id text NOT NULL,
  option_id text NOT NULL,
  correct boolean NOT NULL,
  receipt_id text NOT NULL UNIQUE,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (round_id, student_id),
  FOREIGN KEY (round_id, student_id) REFERENCES saas_inline_audience(round_id, student_id)
);

CREATE TABLE IF NOT EXISTS saas_inline_round_events (
  round_id text NOT NULL REFERENCES saas_inline_rounds(id) ON DELETE CASCADE,
  version integer NOT NULL,
  actor_id text REFERENCES saas_users(id),
  status text NOT NULL CHECK (status IN ('OPEN', 'CLOSED', 'REVEALED', 'VOID')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (round_id, version)
);
UPDATE saas_attendance a
SET offering_id = l.offering_id
FROM saas_lessons l
WHERE l.stage_id = a.stage_id AND l.org_id = a.org_id AND a.offering_id = '';
UPDATE saas_quiz_submissions q
SET offering_id = l.offering_id
FROM saas_lessons l
WHERE l.stage_id = q.stage_id AND l.org_id = q.org_id AND q.offering_id = '';
CREATE TABLE IF NOT EXISTS saas_payment_orders (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES saas_orgs(id),
  user_id text NOT NULL REFERENCES saas_users(id),
  request_id text NOT NULL,
  amount_milli_yuan bigint NOT NULL CHECK (amount_milli_yuan > 0),
  app_id text NOT NULL,
  seller_id text NOT NULL,
  sandbox boolean NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  trade_no text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  UNIQUE (org_id, request_id)
);
`;

/**
 * U06-d: widen the edge-kind CHECK to include `covers`. Written as its own
 * export because SAAS_SCHEMA_SQL is split on semicolons before execution,
 * which would shred a DO block.
 */
export const KNOWLEDGE_EDGE_KIND_MIGRATION = `
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'saas_knowledge_edges_kind_chk'
  ) THEN
    ALTER TABLE saas_knowledge_edges DROP CONSTRAINT IF EXISTS saas_knowledge_edges_kind_check;
    ALTER TABLE saas_knowledge_edges ADD CONSTRAINT saas_knowledge_edges_kind_chk
      CHECK (kind IN ('prerequisite', 'contains', 'related', 'covers'));
  END IF;
END $$;
`;

/**
 * U06-e: widen the node-kind CHECK to include ideological elements. The kind
 * column itself is added without an inline CHECK so this named constraint is
 * the single source of truth; both fresh installs and older databases end up
 * here. Written as its own export because SAAS_SCHEMA_SQL is split on
 * semicolons before execution.
 */
export const KNOWLEDGE_NODE_KIND_MIGRATION = `
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'saas_knowledge_points_kind_chk'
  ) THEN
    ALTER TABLE saas_knowledge_points DROP CONSTRAINT IF EXISTS saas_knowledge_points_kind_check;
    ALTER TABLE saas_knowledge_points ADD CONSTRAINT saas_knowledge_points_kind_chk
      CHECK (kind IN ('knowledge', 'objective', 'question', 'ideological'));
  END IF;
END $$;
`;
