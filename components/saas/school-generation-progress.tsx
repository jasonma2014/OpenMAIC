'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  formatPoints,
  milliYuanPerPoint,
  quoteItems,
  type CreditBill,
} from '@/lib/saas/lesson-credits';
import { Button } from '@/components/ui/button';
import type { GenerationSessionState } from '@/app/generation-preview/types';
import type { SchoolGenerationJob } from '@/lib/saas/generation-jobs';
import { refreshSaasSession } from '@/lib/saas/use-saas-session';

function CreditReceipt({ bill }: { bill: CreditBill }) {
  const done = bill.state === 'settled';
  const planned = quoteItems(bill.planned, bill.rates);
  return (
    <section
      aria-label="积分明细"
      className="rounded-xl border bg-background p-4 text-sm tabular-nums"
    >
      <h2 className="text-base font-semibold">
        {bill.state === 'held'
          ? '已预留 ' + bill.max + ' 积分'
          : '实际扣除 ' + bill.actual + ' 积分'}
      </h2>
      <p className="mt-1 text-muted-foreground">
        预计 {bill.estimated} 积分 · 最多扣 {bill.max} 积分
      </p>
      {bill.state === 'held' && <p>生成结束后按交付结算，自动释放剩余积分。</p>}
      {bill.state === 'released' && <p>本次生成失败，已释放全部 {bill.max} 积分。</p>}
      {done && (
        <>
          <table className="my-3 w-full text-left leading-7">
            <caption className="sr-only">积分明细</caption>
            <thead className="text-muted-foreground">
              <tr>
                <th>项目</th>
                <th>实际交付 × 单价</th>
                <th className="text-right">积分</th>
              </tr>
            </thead>
            <tbody>
              {quoteItems(bill.delivered, bill.rates).map((item, index) => {
                const enabled = planned[index].quantity > 0;
                if (!enabled && !item.quantity && item.name === '视频') return null;
                return (
                  <tr key={item.name}>
                    <td>{item.name}</td>
                    <td>
                      {enabled || item.quantity
                        ? `${item.quantity} ${item.unit} × ${item.rate}`
                        : '未开启'}
                    </td>
                    <td className="text-right">{item.points}</td>
                  </tr>
                );
              })}
              {bill.rounding > 0 && (
                <tr>
                  <td colSpan={2}>整课向上取整</td>
                  <td className="text-right">+{bill.rounding}</td>
                </tr>
              )}
              {bill.subtotal > bill.max && (
                <tr>
                  <td colSpan={2}>超出上限减免</td>
                  <td className="text-right">−{bill.subtotal - bill.max}</td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="border-t pt-2">
            预留 {bill.max} 积分，已释放 {bill.max - bill.actual} 积分。
          </p>
          <p className="text-xs text-muted-foreground">
            只计成功交付的内容。旁白按计费字符统计，汉字算 2 个字符。整课合计向上取整。
          </p>
        </>
      )}
    </section>
  );
}

const steps: Record<string, string> = {
  queued: '正在排队准备',
  initializing: '正在准备课堂',
  researching: '正在整理资料',
  generating_outlines: '正在写课程大纲',
  generating_scenes: '正在生成课件和讲解',
  generating_media: '正在制作配图和视频',
  generating_tts: '正在制作旁白',
  persisting: '正在保存课程',
  retrying: '上一次生成中断，正在自动重试',
  failed: '生成未完成',
  completed: '课程已完成，可以预览和修改',
};

/**
 * Read-only progress for a school lesson.
 *
 * This component only ever sends GET. Refreshing, navigating back from a
 * preview, or opening a saved record must not resubmit the lesson; starting a
 * new lesson is done explicitly by the class picker, and retrying a failed
 * job only after the teacher clicks the retry button below.
 */
export function SchoolGenerationProgress({
  stageId,
  session: _session,
}: {
  stageId: string;
  session?: GenerationSessionState;
}) {
  const [job, setJob] = useState<SchoolGenerationJob | null>(null);
  const [error, setError] = useState('');
  const [preparing, setPreparing] = useState('正在读取课程进度');
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryBaseAttempts, setRetryBaseAttempts] = useState(0);
  const [estimate, setEstimate] = useState<{
    max: number;
    price: number;
    balance: number;
    sufficient: boolean;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [retryError, setRetryError] = useState('');

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const url = `/api/saas/lessons/${encodeURIComponent(stageId)}/generation`;
    let refreshed = false;
    async function check() {
      try {
        const response = await fetch(url, { cache: 'no-store' });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error || '无法读取课程进度');
        if (stopped) return;
        if (!body?.job) {
          setJob(null);
          setPreparing('');
          setError('这节新课还没有开始生成，请返回备课页重新发起。');
          return;
        }
        const next = body.job as SchoolGenerationJob;
        setJob(next);
        if (next.status !== 'failed') setEstimate(null);
        setError('');
        if (next.status === 'failed' || (!refreshed && next.status !== 'succeeded')) {
          refreshed = true;
          void refreshSaasSession();
        }
        if (next.status === 'succeeded') {
          await refreshSaasSession();
          return;
        }
        if (next.status === 'failed' && retrying && next.attempts <= retryBaseAttempts) {
          timer = setTimeout(() => void check(), 1500);
          return;
        }
        if (next.status !== 'failed') timer = setTimeout(() => void check(), 2000);
        else setRetrying(false);
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : '读取进度失败');
      }
    }
    void check();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [stageId, attempt, retrying, retryBaseAttempts]);

  const retry = async () => {
    if (!job || job.status !== 'failed' || retrying) return;
    setRetryError('');
    setRetrying(true);
    setEstimate(null);
    setRetryBaseAttempts(job.attempts);
    try {
      const response = await fetch(`/api/saas/lessons/${encodeURIComponent(stageId)}/generation`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ retry: true, maxPoints: estimate?.max }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || '重试请求未提交');
      setAttempt((value) => value + 1);
    } catch (err) {
      setRetrying(false);
      setRetryError(err instanceof Error ? err.message : '重试请求未提交');
    }
  };

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-xl flex-col justify-center gap-4 p-6">
      {job?.title && <p className="break-words text-sm text-muted-foreground">{job.title}</p>}
      <h1 className="text-2xl font-semibold">
        {job?.status === 'failed'
          ? '生成未完成'
          : (steps[job?.step ?? ''] ?? (preparing || '生成未完成'))}
      </h1>
      {job?.credits ? (
        <CreditReceipt bill={job.credits} />
      ) : (
        job?.status === 'succeeded' && (
          <p className="text-sm text-muted-foreground">
            这节课生成于积分计费启用前，暂无积分明细。
          </p>
        )
      )}
      {job ? (
        <>
          <progress className="w-full" aria-label="课程生成进度" value={job.progress} max={100} />
          {job.totalScenes ? (
            <p>
              课件已完成 {job.scenesGenerated} / {job.totalScenes} 页
            </p>
          ) : null}
          {['generating_media', 'generating_tts'].includes(job.step) && job.itemsTotal ? (
            <p>
              {job.step === 'generating_tts' ? '旁白' : '配图和视频'}已处理{' '}
              {job.itemsCompleted ?? 0} / {job.itemsTotal} 项
            </p>
          ) : null}
          {job.mediaFailed || job.ttsFailed ? (
            <p role="status">
              {job.mediaFailed ? `${job.mediaFailed} 项配图或视频未生成。` : ''}
              {job.ttsFailed ? `${job.ttsFailed} 段旁白未生成。` : ''}
              {job.ttsStopped === 'quota'
                ? '腾讯云语音包余额不足，已停止配音。'
                : job.ttsStopped === 'unavailable'
                  ? '语音服务暂不可用，讲稿已保留。'
                  : null}
              请预览检查后再发布。
            </p>
          ) : null}
          {job.failureKind === 'model_quota' ? (
            <p className="text-sm text-muted-foreground">第 {job.attempts} 次尝试后已停止。</p>
          ) : job.attempts > 1 && job.status !== 'succeeded' ? (
            <p className="text-muted-foreground">
              第 {job.attempts} / {job.maxAttempts} 次尝试
            </p>
          ) : null}
          {job.error ? (
            <p role="alert" className="text-destructive">
              {job.error}
            </p>
          ) : null}
        </>
      ) : null}
      <p className="text-muted-foreground">可以离开页面，稍后从左侧栏的“备课进度”回来查看。</p>
      {error ? (
        <>
          <p role="alert" className="text-destructive">
            {error}
          </p>
          <Button onClick={() => setAttempt((value) => value + 1)}>重新读取进度</Button>
        </>
      ) : null}
      {retryError ? (
        <p role="alert" className="text-destructive">
          {retryError}
        </p>
      ) : null}
      {job?.status === 'failed' ? (
        <p className="text-sm text-muted-foreground">
          {job.savedOutline ? '已保存大纲。' : null}
          已保留 {job.savedPages ?? job.scenesGenerated ?? 0} 页的生成进度。
          {job.savedOutline || job.savedPages || job.scenesGenerated
            ? '重试会优先使用已保存的内容。'
            : '尚未保存完整课件。'}{' '}
          需要联系管理员时请提供任务号：{stageId}
        </p>
      ) : null}
      {job?.status === 'failed' && estimate ? (
        <section className="space-y-3 rounded-xl border p-4" aria-label="确认重试积分">
          <p>
            {job.failureKind === 'model_quota' ? (
              <span className="block">请先确认模型额度已恢复。直接重试仍可能失败。</span>
            ) : null}
            按整课估算，预计消耗 {estimate.price} 积分，最多扣 {estimate.max} 积分。学校可用{' '}
            {formatPoints(estimate.balance)} 积分。重试将重新预留，完成后按整课交付一次结算。
          </p>
          {!estimate.sufficient ? <p role="alert">积分不足，请联系学校管理员。</p> : null}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setEstimate(null)}>
              取消
            </Button>
            <Button disabled={!estimate.sufficient || retrying} onClick={() => void retry()}>
              确认重试
            </Button>
          </div>
        </section>
      ) : job?.status === 'failed' ? (
        <Button
          onClick={async () => {
            setChecking(true);
            setRetryError('');
            try {
              const res = await fetch('/api/saas/quote', { cache: 'no-store' });
              const quote = await res.json();
              if (
                !res.ok ||
                typeof quote.balanceMilliYuan !== 'number' ||
                typeof quote.retailMilliYuan !== 'number' ||
                typeof quote.sufficient !== 'boolean'
              )
                throw new Error();
              const retryQuote = job.credits ?? job.retryQuote;
              const price = retryQuote?.estimated ?? quote.retailMilliYuan / milliYuanPerPoint;
              const max = retryQuote?.max ?? price * 2;
              setEstimate({
                price,
                max,
                balance: quote.balanceMilliYuan,
                sufficient: quote.balanceMilliYuan >= max * milliYuanPerPoint,
              });
            } catch {
              setRetryError('未能获取重试估价，请稍后再试。');
            } finally {
              setChecking(false);
            }
          }}
          disabled={checking || retrying}
        >
          {retrying ? '正在提交重试…' : '重试生成'}
        </Button>
      ) : null}
      {job?.status === 'succeeded' ? (
        <Link
          className="rounded-md bg-primary px-4 py-2 text-center text-primary-foreground"
          href={`/classroom/${encodeURIComponent(stageId)}`}
        >
          预览并修改这节课
        </Link>
      ) : null}
      <Link href="/">返回教师工作台</Link>
    </main>
  );
}
