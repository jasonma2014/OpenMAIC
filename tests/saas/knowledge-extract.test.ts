import { describe, expect, it } from 'vitest';

import { parseKnowledgeExtraction } from '@/lib/saas/knowledge-extract';

describe('parseKnowledgeExtraction', () => {
  it('reads the documented shape', () => {
    const result = parseKnowledgeExtraction(
      JSON.stringify({
        points: [
          { title: '坐标系', summary: '常见坐标系', sourceRef: '教材 p.12' },
          { title: '投影' },
        ],
        edges: [{ from: '坐标系', to: '投影', kind: 'prerequisite' }],
      }),
    );
    expect(result.points).toEqual([
      { title: '坐标系', summary: '常见坐标系', sourceRef: '教材 p.12' },
      { title: '投影', summary: '', sourceRef: '' },
    ]);
    expect(result.edges).toEqual([{ from: '坐标系', to: '投影', kind: 'prerequisite' }]);
  });

  it('reads a fenced block and a slightly broken body', () => {
    const fenced = parseKnowledgeExtraction(
      '```json\n{"points":[{"title":"投影"}],"edges":[]}\n```',
    );
    expect(fenced.points.map((p) => p.title)).toEqual(['投影']);
    const broken = parseKnowledgeExtraction('{"points":[{"title":"投影",}],}');
    expect(broken.points.map((p) => p.title)).toEqual(['投影']);
  });

  it('drops duplicates, self edges, unknown ends and keeps the last unknown kind as prerequisite', () => {
    const result = parseKnowledgeExtraction(
      JSON.stringify({
        points: [{ title: 'A' }, { title: 'a' }, { title: '' }, { title: 'B' }],
        edges: [
          { from: 'A', to: 'B', kind: 'weird' },
          { from: 'B', to: 'B', kind: 'prerequisite' },
          { from: 'B', to: 'C', kind: 'contains' },
          { from: 'A', to: 'B', kind: 'weird' },
        ],
      }),
    );
    expect(result.points.map((p) => p.title)).toEqual(['A', 'B']);
    expect(result.edges).toEqual([{ from: 'a', to: 'b', kind: 'prerequisite' }]);
  });

  it('returns nothing for empty or unreadable output instead of throwing', () => {
    expect(parseKnowledgeExtraction('')).toEqual({ points: [], edges: [] });
    expect(parseKnowledgeExtraction('完全不是 JSON')).toEqual({ points: [], edges: [] });
  });
});
