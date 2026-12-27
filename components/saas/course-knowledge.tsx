'use client';

import { useSchoolWorkspace } from './workspace-context';
import { useCallback, useEffect, useState } from 'react';

interface Course {
  role: string;
  id: string;
  title: string;
}
interface Point {
  id: string;
  courseId: string;
  title: string;
  summary: string;
  sourceRef: string;
  orderIndex?: number;
  status: 'draft' | 'approved';
  kind: 'knowledge' | 'objective' | 'question' | 'ideological';
  standardAnswer: string;
}
interface Coverage {
  objectives: { objectiveId: string; title: string; pointIds: string[] }[];
  uncoveredPointIds: string[];
}
interface Edge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'prerequisite' | 'contains' | 'related';
  status: 'draft' | 'approved';
}
interface PointResource {
  stageId: string;
  title: string;
}

const KIND_LABELS = { prerequisite: '先修', contains: '包含', related: '相关' } as const;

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
 * U06-b: the teacher's view of a course's knowledge points.
 *
 * Everything AI suggests arrives as `draft`; only an explicit “通过审查” makes
 * it `approved`, and the list says which is which, so a generated graph can
 * never be mistaken for a reviewed one.
 */
export function CourseKnowledge() {
  const { desk } = useSchoolWorkspace();
  const [teacher, setTeacher] = useState('');
  const [feedback, setFeedback] = useState('');
  const admin = desk?.role === 'org_admin';
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [courseId, setCourseId] = useState('');
  const [points, setPoints] = useState<Point[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [title, setTitle] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [kind, setKind] = useState<Point['kind']>('knowledge');
  const [standardAnswer, setStandardAnswer] = useState('');
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [ideological, setIdeological] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [edgeKind, setEdgeKind] = useState<Edge['kind']>('prerequisite');
  const [mergeFrom, setMergeFrom] = useState('');
  const [mergeInto, setMergeInto] = useState('');
  const [resources, setResources] = useState<Record<string, { stageId: string; title: string }[]>>(
    {},
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [material, setMaterial] = useState('');
  const [extractNote, setExtractNote] = useState('');

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const body = await post({ action: 'course-list' });
        if (active) {
          const available = (body.courses as Course[]) ?? [];
          setCourses(available);
          const selected = new URLSearchParams(window.location.search).get('course');
          if (available.some((c) => c.id === selected)) setCourseId(selected!);
          else if (selected) setError('指定课程不存在或你已失去访问权限，请重新选择课程。');
          else if (available.length === 1) setCourseId(available[0].id);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : '读取课程失败');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const load = useCallback(async (id: string) => {
    if (!id) return;
    const body = await post({ action: 'knowledge-list', courseId: id });
    setPoints((body.points as Point[]) ?? []);
    setEdges((body.edges as Edge[]) ?? []);
    setCoverage((body.coverage as Coverage) ?? null);
  }, []);

  useEffect(() => {
    if (!courseId) return;
    setError('');
    void load(courseId).catch((err) =>
      setError(err instanceof Error ? err.message : '读取知识点失败'),
    );
  }, [courseId, load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await load(courseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const nameOf = (id: string) => points.find((point) => point.id === id)?.title ?? id;

  const loadResources = async (pointId: string) => {
    const body = await post({ action: 'knowledge-resources', pointId });
    setResources((prev) => ({ ...prev, [pointId]: (body.resources as PointResource[]) ?? [] }));
  };

  const exportGraph = async () => {
    const body = await post({ action: 'knowledge-export', courseId });
    const blob = new Blob([JSON.stringify(body.graph, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'knowledge-graph.json';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const importGraph = async (file: File) => {
    const graph = JSON.parse(await file.text()) as unknown;
    const body = await post({ action: 'knowledge-import', courseId, graph });
    const imported = body.imported as {
      pointsCreated: number;
      pointsSkipped: number;
      edgesCreated: number;
      edgesSkipped: number;
    };
    setExtractNote(
      `导入：新增 ${imported.pointsCreated} 点 / ${imported.edgesCreated} 边，跳过 ${imported.pointsSkipped} 点 / ${imported.edgesSkipped} 边`,
    );
  };

  const KIND_LABELS_NODE = {
    objective: '目标',
    question: '问题',
    ideological: '思政',
  } as const;
  const KIND_BADGES_NODE = {
    objective: 'rounded-full bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700',
    question: 'rounded-full bg-rose-50 px-2 py-0.5 text-xs text-rose-700',
    ideological: 'rounded-full bg-teal-50 px-2 py-0.5 text-xs text-teal-700',
  } as const;

  if (!courses) {
    return error ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        正在读取课程…
      </p>
    );
  }

  if (!courses.length) {
    return (
      <div role="status" className="space-y-2 rounded-xl border border-dashed p-5 text-sm">
        <h2 className="font-medium">暂无可编辑的课程</h2>
        {admin ? (
          <p>本校还没有课程，请先建立课程，再添加教学团队成员。</p>
        ) : (
          <>
            <p>
              {desk?.classes.some((g) => g.adminUserId === desk.userId)
                ? '你已负责班级，但还没有加入课程教学团队。'
                : '当前账号尚未加入课程教学团队。'}
            </p>
            <p className="text-muted-foreground">
              请联系课程负责人或学校管理员，告知课程名和你的登录账号。管理员可在「知识点图谱」选择课程，点击「添加授课教师」。加入后刷新此页即可。
            </p>
          </>
        )}
        <button
          type="button"
          className="text-primary hover:underline"
          onClick={() => window.location.reload()}
        >
          刷新课程
        </button>
      </div>
    );
  }

  return (
    <section className="space-y-4 rounded-xl border p-4">
      <h2 className="font-medium">知识点图谱</h2>
      <p className="text-sm text-muted-foreground">
        知识点先以草稿加入，教师点“通过审查”后才计入正式图谱。关系两端必须在同一门课内。
      </p>
      <label className="block text-sm">
        课程
        <select
          aria-label="选择要编辑的课程"
          className="mt-1 w-full max-w-md rounded-lg border px-3 py-2"
          value={courseId}
          onChange={(event) => {
            setTeacher('');
            setFeedback('');
            setCourseId(event.target.value);
            const url = new URL(window.location.href);
            if (event.target.value) url.searchParams.set('course', event.target.value);
            else url.searchParams.delete('course');
            window.history.replaceState(window.history.state, '', url);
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

      {admin && courseId ? (
        <details className="rounded-lg border p-3 text-sm" key={courseId}>
          <summary className="cursor-pointer font-medium">添加授课教师</summary>
          {desk.members.some((m) => m.role === 'teacher') ? (
            <form
              className="mt-3 flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const course = courses.find((c) => c.id === courseId);
                const member = desk.members.find((m) => m.userId === teacher);
                if (
                  !member ||
                  !course ||
                  !window.confirm(
                    '将 ' +
                      member.name +
                      ' 加入《' +
                      course.title +
                      '》的教学团队？该教师将可编辑课程和图谱。',
                  )
                )
                  return;
                setFeedback('');
                void run(async () => {
                  const result = await post({
                    action: 'workspace-team',
                    courseId,
                    userId: teacher,
                  });
                  setFeedback(
                    result.added
                      ? '已加入课程教学团队，请老师刷新图谱页面。'
                      : '该成员已在教学团队中，原角色已保留。',
                  );
                });
              }}
            >
              <select
                required
                aria-label="本校教师"
                className="min-w-0 max-w-full rounded-lg border bg-background p-2"
                value={teacher}
                onChange={(e) => {
                  setTeacher(e.target.value);
                  setFeedback('');
                }}
              >
                <option value="">请选择本校教师</option>
                {desk.members
                  .filter((m) => m.role === 'teacher')
                  .map((m) => (
                    <option value={m.userId} key={m.userId}>
                      {m.name} · {m.email}
                    </option>
                  ))}
              </select>
              <button
                className="rounded-lg bg-primary px-3 py-2 text-primary-foreground"
                disabled={!teacher || busy}
              >
                加入教学团队
              </button>
            </form>
          ) : (
            <p className="mt-2">暂无可添加的教师，请先在成员管理中确认教师入校。</p>
          )}
          {feedback ? (
            <p role="status" className="mt-2">
              {feedback}
            </p>
          ) : null}
        </details>
      ) : null}
      {courses.find((c) => c.id === courseId)?.role === 'assistant' ? (
        <p role="status">你是这门课的助教，可以查看图谱。编辑权限请联系课程负责人。</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {courseId ? (
        <>
          <form
            className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await post({
                  action: 'knowledge-create',
                  courseId,
                  title,
                  sourceRef,
                  kind,
                  standardAnswer: kind === 'question' ? standardAnswer : undefined,
                });
                setTitle('');
                setSourceRef('');
                setStandardAnswer('');
              });
            }}
          >
            <input
              aria-label={
                kind === 'objective' ? '目标名称' : kind === 'question' ? '问题' : '知识点名称'
              }
              className="rounded-lg border px-3 py-2 text-sm"
              placeholder={
                kind === 'objective'
                  ? '教学目标'
                  : kind === 'question'
                    ? '问题（可带标准答案）'
                    : '知识点名称'
              }
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
            />
            {kind === 'question' ? (
              <input
                aria-label="标准答案"
                className="rounded-lg border px-3 py-2 text-sm"
                placeholder="标准答案（自评对照用）"
                value={standardAnswer}
                onChange={(event) => setStandardAnswer(event.target.value)}
              />
            ) : (
              <input
                aria-label="资料来源"
                className="rounded-lg border px-3 py-2 text-sm"
                placeholder="资料来源（可选）"
                value={sourceRef}
                onChange={(event) => setSourceRef(event.target.value)}
              />
            )}
            <select
              aria-label="节点类型"
              className="rounded-lg border px-3 py-2 text-sm"
              value={kind}
              onChange={(event) => setKind(event.target.value as Point['kind'])}
            >
              <option value="knowledge">知识点</option>
              <option value="objective">教学目标</option>
              <option value="question">问题</option>
              <option value="ideological">思政点</option>
            </select>
            <button
              type="submit"
              className="rounded-lg border px-3 py-2 text-sm"
              disabled={busy || !title.trim()}
            >
              添加
            </button>
          </form>

          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm">从资料抽取知识点（AI）</summary>
            <p className="mt-2 text-xs text-muted-foreground">
              粘贴课程资料的文字。抽取结果一律落为草稿，同名知识点会跳过，最多 30 个知识点、60
              条关系；知识点按资料里的教学顺序排列。AI 生成初稿，未经审核不构成教学承诺。
            </p>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={ideological}
                onChange={(event) => setIdeological(event.target.checked)}
              />
              提炼思政元素（科学精神、工程伦理、家国情怀等，逐条标注资料出处）
            </label>
            <textarea
              aria-label="用于抽取知识点的资料"
              className="mt-2 h-32 w-full rounded-lg border px-3 py-2 text-sm"
              placeholder="粘贴讲义、大纲或课本章节文字（20–20000 字）"
              value={material}
              onChange={(event) => setMaterial(event.target.value)}
            />
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                className="rounded-lg border px-3 py-1.5 text-sm"
                disabled={busy || material.trim().length < 20}
                onClick={() =>
                  void run(async () => {
                    const body = await post({
                      action: 'knowledge-extract',
                      courseId,
                      text: material,
                      kind: ideological ? 'ideological' : 'knowledge',
                    });
                    const skipped = Number(body.skipped ?? 0);
                    setExtractNote(
                      `新增 ${Number(body.created ?? 0)} 个知识点、${Number(body.edges ?? 0)} 条关系` +
                        (skipped > 0 ? `，跳过同名 ${skipped} 个` : ''),
                    );
                    setMaterial('');
                  })
                }
              >
                抽取
              </button>
              {extractNote ? (
                <span className="text-xs text-muted-foreground">{extractNote}</span>
              ) : null}
            </div>
          </details>

          {points.length === 0 ? (
            <p className="text-sm text-muted-foreground">这门课还没有知识点。</p>
          ) : (
            <ul className="space-y-2">
              {points
                .filter((point) => point.kind === 'knowledge')
                .map((point) => (
                  <li key={point.id} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <form
                        className="flex flex-1 gap-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const form = event.currentTarget;
                          const next = (form.elements.namedItem('pointTitle') as HTMLInputElement)
                            .value;
                          void run(() =>
                            post({ action: 'knowledge-update', pointId: point.id, title: next }),
                          );
                        }}
                      >
                        <input
                          name="pointTitle"
                          aria-label={`${point.title} 名称`}
                          defaultValue={point.title}
                          className="flex-1 rounded-lg border px-3 py-1.5 text-sm"
                        />
                        <button
                          type="submit"
                          className="rounded-lg border px-2 py-1 text-xs"
                          disabled={busy}
                        >
                          改名
                        </button>
                      </form>
                      {typeof point.orderIndex === 'number' ? (
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                          顺序 {point.orderIndex + 1}
                        </span>
                      ) : null}
                      <span
                        className={
                          point.status === 'approved'
                            ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700'
                            : 'rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800'
                        }
                      >
                        {point.status === 'approved' ? '已审查' : '草稿'}
                      </span>
                      {point.status === 'draft' ? (
                        <button
                          type="button"
                          className="rounded-lg border px-2 py-1 text-xs"
                          disabled={busy}
                          onClick={() =>
                            void run(() =>
                              post({
                                action: 'knowledge-update',
                                pointId: point.id,
                                status: 'approved',
                              }),
                            )
                          }
                        >
                          通过审查
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="rounded-lg border px-2 py-1 text-xs"
                        disabled={busy}
                        onClick={() =>
                          void run(() => post({ action: 'knowledge-delete', pointId: point.id }))
                        }
                      >
                        删除
                      </button>
                    </div>
                    {point.sourceRef ? (
                      <p className="mt-1 text-xs text-muted-foreground">来源：{point.sourceRef}</p>
                    ) : null}
                    <details
                      onToggle={(event) => {
                        if (
                          (event.currentTarget as HTMLDetailsElement).open &&
                          !resources[point.id]
                        ) {
                          void loadResources(point.id).catch(() => undefined);
                        }
                      }}
                    >
                      <summary className="mt-1 cursor-pointer text-xs text-muted-foreground">
                        关联课件与资源
                      </summary>
                      {(resources[point.id] ?? []).length > 0 ? (
                        <ul className="mt-1 space-y-1 text-xs">
                          {resources[point.id].map((resource) => (
                            <li key={resource.stageId}>
                              <a
                                className="text-blue-700 underline"
                                href={`/classroom/${resource.stageId}`}
                              >
                                {resource.title}
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-xs text-muted-foreground">
                          没有关联的课件。可在课件映射里把这个知识点连到课件。
                        </p>
                      )}
                    </details>
                  </li>
                ))}
            </ul>
          )}

          {coverage && coverage.objectives.length > 0 ? (
            <div className="rounded-lg border p-3">
              <p className="text-sm font-medium">教学目标覆盖</p>
              <ul className="mt-2 space-y-1 text-sm">
                {coverage.objectives.map((objective) => (
                  <li key={objective.objectiveId}>
                    {objective.title}
                    ：已关联 {objective.pointIds.length} 个知识点
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                {coverage.uncoveredPointIds.length > 0
                  ? `缺口：${coverage.uncoveredPointIds.length} 个知识点没有被任何目标覆盖（只统计已审核节点）。`
                  : '所有已审核知识点都被至少一个目标覆盖。'}
              </p>
            </div>
          ) : null}

          {points.some((point) => point.kind !== 'knowledge') ? (
            <div className="rounded-lg border p-3">
              <p className="text-sm font-medium">目标、问题与思政点</p>
              <ul className="mt-2 space-y-2 text-sm">
                {points
                  .filter(
                    (point): point is Point & { kind: 'objective' | 'question' | 'ideological' } =>
                      point.kind !== 'knowledge',
                  )
                  .map((point) => (
                    <li key={point.id} className="flex flex-wrap items-center gap-2">
                      <span className={KIND_BADGES_NODE[point.kind]}>
                        {KIND_LABELS_NODE[point.kind]}
                      </span>
                      <span>{point.title}</span>
                      <span
                        className={
                          point.status === 'approved'
                            ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700'
                            : 'rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800'
                        }
                      >
                        {point.status === 'approved' ? '已审查' : '草稿'}
                      </span>
                      {point.status === 'draft' ? (
                        <button
                          type="button"
                          className="rounded-lg border px-2 py-1 text-xs"
                          disabled={busy}
                          onClick={() =>
                            void run(() =>
                              post({
                                action: 'knowledge-update',
                                pointId: point.id,
                                status: 'approved',
                              }),
                            )
                          }
                        >
                          通过审查
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="rounded-lg border px-2 py-1 text-xs"
                        disabled={busy}
                        onClick={() =>
                          void run(() => post({ action: 'knowledge-delete', pointId: point.id }))
                        }
                      >
                        删除
                      </button>
                      {point.kind === 'ideological' && point.sourceRef ? (
                        <p className="w-full text-xs text-muted-foreground">
                          映射来源：{point.sourceRef}
                        </p>
                      ) : null}
                      {point.kind === 'question' && point.standardAnswer ? (
                        <p className="w-full text-xs text-muted-foreground">
                          标准答案：{point.standardAnswer}
                        </p>
                      ) : null}
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}

          <form
            className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await post({ action: 'knowledge-edge', courseId, fromId, toId, kind: edgeKind });
                setFromId('');
                setToId('');
              });
            }}
          >
            <select
              aria-label="关系起点"
              className="rounded-lg border px-3 py-2 text-sm"
              value={fromId}
              onChange={(event) => setFromId(event.target.value)}
              required
            >
              <option value="">起点知识点</option>
              {points.map((point) => (
                <option key={point.id} value={point.id}>
                  {point.title}
                </option>
              ))}
            </select>
            <select
              aria-label="关系终点"
              className="rounded-lg border px-3 py-2 text-sm"
              value={toId}
              onChange={(event) => setToId(event.target.value)}
              required
            >
              <option value="">终点知识点</option>
              {points.map((point) => (
                <option key={point.id} value={point.id}>
                  {point.title}
                </option>
              ))}
            </select>
            <select
              aria-label="关系类型"
              className="rounded-lg border px-3 py-2 text-sm"
              value={edgeKind}
              onChange={(event) => setEdgeKind(event.target.value as Edge['kind'])}
            >
              <option value="prerequisite">先修</option>
              <option value="contains">包含</option>
              <option value="related">相关</option>
            </select>
            <button
              type="submit"
              className="rounded-lg border px-3 py-2 text-sm"
              disabled={busy || !fromId || !toId}
            >
              添加关系
            </button>
          </form>

          {edges.length > 0 ? (
            <ul className="space-y-1 text-sm">
              {edges.map((edge) => (
                <li key={edge.id}>
                  {nameOf(edge.fromId)} → {nameOf(edge.toId)}（{KIND_LABELS[edge.kind]}）
                </li>
              ))}
            </ul>
          ) : points.length > 0 ? (
            <p className="text-sm text-muted-foreground">还没有知识点之间的关系。</p>
          ) : null}

          {points.length >= 2 ? (
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer text-sm">合并重复知识点</summary>{' '}
              <p className="mt-2 text-xs text-muted-foreground">
                同一概念多次抽取常有不同名字。合并后，被合并点的所有关系改接到保留点，空白的摘要与来源会被填补，此操作会写入操作记录且不可撤销。
              </p>
              <form
                className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    const body = await post({
                      action: 'knowledge-merge',
                      courseId,
                      fromId: mergeFrom,
                      intoId: mergeInto,
                    });
                    const merge = body.merge as { edgesMoved?: number; edgesDropped?: number };
                    setExtractNote(
                      `已合并：改接 ${merge.edgesMoved ?? 0} 条关系，丢弃 ${merge.edgesDropped ?? 0} 条重复/自环`,
                    );
                    setMergeFrom('');
                    setMergeInto('');
                  });
                }}
              >
                <select
                  aria-label="要被合并的知识点"
                  className="rounded-lg border px-3 py-2 text-sm"
                  value={mergeFrom}
                  onChange={(event) => setMergeFrom(event.target.value)}
                  required
                >
                  <option value="">被合并（将删除）</option>
                  {points.map((point) => (
                    <option key={point.id} value={point.id}>
                      {point.title}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="保留的知识点"
                  className="rounded-lg border px-3 py-2 text-sm"
                  value={mergeInto}
                  onChange={(event) => setMergeInto(event.target.value)}
                  required
                >
                  <option value="">保留（合并目标）</option>
                  {points
                    .filter((point) => point.id !== mergeFrom)
                    .map((point) => (
                      <option key={point.id} value={point.id}>
                        {point.title}
                      </option>
                    ))}
                </select>
                <button
                  type="submit"
                  className="rounded-lg border px-3 py-2 text-sm"
                  disabled={busy || !mergeFrom || !mergeInto || mergeFrom === mergeInto}
                >
                  合并
                </button>
              </form>
            </details>
          ) : null}

          {courseId ? (
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer text-sm">导出 / 导入图谱（JSON）</summary>
              <p className="mt-2 text-xs text-muted-foreground">
                导出含全部知识点与关系（按名称引用）；导入时同名知识点跳过，状态随文件保留，孤立关系会被拒并计入跳过数。
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="rounded-lg border px-3 py-1.5 text-sm"
                  disabled={busy || points.length === 0}
                  onClick={() => void run(exportGraph)}
                >
                  导出 JSON
                </button>
                <input
                  aria-label="导入图谱 JSON 文件"
                  type="file"
                  accept="application/json,.json"
                  className="text-sm"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void run(() => importGraph(file));
                  }}
                />
              </div>
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
