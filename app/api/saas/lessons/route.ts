import type { NextRequest } from 'next/server';
import { loadWorkspaceSummary } from '@/lib/saas/workspace-tasks';
import { z } from 'zod';
import { saasPrincipalFromHeaders } from '@/lib/saas/principal';
import { openSaasDb } from '@/lib/saas/db';
import {
  listSchoolLessons,
  updateActivity,
  reuseSchoolLesson,
  classifySchoolLesson,
} from '@/lib/saas/lesson-library';
import { saasErrorResponse } from '@/lib/saas/http';
import { apiError, apiSuccess } from '@/lib/server/api-response';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';

export const runtime = 'nodejs';
const id = z.string().min(1).max(128);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('star'), stageId: id, value: z.boolean() }),
  z.object({ action: z.literal('check'), stageId: id, version: id }),
  z.object({
    action: z.literal('visit'),
    stageId: id,
    orgId: id,
    userId: id,
    mode: z.enum(['edit', 'preview']),
    sceneId: id,
    edited: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('reuse'),
    stageId: id,
    classGroupId: id,
    requestId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal('classify'),
    stageId: id,
    grade: z.string().max(40),
    subject: z.string().max(40),
  }),
]);

export async function GET(req: NextRequest) {
  try {
    const actor = await saasPrincipalFromHeaders(req.headers);
    if (!actor) return apiError('UNAUTHENTICATED', 401, '请先登录');
    if (actor.role === 'student') return apiError('INVALID_REQUEST', 403, '没有权限查看课程库');
    const stageId = req.nextUrl.searchParams.get('stageId');
    if (stageId) {
      const [lesson] = await listSchoolLessons(await openSaasDb(), actor, { stageId });
      if (!lesson) return apiError('INVALID_REQUEST', 404, '未找到课程');
      return apiSuccess({ lesson, orgId: actor.orgId, userId: actor.userId });
    }
    if (req.nextUrl.searchParams.get('view') === 'workspace') {
      return apiSuccess({
        ...(await loadWorkspaceSummary(await openSaasDb(), actor)),
        orgId: actor.orgId,
        userId: actor.userId,
      });
    }
    const lessons = await listSchoolLessons(await openSaasDb(), actor, {
      q: req.nextUrl.searchParams.get('q') ?? '',
      scope: req.nextUrl.searchParams.get('scope') ?? '',
      status: req.nextUrl.searchParams.get('status') ?? '',
      grade: req.nextUrl.searchParams.get('grade') ?? '',
      subject: req.nextUrl.searchParams.get('subject') ?? '',
    });
    return apiSuccess({ lessons });
  } catch (error) {
    return saasErrorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await saasPrincipalFromHeaders(req.headers);
    if (!actor) return apiError('UNAUTHENTICATED', 401, '请先登录');
    if (actor.role === 'student') return apiError('INVALID_REQUEST', 403, '没有权限管理课程库');
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return apiError('INVALID_REQUEST', 400, '课程库操作格式不正确');
    const db = await openSaasDb();
    const input = parsed.data;
    if (input.action === 'classify') {
      await classifySchoolLesson(db, actor, input.stageId, input);
      return apiSuccess({ saved: true });
    }
    if (input.action !== 'reuse') {
      if (
        input.action === 'visit' &&
        (input.userId !== actor.userId || input.orgId !== actor.orgId)
      )
        return apiError('INVALID_REQUEST', 403, '当前账号已切换');
      await updateActivity(db, actor, input);
      return apiSuccess({ saved: true });
    }
    const lesson = await reuseSchoolLesson(
      db,
      actor,
      input.stageId,
      input.classGroupId,
      await getOwnerScopedDocumentStore(actor.orgId),
      input.requestId,
    );
    return apiSuccess(lesson, 201);
  } catch (error) {
    return saasErrorResponse(error);
  }
}
