'use client';

import { useEffect, useState } from 'react';

import { useI18n } from '@/lib/hooks/use-i18n';
import {
  formatPoints,
  lessonQuote,
  lessonRates,
  milliYuanPerPoint,
} from '@/lib/saas/lesson-credits';
import { cn } from '@/lib/utils';

interface LessonQuoteBody {
  retailMilliYuan: number;
  balanceMilliYuan: number;
  sufficient: boolean;
}

export interface LessonQuoteState {
  ready: boolean;
  failed: boolean;
  sufficient: boolean;
}

export function LessonQuote({
  requirement = '',
  narration = false,
  periods = '',
  onSufficient,
  onState,
  className,
}: {
  requirement?: string;
  periods?: string;
  narration?: boolean;
  onSufficient: (ok: boolean) => void;
  onState?: (state: LessonQuoteState) => void;
  className?: string;
}) {
  const { estimated, max, planned } = lessonQuote({
    requirement,
    lessonBrief: { periods },
    enableImageGeneration: true,
    enableTTS: narration,
  });
  const { t } = useI18n();
  const [quote, setQuote] = useState<LessonQuoteBody | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    onSufficient(false);
    onState?.({ ready: false, failed: false, sufficient: false });
    fetch('/api/saas/quote', { credentials: 'include', cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('quote failed');
        return (await response.json()) as LessonQuoteBody;
      })
      .then((body) => {
        if (cancelled) return;
        if (
          typeof body.retailMilliYuan !== 'number' ||
          typeof body.balanceMilliYuan !== 'number' ||
          typeof body.sufficient !== 'boolean'
        ) {
          throw new Error('quote malformed');
        }
        setQuote(body);
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
        onSufficient(false);
        onState?.({ ready: true, failed: true, sufficient: false });
      });
    return () => {
      cancelled = true;
    };
  }, [onSufficient, onState, refresh]);

  const sufficient = !!quote && quote.balanceMilliYuan >= max * milliYuanPerPoint;
  useEffect(() => {
    if (quote) {
      onSufficient(sufficient);
      onState?.({ ready: true, failed: false, sufficient });
    }
  }, [quote, sufficient, onSufficient, onState]);
  if (failed)
    return (
      <p className={cn('px-4 pb-2 text-xs text-destructive', className)}>
        {t('saas.quoteFailed')}{' '}
        <button
          type="button"
          className="underline"
          onClick={() => {
            setFailed(false);
            setRefresh((x) => x + 1);
          }}
        >
          重新查询积分
        </button>
      </p>
    );
  if (!quote)
    return (
      <p className={cn('px-4 pb-2 text-xs text-muted-foreground', className)}>
        {t('common.loading')}
      </p>
    );
  return (
    <div className={cn('rounded-xl bg-muted/50 p-3 text-sm leading-6 tabular-nums', className)}>
      <div className="flex flex-wrap gap-x-4">
        <strong>预计消耗 {estimated} 积分</strong>
        <strong>最多扣 {max} 积分</strong>
        <span className={sufficient ? 'text-muted-foreground' : 'text-destructive'}>
          学校可用 {formatPoints(quote.balanceMilliYuan)} 积分{!sufficient && '（积分不足）'}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        按 {planned.pages} 页、{planned.images} 张配图
        {narration ? '、' + planned.chars.toLocaleString('zh-CN') + ' 个旁白计费字符' : '、无旁白'}
        估算。开始时按上限预留，完成后按实际交付扣分，失败全额释放。
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer py-1">查看计费规则</summary>1 元 = 10 积分。课件每页{' '}
        {lessonRates.page} 分，新配图每张 {lessonRates.image} 分，旁白每千计费字符{' '}
        {lessonRates.perThousandChars} 分（汉字算 2 个字符）。整课合计向上取整，最高为预计的 2
        倍。附件解析、讲解稿、未生成的配图和旁白不另扣积分。
      </details>
    </div>
  );
}
