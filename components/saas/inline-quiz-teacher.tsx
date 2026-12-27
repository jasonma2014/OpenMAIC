'use client';

import { useEffect, useRef, useState } from 'react';
import { InlineQuizDeadline } from './inline-quiz-deadline';
import { InlineQuizHistory } from './inline-quiz-history';
import { Button } from '@/components/ui/button';
import type { InlineQuizAnalysis } from '@/lib/saas/inline-quiz-analysis';
import type { InlineQuestion, RoundStatus } from '@/lib/saas/inline-quiz-model';
import { requestQuiz, type ActiveQuizRound } from './inline-quiz-client';

type Draft = { revision: number; question: InlineQuestion | null; needsReview?: boolean };
type Offering = { id: string; className: string; enrolledCount: number };
type Round = {
  id: string;
  sceneId: string;
  version: number;
  status: RoundStatus;
  origin: 'formal' | 'test_student';
  deadline: string;
  serverNow?: string;
  question?: InlineQuestion;
  rosterChanged?: boolean;
  voidedAt?: string | null;
  voidedByName?: string | null;
  progress: { submitted: number; eligible: number };
  statistics?: {
    eligible: number;
    submitted: number;
    unanswered: number;
    participation: number | null;
    accuracy: number | null;
    distribution: { id: string; label: string; count: number; percent: number | null }[];
  };
};

const percent = (value: number | null | undefined) =>
  value === null || value === undefined ? '暂无作答' : `${value}%`;

const blankQuestion: InlineQuestion = {
  prompt: '',
  options: [
    { id: 'a', label: '' },
    { id: 'b', label: '' },
  ],
  correctOptionId: '',
  explanation: '',
};

export function InlineQuizTeacher({
  stageId,
  sceneId,
  onActiveRoundChange,
  navigate,
}: {
  stageId: string;
  sceneId: string;
  onActiveRoundChange: (round: ActiveQuizRound | null) => void;
  navigate: (id: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  const [recovering, setRecovering] = useState(true);
  const [activeOfferingIds, setActiveOfferingIds] = useState<string[]>([]);
  const [offerings, setOfferings] = useState<Offering[]>([]);
  const [offeringId, setOfferingId] = useState('');
  const [round, setRound] = useState<Round | null>(null);
  const [error, setError] = useState('');
  const [origin, setOrigin] = useState<'formal' | 'test_student'>('formal');
  const [pending, setPending] = useState(false);
  const [reason, setReason] = useState('');
  const requestId = useRef<{ payload: string; id: string } | null>(null);
  const pollGeneration = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    async function restore() {
      try {
        const { offeringIds } = await requestQuiz<{ offeringIds: string[] }>(
          { action: 'active-offerings', stageId },
          controller.signal,
        );
        if (controller.signal.aborted || !offeringIds.length) return;
        const result = await requestQuiz<{ offerings: Offering[] }>(
          { action: 'offerings', stageId },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setOfferings(result.offerings);
        setActiveOfferingIds(offeringIds);
        if (offeringIds.length === 1) setOfferingId(offeringIds[0]);
        setVisible(true);
      } catch {
        // The pane stays available for a manual retry when discovery is offline.
      } finally {
        if (!controller.signal.aborted) setRecovering(false);
      }
    }
    void restore();
    return () => controller.abort();
  }, [stageId]);

  async function openPanel() {
    setVisible(true);
    setError('');
    try {
      const result = await requestQuiz<{ offerings: Offering[] }>({ action: 'offerings', stageId });
      setOfferings(result.offerings);
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  useEffect(() => {
    if (!offeringId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    async function poll() {
      if (polling || controller.signal.aborted) return;
      polling = true;
      const generation = pollGeneration.current;
      try {
        const { round: result } = await requestQuiz<{ round: Round | null }>(
          { action: 'current', teacher: true, stageId, offeringId },
          controller.signal,
        );
        if (!controller.signal.aborted && generation === pollGeneration.current) {
          setRound(result);
          setError('');
          setActiveOfferingIds((previous) =>
            result?.status === 'OPEN'
              ? previous.includes(offeringId)
                ? previous
                : [...previous, offeringId]
              : previous.filter((id) => id !== offeringId),
          );
        }
      } catch {
        if (!controller.signal.aborted) setError('无法刷新课堂状态，正在重连。');
      } finally {
        polling = false;
        if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
      }
    }
    const refresh = () => {
      clearTimeout(timer);
      void poll();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [offeringId, stageId]);

  useEffect(() => {
    onActiveRoundChange(round?.status === 'OPEN' ? { id: round.id, version: round.version } : null);
    return () => onActiveRoundChange(null);
  }, [round, onActiveRoundChange]);

  async function act(operation: () => Promise<unknown>) {
    if (!offeringId || pending) return;
    pollGeneration.current += 1;
    setPending(true);
    setError('');
    try {
      await operation();
      const result = await requestQuiz<{ round: Round | null }>({
        action: 'current',
        teacher: true,
        stageId,
        offeringId,
      });
      pollGeneration.current += 1;
      setRound(result.round);
      setActiveOfferingIds((previous) =>
        result.round?.status === 'OPEN'
          ? previous.includes(offeringId)
            ? previous
            : [...previous, offeringId]
          : previous.filter((id) => id !== offeringId),
      );
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  const selectedClass = offerings.find(({ id }) => id === offeringId);
  return (
    <section
      aria-label="教师互动答题"
      className="max-h-[48%] shrink-0 overflow-auto border-t bg-background px-3 py-2"
    >
      {!visible ? (
        <Button size="sm" variant="outline" disabled={recovering} onClick={() => void openPanel()}>
          互动答题
        </Button>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm">
              授课班级{' '}
              <select
                value={offeringId}
                disabled={pending || round?.status === 'OPEN'}
                onChange={(event) => {
                  const next = event.target.value;
                  if (
                    offeringId &&
                    next &&
                    next !== offeringId &&
                    !window.confirm('切换到另一个班级？当前班级的答题状态不会改变。')
                  )
                    return;
                  setRound(null);
                  setOfferingId(next);
                }}
                className="rounded border bg-background p-1"
              >
                <option value="">请选择班级</option>
                {offerings.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.className}（{item.enrolledCount} 人）
                    {activeOfferingIds.includes(item.id) ? ' · 有进行中的答题轮次' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <input
                type="checkbox"
                checked={origin === 'test_student'}
                disabled={pending || round?.status === 'OPEN'}
                onChange={(event) => setOrigin(event.target.checked ? 'test_student' : 'formal')}
              />{' '}
              测试轮次
            </label>
            {round?.status !== 'OPEN' && (
              <Button size="sm" variant="ghost" onClick={() => setVisible(false)}>
                收起
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {round && (
            <div className="my-2 space-y-1 text-sm">
              <p role="status">
                {round.origin === 'test_student' && '测试数据 · '}
                {
                  { OPEN: '作答中', CLOSED: '已收题', REVEALED: '已公布', VOID: '已作废' }[
                    round.status
                  ]
                }
                {' · 已提交 '}
                {round.progress.submitted}/{round.progress.eligible}
              </p>
              {round.status === 'OPEN' && (
                <InlineQuizDeadline deadline={round.deadline} serverNow={round.serverNow} />
              )}
              {round.rosterChanged && (
                <p role="note" className="text-xs text-amber-700 dark:text-amber-400">
                  名单有变化，统计仍以发题时在册名单为准。
                </p>
              )}
              {round.status === 'VOID' && (
                <p className="text-xs text-muted-foreground">
                  作废记录
                  {round.voidedByName ? ` · ${round.voidedByName}` : ''}
                  {round.voidedAt ? ` · ${new Date(round.voidedAt).toLocaleString('zh-CN')}` : ''}
                </p>
              )}
              {round.sceneId !== sceneId && (
                <Button size="sm" variant="outline" onClick={() => navigate(round.sceneId)}>
                  返回题目页
                </Button>
              )}
              {round.statistics && (
                <div>
                  <p>
                    提交率 {percent(round.statistics.participation)} · 正确率{' '}
                    {percent(round.statistics.accuracy)} · 未答 {round.statistics.unanswered} 人
                  </p>
                  <ul>
                    {round.statistics.distribution.map((option) => (
                      <li key={option.id}>
                        {option.label} · {option.count} 人 · {percent(option.percent)}
                        {round.status === 'REVEALED' &&
                        option.id === round.question?.correctOptionId
                          ? '（正确答案）'
                          : ''}
                      </li>
                    ))}
                  </ul>
                  {round.status === 'REVEALED' && round.question?.correctOptionId && (
                    <p>
                      正确答案 ·{' '}
                      {round.question.options.find(
                        ({ id }) => id === round.question?.correctOptionId,
                      )?.label ?? ''}
                      {round.question.explanation ? ` · 解析：${round.question.explanation}` : ''}
                    </p>
                  )}
                </div>
              )}
              {round.statistics && <InlineQuizAnalysisPanel key={round.id} roundId={round.id} />}
              <div className="flex flex-wrap gap-2">
                {round.status === 'OPEN' && (
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() =>
                      void act(() =>
                        requestQuiz({
                          action: 'transition',
                          roundId: round.id,
                          operation: 'close',
                          version: round.version,
                        }),
                      )
                    }
                  >
                    收题
                  </Button>
                )}
                {round.status === 'CLOSED' && (
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() =>
                      void act(() =>
                        requestQuiz({
                          action: 'transition',
                          roundId: round.id,
                          operation: 'reveal',
                          version: round.version,
                        }),
                      )
                    }
                  >
                    公布答案
                  </Button>
                )}
                {round.status !== 'VOID' && (
                  <>
                    <input
                      aria-label="作废原因"
                      placeholder="作废原因"
                      className="rounded border bg-background px-2"
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || !reason.trim()}
                      onClick={() =>
                        void act(() =>
                          requestQuiz({
                            action: 'transition',
                            roundId: round.id,
                            operation: 'void',
                            version: round.version,
                            reason,
                          }),
                        )
                      }
                    >
                      作废本轮
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}
          {offeringId && (
            <InlineQuizHistory key={offeringId} stageId={stageId} offeringId={offeringId} />
          )}
          <details className="mt-2 rounded border p-2">
            <summary className="cursor-pointer text-sm font-medium">编辑本页题目（含答案）</summary>
            <InlineQuizDraftEditor
              key={sceneId}
              stageId={stageId}
              sceneId={sceneId}
              launchLabel={
                selectedClass
                  ? `发给${selectedClass.className} · ${selectedClass.enrolledCount} 人`
                  : ''
              }
              disableLaunch={pending || round?.status === 'OPEN'}
              launch={(revision) =>
                void act(async () => {
                  const payload = {
                    action: 'open',
                    stageId,
                    sceneId,
                    revision,
                    offeringId,
                    origin,
                  };
                  const serialized = JSON.stringify(payload);
                  if (requestId.current?.payload !== serialized) {
                    requestId.current = { payload: serialized, id: crypto.randomUUID() };
                  }
                  await requestQuiz({ ...payload, requestId: requestId.current.id });
                  requestId.current = null;
                })
              }
            />
          </details>
        </>
      )}
    </section>
  );
}

export function InlineQuizDraftEditor({
  stageId,
  sceneId,
  launchLabel,
  disableLaunch,
  launch,
}: {
  stageId: string;
  sceneId: string;
  launchLabel?: string;
  disableLaunch?: boolean;
  launch?: (revision: number) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>();
  const [pageVersion, setPageVersion] = useState('');
  const [question, setQuestion] = useState(blankQuestion);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [unbound, setUnbound] = useState<{ sceneId: string; revision: number; prompt: string }[]>();
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    requestQuiz<{ draft: Draft | null; pageVersion: string }>(
      { action: 'draft', stageId, sceneId },
      controller.signal,
    )
      .then(({ draft: saved, pageVersion: version }) => {
        if (controller.signal.aborted) return;
        setDraft(saved);
        setPageVersion(version);
        setQuestion(saved?.question ?? blankQuestion);
        setError('');
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [stageId, sceneId, reloadKey]);

  const saved =
    !!draft?.question &&
    !draft.needsReview &&
    JSON.stringify(question) === JSON.stringify(draft.question);
  async function removeQuestion() {
    if (!draft?.question || saving) return;
    if (!window.confirm('移除本页题目？已有课堂轮次及作答记录会保留。')) return;
    setSaving(true);
    setError('');
    try {
      const result = await requestQuiz<Draft>({
        action: 'remove',
        pageVersion,
        stageId,
        sceneId,
        revision: draft.revision,
      });
      setDraft(result);
      setQuestion(blankQuestion);
      setPreviewing(false);
      setPreview('');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function loadUnbound() {
    setSaving(true);
    setError('');
    try {
      const result = await requestQuiz<{ questions: NonNullable<typeof unbound> }>({
        action: 'unbound',
        stageId,
      });
      setUnbound(result.questions);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function rebind(source: NonNullable<typeof unbound>[number]) {
    if (draft?.question || draft === undefined || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await requestQuiz<Draft>({
        action: 'rebind',
        stageId,
        sceneId,
        pageVersion,
        revision: draft?.revision ?? 0,
        sourceSceneId: source.sceneId,
        sourceRevision: source.revision,
      });
      setDraft(result);
      setQuestion(result.question ?? blankQuestion);
      setUnbound(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const field = 'w-full rounded border bg-background px-2 py-1 text-sm';
  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || draft === undefined) return;
        setSaving(true);
        setError('');
        try {
          const result = await requestQuiz<Draft>({
            action: 'save',
            pageVersion,
            stageId,
            sceneId,
            revision: draft?.revision ?? 0,
            question,
          });
          setDraft(result);
          setQuestion(result.question ?? blankQuestion);
        } catch (failure) {
          setError((failure as Error).message);
        } finally {
          setSaving(false);
        }
      }}
    >
      {error && (
        <div className="space-y-1">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => {
              setError('');
              setReloadKey((key) => key + 1);
            }}
          >
            重新载入最新题目
          </Button>
        </div>
      )}
      {draft?.needsReview && <p className="text-sm">本页有变动，请复核并保存题目。</p>}
      {draft !== undefined && !draft?.question && (
        <div className="space-y-1 text-sm">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => void loadUnbound()}
          >
            查找待重新绑定的题目
          </Button>
          {unbound?.length === 0 && <p>没有失去原页的题目。</p>}
          {unbound?.map((item) => (
            <div key={item.sceneId} className="flex items-center justify-between gap-2">
              <span>{item.prompt}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => void rebind(item)}
              >
                绑定到本页
              </Button>
            </div>
          ))}
        </div>
      )}
      <fieldset className="space-y-1" disabled={saving || draft === undefined}>
        <legend className="text-sm font-medium">本页题目</legend>
        <textarea
          aria-label="题干"
          placeholder="题干"
          className={field}
          maxLength={500}
          value={question.prompt}
          onChange={(event) => setQuestion({ ...question, prompt: event.target.value })}
          required
        />
        {question.options.map((option, index) => (
          <div key={option.id} className="flex items-center gap-2">
            <input
              type="radio"
              aria-label={`选项 ${index + 1} 为正确答案`}
              name="correct-option"
              required
              checked={question.correctOptionId === option.id}
              onChange={() => setQuestion({ ...question, correctOptionId: option.id })}
            />
            <input
              aria-label={`选项 ${index + 1}`}
              placeholder={`选项 ${index + 1}`}
              className={field}
              maxLength={200}
              required
              value={option.label}
              onChange={(event) =>
                setQuestion({
                  ...question,
                  options: question.options.map((item) =>
                    item.id === option.id ? { ...item, label: event.target.value } : item,
                  ),
                })
              }
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`上移选项 ${index + 1}`}
              disabled={index === 0}
              onClick={() => {
                const options = [...question.options];
                [options[index - 1], options[index]] = [options[index], options[index - 1]];
                setQuestion({ ...question, options });
              }}
            >
              上移
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={question.options.length <= 2}
              onClick={() =>
                setQuestion({
                  ...question,
                  options: question.options.filter((item) => item.id !== option.id),
                  correctOptionId:
                    question.correctOptionId === option.id ? '' : question.correctOptionId,
                })
              }
            >
              移除
            </Button>
          </div>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={question.options.length >= 6}
          onClick={() =>
            setQuestion({
              ...question,
              options: [...question.options, { id: crypto.randomUUID(), label: '' }],
            })
          }
        >
          添加选项
        </Button>
        <textarea
          aria-label="解析"
          placeholder="解析（选填）"
          className={field}
          maxLength={1000}
          value={question.explanation}
          onChange={(event) => setQuestion({ ...question, explanation: event.target.value })}
        />
        <div className="flex gap-2">
          <Button type="submit" size="sm">
            保存题目
          </Button>
          {draft?.question && (
            <Button type="button" size="sm" variant="outline" onClick={() => void removeQuestion()}>
              移除本页题目
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!saved}
            onClick={() => {
              setPreview('');
              setPreviewing(!previewing);
            }}
          >
            {previewing ? '退出试答' : '教师试答'}
          </Button>
          {launchLabel && (
            <Button
              type="button"
              size="sm"
              disabled={!saved || disableLaunch}
              onClick={() => draft && launch?.(draft.revision)}
            >
              {launchLabel}
            </Button>
          )}
        </div>
      </fieldset>
      {previewing && saved && (
        <div className="space-y-1 rounded border p-2 text-sm">
          <p>教师预览 · 不计入正式统计</p>
          <p>{question.prompt}</p>
          {question.options.map((option) => (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mr-1"
              key={option.id}
              onClick={() => setPreview(option.id)}
            >
              {option.label}
            </Button>
          ))}
          {preview && (
            <p role="status">
              {preview === question.correctOptionId ? '回答正确' : '回答错误'}{' '}
              {question.explanation}
            </p>
          )}
        </div>
      )}
    </form>
  );
}

function InlineQuizAnalysisPanel({ roundId }: { roundId: string }) {
  const [draft, setDraft] = useState<InlineQuizAnalysis | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  async function generate() {
    setPending(true);
    setMessage('');
    try {
      const result = await requestQuiz<{ draft: InlineQuizAnalysis | null; reason: string | null }>(
        {
          action: 'analyze',
          roundId,
        },
      );
      setDraft(result.draft);
      if (!result.draft) {
        setMessage(
          result.reason === 'INSUFFICIENT_EVIDENCE'
            ? '作答样本或课件依据不足，请参考选项分布。'
            : '暂时无法生成错因分析，请参考选项分布。',
        );
      }
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setPending(false);
    }
  }
  if (!draft)
    return (
      <div className="space-y-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => void generate()}
        >
          {pending ? '正在分析…' : '生成 AI 错因分析'}
        </Button>
        {message && <p role="status">{message}</p>}
      </div>
    );
  return (
    <div className="space-y-1 rounded border p-2">
      <p>AI 推测，供教师复核</p>
      <label className="block">
        可能原因
        <textarea
          className="block w-full rounded border bg-background p-1"
          value={draft.possibleCause}
          onChange={(event) => setDraft({ ...draft, possibleCause: event.target.value })}
        />
      </label>
      <p>课件依据 · {draft.evidence}</p>
      <label className="block">
        复讲建议
        <textarea
          className="block w-full rounded border bg-background p-1"
          value={draft.reteachingSuggestion}
          onChange={(event) => setDraft({ ...draft, reteachingSuggestion: event.target.value })}
        />
      </label>
      <Button type="button" size="sm" variant="outline" onClick={() => setDraft(null)}>
        舍弃分析
      </Button>
    </div>
  );
}
