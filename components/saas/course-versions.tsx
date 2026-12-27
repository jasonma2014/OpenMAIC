'use client';

import { useCallback, useEffect, useState } from 'react';

interface CourseOption {
  id: string;
  title: string;
}

interface CourseVersionSummary {
  id: string;
  courseId: string;
  version: number;
  status: 'draft' | 'published' | 'archived';
  changeSummary: string;
  createdBy: string;
  createdByName: string;
  createdAt: number;
  publishedBy: string | null;
  publishedByName: string | null;
  publishedAt: number | null;
  archivedAt: number | null;
}

interface CourseVersionSnapshot {
  capturedAt: number;
  course: { id: string; title: string; grade: string; subject: string; status: string };
  chapters: Array<{ id: string; title: string; orderIndex: number }>;
  lessons: Array<{ stageId: string; title: string; className: string; chapterId: string | null }>;
  team: Array<{ userId: string; role: string; name: string }>;
}

interface CourseVersionDetail extends CourseVersionSummary {
  snapshot: CourseVersionSnapshot;
}

const STATUS_LABELS: Record<CourseVersionSummary['status'], string> = {
  draft: '草稿',
  published: '已发布',
  archived: '已归档',
};

async function post(data: Record<string, unknown>) {
  const response = await fetch('/api/saas/school', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || '操作失败');
  return body as Record<string, unknown>;
}

/**
 * U03 course versions: immutable snapshots of the course structure.
 * A draft captures the course as it exists now; publishing at most one version
 * freezes it while earlier published versions stay archived. Editing the live
 * course later never mutates a saved snapshot.
 */
export function CourseVersions() {
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [courseId, setCourseId] = useState('');
  const [versions, setVersions] = useState<CourseVersionSummary[]>([]);
  const [summary, setSummary] = useState('');
  const [selected, setSelected] = useState<CourseVersionDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const body = await post({ action: 'course-list' });
        setCourses((body.courses as CourseOption[]) ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取课程失败');
      }
    })();
  }, []);

  const loadVersions = useCallback(async (id: string) => {
    if (!id) {
      setVersions([]);
      return;
    }
    const body = await post({ action: 'course-version-list', courseId: id });
    setVersions((body.versions as CourseVersionSummary[]) ?? []);
  }, []);

  useEffect(() => {
    setSelected(null);
    setError('');
    void loadVersions(courseId).catch((err) =>
      setError(err instanceof Error ? err.message : '读取课程版本失败'),
    );
  }, [courseId, loadVersions]);

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-6 space-y-4 rounded-xl border p-4" aria-label="课程版本">
      <div>
        <h2 className="font-medium">课程版本</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          草稿版本保存当前课程结构快照；发布后该版本固定不变，后续修改不会改写已发布版本。
        </p>
      </div>
      <label className="block text-sm">
        课程
        <select
          aria-label="选择要版本化的课程"
          className="mt-1 w-full max-w-md rounded-lg border px-3 py-2"
          value={courseId}
          onChange={(event) => setCourseId(event.target.value)}
        >
          <option value="">请选择课程</option>
          {courses.map((course) => (
            <option key={course.id} value={course.id}>
              {course.title}
            </option>
          ))}
        </select>
      </label>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {courseId ? (
        <>
          <form
            className="flex flex-wrap gap-2 sm:flex-nowrap"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await post({ action: 'course-version-create', courseId, changeSummary: summary });
                setSummary('');
                await loadVersions(courseId);
              });
            }}
          >
            <input
              aria-label="版本说明"
              className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm"
              placeholder="变更说明（选填）"
              maxLength={500}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              保存草稿版本
            </button>
          </form>

          {versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有保存过课程版本。</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {versions.map((version) => (
                <li
                  key={version.id}
                  className="flex flex-wrap items-center gap-2 p-2.5 text-sm"
                >
                  <span className="font-medium">v{version.version}</span>
                  <span
                    className={
                      version.status === 'published'
                        ? 'rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800'
                        : 'rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground'
                    }
                  >
                    {STATUS_LABELS[version.status]}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {version.changeSummary || '未填写变更说明'} · {version.createdByName} ·{' '}
                    {new Date(version.createdAt).toLocaleString('zh-CN')}
                  </span>
                  {version.publishedAt ? (
                    <span className="text-xs text-muted-foreground">
                      发布人 {version.publishedByName ?? '—'} ·{' '}
                      {new Date(version.publishedAt).toLocaleString('zh-CN')}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="rounded-md border px-2.5 py-1 text-xs"
                    onClick={() =>
                      void run(async () => {
                        const body = await post({
                          action: 'course-version-get',
                          courseId,
                          versionId: version.id,
                        });
                        setSelected(body.version as CourseVersionDetail);
                      })
                    }
                  >
                    查看
                  </button>
                  {version.status === 'draft' ? (
                    <button
                      type="button"
                      disabled={busy}
                      className="rounded-md border px-2.5 py-1 text-xs disabled:opacity-50"
                      onClick={() =>
                        void run(async () => {
                          await post({
                            action: 'course-version-publish',
                            courseId,
                            versionId: version.id,
                          });
                          await loadVersions(courseId);
                        })
                      }
                    >
                      发布此版本
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {selected ? (
            <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3 text-sm">
              <p className="font-medium">
                v{selected.version} 快照 · {selected.snapshot.chapters.length} 章 ·{' '}
                {selected.snapshot.lessons.length} 节课
              </p>
              <p className="text-xs text-muted-foreground">
                课程：{selected.snapshot.course.title} · 团队 {selected.snapshot.team.length} 人 ·
                捕获于 {new Date(selected.snapshot.capturedAt).toLocaleString('zh-CN')}
              </p>
              <p className="text-xs">
                章节：{selected.snapshot.chapters.map((chapter) => chapter.title).join(' / ') || '无'}
              </p>
              <p className="text-xs">
                课件：
                {selected.snapshot.lessons
                  .map((lesson) => `${lesson.title}（${lesson.className}）`)
                  .join(' / ') || '无'}
              </p>
              <p className="text-xs">
                团队：
                {selected.snapshot.team
                  .map((member) => `${member.name}（${member.role}）`)
                  .join(' / ') || '无'}
              </p>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
