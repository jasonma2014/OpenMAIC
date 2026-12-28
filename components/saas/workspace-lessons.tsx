'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowUpRight, ChevronDown, CircleAlert, Search, Star } from 'lucide-react';
import type { SchoolLibraryLesson } from '@/lib/saas/lesson-library';
import type { LessonTask } from '@/lib/saas/workspace-tasks';
import { useSchoolWorkspace } from './workspace-context';

type Lesson = SchoolLibraryLesson;
function shortDate(timestamp: string) {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
export function lessonLink(lesson: Lesson, mode: 'edit' | 'preview') {
  const actual = lesson.canEdit ? mode : 'preview';
  const scene = actual === 'edit' ? lesson.editScene : lesson.previewScene;
  const params = new URLSearchParams({ mode: actual });
  if (scene) params.set('scene', scene);
  return '/classroom/' + encodeURIComponent(lesson.stageId) + '?' + params;
}

export function LibrarySearch() {
  return (
    <form
      action="/school/library"
      role="search"
      className="flex h-9 min-w-0 max-w-60 flex-1 items-center gap-2 rounded-lg border bg-background px-3 text-sm text-muted-foreground focus-within:ring-2 focus-within:ring-ring"
    >
      <Search size={15} aria-hidden />
      <input
        type="search"
        name="q"
        maxLength={120}
        aria-label="搜索课程或课件"
        placeholder="搜索课程或课件"
        className="w-full min-w-0 bg-transparent outline-none"
      />
    </form>
  );
}

export function ContinueLessons() {
  const { desk } = useSchoolWorkspace();
  const recent = desk?.recent ?? [];
  if (!recent.length) return null;
  return (
    <section className="mt-6" aria-label="继续备课">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">继续备课</h2>
        <Link
          className="text-xs text-muted-foreground hover:text-primary"
          href="/school/library?scope=recent"
        >
          查看全部 →
        </Link>
      </div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-3">
        {recent.slice(0, 3).map((l) => {
          const mode = l.canEdit && l.lastMode === 'edit' ? 'edit' : 'preview';
          return (
            <article
              key={l.stageId}
              className="group flex min-w-0 flex-col rounded-xl border bg-background p-4 transition hover:border-primary/40"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">{l.className}</span>
                {l.starred ? <Star size={13} className="fill-amber-400 text-amber-500" /> : null}
              </div>
              <Link
                className="my-2 line-clamp-2 flex-1 break-words text-sm font-semibold hover:text-primary"
                title={l.title}
                href={lessonLink(l, mode)}
              >
                {l.title}
              </Link>
              <span className="truncate text-xs text-muted-foreground" title={l.chapterTitle ?? ''}>
                {l.sourceTitle ? '副本 · ' : ''}
                {l.chapterTitle || '未归入章节'}
                {l.position ? ' · 第 ' + l.position + ' 页' : null}
              </span>
              <span className="mt-1 text-xs text-muted-foreground">
                {l.editedAt ? '编辑于 ' + shortDate(l.editedAt) + ' · ' : ''}
                {l.openedAt ? '打开于 ' + shortDate(l.openedAt) : ''}
              </span>
              <div className="mt-3 flex items-center gap-4 text-xs">
                {l.canEdit ? (
                  <Link className="font-semibold text-primary" href={lessonLink(l, 'edit')}>
                    继续编辑
                  </Link>
                ) : null}
                <Link
                  className="inline-flex items-center gap-1 hover:underline"
                  href={lessonLink(l, 'preview')}
                >
                  预览
                  <ArrowUpRight size={13} />
                </Link>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function issueText(task: LessonTask) {
  if (task.status === 'failed') {
    const steps: Record<string, string> = {
      initializing: '准备材料',
      researching: '查找资料',
      generating_outlines: '生成大纲',
      generating_scenes: '生成课件',
      generating_media: '生成配图或视频',
      generating_tts: '生成旁白',
      persisting: '保存课件',
    };
    return steps[task.step] ? steps[task.step] + '失败' : '生成未完成';
  }
  return (
    [
      task.mediaFailed && task.mediaFailed + ' 项配图或视频缺失',
      task.ttsFailed && task.ttsFailed + ' 段旁白缺失',
      task.ttsFailed && task.ttsStopped === 'quota' && '腾讯云语音资源包已用完，讲稿已保留',
      task.ttsFailed && task.ttsStopped === 'unavailable' && '配音服务不可用，讲稿已保留',
    ]
      .filter(Boolean)
      .join('，') || '待检查课件'
  );
}

export function WorkspaceTasks({ compact = false }: { compact?: boolean }) {
  const { desk, reload } = useSchoolWorkspace();
  const tasks = desk?.tasks ?? [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!tasks.length) return null;
  const [first] = tasks;
  if (compact)
    return (
      <details className="group mb-3 rounded-lg bg-amber-50/80 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs sm:text-sm">
          <CircleAlert size={15} className="shrink-0" />
          <strong className="shrink-0">待处理 {tasks.length} 项</strong>
          <span className="min-w-0 flex-1 truncate">
            {first.title} · {issueText(first)}
          </span>
          <ChevronDown size={15} className="group-open:rotate-180" />
        </summary>
        <div className="flex justify-between gap-2 px-3 pb-3 text-xs">
          <Link
            href={
              first.status === 'failed'
                ? '/generation/' + first.stageId
                : '/classroom/' + first.stageId + '?mode=preview'
            }
            className="underline"
          >
            {first.status === 'failed' ? '查看失败原因' : '预览检查'}
          </Link>
          <Link href="/school/progress" className="underline">
            查看全部待办 →
          </Link>
        </div>
      </details>
    );
  return (
    <section aria-label="我的待办" className="space-y-2">
      <h2 className="font-medium">我的待办 · {tasks.length}</h2>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {tasks.map((task) => (
        <article
          key={task.stageId}
          className="flex flex-wrap items-center gap-3 rounded-xl border bg-background px-4 py-3"
        >
          <div className="min-w-0 flex-1 basis-44">
            <h3 className="break-words font-medium">{task.title}</h3>
            <p className="text-sm text-muted-foreground">
              {issueText(task)}
              {task.status === 'succeeded' && task.pages > 0 ? ' · ' + task.pages + ' 页' : ''}
            </p>
            {task.issues?.length ? (
              <div className="flex flex-wrap gap-2 text-xs text-primary">
                {task.issues.map((issue) => (
                  <Link
                    key={issue.id}
                    className="underline"
                    href={
                      '/classroom/' +
                      task.stageId +
                      '?mode=preview&issue=' +
                      encodeURIComponent(issue.id)
                    }
                  >
                    检查第 {issue.page} 页
                  </Link>
                ))}
              </div>
            ) : null}
            {task.status === 'failed' ? (
              <p className="text-xs text-destructive">
                {task.error || '请打开任务查看原因'}
                {task.pages > 0 ? ' · 已生成 ' + task.pages + ' 页' : ''}
              </p>
            ) : null}
          </div>
          {task.status === 'failed' ? (
            <Link className="text-sm text-primary" href={'/generation/' + task.stageId}>
              查看详情
            </Link>
          ) : (
            <>
              <Link className="text-sm text-primary" href={'/generation/' + task.stageId}>
                积分明细
              </Link>
              <Link
                className="text-sm text-primary"
                href={'/classroom/' + task.stageId + '?mode=preview'}
              >
                预览检查
              </Link>
              <Link
                className="text-sm text-primary"
                href={'/classroom/' + task.stageId + '?mode=edit'}
              >
                编辑课件
              </Link>
              <button
                className="rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    const res = await fetch('/api/saas/lessons', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        action: 'check',
                        stageId: task.stageId,
                        version: task.version,
                      }),
                    });
                    if (!res.ok) throw new Error('无法确认当前版本，请刷新后重试');
                    await reload();
                  } catch {
                    setError('检查结果未保存，请刷新后重试');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                已检查
              </button>
            </>
          )}
        </article>
      ))}
    </section>
  );
}
