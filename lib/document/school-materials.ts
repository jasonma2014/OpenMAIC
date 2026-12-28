import { MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES } from '@/lib/constants/generation';
import { MAX_DOCUMENT_BUNDLE_FILES, MAX_DOCUMENT_BUNDLE_TOTAL_SIZE_BYTES } from './bundle';
import {
  DOCUMENT_MIME_TYPES as M,
  normalizeDocumentMimeType,
  isMimeSupportedByProviders,
} from './mime';

const maxSingleMB = MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES / 1024 / 1024;
const maxTotalMB = MAX_DOCUMENT_BUNDLE_TOTAL_SIZE_BYTES / 1024 / 1024;
export const SCHOOL_MATERIAL_EXTENSIONS = '.pdf,.doc,.docx,.jpg,.jpeg,.png';
export const SCHOOL_MATERIAL_HINT = `PDF、Word（.doc、.docx）、JPG、JPEG、PNG 可混合上传，最多 ${MAX_DOCUMENT_BUNDLE_FILES} 份，单份 ≤ ${maxSingleMB} MB，合计 ≤ ${maxTotalMB} MB。`;

export function schoolMaterialMime(file: Pick<File, 'type' | 'name'>) {
  return normalizeDocumentMimeType({ fileName: file.name, mimeType: file.type });
}

export function isSchoolImage(mime: string) {
  return mime === M.png || mime === M.jpeg;
}

export function isSchoolWord(mime: string) {
  return mime === M.doc || mime === M.docx;
}

export function materialIssue(
  file: Pick<File, 'name' | 'size' | 'type'>,
  otherSizes: number[],
  providers: readonly string[],
) {
  const mime = schoolMaterialMime(file);
  if (file.size === 0) return '文件为空，请重新选择有内容的文件';
  if (file.size > MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES)
    return `单份超过 ${maxSingleMB} MB，请压缩或拆分后重新上传`;
  if (otherSizes.length >= MAX_DOCUMENT_BUNDLE_FILES)
    return `最多上传 ${MAX_DOCUMENT_BUNDLE_FILES} 份，请先移除一份再添加`;
  if (
    otherSizes.reduce((sum, size) => sum + size, file.size) > MAX_DOCUMENT_BUNDLE_TOTAL_SIZE_BYTES
  )
    return `合计超过 ${maxTotalMB} MB，请移除部分附件或压缩后重传`;
  if (isSchoolWord(mime) || isSchoolImage(mime) || mime === M.pdf) return null;
  if (isMimeSupportedByProviders({ mimeType: mime, fileName: file.name }, providers)) return null;
  return '格式不支持，请重新选择 PDF、Word、JPG、JPEG 或 PNG 文件';
}
