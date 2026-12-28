import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { Document, Packer, Paragraph } from 'docx';
import sharp from 'sharp';
import { extractTeacherMaterial } from '@/lib/document/extractors/teacher-material';
import { DOCUMENT_MIME_TYPES as M } from '@/lib/document/mime';
import { materialIssue } from '@/lib/document/school-materials';

describe('school materials', () => {
  it.each(['大纲.PDF', '讲义.doc', '讲义.docx', '图.jpg', '图.JPEG', '图.png'])(
    'accepts %s with a generic browser type and only a PDF parser',
    (name) => {
      expect(
        materialIssue({ name, type: 'application/octet-stream', size: 10 }, [], ['unpdf']),
      ).toBeNull();
    },
  );

  it('validates per-file and total limits, including replacements', () => {
    const mb = 1024 * 1024;
    const file = { name: '课件.pdf', type: M.pdf, size: 50 * mb };
    expect(materialIssue({ ...file, size: 0 }, [], [])).toContain('为空');
    expect(materialIssue({ ...file, size: file.size + 1 }, [], [])).toContain('50 MB');
    expect(materialIssue(file, [file.size, file.size], [])).toBeNull();
    expect(materialIssue(file, [file.size, file.size, 1], [])).toContain('150 MB');
    expect(materialIssue(file, [1, 1, 1, 1, 1], [])).toContain('5 份');
    expect(materialIssue({ ...file, name: 'test.exe', type: '' }, [], [])).toContain('格式不支持');
  });

  it('reads a binary DOC and a DOCX with Chinese text', async () => {
    const doc = await readFile('e2e/fixtures/test-data/legacy-outline.doc');
    expect(await extractTeacherMaterial(doc, M.doc)).toContain('毛细现象');
    const docx = await Packer.toBuffer(
      new Document({ sections: [{ children: [new Paragraph('能解释润湿现象')] }] }),
    );
    expect(await extractTeacherMaterial(docx, M.docx)).toContain('能解释润湿现象');
    await expect(extractTeacherMaterial(doc, M.docx)).rejects.toThrow('格式不符');
    await expect(extractTeacherMaterial(docx.subarray(0, 12), M.docx)).rejects.toThrow(/Word/);
  });

  it.each(['jpeg', 'png'] as const)(
    'decodes %s and sends a bounded JPEG to vision',
    async (format) => {
      const file = await sharp({
        create: { width: 3000, height: 300, channels: 3, background: 'white' },
      })
        [format]()
        .toBuffer();
      const vision = vi.fn(async (image: Buffer) => {
        const meta = await sharp(image).metadata();
        expect(meta.format).toBe('jpeg');
        expect(meta.width).toBe(2048);
        return '  氧气 → 水面  ';
      });
      expect(await extractTeacherMaterial(file, M[format], undefined, vision)).toBe('氧气 → 水面');
      expect(vision).toHaveBeenCalledTimes(1);
      await expect(
        extractTeacherMaterial(file, M[format], undefined, async () => '[UNREADABLE]'),
      ).rejects.toThrow('无法辨认');
      await expect(
        extractTeacherMaterial(file, M[format], undefined, async () => {
          throw new Error('upstream private error');
        }),
      ).rejects.toThrow('图片识别失败');
      await expect(
        extractTeacherMaterial(file.subarray(0, 15), M[format], undefined, vision),
      ).rejects.toThrow('图片损坏');
      expect(vision).toHaveBeenCalledTimes(1);
    },
  );
});
