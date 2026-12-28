'use client';

import { useCallback, useEffect, useState, useRef } from 'react';
import { lessonLink } from './workspace-lessons';
import { Star, Search } from 'lucide-react';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { SchoolLibraryLesson } from '@/lib/saas/lesson-library';

export function SchoolLibrary({ classes }: { classes: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [lessons, setLessons] = useState<SchoolLibraryLesson[]>([]);
  const [initial] = useState(() =>
    typeof window === 'undefined'
      ? new URLSearchParams()
      : new URLSearchParams(window.location.search),
  );
  const [q, setQ] = useState(initial.get('q') ?? '');
  const [scope, setScope] = useState(initial.get('scope') ?? '');
  const [status, setStatus] = useState(initial.get('status') ?? '');
  const [confirm, setConfirm] = useState<{
    source: SchoolLibraryLesson;
    classGroupId: string;
    requestId: string;
  } | null>(null);
  const sending = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [visible, setVisible] = useState(24);
  const [filtersOpen, setFiltersOpen] = useState(
    Boolean(initial.get('grade') || initial.get('subject') || initial.get('status')),
  );
  const [grade, setGrade] = useState(initial.get('grade') ?? '');
  const [subject, setSubject] = useState(initial.get('subject') ?? '');
  const [target, setTarget] = useState(classes[0]?.id ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const invalidate = useCallback(() => {
    epoch.current++;
  }, []);
  const load = useCallback(async () => {
    const current = ++epoch.current;
    const params = new URLSearchParams({ grade, subject, q, scope, status });
    for (const [k, v] of [...params]) if (!v) params.delete(k);
    const url = new URL(window.location.href);
    url.search = params.toString();
    window.history.replaceState(window.history.state, '', url);
    try {
      const response = await fetch(`/api/saas/lessons?${params}`, {
        cache: 'no-store',
      });
      const body = await response.json();
      if (current !== epoch.current) return;
      if (!response.ok) throw new Error(body.error || '读取课程库失败');
      setLessons(body.lessons);
      setLoaded(true);
      const anchor = location.hash.slice('#lesson-'.length);
      const index = body.lessons.findIndex((l: SchoolLibraryLesson) => l.stageId === anchor);
      setVisible(Math.max(24, index + 1));
      if (location.hash.startsWith('#lesson-'))
        requestAnimationFrame(() =>
          document.getElementById(location.hash.slice(1))?.scrollIntoView(),
        );
      setError('');
    } catch (err) {
      if (current === epoch.current) {
        setLessons([]);
        setError(err instanceof Error ? err.message : '读取课程库失败');
      }
    }
  }, [grade, subject, q, scope, status]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 180);
    return () => {
      clearTimeout(timer);
      invalidate();
    };
  }, [load, invalidate]);
  const act = async (body: Record<string, unknown>) => {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/saas/lessons', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '操作失败');
      if (body.action === 'reuse') router.push(`/classroom/${result.stageId}`);
      else await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setPending(false);
      sending.current = false;
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1" aria-label="课程范围">
        {[
          ['', '校内可用'],
          ['mine', '我创建的'],
          ['starred', '我的收藏'],
          ['recent', '最近打开'],
        ].map(([value, label]) => (
          <button
            type="button"
            key={value}
            className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:font-medium aria-pressed:text-primary"
            aria-pressed={value === scope}
            onClick={() => setScope(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-44 flex-1">
          <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            className="pl-9"
            aria-label="搜索课程库"
            type="search"
            placeholder="课名、章节、课件或班级"
            maxLength={120}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <button
          className="rounded-md border px-3 py-2 text-xs hover:bg-muted"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((open) => !open)}
        >
          筛选
          {[grade, subject, status].filter(Boolean).length
            ? ' · ' + [grade, subject, status].filter(Boolean).length
            : ''}
        </button>
        <select
          aria-label="筛选发布状态"
          hidden={!filtersOpen}
          className="h-9 rounded-md border bg-background px-2"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">全部状态</option>
          <option value="published">已发布</option>
          <option value="private">未发布</option>
        </select>
        <button
          className="text-xs text-muted-foreground hover:underline"
          onClick={() => {
            setQ('');
            setGrade('');
            setSubject('');
            setScope('');
            setStatus('');
          }}
        >
          清除筛选
        </button>
      </div>
      <div className={filtersOpen ? 'flex gap-2' : 'hidden'}>
        <Input
          aria-label="筛选年级"
          placeholder="年级（全部）"
          value={grade}
          maxLength={40}
          onChange={(e) => setGrade(e.target.value)}
        />
        <Input
          aria-label="筛选科目"
          placeholder="科目（全部）"
          value={subject}
          maxLength={40}
          onChange={(e) => setSubject(e.target.value)}
        />
      </div>
      {classes.length && lessons.length ? (
        <label className="flex items-center gap-2 text-sm">
          复制到班级
          <select
            aria-label="复制目标班级"
            className="rounded border bg-background p-2"
            value={target || classes[0]?.id}
            onChange={(e) => setTarget(e.target.value)}
          >
            {classes.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {loaded && lessons.length ? (
        <p role="status" className="text-xs text-muted-foreground">
          找到 {lessons.length} 节课
        </p>
      ) : null}
      {!loaded && !error ? <p role="status">正在读取课程…</p> : null}
      {loaded && !error && !lessons.length ? (
        <p className="text-sm text-muted-foreground">暂无符合条件的课程。</p>
      ) : null}
      {lessons.slice(0, visible).map((lesson) => (
        <article
          onClickCapture={(e) => {
            if ((e.target as HTMLElement).closest('a'))
              window.history.replaceState(window.history.state, '', '#lesson-' + lesson.stageId);
          }}
          id={'lesson-' + lesson.stageId}
          key={lesson.stageId}
          className="space-y-2 rounded-xl border bg-background p-4 transition hover:border-primary/30"
        >
          <div className="flex min-w-0 items-start gap-3">
            <Link
              className="min-w-0 flex-1 break-words font-semibold hover:underline"
              href={lessonLink(lesson, 'preview')}
            >
              {lesson.title}
            </Link>
            <button
              disabled={pending}
              aria-label={(lesson.starred ? '取消收藏' : '收藏') + lesson.title}
              aria-pressed={lesson.starred}
              onClick={() =>
                void act({ action: 'star', stageId: lesson.stageId, value: !lesson.starred })
              }
              className="p-1 text-muted-foreground hover:text-primary"
            >
              <Star size={17} className={lesson.starred ? 'fill-amber-400 text-amber-500' : ''} />
            </button>
          </div>
          <p className="text-sm text-muted-foreground">
            {lesson.courseTitle || '待归类'} · {lesson.chapterTitle || '未归入章节'} ·{' '}
            {lesson.className}
          </p>
          <p className="text-xs text-muted-foreground">
            {lesson.grade || '未分年级'} · {lesson.subject || '未分科目'} ·{' '}
            {lesson.isPublic ? '已发布' : '未发布'} · 修改于{' '}
            {new Date(lesson.updatedAt).toLocaleString()}
          </p>
          {lesson.sourceTitle ? (
            <p className="text-xs text-muted-foreground">复制自《{lesson.sourceTitle}》</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-4 text-sm text-primary">
            <Link href={lessonLink(lesson, 'preview')}>预览</Link>
            {lesson.canEdit && lesson.hasBill && (
              <Link href={'/generation/' + encodeURIComponent(lesson.stageId)}>积分明细</Link>
            )}
            {lesson.courseId ? (
              <Link href={'/school/knowledge?course=' + encodeURIComponent(lesson.courseId)}>
                知识点图谱
              </Link>
            ) : null}
            {lesson.canEdit ? <Link href={lessonLink(lesson, 'edit')}>继续编辑</Link> : null}
          </div>
          {lesson.canEdit ? (
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">编辑分类</summary>
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  void act({
                    action: 'classify',
                    stageId: lesson.stageId,
                    grade: data.get('grade'),
                    subject: data.get('subject'),
                  });
                }}
              >
                <Input
                  className="w-28"
                  name="grade"
                  aria-label={`${lesson.title}年级`}
                  defaultValue={lesson.grade}
                  maxLength={40}
                  placeholder="年级"
                />
                <Input
                  className="w-28"
                  name="subject"
                  aria-label={`${lesson.title}科目`}
                  defaultValue={lesson.subject}
                  maxLength={40}
                  placeholder="科目"
                />
                <Button size="sm" variant="outline" disabled={pending}>
                  保存分类
                </Button>
              </form>
            </details>
          ) : null}
          {lesson.canEdit && classes.length ? (
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                setConfirm({
                  source: lesson,
                  classGroupId: target || classes[0]?.id,
                  requestId: crypto.randomUUID(),
                })
              }
            >
              复制到所选班级
            </Button>
          ) : null}
        </article>
      ))}
      {visible < lessons.length ? (
        <Button variant="outline" onClick={() => setVisible((n) => n + 24)}>
          加载更多 · 剩余 {lessons.length - visible} 节
        </Button>
      ) : null}
      {confirm ? (
        <dialog
          aria-label="确认复制课件"
          className="m-auto max-w-[min(90vw,420px)] space-y-4 rounded-2xl border bg-background p-6 text-foreground backdrop:bg-black/40"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={() => setConfirm(null)}
        >
          <h2 className="text-lg font-semibold">确认复制课件</h2>
          <p className="break-words">
            《{confirm.source.title}》 · {confirm.source.className} →{' '}
            {classes.find((g) => g.id === confirm.classGroupId)?.name}
          </p>
          <p className="text-sm text-muted-foreground">
            复制课件内容和素材为独立、未发布的副本。原班作答和成绩留在原班。本次复制不收费。
          </p>
          {error ? <p role="alert">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button disabled={pending} variant="outline" onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button
              disabled={pending}
              onClick={() =>
                void act({
                  action: 'reuse',
                  stageId: confirm.source.stageId,
                  classGroupId: confirm.classGroupId,
                  requestId: confirm.requestId,
                })
              }
            >
              {pending ? '正在复制…' : '确认复制'}
            </Button>
          </div>
        </dialog>
      ) : null}
    </div>
  );
}
