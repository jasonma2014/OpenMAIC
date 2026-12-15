import { randomUUID } from 'node:crypto';
import { SaasConflictError, SaasInputError, type SaasDb } from './accounts';
import { manageableCourse } from './courses';
import { SchoolError } from './school';
import {
  inlineQuestionSchema,
  studentQuestion,
  summarizeRound,
  transitionRound,
  type InlineQuestion,
  type RoundAction,
  type RoundStatus,
} from './inline-quiz-model';

type Actor = { userId: string; orgId: string };
type Page = { stageId: string; sceneId: string; pageVersion: string };

export async function saveInlineQuestion(
  db: SaasDb,
  actor: Actor,
  page: Page,
  expectedRevision: number,
  input: InlineQuestion | null,
) {
  const validated = inlineQuestionSchema.nullable().safeParse(input);
  if (!validated.success) throw new SaasInputError('请检查题目、选项和正确答案');

  return db.transaction(async (tx) => {
    // The lesson row also serializes competing initial saves before a question exists.
    const {
      rows: [lesson],
    } = await tx.query<{ course_id: string }>(
      `SELECT course_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2 FOR UPDATE`,
      [page.stageId, actor.orgId],
    );
    if (!lesson?.course_id) throw new SchoolError('not-found');
    await manageableCourse(tx, actor, lesson.course_id);
    const {
      rows: [previous],
    } = await tx.query<{ revision: number }>(
      `SELECT revision FROM saas_inline_questions WHERE stage_id = $1 AND scene_id = $2`,
      [page.stageId, page.sceneId],
    );
    if ((previous?.revision ?? 0) !== expectedRevision) {
      throw new SaasConflictError('题目已被修改，请刷新后核对');
    }
    const revision = expectedRevision + 1;
    await tx.query(
      `INSERT INTO saas_inline_questions (stage_id, scene_id, revision, page_version, question, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (stage_id, scene_id) DO UPDATE SET
         revision = EXCLUDED.revision, page_version = EXCLUDED.page_version,
         question = EXCLUDED.question, updated_by = EXCLUDED.updated_by`,
      [page.stageId, page.sceneId, revision, page.pageVersion, validated.data, actor.userId],
    );
    return { revision, question: validated.data };
  });
}

export async function openInlineRound(
  db: SaasDb,
  actor: Actor,
  page: Page,
  input: {
    offeringId: string;
    revision: number;
    requestId: string;
    origin: 'formal' | 'test_student';
  },
) {
  return db.transaction(async (tx) => {
    const {
      rows: [offering],
    } = await tx.query<{ id: string }>(
      `SELECT o.id
         FROM saas_offerings o
         JOIN saas_lessons l ON l.course_id = o.course_id AND l.org_id = o.org_id
         JOIN saas_memberships m ON m.org_id = o.org_id AND m.user_id = $3
         JOIN saas_course_team t ON t.course_id = o.course_id AND t.user_id = m.user_id
        WHERE o.id = $1 AND l.stage_id = $2 AND o.org_id = $4 AND o.status = 'active'
          AND m.role IN ('teacher', 'org_admin') AND t.role IN ('owner', 'teacher')
        FOR UPDATE OF o`,
      [input.offeringId, page.stageId, actor.userId, actor.orgId],
    );
    if (!offering) throw new SchoolError('forbidden');
    const {
      rows: [existing],
    } = await tx.query<{
      id: string;
      stage_id: string;
      scene_id: string;
      question_revision: number;
      origin: string;
    }>(
      `SELECT id, stage_id, scene_id, question_revision, origin FROM saas_inline_rounds
        WHERE offering_id = $1 AND opened_by = $2 AND request_id = $3`,
      [offering.id, actor.userId, input.requestId],
    );
    if (existing) {
      if (
        existing.stage_id !== page.stageId ||
        existing.scene_id !== page.sceneId ||
        existing.question_revision !== input.revision ||
        existing.origin !== input.origin
      ) {
        throw new SaasConflictError('请求编号已用于另一轮发题');
      }
      return { roundId: existing.id };
    }

    await expireOfferingRounds(tx, offering.id);
    const {
      rows: [active],
    } = await tx.query<{ id: string }>(
      `SELECT id FROM saas_inline_rounds WHERE offering_id = $1 AND status = 'OPEN'`,
      [offering.id],
    );
    if (active) throw new SaasConflictError('该班已有一轮题目，请先收题');

    const {
      rows: [draft],
    } = await tx.query<{ question: InlineQuestion }>(
      `SELECT question FROM saas_inline_questions
        WHERE stage_id = $1 AND scene_id = $2 AND revision = $3 AND page_version = $4 AND question IS NOT NULL`,
      [page.stageId, page.sceneId, input.revision, page.pageVersion],
    );
    if (!draft) throw new SaasConflictError('题目或课件页已更新，请重新确认');

    const id = randomUUID();
    await tx.query(
      `INSERT INTO saas_inline_rounds
       (id, offering_id, stage_id, scene_id, question_revision, page_version, question, opened_by, request_id, origin)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        offering.id,
        page.stageId,
        page.sceneId,
        input.revision,
        page.pageVersion,
        draft.question,
        actor.userId,
        input.requestId,
        input.origin,
      ],
    );
    const audience = await tx.query<{ student_id: string }>(
      `INSERT INTO saas_inline_audience (round_id, student_id, enrollment_created_at)
       SELECT $1, e.student_id, e.created_at
         FROM saas_enrollments e
         JOIN saas_memberships m ON m.org_id = e.org_id AND m.user_id = e.student_id
        WHERE e.offering_id = $2 AND e.org_id = $3 AND e.status = 'active'
          AND m.role = 'student' AND m.is_test = $4
       RETURNING student_id`,
      [id, offering.id, actor.orgId, input.origin === 'test_student'],
    );
    if (!audience.rows.length) throw new SaasInputError('该班没有符合条件的在册学生');
    await tx.query(
      `INSERT INTO saas_inline_round_events (round_id, version, actor_id, status)
       VALUES ($1, 1, $2, 'OPEN')`,
      [id, actor.userId],
    );
    return { roundId: id };
  });
}

type LockedRound = {
  id: string;
  scene_id: string;
  page_version: string;
  stage_id: string;
  status: RoundStatus;
  version: number;
  deadline: Date;
  question: InlineQuestion;
  origin: 'formal' | 'test_student';
  void_reason: string | null;
  revealed_at: Date | null;
};

async function expireOfferingRounds(db: SaasDb, offeringId: string) {
  await db.query(
    `WITH closed AS (
       UPDATE saas_inline_rounds SET status = 'CLOSED', version = version + 1, closed_at = deadline
        WHERE offering_id = $1 AND status = 'OPEN' AND deadline <= clock_timestamp()
        RETURNING id, version
     )
     INSERT INTO saas_inline_round_events (round_id, version, status)
     SELECT id, version, 'CLOSED' FROM closed`,
    [offeringId],
  );
}

async function lockRound(db: SaasDb, actor: Actor, roundId: string, teacher: boolean) {
  const {
    rows: [round],
  } = await db.query<LockedRound & { offering_id: string; server_now: Date }>(
    `SELECT r.*, clock_timestamp() AS server_now FROM saas_inline_rounds r
       JOIN saas_offerings o ON o.id = r.offering_id
       JOIN saas_memberships m ON m.org_id = o.org_id AND m.user_id = $2
      WHERE r.id = $1 AND o.org_id = $3 AND (
        ($4 AND m.role IN ('teacher', 'org_admin') AND EXISTS (
          SELECT 1 FROM saas_course_team t
           WHERE t.course_id = o.course_id AND t.user_id = m.user_id
             AND t.role IN ('owner', 'teacher')
        ))
        OR (NOT $4 AND m.role = 'student' AND EXISTS (
          SELECT 1 FROM saas_inline_audience a
          JOIN saas_enrollments e ON e.student_id = a.student_id AND e.offering_id = o.id
           WHERE a.round_id = r.id AND a.student_id = m.user_id
             AND e.org_id = o.org_id AND e.status = 'active'
             AND e.created_at = a.enrollment_created_at
        ))
      ) FOR UPDATE OF r`,
    [roundId, actor.userId, actor.orgId, teacher],
  );
  if (!round) throw new SchoolError('not-found');
  const {
    rows: [expired],
  } = await db.query<{ expired: boolean }>(
    'SELECT $1::timestamptz <= clock_timestamp() AS expired',
    [round.deadline],
  );
  if (round.status === 'OPEN' && expired?.expired) {
    await expireOfferingRounds(db, round.offering_id);
    round.status = 'CLOSED';
    round.version += 1;
  }
  return round;
}

async function getReceipt(db: SaasDb, roundId: string, userId: string) {
  const {
    rows: [receipt],
  } = await db.query<{
    receipt_id: string;
    option_id: string;
    submitted_at: Date;
  }>(
    `SELECT receipt_id, option_id, submitted_at FROM saas_inline_submissions
      WHERE round_id = $1 AND student_id = $2`,
    [roundId, userId],
  );
  return receipt ?? null;
}

export async function submitInlineAnswer(
  db: SaasDb,
  actor: Actor,
  roundId: string,
  optionId: string,
) {
  const receipt = await db.transaction(async (tx) => {
    const round = await lockRound(tx, actor, roundId, false);
    const existing = await getReceipt(tx, roundId, actor.userId);
    if (existing) return existing;
    if (round.status !== 'OPEN') return null;
    if (!round.question.options.some(({ id }) => id === optionId)) {
      throw new SaasInputError('请选择本轮的有效选项');
    }
    const result = await tx.query<NonNullable<Awaited<ReturnType<typeof getReceipt>>>>(
      `INSERT INTO saas_inline_submissions (round_id, student_id, option_id, correct, receipt_id)
       SELECT $1, $2, $3, $4, $5 FROM saas_inline_rounds
        WHERE id = $1 AND deadline > clock_timestamp()
       RETURNING receipt_id, option_id, submitted_at`,
      [roundId, actor.userId, optionId, optionId === round.question.correctOptionId, randomUUID()],
    );
    return result.rows[0] ?? null;
  });
  if (!receipt) throw new SaasConflictError('本轮已停止收题');
  return receipt;
}

export async function updateInlineRound(
  db: SaasDb,
  actor: Actor,
  roundId: string,
  input: { action: RoundAction; version: number; reason?: string },
) {
  const reason = input.reason?.trim();
  if (input.action === 'void' && (!reason || reason.length > 1000)) {
    throw new SaasInputError('请填写作废原因');
  }
  return db.transaction(async (tx) => {
    const round = await lockRound(tx, actor, roundId, true);
    const status = transitionRound(round.status, input.action);
    if (status === round.status) return { status, version: round.version };
    if (!status || round.version !== input.version) {
      throw new SaasConflictError('轮次状态已改变，请刷新重试');
    }
    const version = round.version + 1;
    await tx.query(
      `UPDATE saas_inline_rounds
          SET status = $2, version = $3,
              closed_at = CASE WHEN $2 = 'CLOSED' THEN clock_timestamp() ELSE closed_at END,
              revealed_at = CASE WHEN $2 = 'REVEALED' THEN clock_timestamp() ELSE revealed_at END,
              void_reason = CASE WHEN $2 = 'VOID' THEN $4 ELSE void_reason END
        WHERE id = $1`,
      [roundId, status, version, reason ?? null],
    );
    await tx.query(
      `INSERT INTO saas_inline_round_events (round_id, version, actor_id, status)
       VALUES ($1, $2, $3, $4)`,
      [roundId, version, actor.userId, status],
    );
    return { status, version };
  });
}

export async function readInlineRound(db: SaasDb, actor: Actor, id: string, teacher: boolean) {
  return db.transaction(async (tx) => {
    const round = await lockRound(tx, actor, id, teacher);
    const common = {
      id,
      stageId: round.stage_id,
      sceneId: round.scene_id,
      status: round.status,
      version: round.version,
      origin: round.origin,
      deadline: round.deadline,
      serverNow: round.server_now,
      voidReason: round.void_reason,
    };
    if (!teacher) {
      const receipt = await getReceipt(tx, id, actor.userId);
      return { ...common, question: studentQuestion(round.question, round.status), receipt };
    }

    const {
      rows: [counts],
    } = await tx.query<{ eligible: number; submitted: number; roster_changed: boolean }>(
      `SELECT
         (SELECT count(*)::int FROM saas_inline_audience WHERE round_id = $1) AS eligible,
         (SELECT count(*)::int FROM saas_inline_submissions WHERE round_id = $1) AS submitted,
         EXISTS (
           SELECT 1 FROM saas_inline_audience a
           LEFT JOIN saas_enrollments e
             ON e.student_id = a.student_id AND e.offering_id = $2 AND e.org_id = $3
            AND e.status = 'active' AND e.created_at = a.enrollment_created_at
           WHERE a.round_id = $1 AND e.student_id IS NULL
         ) AS roster_changed`,
      [id, round.offering_id, actor.orgId],
    );
    const progress = counts ?? { eligible: 0, submitted: 0, roster_changed: false };
    const rosterChanged = progress.roster_changed;
    const {
      rows: [voidEvent],
    } =
      round.status === 'VOID'
        ? await tx.query<{ recorded_at: Date; actor_name: string | null }>(
            `SELECT e.recorded_at, u.display_name AS actor_name
               FROM saas_inline_round_events e
               LEFT JOIN saas_users u ON u.id = e.actor_id
              WHERE e.round_id = $1 AND e.status = 'VOID'
              ORDER BY e.version DESC LIMIT 1`,
            [id],
          )
        : { rows: [undefined] };
    const teacherCommon = {
      ...common,
      rosterChanged,
      voidedAt: voidEvent?.recorded_at ?? null,
      voidedByName: voidEvent?.actor_name ?? null,
    };
    if (round.status === 'OPEN' || round.status === 'VOID') {
      return {
        ...teacherCommon,
        question:
          round.status === 'VOID' && round.revealed_at
            ? round.question
            : studentQuestion(round.question, round.status),
        progress: { eligible: progress.eligible, submitted: progress.submitted },
        revealedAt: round.revealed_at,
      };
    }
    const { rows } = await tx.query<{ option_id: string }>(
      'SELECT option_id FROM saas_inline_submissions WHERE round_id = $1',
      [id],
    );
    return {
      ...teacherCommon,
      question: round.question,
      pageVersion: round.page_version,
      revealedAt: round.revealed_at,
      progress: { eligible: progress.eligible, submitted: progress.submitted },
      statistics: summarizeRound(
        round.question,
        progress.eligible,
        rows.map(({ option_id }) => option_id),
      ),
    };
  });
}

export async function readInlineDraft(db: SaasDb, actor: Actor, page: Page) {
  const {
    rows: [lesson],
  } = await db.query<{ course_id: string }>(
    'SELECT course_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2',
    [page.stageId, actor.orgId],
  );
  if (!lesson?.course_id) throw new SchoolError('not-found');
  await manageableCourse(db, actor, lesson.course_id);
  const {
    rows: [draft],
  } = await db.query<{
    revision: number;
    page_version: string;
    question: InlineQuestion | null;
  }>(
    'SELECT revision, page_version, question FROM saas_inline_questions WHERE stage_id = $1 AND scene_id = $2',
    [page.stageId, page.sceneId],
  );
  return draft
    ? {
        revision: draft.revision,
        question: draft.question,
        needsReview: draft.page_version !== page.pageVersion,
      }
    : null;
}

export async function findInlineRound(
  db: SaasDb,
  actor: Actor,
  offeringId: string,
  stageId: string,
  teacher: boolean,
) {
  const {
    rows: [round],
  } = await db.query<{ id: string }>(
    `SELECT r.id FROM saas_inline_rounds r
       JOIN saas_offerings o ON o.id = r.offering_id
      WHERE o.org_id = $1 AND o.id = $2 AND r.stage_id = $3
        AND ($4 OR EXISTS (
          SELECT 1 FROM saas_inline_audience a WHERE a.round_id = r.id AND a.student_id = $5
        ))
      ORDER BY (r.status = 'OPEN' AND r.deadline > clock_timestamp()) DESC,
               r.opened_at DESC, r.id DESC
      LIMIT 1`,
    [actor.orgId, offeringId, stageId, teacher, actor.userId],
  );
  return round ? readInlineRound(db, actor, round.id, teacher) : null;
}

export async function listActiveInlineOfferings(db: SaasDb, actor: Actor, stageId: string) {
  const { rows } = await db.query<{ offering_id: string }>(
    `SELECT o.id AS offering_id
       FROM saas_inline_rounds r
       JOIN saas_offerings o ON o.id = r.offering_id
       JOIN saas_memberships m ON m.org_id = o.org_id AND m.user_id = $2
       JOIN saas_course_team t ON t.course_id = o.course_id AND t.user_id = m.user_id
      WHERE r.stage_id = $1 AND o.org_id = $3 AND o.status = 'active'
        AND m.role IN ('teacher', 'org_admin') AND t.role IN ('owner', 'teacher')
        AND r.status = 'OPEN' AND r.deadline > clock_timestamp()
      ORDER BY o.id`,
    [stageId, actor.userId, actor.orgId],
  );
  return rows.map(({ offering_id }) => offering_id);
}

export async function copyInlineQuestion(db: SaasDb, actor: Actor, source: Page, target: Page) {
  if (source.stageId !== target.stageId || source.sceneId === target.sceneId) {
    throw new SaasInputError('请选择同一课节中两个不同的课件页');
  }
  const draft = await readInlineDraft(db, actor, source);
  if (!draft?.question) return { copied: false };
  // Keep the copied question in review until the teacher confirms the new page.
  await saveInlineQuestion(
    db,
    actor,
    { ...target, pageVersion: 'copied-draft' },
    0,
    draft.question,
  );
  return { copied: true };
}

export async function listUnboundInlineQuestions(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  liveSlideIds: readonly string[],
) {
  const {
    rows: [lesson],
  } = await db.query<{ course_id: string }>(
    'SELECT course_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2',
    [stageId, actor.orgId],
  );
  if (!lesson?.course_id) throw new SchoolError('not-found');
  await manageableCourse(db, actor, lesson.course_id);
  const { rows } = await db.query<{ scene_id: string; revision: number; prompt: string }>(
    `SELECT scene_id, revision, question->>'prompt' AS prompt FROM saas_inline_questions
      WHERE stage_id = $1 AND question IS NOT NULL AND NOT (scene_id = ANY($2::text[]))
      ORDER BY scene_id`,
    [stageId, liveSlideIds],
  );
  return rows.map(({ scene_id, revision, prompt }) => ({ sceneId: scene_id, revision, prompt }));
}

export async function rebindInlineQuestion(
  db: SaasDb,
  actor: Actor,
  target: Page,
  sourceSceneId: string,
  sourceRevision: number,
  targetRevision: number,
  liveSlideIds: readonly string[],
) {
  if (liveSlideIds.includes(sourceSceneId) || !liveSlideIds.includes(target.sceneId)) {
    throw new SaasConflictError('原页或目标页已变化，请刷新后核对');
  }
  return db.transaction(async (tx) => {
    const {
      rows: [lesson],
    } = await tx.query<{ course_id: string }>(
      'SELECT course_id FROM saas_lessons WHERE stage_id = $1 AND org_id = $2 FOR UPDATE',
      [target.stageId, actor.orgId],
    );
    if (!lesson?.course_id) throw new SchoolError('not-found');
    await manageableCourse(tx, actor, lesson.course_id);
    const { rows } = await tx.query<{
      scene_id: string;
      revision: number;
      question: InlineQuestion | null;
    }>(
      `SELECT scene_id, revision, question FROM saas_inline_questions
        WHERE stage_id = $1 AND scene_id IN ($2, $3)`,
      [target.stageId, sourceSceneId, target.sceneId],
    );
    const source = rows.find(({ scene_id }) => scene_id === sourceSceneId);
    const destination = rows.find(({ scene_id }) => scene_id === target.sceneId);
    if (
      !source?.question ||
      source.revision !== sourceRevision ||
      destination?.question ||
      (destination?.revision ?? 0) !== targetRevision
    ) {
      throw new SaasConflictError('待绑定题目或目标页已变化，请刷新后核对');
    }
    const saved = await saveInlineQuestion(
      tx,
      actor,
      { ...target, pageVersion: 'rebound-draft' },
      targetRevision,
      source.question,
    );
    await tx.query(
      `UPDATE saas_inline_questions SET question = NULL, revision = revision + 1,
        updated_by = $3 WHERE stage_id = $1 AND scene_id = $2`,
      [target.stageId, sourceSceneId, actor.userId],
    );
    return { ...saved, needsReview: true };
  });
}

export async function listInlineRoundHistory(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  offeringId: string,
  origin: 'formal' | 'test_student',
  offset: number,
) {
  const { rows } = await db.query<{
    id: string;
    prompt: string;
    status: RoundStatus;
    opened_at: Date;
  }>(
    `SELECT r.id, r.question->>'prompt' AS prompt,
            CASE WHEN r.status = 'OPEN' AND r.deadline <= clock_timestamp() THEN 'CLOSED'
                 ELSE r.status END AS status, r.opened_at
       FROM saas_inline_rounds r
       JOIN saas_offerings o ON o.id = r.offering_id
       JOIN saas_memberships m ON m.org_id = o.org_id AND m.user_id = $4
       JOIN saas_course_team t ON t.course_id = o.course_id AND t.user_id = m.user_id
      WHERE r.stage_id = $1 AND o.id = $2 AND o.org_id = $3 AND r.origin = $5
        AND m.role IN ('teacher', 'org_admin') AND t.role IN ('owner', 'teacher')
      ORDER BY r.opened_at DESC, r.id DESC LIMIT 21 OFFSET $6`,
    [stageId, offeringId, actor.orgId, actor.userId, origin, offset],
  );
  return {
    rounds: rows.slice(0, 20).map(({ id, prompt, status, opened_at }) => ({
      id,
      prompt,
      status,
      openedAt: opened_at,
    })),
    nextOffset: rows.length > 20 ? offset + 20 : null,
  };
}
