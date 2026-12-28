import type { SaasDb } from './accounts';
import { listSchoolLessons } from './lesson-library';
import { editable, lessonScope, visibleLesson } from './lesson-scope';

export type LessonTask = {
  stageId: string;
  title: string;
  version: string;
  status: 'failed' | 'succeeded';
  mediaFailed: number;
  ttsFailed: number;
  ttsStopped?: 'quota' | 'unavailable' | null;
  error: string | null;
  step: string;
  pages: number;
  issues: { id: string; page: number }[];
};

export async function loadWorkspaceSummary(db: SaasDb, actor: { orgId: string; userId: string }) {
  const recent = await listSchoolLessons(db, actor, { recent: true });
  const tasks = await db.query<LessonTask>(
    `SELECT l.stage_id AS "stageId", l.title,j.status,
  j.updated_at::text AS version, j.error, COALESCE(j.progress->>'failedStep',j.progress->>'step') AS step,
  CASE WHEN j.status='succeeded' AND (COALESCE((j.progress->>'mediaFailed')::int,0)>0 OR j.input->>'enableTTS'='true')
  THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'page',p.page) ORDER BY p.page),'[]'::jsonb)
    FROM (SELECT id,data,row_number() OVER (ORDER BY scene_order,id) AS page
          FROM document_scenes WHERE stage_id=l.stage_id) p
    WHERE (COALESCE((j.progress->>'mediaFailed')::int,0)>0 AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(NULLIF(p.data#>'{content,canvas,elements}','null')) elem
      WHERE elem->>'type' IN ('image','video') AND
         COALESCE(NULLIF(elem->>'src',''),elem->>'mediaRef') ~* '^gen_(img|vid)_[a-z0-9_-]+$'))
      OR (j.input->>'enableTTS'='true' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(NULLIF(p.data->'actions','null')) act
      WHERE act->>'type'='speech' AND COALESCE(act->>'text','')<>''
      AND COALESCE(act->>'audioUrl','')='' AND COALESCE(act->>'audioId','')='')))
  ELSE '[]'::jsonb END AS issues,
  COALESCE((j.progress->>'scenesGenerated')::int,0) AS pages,
  COALESCE((j.progress->>'mediaFailed')::int,0) AS "mediaFailed",
  j.progress->>'ttsStopped' AS "ttsStopped",
  CASE WHEN j.input->>'enableTTS' IS DISTINCT FROM 'true' THEN 0 ELSE COALESCE((j.progress->>'ttsFailed')::int,0) END AS "ttsFailed"
 FROM saas_lessons l ${lessonScope}
 JOIN saas_generation_jobs j ON j.stage_id=l.stage_id AND j.org_id=l.org_id
 LEFT JOIN stage_meta m ON m.stage_id=l.stage_id AND m.owner_id=l.org_id
 LEFT JOIN saas_lesson_activity a ON a.stage_id=l.stage_id AND a.user_id=$2 AND a.org_id=l.org_id
 WHERE ${visibleLesson} AND ${editable} AND m.deleted_at IS NULL
 AND ((j.status='failed' AND (mem.role='org_admin' OR g.admin_user_id=$2))
 OR (j.status='succeeded' AND m.generation_complete AND (a.checked_at IS NULL OR a.checked_at<j.updated_at)))
 ORDER BY (j.status='failed') DESC,j.updated_at DESC`,
    [actor.orgId, actor.userId],
  );
  return { recent, tasks: tasks.rows };
}
