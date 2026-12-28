import { lessonQuote } from '@/lib/saas/lesson-credits';

import { after, type NextRequest } from 'next/server';
import { z } from 'zod';
import { saasPrincipalFromHeaders } from '@/lib/saas/principal';
import { openSaasDb } from '@/lib/saas/db';
import {
  claimSchoolGenerationJob,
  InsufficientCredits,
  readSchoolGeneration,
  startSchoolGeneration,
} from '@/lib/saas/generation-jobs';
import { generateSchoolLesson } from '@/lib/saas/generation-runner';
import { guardSaasAction } from '@/lib/saas/guard';
import { saasErrorResponse } from '@/lib/saas/http';
import { SchoolError } from '@/lib/saas/school';
import { canPrepareLessonRole } from '@/lib/saas/workspace-access';
import { apiError, apiSuccess } from '@/lib/server/api-response';

export const runtime = 'nodejs';
export const maxDuration = 800;
const inputSchema = z.object({
  maxPoints: z.number().int().positive().optional(),
  requirement: z.string().trim().min(1).max(20_000),
  lessonBrief: z.object({
    grade: z.string().trim().min(1),
    textbook: z.string().trim().default(''),
    periods: z.string().trim().default(''),
    objectives: z.string().trim().min(1),
    baseline: z.string().trim().default(''),
  }),
  pdfContent: z
    .object({ text: z.string().max(2_000_000), images: z.array(z.string()).max(200) })
    .optional(),
  enableWebSearch: z.boolean().optional(),
  enableImageGeneration: z.boolean().optional(),
  enableVideoGeneration: z.boolean().optional(),
  enableTTS: z.boolean().default(false),
  agentMode: z.enum(['default', 'generate']).optional(),
});
type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  try {
    const actor = await saasPrincipalFromHeaders(req.headers);
    if (!actor) return apiError('UNAUTHENTICATED', 401, '请先登录');
    if (!canPrepareLessonRole(actor.role))
      return apiError('INVALID_REQUEST', 403, '没有权限查看或生成课程');
    const { id } = await params;
    return apiSuccess({ job: await readSchoolGeneration(await openSaasDb(), actor, id) });
  } catch (error) {
    if (error instanceof SchoolError && error.reason === 'forbidden')
      return apiError('INVALID_REQUEST', 403, '没有权限查看或生成课程');
    return saasErrorResponse(error);
  }
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const actor = await saasPrincipalFromHeaders(req.headers);
    if (!actor) return apiError('UNAUTHENTICATED', 401, '请先登录');
    if (!canPrepareLessonRole(actor.role))
      return apiError('INVALID_REQUEST', 403, '没有权限查看或生成课程');
    const gate = await guardSaasAction(req.headers, 'generate');
    if (gate instanceof Response) return gate;
    const { id } = await params;
    const db = await openSaasDb();
    let existing: Awaited<ReturnType<typeof readSchoolGeneration>> = null;
    try {
      existing = await readSchoolGeneration(db, actor, id);
    } catch (error) {
      if (error instanceof SchoolError && error.reason === 'forbidden')
        return apiError('INVALID_REQUEST', 403, '没有权限查看或生成课程');
      throw error;
    }
    const raw = (await req.json().catch(() => null)) as {
      retry?: unknown;
      maxPoints?: unknown;
    } | null;
    // Retrying a failed job is an explicit paid action. Opening, refreshing, or
    // revisiting a record only reads GET and never reaches this branch.
    if (raw?.retry === true) {
      if (!existing) return apiError('INVALID_REQUEST', 404, '这节课还没有开始生成');
      if (existing.status === 'failed') {
        const retryMax = existing.credits?.max ?? existing.retryQuote?.max;
        if (raw.maxPoints !== undefined && retryMax !== raw.maxPoints)
          return apiError('INVALID_REQUEST', 409, '积分预估已变化，请刷新后重新确认。');
        const lease = await claimSchoolGenerationJob(db, id, existing.attempts);
        if (lease) after(() => generateSchoolLesson(id, actor.orgId, req.nextUrl.origin, lease));
        return apiSuccess(
          { job: await readSchoolGeneration(db, actor, id), retrying: !!lease },
          202,
        );
      }
      return apiSuccess({ job: existing });
    }
    if (existing) return apiSuccess({ job: existing });
    const parsed = inputSchema.safeParse(raw);
    if (!parsed.success) return apiError('INVALID_REQUEST', 400, '备课内容格式不正确');
    const { maxPoints, ...options } = parsed.data;
    if (maxPoints !== undefined && maxPoints !== lessonQuote(options).max)
      return apiError('INVALID_REQUEST', 409, '积分预估已变化，请刷新后重新确认。');
    const started = await startSchoolGeneration(db, actor, id, options);
    if (started.created) after(() => generateSchoolLesson(id, actor.orgId, req.nextUrl.origin));
    return apiSuccess({ job: started.job }, 202);
  } catch (error) {
    if (error instanceof InsufficientCredits)
      return apiError('INVALID_REQUEST', 402, error.message);
    return saasErrorResponse(error);
  }
}
