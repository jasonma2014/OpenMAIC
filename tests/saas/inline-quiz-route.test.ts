import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/saas/inline-quiz/route';

const mocks = vi.hoisted(() => ({
  principal: vi.fn(),
  db: vi.fn(),
  scene: vi.fn(),
  save: vi.fn(),
  submit: vi.fn(),
  round: vi.fn(),
  analyze: vi.fn(),
}));

vi.mock('@/lib/config/feature-flags', () => ({ isSaasEnabled: () => true }));
vi.mock('@/lib/saas/db', () => ({ openSaasDb: mocks.db }));
vi.mock('@/lib/saas/principal', () => ({ saasPrincipalFromHeaders: mocks.principal }));
vi.mock('@/lib/saas/http', () => ({
  saasErrorResponse: () => new Response(null, { status: 404 }),
}));
vi.mock('@/lib/server/agent-runtime/owner-scoped-documents', () => ({
  getOwnerScopedDocumentStore: async () => ({ getScene: mocks.scene }),
}));
vi.mock('@/lib/saas/inline-quiz-store', () => ({
  saveInlineQuestion: mocks.save,
  submitInlineAnswer: mocks.submit,
  readInlineRound: mocks.round,
}));

vi.mock('@/lib/saas/inline-quiz-analysis', () => ({
  analyzeInlineQuiz: mocks.analyze,
  generateInlineQuizAnalysis: vi.fn(),
}));

const actor = { userId: 'teacher', orgId: 'school' };
const db = {};
const question = {
  prompt: '请选择一项',
  options: [
    { id: 'a', label: '甲' },
    { id: 'b', label: '乙' },
  ],
  correctOptionId: 'a',
  explanation: '',
};

function post(body: unknown) {
  return POST(
    new Request('http://localhost/api/saas/inline-quiz', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.principal.mockResolvedValue(actor);
  mocks.db.mockResolvedValue(db);
  mocks.scene.mockResolvedValue({ stageId: 'stage', title: '课件', content: { type: 'slide' } });
});

it('requires authentication before opening the classroom database', async () => {
  mocks.principal.mockResolvedValue(undefined);
  expect((await post({ action: 'submit', roundId: 'r', optionId: 'a' })).status).toBe(401);
  expect(mocks.db).not.toHaveBeenCalled();
});

it('accepts quiz bindings only on persisted slides and hashes the server copy', async () => {
  const pageVersion = createHash('sha256')
    .update(JSON.stringify({ title: '课件', content: { type: 'slide' } }))
    .digest('hex');
  const payload = {
    action: 'save',
    stageId: 'stage',
    sceneId: 'slide',
    revision: 0,
    question,
    pageVersion,
  };
  mocks.save.mockResolvedValue({ revision: 1, question });
  expect((await post(payload)).status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith(
    db,
    actor,
    {
      stageId: 'stage',
      sceneId: 'slide',
      pageVersion: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
    0,
    question,
  );

  mocks.save.mockClear();
  expect((await post({ ...payload, pageVersion: '0'.repeat(64) })).ok).toBe(false);
  expect(mocks.save).not.toHaveBeenCalled();
  mocks.scene.mockResolvedValue({ stageId: 'stage', content: { type: 'quiz' } });
  expect((await post(payload)).status).toBe(404);
  expect(mocks.save).not.toHaveBeenCalled();
});

it('validates input and uses session identity for submissions', async () => {
  expect((await post({ action: 'submit', roundId: 'r', optionId: '' })).status).toBe(400);
  expect(mocks.submit).not.toHaveBeenCalled();
  mocks.submit.mockResolvedValue({ receipt_id: 'receipt' });
  const response = await post({ action: 'submit', roundId: 'r', optionId: 'a', userId: 'other' });
  expect(response.status).toBe(200);
  expect(mocks.submit).toHaveBeenCalledWith(db, actor, 'r', 'a');
});

it('keeps analysis behind round teacher authorization and skips it before closing', async () => {
  mocks.round.mockRejectedValueOnce(new Error('not-found'));
  expect((await post({ action: 'analyze', roundId: 'r' })).status).toBe(404);
  expect(mocks.round).toHaveBeenCalledWith(db, actor, 'r', true);
  expect(mocks.analyze).not.toHaveBeenCalled();
  mocks.round.mockResolvedValueOnce({ status: 'OPEN', question });
  const response = await post({ action: 'analyze', roundId: 'r' });
  expect(await response.json()).toMatchObject({ draft: null, reason: 'INSUFFICIENT_EVIDENCE' });
  expect(mocks.analyze).not.toHaveBeenCalled();
});
