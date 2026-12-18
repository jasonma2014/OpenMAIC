import { describe, expect, it, vi } from 'vitest';
import { generateSceneContent } from '@openmaic/generation';
import { slideOutline } from './scene-fixtures.js';

const title = {
  type: 'text',
  left: 100,
  top: 140,
  width: 420,
  height: 60,
  content: '<p style="font-size: 28px">晶体表面原子排列剖面</p>',
};
const bond = {
  type: 'line',
  left: 210,
  top: 370,
  width: 2,
  start: [0, 0],
  end: [0, -260],
};
const background = {
  type: 'shape',
  left: 60,
  top: 110,
  width: 550,
  height: 280,
  fill: '#DBEAF3',
};

describe('generated slide layout', () => {
  it('accepts a label inside a diagram background without an extra model call', async () => {
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify({ elements: [background, title] }));
    const result = await generateSceneContent(slideOutline(), aiCall);

    expect(aiCall).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ elements: [background, title] });
  });

  it('expands a tight text box locally without an extra model call', async () => {
    const caption = { ...title, height: 40 };
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify({ elements: [caption] }));
    const result = await generateSceneContent(slideOutline(), aiCall);

    expect(aiCall).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ elements: [{ content: title.content, height: 55 }] });
  });

  it('repairs an upward line crossing a label using one geometry-only request', async () => {
    const aiCall = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ elements: [title, bond] }))
      .mockResolvedValueOnce(
        JSON.stringify({
          changes: [
            { index: 0, content: 'This text must never replace the course content' },
            { index: 1, end: [0, -22] },
          ],
        }),
      );
    const result = await generateSceneContent(slideOutline(), aiCall);

    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(JSON.parse(aiCall.mock.calls[1][1]).issues).toContainEqual({
      element: 0,
      obstacle: 1,
      reason: 'line through text',
    });
    expect(result).toMatchObject({
      elements: [title, { ...bond, end: [0, -22] }],
    });
  });

  it('rejects a correction that moves the line out of bounds', async () => {
    const aiCall = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ elements: [title, bond] }))
      .mockResolvedValueOnce(JSON.stringify({ changes: [{ index: 1, left: 1100 }] }));
    const result = await generateSceneContent(slideOutline(), aiCall);

    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ elements: [title, bond] });
  });
});
