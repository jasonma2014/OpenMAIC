import { buildDocumentBundle, type ParsedDocumentPart } from '@/lib/document/bundle';
import { loadDocumentBlob } from '@/lib/utils/image-storage';
import type { SessionDocumentSource } from '@/lib/types/generation';

export type MaterialResult = { text: string } | { error: string } | { reading: true };

async function readMaterial(source: SessionDocumentSource, classGroupId: string): Promise<string> {
  const blob = await loadDocumentBlob(source.storageKey);
  if (!(blob instanceof Blob)) throw new Error('附件已失效，请重新上传。');
  const form = new FormData();
  form.append('file', new File([blob], source.name, { type: source.mimeType || blob.type }));
  form.append('purpose', 'school-lesson');
  form.set('textOnly', 'true');
  const response = await fetch('/api/extract-document', {
    method: 'POST',
    headers: { 'x-class-group-id': classGroupId },
    body: form,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 413) throw new Error('附件过大，请压缩或拆分后重新上传。');
    if (response.status === 402) throw new Error('学校可用积分不足，请联系管理员补充积分后重试。');
    if (response.status === 403 || response.status === 401)
      throw new Error('请核对登录状态和班级备课权限后重试。');
    if (response.status === 422 && typeof body?.error === 'string') throw new Error(body.error);
    throw new Error('解析失败，请检查文件能否打开、是否加密，重新上传或重试。');
  }
  const text = typeof body?.data?.text === 'string' ? body.data.text.trim() : '';
  if (!text) throw new Error('未提取到可读内容，请上传含文字的文档或清晰的 JPG、PNG 原图。');
  return text;
}

/** A replacement always receives a new storage key, even for a same-name file. */
export async function prepareLessonMaterials(
  sources: SessionDocumentSource[],
  classGroupId: string,
  cache: Map<string, string>,
  report: (key: string, result: MaterialResult) => void,
): Promise<string> {
  const parts: ParsedDocumentPart[] = [];
  let failed = false;
  for (const source of sources) {
    let text = cache.get(source.storageKey);
    if (!text) {
      report(source.storageKey, { reading: true });
      try {
        text = await readMaterial(source, classGroupId);
        cache.set(source.storageKey, text);
        report(source.storageKey, { text });
      } catch (error) {
        failed = true;
        report(source.storageKey, {
          error:
            error instanceof Error && !(error instanceof TypeError)
              ? error.message
              : '上传中断，请检查网络后重试。',
        });
        continue;
      }
    }
    parts.push({ source, text, rawTextLength: text.length, images: [] });
  }
  if (failed) throw new Error('请重新上传、重试或移除解析失败的附件。其余资料已保留。');
  return parts.length ? buildDocumentBundle(parts).text : '';
}
