import type { SaasDb } from './accounts';
import { editable, lessonScope, visibleLesson } from './lesson-scope';
import { SchoolError } from './school';
import { lessonCategory, manageableClass, prepareLesson } from './lessons';
import { randomUUID } from 'node:crypto';
import type { DocumentStore } from '@openmaic/storage';
import type { AppScene } from '@/lib/types/stage';
import { markStageGenerationComplete } from '@/lib/persistence/stage-meta';

type Actor = { userId: string; orgId: string };
export interface SchoolLibraryLesson {
  stageId: string;
  title: string;
  grade: string;
  subject: string;
  classGroupId: string;
  className: string;
  isPublic: boolean;
  hasBill?: boolean;
  canEdit: boolean;
  courseId: string | null;
  courseTitle: string | null;
  chapterTitle: string | null;
  updatedAt: string;
  starred: boolean;
  sourceTitle: string | null;
  openedAt: string | null;
  position: number | null;
  editedAt: string | null;
  editScene: string | null;
  previewScene: string | null;
  lastMode: 'edit' | 'preview' | null;
}

export async function listSchoolLessons(
  db: SaasDb,
  actor: Actor,
  filters: {
    grade?: unknown;
    subject?: unknown;
    q?: string;
    scope?: string;
    status?: string;
    stageId?: string;
    recent?: boolean;
  },
) {
  const member = await db.query<{ role: string }>(
    `SELECT role FROM saas_memberships WHERE org_id = $1 AND user_id = $2 AND role IN ('org_admin', 'teacher')`,
    [actor.orgId, actor.userId],
  );
  if (!member.rows[0]) throw new SchoolError('forbidden');
  const result = await db.query<SchoolLibraryLesson>(
    `SELECT l.stage_id AS "stageId", l.title, l.grade, l.subject, l.class_group_id AS "classGroupId",
       g.name AS "className", m.is_public AS "isPublic", COALESCE(${editable}, false) AS "canEdit",
       c.id AS "courseId", c.title AS "courseTitle", ch.title AS "chapterTitle", COALESCE(a.starred,false) AS starred,
       COALESCE(to_timestamp(d.updated_at/1000.0),l.created_at) AS "updatedAt",
       CASE WHEN a.opened_at IS NOT NULL THEN (SELECT p.page::int FROM
        (SELECT id,row_number() OVER (ORDER BY scene_order,id) AS page FROM document_scenes WHERE stage_id=l.stage_id) p
        WHERE p.id=CASE WHEN a.last_mode='edit' AND ${editable} THEN a.edit_scene ELSE a.preview_scene END) END AS position,
       a.opened_at AS "openedAt", a.edited_at AS "editedAt", a.edit_scene AS "editScene",
       a.preview_scene AS "previewScene", a.last_mode AS "lastMode",
       original.title AS "sourceTitle",
       EXISTS(SELECT 1 FROM saas_generation_jobs job WHERE job.org_id=l.org_id AND job.stage_id=l.stage_id AND job.credit_bill IS NOT NULL) AS "hasBill"
     FROM saas_lessons l ${lessonScope}
       JOIN stage_meta m ON m.stage_id = l.stage_id AND m.owner_id = l.org_id
       LEFT JOIN document_stages d ON d.id=l.stage_id AND d.owner_id=l.org_id
       LEFT JOIN saas_courses c ON c.id=l.course_id AND c.org_id=l.org_id
       LEFT JOIN saas_course_chapters ch ON ch.course_id=c.id AND ch.id=l.chapter_id
       LEFT JOIN saas_lesson_activity a ON a.stage_id=l.stage_id AND a.org_id=l.org_id AND a.user_id=$2
       LEFT JOIN saas_lesson_copies cp ON cp.org_id=l.org_id AND cp.copy_id=l.stage_id
       LEFT JOIN (SELECT l.stage_id,l.title FROM saas_lessons l ${lessonScope} JOIN stage_meta src ON src.stage_id=l.stage_id AND src.deleted_at IS NULL WHERE ${visibleLesson}) original
         ON original.stage_id=cp.source_id
     WHERE ${visibleLesson} AND m.deleted_at IS NULL AND m.generation_complete
       AND ($3::text = '' OR l.stage_id=$3)
       AND ($4 = '' OR l.grade = $4) AND ($5 = '' OR l.subject = $5)
       AND ($6 = '' OR strpos(lower(concat_ws(' ', l.title,c.title,ch.title,g.name)),lower($6))>0)
       AND ($7 <> 'mine' OR l.created_by=$2)
       AND ($7 <> 'starred' OR a.starred)
       AND ($7 <> 'recent' OR a.opened_at IS NOT NULL)
       AND ($8 = '' OR m.is_public = ($8='published'))
     ORDER BY CASE WHEN $7='recent' THEN a.opened_at END DESC, l.created_at DESC, l.stage_id
     LIMIT $9`,
    [
      actor.orgId,
      actor.userId,
      filters.stageId ?? '',
      lessonCategory(filters.grade),
      lessonCategory(filters.subject),
      filters.q?.trim().slice(0, 120) ?? '',
      filters.recent ? 'recent' : (filters.scope ?? ''),
      filters.status ?? '',
      filters.recent ? 3 : null,
    ],
  );
  return result.rows;
}

export async function classifySchoolLesson(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  categories: { grade: unknown; subject: unknown },
) {
  const [lesson] = await listSchoolLessons(db, actor, { stageId });
  if (!lesson?.canEdit) throw new SchoolError('forbidden');

  await db.query(
    'UPDATE saas_lessons SET grade = $3, subject = $4 WHERE stage_id = $1 AND org_id = $2',
    [stageId, actor.orgId, lessonCategory(categories.grade), lessonCategory(categories.subject)],
  );
}

export async function reuseSchoolLesson(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  classGroupId: string,
  store: Pick<DocumentStore<AppScene>, 'loadDocument' | 'saveDocument'>,
  requestId: string = randomUUID(),
) {
  const [source] = await listSchoolLessons(db, actor, { stageId });
  if (!source?.canEdit) throw new SchoolError('forbidden');
  await manageableClass(db, actor.userId, actor.orgId, classGroupId);
  // Claim the submission before creating its course scaffolding. A retry can
  // recover the published copy id, but can never change its source or class.
  const key = [actor.orgId, actor.userId, requestId, stageId, classGroupId];
  const claim = await db.query(
    `INSERT INTO saas_lesson_copies(org_id,user_id,request_id,source_id,target_class)
     VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING request_id`,
    key,
  );
  if (!claim.rows.length) {
    const previous = await db.query<{ stageId: string }>(
      `SELECT copy_id AS "stageId" FROM saas_lesson_copies
      WHERE org_id=$1 AND user_id=$2 AND request_id=$3 AND source_id=$4 AND target_class=$5`,
      key,
    );
    if (!previous.rows[0]?.stageId) throw new SchoolError('forbidden');
    return previous.rows[0];
  }
  try {
    const document = await store.loadDocument(stageId);
    if (!document) throw new SchoolError('forbidden');
    const lesson = await prepareLesson(db, {
      userId: actor.userId,
      orgId: actor.orgId,
      classGroupId,
      title: source.title,
      grade: source.grade,
      subject: source.subject,
    });
    const ids = new Map([
      [stageId, lesson.stageId],
      ...document.scenes.map((scene) => [scene.id, randomUUID()] as [string, string]),
    ]);
    // Remap internal scene links as well as their top-level identifiers. Assets
    // stay in this school's namespace and gain references from the new document.
    const remap = (value: unknown): unknown => {
      if (typeof value === 'string') return ids.get(value) ?? value;
      if (Array.isArray(value)) return value.map(remap);
      if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item)]));
      return value;
    };
    const copy = remap(document) as typeof document;
    copy.stage.createdAt = Date.now();
    copy.stage.updatedAt = copy.stage.createdAt;
    const outline =
      copy.outline && typeof copy.outline === 'object' && !Array.isArray(copy.outline)
        ? ({ ...copy.outline } as Record<string, unknown>)
        : {};
    delete outline.producerRef;
    copy.outline = { ...outline, generationComplete: true, producer: 'client' };
    await store.saveDocument(copy);
    await markStageGenerationComplete(db, lesson.stageId);
    await db.query(
      'UPDATE saas_lesson_copies SET copy_id=$4 WHERE org_id=$1 AND user_id=$2 AND request_id=$3',
      [...key.slice(0, 3), lesson.stageId],
    );
    return lesson;
  } catch (error) {
    await db.query(
      'DELETE FROM saas_lesson_copies WHERE org_id=$1 AND user_id=$2 AND request_id=$3 AND copy_id IS NULL',
      key.slice(0, 3),
    );
    throw error;
  }
}

type LessonActivity =
  | { action: 'star'; stageId: string; value: boolean }
  | { action: 'check'; stageId: string; version: string }
  | {
      action: 'visit';
      stageId: string;
      sceneId: string;
      mode: 'edit' | 'preview';
      edited?: boolean;
    };

export async function updateActivity(db: SaasDb, actor: Actor, input: LessonActivity) {
  const [lesson] = await listSchoolLessons(db, actor, { stageId: input.stageId });
  if (!lesson) throw new SchoolError('forbidden');
  const key = [actor.orgId, actor.userId, input.stageId];
  if (input.action === 'star') {
    await db.query(
      `INSERT INTO saas_lesson_activity(org_id,user_id,stage_id,starred)
   VALUES($1,$2,$3,$4) ON CONFLICT(org_id,user_id,stage_id) DO UPDATE SET starred=excluded.starred`,
      [...key, input.value],
    );
  } else if (input.action === 'check') {
    if (!lesson.canEdit) throw new SchoolError('forbidden');
    const checked = await db.query(
      `INSERT INTO saas_lesson_activity(org_id,user_id,stage_id,checked_at)
     SELECT $1::text,$2::text,$3::text,updated_at FROM saas_generation_jobs WHERE stage_id=$3 AND org_id=$1 AND status='succeeded'
     AND updated_at::text=$4
     ON CONFLICT(org_id,user_id,stage_id) DO UPDATE SET checked_at=excluded.checked_at RETURNING stage_id`,
      [...key, input.version],
    );
    if (!checked.rows.length) throw new SchoolError('forbidden');
  } else {
    if (input.mode === 'edit' && !lesson.canEdit) throw new SchoolError('forbidden');
    const scene = await db.query('SELECT 1 FROM document_scenes WHERE stage_id=$1 AND id=$2', [
      input.stageId,
      input.sceneId,
    ]);
    if (!scene.rows.length) throw new SchoolError('not-found');
    const column = input.mode === 'edit' ? 'edit_scene' : 'preview_scene';
    await db.query(
      `INSERT INTO saas_lesson_activity(org_id,user_id,stage_id,opened_at,last_mode,${column},edited_at)
     VALUES($1,$2,$3,now(),$4,$5,CASE WHEN $6 THEN now() ELSE NULL END)
     ON CONFLICT(org_id,user_id,stage_id) DO UPDATE SET opened_at=now(),last_mode=excluded.last_mode,
     ${column}=excluded.${column},edited_at=COALESCE(excluded.edited_at,saas_lesson_activity.edited_at)`,
      [...key, input.mode, input.sceneId, input.mode === 'edit' && !!input.edited],
    );
  }
}
