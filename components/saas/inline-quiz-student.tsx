'use client';

import { useEffect, useState } from 'react';
import { InlineQuizDeadline } from './inline-quiz-deadline';
import { requestQuiz } from './inline-quiz-client';
import { Button } from '@/components/ui/button';

type Receipt = { receipt_id: string; option_id: string };

type StudentRound = {
  id: string;
  sceneId: string;
  status: 'OPEN' | 'CLOSED' | 'REVEALED' | 'VOID';
  version: number;
  origin: 'formal' | 'test_student';
  deadline: string;
  serverNow?: string;
  voidReason: string | null;
  question: {
    prompt: string;
    options: { id: string; label: string }[];
    correctOptionId?: string;
    explanation?: string;
  };
  receipt: Receipt | null;
};

export function InlineQuizStudent({
  offeringId,
  stageId,
  sceneId,
  onNavigate,
}: {
  offeringId: string;
  stageId: string;
  sceneId: string | undefined;
  onNavigate: (sceneId: string) => void;
}) {
  const [round, setRound] = useState<StudentRound | null>(null);
  const [connectionError, setConnectionError] = useState(false);
  const [returnPage, setReturnPage] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    async function poll() {
      if (polling || controller.signal.aborted) return;
      polling = true;
      try {
        const result = await requestQuiz<{ round: StudentRound | null }>(
          { action: 'current', offeringId, stageId, teacher: false },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setRound((previous) =>
          result.round &&
          previous?.id === result.round.id &&
          previous.version > result.round.version
            ? previous
            : result.round,
        );
        setConnectionError(false);
      } catch {
        if (!controller.signal.aborted) setConnectionError(true);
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

  if (!round) return null;
  if (sceneId !== round.sceneId) {
    return (
      <div className="border-t bg-background px-3 py-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setReturnPage(sceneId);
            onNavigate(round.sceneId);
          }}
        >
          {round.status === 'OPEN' ? '前往互动题所在页' : '查看互动题所在页'}
        </Button>
      </div>
    );
  }

  return (
    <section
      aria-label="课件内互动答题"
      className="max-h-[42%] shrink-0 overflow-auto border-t bg-background px-4 py-3"
    >
      {connectionError && (
        <p role="status" className="text-sm">
          连接中断，正在重新获取课堂状态。
        </p>
      )}
      {round.origin === 'test_student' && <p className="text-sm">测试数据，不计入正式统计。</p>}
      {round.status === 'OPEN' && (
        <InlineQuizDeadline
          deadline={round.deadline}
          serverNow={round.serverNow}
          prefix="距收题"
        />
      )}
      <InlineAnswerForm
        key={round.id}
        round={round}
        offeringId={offeringId}
        stageId={stageId}
        disconnected={connectionError}
      />
      {returnPage && returnPage !== sceneId && (
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={() => {
            onNavigate(returnPage);
            setReturnPage(undefined);
          }}
        >
          返回先前页面
        </Button>
      )}
    </section>
  );
}

function InlineAnswerForm({
  round,
  offeringId,
  stageId,
  disconnected,
}: {
  round: StudentRound;
  offeringId: string;
  stageId: string;
  disconnected: boolean;
}) {
  const [selected, setSelected] = useState('');
  const [localReceipt, setLocalReceipt] = useState<Receipt | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const receipt = round.receipt ?? localReceipt;
  const isOpen = round.status === 'OPEN';
  const revealed = round.status === 'REVEALED';
  const voided = round.status === 'VOID';

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || receipt || !selected || disconnected || !isOpen) return;
    setPending(true);
    setError('');
    try {
      const result = await requestQuiz<{ receipt: Receipt }>({
        action: 'submit',
        roundId: round.id,
        optionId: selected,
      });
      setLocalReceipt(result.receipt);
    } catch (failure) {
      // The server may have committed the answer before the response was
      // lost. Check the student's own receipt before inviting a retry.
      setError('正在核对提交结果…');
      try {
        const { round: latest } = await requestQuiz<{ round: StudentRound | null }>({
          action: 'current',
          offeringId,
          stageId,
          teacher: false,
        });
        if (latest?.id === round.id && latest.receipt) {
          setLocalReceipt(latest.receipt);
          setError('');
        } else if (latest?.id === round.id && latest.status !== 'OPEN') {
          setError('未提交成功，已收题');
        } else {
          setError(failure instanceof Error && failure.message ? failure.message : '提交未确认，请重试');
        }
      } catch {
        setError('正在核对提交结果，网络恢复后请重试');
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <fieldset disabled={!isOpen || pending || !!receipt || disconnected} className="space-y-1">
        <legend className="font-medium">{round.question.prompt}</legend>
        {round.question.options.map((option) => (
          <label key={option.id} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={round.id}
              value={option.id}
              checked={(receipt?.option_id ?? selected) === option.id}
              onChange={() => setSelected(option.id)}
            />
            {option.label}
            {revealed && option.id === round.question.correctOptionId && <span>（正确答案）</span>}
          </label>
        ))}
      </fieldset>
      {isOpen && !receipt && (
        <Button size="sm" className="mt-2" disabled={!selected || pending || disconnected}>
          {pending ? '提交中…' : '提交答案'}
        </Button>
      )}
      <p role="status" className="mt-1 text-sm">
        {voided
          ? `本轮已作废。 ${round.voidReason ?? ''}`
          : revealed
            ? receipt
              ? receipt.option_id === round.question.correctOptionId
                ? '回答正确'
                : '回答错误'
              : '本轮未提交'
            : receipt
              ? isOpen
                ? '已提交，等待老师公布'
                : '已收题，等待老师公布'
              : !isOpen
                ? '已收题，本轮未提交'
                : ''}
      </p>
      {revealed && round.question.explanation && (
        <p className="text-sm">{round.question.explanation}</p>
      )}
      {error && !receipt && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
