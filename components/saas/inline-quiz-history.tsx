'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { requestQuiz } from './inline-quiz-client';
import type { RoundStatus } from '@/lib/saas/inline-quiz-model';

type Origin = 'formal' | 'test_student';
type Item = { id: string; prompt: string; status: RoundStatus; openedAt: string };
type History = { rounds: Item[]; nextOffset: number | null };
type Detail = {
  id: string;
  status: RoundStatus;
  question: {
    prompt: string;
    options: { id: string; label: string }[];
    correctOptionId?: string;
    explanation?: string;
  };
  revealedAt?: string | null;
  voidReason?: string | null;
  voidedAt?: string | null;
  voidedByName?: string | null;
  rosterChanged?: boolean;
  statistics?: {
    eligible: number;
    submitted: number;
    unanswered: number;
    participation: number | null;
    accuracy: number | null;
    distribution: { id: string; label: string; count: number; percent: number | null }[];
  };
};

const statuses: Record<RoundStatus, string> = {
  OPEN: '作答中',
  CLOSED: '已收题',
  REVEALED: '已公布',
  VOID: '已作废',
};

const percent = (value: number | null) => (value === null ? '暂无作答' : `${value}%`);

export function InlineQuizHistory({
  stageId,
  offeringId,
}: {
  stageId: string;
  offeringId: string;
}) {
  const [origin, setOrigin] = useState<Origin>('formal');
  const [history, setHistory] = useState<History>();
  const [offset, setOffset] = useState(0);
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load(pageOffset: number, source: Origin) {
    setBusy(true);
    setError('');
    setDetail(undefined);
    try {
      const result = await requestQuiz<History>({
        action: 'history',
        stageId,
        offeringId,
        origin: source,
        offset: pageOffset,
      });
      setOrigin(source);
      setOffset(pageOffset);
      setHistory(result);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className="mt-2 rounded border p-2 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open && !busy && !history) void load(0, origin);
      }}
    >
      <summary className="cursor-pointer font-medium">课堂答题历史</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label>
          数据范围{' '}
          <select
            className="rounded border bg-background p-1"
            disabled={busy}
            value={origin}
            onChange={(event) => void load(0, event.target.value as Origin)}
          >
            <option value="formal">正式课堂</option>
            <option value="test_student">测试数据</option>
          </select>
        </label>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void load(offset, origin)}
        >
          刷新历史
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {history && history.rounds.length === 0 && <p>暂无轮次。</p>}
      <ul className="mt-2 space-y-1">
        {history?.rounds.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="text-left underline"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setDetail(undefined);
                setError('');
                try {
                  const result = await requestQuiz<{ round: Detail }>({
                    action: 'round',
                    roundId: item.id,
                    teacher: true,
                  });
                  setDetail(result.round);
                } catch (failure) {
                  setError((failure as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {new Date(item.openedAt).toLocaleString('zh-CN')} · {statuses[item.status]} ·{' '}
              {item.prompt}
            </button>
          </li>
        ))}
      </ul>
      {history && (
        <div className="my-2 flex gap-2">
          {offset > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void load(Math.max(0, offset - 20), origin)}
            >
              上一页
            </Button>
          )}
          {history.nextOffset !== null && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void load(history.nextOffset ?? 0, origin)}
            >
              下一页
            </Button>
          )}
        </div>
      )}
      {detail && (
        <section aria-label="历史轮次详情" className="space-y-1 rounded border p-2">
          <p className="font-medium">{detail.question.prompt}</p>
          <p>{statuses[detail.status]}</p>
          {detail.voidReason && <p>作废原因 · {detail.voidReason}</p>}
          {detail.status === 'VOID' && (detail.voidedByName || detail.voidedAt) && (
            <p>
              作废记录
              {detail.voidedByName ? ` · ${detail.voidedByName}` : ''}
              {detail.voidedAt ? ` · ${new Date(detail.voidedAt).toLocaleString('zh-CN')}` : ''}
            </p>
          )}
          {detail.revealedAt && (
            <p>公布时间 · {new Date(detail.revealedAt).toLocaleString('zh-CN')}</p>
          )}
          {detail.rosterChanged && <p>名单有变化，统计仍以发题时在册名单为准。</p>}
          <ul>
            {detail.question.options.map((option) => (
              <li key={option.id}>
                {option.label}
                {option.id === detail.question.correctOptionId ? '（正确答案）' : ''}
              </li>
            ))}
          </ul>
          {detail.question.explanation && <p>{detail.question.explanation}</p>}
          {detail.statistics && (
            <>
              <p>
                已提交 {detail.statistics.submitted}/{detail.statistics.eligible} · 未答{' '}
                {detail.statistics.unanswered} 人
              </p>
              <p>
                提交率 {percent(detail.statistics.participation)} · 正确率{' '}
                {percent(detail.statistics.accuracy)}
              </p>
              <ul>
                {detail.statistics.distribution.map((item) => (
                  <li key={item.id}>
                    {item.label} · {item.count} 人 · {percent(item.percent)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </details>
  );
}
