/**
 * U06-b step 3: the real model behind knowledge extraction.
 *
 * `extractKnowledgePoints` takes its generator as an argument so the database
 * path is testable without a model. This module supplies the production one,
 * plus a stub so end-to-end runs and local development do not need a key.
 *
 * The stub is deliberately deterministic and follows the material order: it
 * exists to prove the wiring (prompt in, drafts out) and never to pretend a
 * real extraction happened, so it is off unless explicitly switched on.
 */
import type { KnowledgeGenerator } from './knowledge-extract';

export const KNOWLEDGE_STUB_ENV = 'MINGKE_KNOWLEDGE_STUB';

/**
 * Two switches, both off by default. `MINGKE_KNOWLEDGE_STUB` is the specific
 * one; `SAAS_GENERATION_STUB` is the project-wide "paid model steps are
 * stubbed" switch e2e already relies on, so a test run that reuses an existing
 * dev server cannot accidentally spend money here.
 */
export function knowledgeStubEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const explicit = env[KNOWLEDGE_STUB_ENV];
  // An explicit value always wins, so a deployment that stubs classroom
  // generation for tests can still keep extraction on a real model.
  if (explicit === '1') return true;
  if (explicit === '0') return false;
  return env.SAAS_GENERATION_STUB === '1';
}

/** Everything after the `资料:` marker in the prompt, one candidate per line. */
function materialLines(prompt: string): string[] {
  const marker = prompt.lastIndexOf('资料：');
  const body = marker >= 0 ? prompt.slice(marker + '资料：'.length) : prompt;
  return body
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*\d.、\s]+/, '').trim())
    .filter((line) => line.length > 0)
    .slice(0, 3)
    .map((line) => line.slice(0, 40));
}

/** Same shape the model is asked for, built without a model. */
export function stubKnowledgeJson(prompt: string): string {
  // The ideological prompt asks for themes, not terms; the stub mirrors that
  // so e2e evidence shows the variant actually took effect.
  if (prompt.includes('思政元素')) {
    return JSON.stringify({
      points: [
        {
          title: '严谨求实的作风',
          summary: '资料中反复强调复核与不凭感觉，对应一丝不苟的职业素养',
          sourceRef: '资料第 1 段',
        },
      ],
      edges: [],
    });
  }
  const titles = materialLines(prompt);
  return JSON.stringify({
    points: titles.map((title, index) => ({
      title,
      summary: `测试替身生成的第 ${index + 1} 个知识点`,
      sourceRef: `资料第 ${index + 1} 段`,
    })),
    edges: titles.slice(1).map((title, index) => ({
      from: titles[index],
      to: title,
      kind: 'prerequisite',
    })),
  });
}

/**
 * Default generator: routed stage `knowledge-extract`, so an operator can point
 * extraction at a cheaper model via `MODEL_ROUTES` without touching code.
 * Server modules are imported lazily to keep this module importable in tests.
 */
export function createKnowledgeGenerator(): KnowledgeGenerator {
  return async (prompt) => {
    if (knowledgeStubEnabled()) return stubKnowledgeJson(prompt);
    const [{ callLLM }, { resolveModel }] = await Promise.all([
      import('@/lib/ai/llm'),
      import('@/lib/server/resolve-model'),
    ]);
    const resolved = await resolveModel({ stage: 'knowledge-extract' });
    const result = await callLLM(
      {
        model: resolved.model,
        prompt,
        maxOutputTokens: resolved.modelInfo?.outputWindow,
        maxRetries: 0,
      },
      'knowledge-extract',
      undefined,
      resolved.thinkingConfig,
    );
    return result.text;
  };
}
