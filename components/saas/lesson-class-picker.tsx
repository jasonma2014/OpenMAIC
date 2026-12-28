'use client';
import { LessonQuote } from './lesson-quote';

import { useEffect, useRef, useState } from 'react';
import { useSettingsStore } from '@/lib/store/settings';
import {
  materialIssue,
  schoolMaterialMime,
  SCHOOL_MATERIAL_EXTENSIONS,
  isSchoolImage,
} from '@/lib/document/school-materials';
import { getAcceptStringForProviders } from '@/lib/document/mime';
import { deleteDocumentBlob, storeDocumentBlob } from '@/lib/utils/image-storage';
import type { SessionDocumentSource } from '@/lib/types/generation';
import { prepareLessonMaterials, type MaterialResult } from '@/lib/saas/lesson-materials';
import Link from 'next/link';
import type { SchoolLessonDetails } from '@/lib/saas/client-generation';
import type { LessonSelection } from '@/lib/saas/preparation-draft';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import type { DeskAccount } from '@/lib/saas/desk';

export function LessonClassPicker({
  requirement,
  periods,
  title: suggestedTitle,
  initialGrade,
  selection,
  onEdit,
  initialNarration = false,
  materials = [],
  onMaterialsChange,
  onSubmit,
}: {
  requirement: string;
  periods?: string;
  title: string;
  initialGrade: string;
  selection?: LessonSelection;
  onEdit: (change: LessonSelection & { grade?: string; narration?: boolean }) => void;
  initialNarration?: boolean;
  materials?: SessionDocumentSource[];
  onMaterialsChange?: (sources: SessionDocumentSource[]) => void;
  onSubmit: (
    details: SchoolLessonDetails,
    enableTTS: boolean,
    extractedText: string,
  ) => void | Promise<void>;
}) {
  const [desk, setDesk] = useState<DeskAccount | null>(null);
  const title = selection?.title ?? suggestedTitle;
  const grade = initialGrade;
  const subject = selection?.subject ?? '';
  const [sufficient, setSufficient] = useState(false);
  const enableTTS = initialNarration;
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const cache = useRef(new Map<string, string>());
  const [results, setResults] = useState<Record<string, MaterialResult>>({});
  const provider = useSettingsStore((state) => state.pdfProviderId);
  const updateMaterial = async (source: SessionDocumentSource, file?: File) => {
    if (pending || !onMaterialsChange) return;
    setError('');
    setPending(true);
    try {
      const next = [...materials];
      const index = next.indexOf(source);
      if (index < 0) return;
      next.splice(index, 1);
      if (file) {
        const issue = materialIssue(
          file,
          next.map((item) => item.size),
          [provider, 'plain-text'],
        );
        if (issue) throw new Error(`${file.name}：${issue}`);
        next.splice(index, 0, {
          ...source,
          name: file.name,
          size: file.size,
          lastModified: file.lastModified,
          mimeType: schoolMaterialMime(file),
          storageKey: await storeDocumentBlob(file),
        });
      }
      onMaterialsChange(next.map((item, index) => ({ ...item, order: index + 1 })));
      cache.current.delete(source.storageKey);
      setResults((prev) => {
        const next = { ...prev };
        delete next[source.storageKey];
        return next;
      });
      void deleteDocumentBlob(source.storageKey).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : '附件替换失败，请重新上传。');
    } finally {
      setPending(false);
    }
  };
  useEffect(() => {
    let active = true;
    fetch('/api/saas/school', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('请先登录学校');
        const account: DeskAccount = await response.json();
        if (!active) return;
        setDesk(account);
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, []);
  const classes =
    desk?.classes.filter(
      (group) => desk.role === 'org_admin' || group.adminUserId === desk.userId,
    ) ?? [];
  const selectedClass =
    classes.find((group) => group.id === selection?.classGroupId)?.id ?? classes[0]?.id ?? '';
  const prepare = async (previewOnly: boolean) => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const extractedText = await prepareLessonMaterials(
        materials,
        selectedClass,
        cache.current,
        (key, result) => setResults((prev) => ({ ...prev, [key]: result })),
      );
      if (previewOnly) return;
      await onSubmit(
        { classGroupId: selectedClass, title: title.trim(), grade, subject },
        enableTTS,
        extractedText,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建课程失败');
    } finally {
      setPending(false);
    }
  };
  const hasFailure = materials.some((source) => 'error' in (results[source.storageKey] ?? {}));
  const requiresParsing = materials.some(
    (source) => !('text' in (results[source.storageKey] ?? {})),
  );
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">选择这节课所属的班级</h1>
      <p>{desk?.orgName}</p>
      <label className="grid gap-1 text-sm">
        课程名
        <Input
          aria-label="课程名"
          value={title}
          maxLength={200}
          disabled={pending}
          onChange={(e) => onEdit({ title: e.target.value })}
        />
        {title.trim() ? (
          <span className="text-muted-foreground">最多 200 字。修改课程名不会改变备课要求。</span>
        ) : (
          <span className="text-destructive">请填写课程名</span>
        )}
      </label>
      {classes.length ? (
        <select
          disabled={pending}
          aria-label="课程所属班级"
          className="rounded-md border bg-background p-2"
          value={selectedClass}
          onChange={(event) => onEdit({ classGroupId: event.target.value })}
        >
          {classes.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </select>
      ) : (
        <p>请先由学校管理员创建班级，并指定你为班级管理员。</p>
      )}
      <Input
        aria-label="课程年级"
        placeholder="年级（如三年级）"
        disabled={pending}
        value={grade}
        maxLength={40}
        onChange={(e) => onEdit({ grade: e.target.value })}
      />
      {(!grade.trim() || grade.trim().length > 40) && (
        <p className="text-sm text-destructive">请填写年级（最多 40 字）</p>
      )}
      <Input
        aria-label="课程科目"
        placeholder="科目（如数学）"
        disabled={pending}
        value={subject}
        maxLength={40}
        onChange={(e) => onEdit({ subject: e.target.value })}
      />
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4"
          checked={enableTTS}
          disabled={pending}
          onChange={(event) => onEdit({ narration: event.target.checked })}
          aria-describedby="school-narration-description"
        />
        <span>
          生成旁白音频
          <span id="school-narration-description" className="block text-muted-foreground">
            关闭时生成普通幻灯片并保留讲解稿。勾选后生成云端配音，预计积分会随选择更新。
          </span>
        </span>
      </label>
      {materials.length > 0 && (
        <section className="space-y-2 text-sm" aria-label="教材附件核对">
          <h2 className="font-medium">教材附件（{materials.length}）</h2>
          {materials.map((source) => {
            const result = results[source.storageKey];
            return (
              <div key={source.storageKey} className="rounded-lg border p-3">
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 truncate" title={source.name}>
                    {source.name}
                  </span>
                  <label className="relative cursor-pointer text-primary underline">
                    重新上传
                    <input
                      type="file"
                      aria-label={`重新上传 ${source.name}`}
                      className="absolute inset-0 w-full cursor-pointer opacity-0"
                      disabled={pending}
                      accept={
                        SCHOOL_MATERIAL_EXTENSIONS +
                        ',' +
                        getAcceptStringForProviders([provider, 'plain-text'])
                      }
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (file) void updateMaterial(source, file);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={pending}
                    aria-label={`移除 ${source.name}`}
                    onClick={() => void updateMaterial(source)}
                  >
                    移除
                  </button>
                </div>
                {result && 'error' in result ? (
                  <p role="alert" className="mt-1 text-destructive">
                    {source.name}：{result.error}
                  </p>
                ) : result && 'text' in result ? (
                  <details className="mt-1 text-muted-foreground">
                    <summary className="cursor-pointer">
                      已解析 · {result.text.length} 字 · 查看内容
                    </summary>
                    <p className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words">
                      {result.text}
                    </p>
                  </details>
                ) : (
                  <p role="status" className="text-muted-foreground">
                    {result ? '正在解析…' : '待解析'}
                  </p>
                )}
              </div>
            );
          })}
          {materials.some((source) => isSchoolImage(source.mimeType ?? '')) && (
            <p className="text-xs text-muted-foreground">
              解析图片时，学校视觉模型会识别文字、图表和示意图，教材解析不另扣积分。
            </p>
          )}
          {requiresParsing && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={!selectedClass || pending}
              onClick={() => void prepare(true)}
            >
              {hasFailure ? '重试失败的附件' : '解析并核对附件'}
            </Button>
          )}
        </section>
      )}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <LessonQuote
        requirement={requirement}
        periods={periods}
        narration={enableTTS}
        onSufficient={setSufficient}
      />
      <Button
        disabled={
          !sufficient ||
          !selectedClass ||
          !title.trim() ||
          !grade.trim() ||
          grade.trim().length > 40 ||
          pending
        }
        onClick={() => void prepare(false)}
      >
        {pending ? '正在准备…' : hasFailure ? '重试解析并开始备课' : '开始备课'}
      </Button>
      {!pending && (
        <Link href="/" replace>
          返回修改备课信息
        </Link>
      )}
    </main>
  );
}
