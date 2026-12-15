import { createHash } from 'node:crypto';
import { z } from 'zod';
import { SaasConflictError } from '@/lib/saas/accounts';
import { isSaasEnabled } from '@/lib/config/feature-flags';
import { courseForLesson, listOfferings, manageableCourse } from '@/lib/saas/courses';
import { openSaasDb } from '@/lib/saas/db';
import { saasDisabled, saasErrorResponse } from '@/lib/saas/http';
import { saasPrincipalFromHeaders } from '@/lib/saas/principal';
import { SchoolError } from '@/lib/saas/school';
import { analyzeInlineQuiz, generateInlineQuizAnalysis } from '@/lib/saas/inline-quiz-analysis';
import {
  quizRecommendationInput,
  recommendInlineQuiz,
} from '@/lib/saas/inline-quiz-recommendation';
import { inlineQuestionSchema } from '@/lib/saas/inline-quiz-model';
import {
  findInlineRound,
  copyInlineQuestion,
  listActiveInlineOfferings,
  listInlineRoundHistory,
  listUnboundInlineQuestions,
  rebindInlineQuestion,
  openInlineRound,
  readInlineDraft,
  readInlineRound,
  saveInlineQuestion,
  submitInlineAnswer,
  updateInlineRound,
} from '@/lib/saas/inline-quiz-store';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import { apiError, apiSuccess } from '@/lib/server/api-response';

export const runtime = 'nodejs';

const id = z.string().min(1).max(128);
const revision = z.number().int().min(0).max(2147483646);
const page = { stageId: id, sceneId: id };
const pageVersion = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('offerings'), stageId: id }),
  z.object({ action: z.literal('active-offerings'), stageId: id }),
  z.object({ action: z.literal('slides'), stageId: id }),
  z.object({ action: z.literal('unbound'), stageId: id }),
  z.object({
    action: z.literal('rebind'),
    ...page,
    pageVersion,
    revision,
    sourceSceneId: id,
    sourceRevision: revision,
  }),
  z.object({ action: z.literal('draft'), ...page }),
  z.object({ action: z.literal('copy'), stageId: id, sourceSceneId: id, targetSceneId: id }),
  z.object({ action: z.literal('remove'), ...page, revision, pageVersion }),
  z.object({
    action: z.literal('save'),
    ...page,
    revision,
    pageVersion,
    question: inlineQuestionSchema,
  }),
  z.object({
    action: z.literal('open'),
    ...page,
    revision,
    offeringId: id,
    requestId: id,
    origin: z.enum(['formal', 'test_student']),
  }),
  z.object({ action: z.literal('current'), stageId: id, offeringId: id, teacher: z.boolean() }),
  z.object({ action: z.literal('recommend'), stageId: id, presentation: quizRecommendationInput }),
  z.object({
    action: z.literal('history'),
    stageId: id,
    offeringId: id,
    origin: z.enum(['formal', 'test_student']),
    offset: z.number().int().min(0).max(1_000_000),
  }),
  z.object({ action: z.literal('analyze'), roundId: id }),
  z.object({ action: z.literal('round'), roundId: id, teacher: z.boolean() }),
  z.object({ action: z.literal('submit'), roundId: id, optionId: id }),
  z.object({
    action: z.literal('transition'),
    roundId: id,
    version: revision,
    operation: z.enum(['close', 'reveal', 'void']),
    reason: z.string().max(1000).optional(),
  }),
]);

async function loadSlide(orgId: string, stageId: string, sceneId: string) {
  const store = await getOwnerScopedDocumentStore(orgId);
  const scene = await store.getScene(stageId, sceneId);
  if (!scene || scene.stageId !== stageId || scene.content.type !== 'slide') {
    throw new SchoolError('not-found');
  }
  // Ordering is deliberately omitted so moving the same page does not invalidate a draft.
  const pageVersion = createHash('sha256')
    .update(JSON.stringify({ title: scene.title, content: scene.content }))
    .digest('hex');
  const pageText = (scene.content.canvas?.elements ?? [])
    .flatMap((element) => {
      if (element.type === 'text') return [element.content];
      if (element.type === 'shape' && element.text) return [element.text.content];
      return [];
    })
    .map((html) =>
      html
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join('\n')
    .slice(0, 5000);
  return { stageId, sceneId, pageVersion, pageText };
}

export async function POST(request: Request) {
  if (!isSaasEnabled()) return saasDisabled();
  try {
    const actor = await saasPrincipalFromHeaders(request.headers);
    if (!actor) return apiError('UNAUTHENTICATED', 401, '请先登录');
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return apiError('INVALID_REQUEST', 400, '互动答题请求格式不正确');
    const db = await openSaasDb();
    const input = parsed.data;
    switch (input.action) {
      case 'slides': {
        const lesson = await courseForLesson(db, actor.orgId, input.stageId);
        if (!lesson?.courseId) throw new SchoolError('not-found');
        await manageableCourse(db, actor, lesson.courseId);
        const store = await getOwnerScopedDocumentStore(actor.orgId);
        const document = await store.loadDocument(input.stageId);
        if (!document) throw new SchoolError('not-found');
        return apiSuccess({
          slides: document.scenes
            .filter((scene) => scene.content.type === 'slide')
            .map(({ id, title }) => ({ id, title })),
        });
      }
      case 'active-offerings':
        return apiSuccess({
          offeringIds: await listActiveInlineOfferings(db, actor, input.stageId),
        });
      case 'offerings': {
        const lesson = await courseForLesson(db, actor.orgId, input.stageId);
        if (!lesson?.courseId) throw new SchoolError('not-found');
        const offerings = await listOfferings(db, actor, lesson.courseId);
        return apiSuccess({
          offerings: offerings.filter((offering) => offering.status === 'active'),
        });
      }
      case 'unbound':
      case 'rebind': {
        const store = await getOwnerScopedDocumentStore(actor.orgId);
        const document = await store.loadDocument(input.stageId);
        if (!document) throw new SchoolError('not-found');
        const live = document.scenes
          .filter((scene) => scene.content.type === 'slide')
          .map((scene) => scene.id);
        if (input.action === 'unbound') {
          return apiSuccess({
            questions: await listUnboundInlineQuestions(db, actor, input.stageId, live),
          });
        }
        const slide = await loadSlide(actor.orgId, input.stageId, input.sceneId);
        if (slide.pageVersion !== input.pageVersion)
          throw new SaasConflictError('目标页已变化，请重新打开编辑器');
        return apiSuccess(
          await rebindInlineQuestion(
            db,
            actor,
            slide,
            input.sourceSceneId,
            input.sourceRevision,
            input.revision,
            live,
          ),
        );
      }
      case 'copy': {
        const [source, target] = await Promise.all([
          loadSlide(actor.orgId, input.stageId, input.sourceSceneId),
          loadSlide(actor.orgId, input.stageId, input.targetSceneId),
        ]);
        return apiSuccess(await copyInlineQuestion(db, actor, source, target));
      }
      case 'draft':
      case 'remove':
      case 'save':
      case 'open': {
        const { pageText: _pageText, ...slide } = await loadSlide(
          actor.orgId,
          input.stageId,
          input.sceneId,
        );
        if (input.action === 'draft')
          return apiSuccess({
            draft: await readInlineDraft(db, actor, slide),
            pageVersion: slide.pageVersion,
          });
        if ('pageVersion' in input && input.pageVersion !== slide.pageVersion) {
          throw new SaasConflictError('课件页已变化，请重新打开题目编辑器并复核');
        }
        if (input.action === 'remove') {
          return apiSuccess(await saveInlineQuestion(db, actor, slide, input.revision, null));
        }
        if (input.action === 'save') {
          return apiSuccess(
            await saveInlineQuestion(db, actor, slide, input.revision, input.question),
          );
        }
        return apiSuccess(await openInlineRound(db, actor, slide, input));
      }
      case 'current':
        return apiSuccess({
          round: await findInlineRound(db, actor, input.offeringId, input.stageId, input.teacher),
        });
      case 'recommend': {
        const lesson = await courseForLesson(db, actor.orgId, input.stageId);
        if (!lesson?.courseId) throw new SchoolError('not-found');
        await manageableCourse(db, actor, lesson.courseId);
        return apiSuccess(
          await recommendInlineQuiz(input.presentation, generateInlineQuizAnalysis),
        );
      }
      case 'analyze': {
        const round = await readInlineRound(db, actor, input.roundId, true);
        if (!('statistics' in round) || !round.statistics || !round.question.correctOptionId) {
          return apiSuccess({ draft: null, reason: 'INSUFFICIENT_EVIDENCE' });
        }
        const slide = await loadSlide(actor.orgId, round.stageId, round.sceneId);
        if (slide.pageVersion !== round.pageVersion) {
          return apiSuccess({ draft: null, reason: 'INSUFFICIENT_EVIDENCE' });
        }
        const result = await analyzeInlineQuiz(
          {
            prompt: round.question.prompt,
            correctOptionId: round.question.correctOptionId,
            choices: round.statistics.distribution,
            submitted: round.statistics.submitted,
            pageText: slide.pageText,
          },
          generateInlineQuizAnalysis,
        );
        return apiSuccess(result);
      }
      case 'history':
        return apiSuccess(
          await listInlineRoundHistory(
            db,
            actor,
            input.stageId,
            input.offeringId,
            input.origin,
            input.offset,
          ),
        );
      case 'round':
        return apiSuccess({
          round: await readInlineRound(db, actor, input.roundId, input.teacher),
        });
      case 'submit':
        return apiSuccess({
          receipt: await submitInlineAnswer(db, actor, input.roundId, input.optionId),
        });
      case 'transition':
        return apiSuccess(
          await updateInlineRound(db, actor, input.roundId, {
            action: input.operation,
            version: input.version,
            reason: input.reason,
          }),
        );
    }
  } catch (error) {
    if (error instanceof SchoolError && error.reason === 'not-found') {
      return apiError('INVALID_REQUEST', 404, '找不到互动题或轮次');
    }
    if (error instanceof SchoolError && error.reason === 'forbidden') {
      return apiError('INVALID_REQUEST', 403, '没有权限执行此课堂操作');
    }
    return saasErrorResponse(error);
  }
}
