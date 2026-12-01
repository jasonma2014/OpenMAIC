import { describe, expect, it } from 'vitest';

import { buildKnowledgePrompt, parseKnowledgeExtraction } from '@/lib/saas/knowledge-extract';
import {
  KNOWLEDGE_STUB_ENV,
  createKnowledgeGenerator,
  knowledgeStubEnabled,
  stubKnowledgeJson,
} from '@/lib/saas/knowledge-generator';

const MATERIAL = [
  '投影：把球面坐标转换到平面的方法',
  '坐标系：描述地球上位置的参照系',
  'Web 地图服务：发布和消费地图瓦片的接口规范',
].join('\n');

describe('knowledge generator stub', () => {
  it('stays off unless explicitly switched on', () => {
    expect(knowledgeStubEnabled({})).toBe(false);
    expect(knowledgeStubEnabled({ [KNOWLEDGE_STUB_ENV]: '0' })).toBe(false);
    expect(knowledgeStubEnabled({ [KNOWLEDGE_STUB_ENV]: '1' })).toBe(true);
    // The e2e-wide stub switch also covers extraction, so reusing a running
    // dev server in a test run cannot reach a paid model.
    expect(knowledgeStubEnabled({ SAAS_GENERATION_STUB: '1' })).toBe(true);
    // …but an explicit decision for extraction always wins, either way.
    expect(knowledgeStubEnabled({ SAAS_GENERATION_STUB: '1', [KNOWLEDGE_STUB_ENV]: '0' })).toBe(
      false,
    );
    expect(knowledgeStubEnabled({ SAAS_GENERATION_STUB: '0', [KNOWLEDGE_STUB_ENV]: '1' })).toBe(
      true,
    );
  });

  it('keeps the material order so the saved order_index means something', () => {
    const extraction = parseKnowledgeExtraction(stubKnowledgeJson(buildKnowledgePrompt(MATERIAL)));
    expect(extraction.points.map((point) => point.title)).toEqual([
      '投影：把球面坐标转换到平面的方法',
      '坐标系：描述地球上位置的参照系',
      'Web 地图服务：发布和消费地图瓦片的接口规范',
    ]);
    // Edge endpoints are normalised to lowercase because they are lookup keys
    // into the title map; the point titles themselves keep their authoring case.
    const lower = (value: string) => value.toLowerCase();
    expect(
      extraction.edges.map((edge) => ({ from: edge.from, to: edge.to, kind: edge.kind })),
    ).toEqual([
      {
        from: lower('投影：把球面坐标转换到平面的方法'),
        to: lower('坐标系：描述地球上位置的参照系'),
        kind: 'prerequisite',
      },
      {
        from: lower('坐标系：描述地球上位置的参照系'),
        to: lower('Web 地图服务：发布和消费地图瓦片的接口规范'),
        kind: 'prerequisite',
      },
    ]);
  });

  it('produces nothing from an empty material body instead of inventing points', () => {
    expect(parseKnowledgeExtraction(stubKnowledgeJson(buildKnowledgePrompt('   '))).points).toEqual(
      [],
    );
  });

  it('returns the stub from the default generator when the switch is on', async () => {
    const previous = process.env[KNOWLEDGE_STUB_ENV];
    process.env[KNOWLEDGE_STUB_ENV] = '1';
    try {
      const raw = await createKnowledgeGenerator()(buildKnowledgePrompt(MATERIAL));
      expect(parseKnowledgeExtraction(raw).points).toHaveLength(3);
    } finally {
      if (previous === undefined) delete process.env[KNOWLEDGE_STUB_ENV];
      else process.env[KNOWLEDGE_STUB_ENV] = previous;
    }
  });
});
