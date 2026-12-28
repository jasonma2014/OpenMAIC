'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { formatBalanceYuan } from '@/lib/saas/session-state';
import { Button } from '@/components/ui/button';
import type { GenerationSessionState } from '@/app/generation-preview/types';
import type { SchoolGenerationJob } from '@/lib/saas/generation-jobs';
import { refreshSaasSession } from '@/lib/saas/use-saas-session';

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
        body: JSON.stringify({ retry: true }),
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
      <h1 className="text-2xl font-semibold">
        {job?.status === 'failed'
          ? '生成未完成'
          : (steps[job?.step ?? ''] ?? (preparing || '生成未完成'))}
      </h1>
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
        <section className="space-y-3 rounded-xl border p-4" aria-label="确认重试费用">
          <p>
            {job.failureKind === 'model_quota' ? (
              <span className="block">请先确认模型额度已恢复。直接重试仍可能失败。</span>
            ) : null}
            按整课估算约 ¥{formatBalanceYuan(estimate.price)}，余额 ¥
            {formatBalanceYuan(estimate.balance)}。从已保存的步骤继续，新增费用按实际调用结算。
          </p>
          {!estimate.sufficient ? <p role="alert">余额不足，请联系学校管理员。</p> : null}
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
              setEstimate({
                price: quote.retailMilliYuan,
                balance: quote.balanceMilliYuan,
                sufficient: quote.sufficient,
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
