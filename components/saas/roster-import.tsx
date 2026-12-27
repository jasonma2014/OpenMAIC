'use client';

import { useEffect, useState } from 'react';

interface Course {
  id: string;
  title: string;
}

interface Offering {
  id: string;
  className: string;
}

interface ImportResult {
  created: Array<{ line: number; email: string; invitePath: string }>;
  skipped: Array<{ line: number; email: string; reason: string }>;
  errors: Array<{ line: number; reason: string }>;
}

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

/** U16-d: opens a whole class from a pasted roster, one line per student. */
export function RosterImport({ onImported }: { onImported?: () => void }) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [offerings, setOfferings] = useState<Offering[]>([]);
  const [courseId, setCourseId] = useState('');
  const [offeringId, setOfferingId] = useState('');
  const [csv, setCsv] = useState('email,name\n');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    void post({ action: 'course-list' })
      .then((body) => {
        setCourses((body.courses as Course[]) ?? []);
      })
      .catch(() => setCourses([]));
  }, []);

  useEffect(() => {
    if (!courseId) return setOfferings([]);
    void post({ action: 'offering-list', courseId })
      .then((body) => {
        setOfferings((body.offerings as Offering[]) ?? []);
      })
      .catch(() => setOfferings([]));
    return () => setOfferings([]);
  }, [courseId]);

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="font-medium">导入学生名册</h2>
      <p className="text-sm text-muted-foreground">
        每行一位学生，格式：邮箱,姓名。系统会为每位学生开通账号并把链接一次性显示出来，由你转发给学生。
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          课程
          <select
            aria-label="要导入的课程"
            className="mt-1 w-full rounded-lg border px-3 py-2"
            value={courseId}
            onChange={(event) => {
              setCourseId(event.target.value);
              setOfferingId('');
            }}
          >
            <option value="">请选择课程</option>
            {courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.title}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          教学班
          <select
            aria-label="要导入的教学班"
            className="mt-1 w-full rounded-lg border px-3 py-2"
            value={offeringId}
            onChange={(event) => setOfferingId(event.target.value)}
          >
            <option value="">请选择教学班</option>
            {offerings.map((offering) => (
              <option key={offering.id} value={offering.id}>
                {offering.className}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="block text-sm">
        名册（CSV）
        <textarea
          aria-label="学生名册"
          className="mt-1 h-28 w-full rounded-lg border px-3 py-2 font-mono text-xs"
          value={csv}
          onChange={(event) => setCsv(event.target.value)}
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        className="rounded-lg border px-4 py-2 text-sm"
        disabled={pending || !offeringId || !csv.trim()}
        onClick={async () => {
          setPending(true);
          setError('');
          try {
            const body = await post({ action: 'import-roster', offeringId, csv });
            setResult(body as unknown as ImportResult);
            // The member list above is fetched by the desk; refresh it so the
            // newly opened students appear without a manual reload.
            if ((body.created as unknown[])?.length) onImported?.();
          } catch (err) {
            setError(err instanceof Error ? err.message : '导入失败');
            setResult(null);
          } finally {
            setPending(false);
          }
        }}
      >
        {pending ? '正在开通…' : '导入并开通账号'}
      </button>
      {result ? (
        <div className="space-y-2 text-sm">
          <p>
            已开通 {result.created.length} 人，跳过 {result.skipped.length} 人，失败{' '}
            {result.errors.length} 行。
          </p>
          {result.created.length > 0 ? (
            <ul className="space-y-1">
              {result.created.map((row) => (
                <li key={row.invitePath}>
                  {row.email}：<code className="break-all">{row.invitePath}</code>
                </li>
              ))}
            </ul>
          ) : null}
          {result.errors.length > 0 || result.skipped.length > 0 ? (
            <ul className="text-xs text-muted-foreground">
              {result.errors.map((row) => (
                <li key={`e-${row.line}`}>
                  第 {row.line} 行：{row.reason}
                </li>
              ))}
              {result.skipped.map((row) => (
                <li key={`s-${row.line}`}>
                  第 {row.line} 行：{row.email} {row.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
