'use client';

import { useEffect, useState } from 'react';

import { useI18n } from '@/lib/hooks/use-i18n';
import { formatBalanceYuan } from '@/lib/saas/session-state';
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
  onSufficient,
  onState,
  className,
}: {
  onSufficient: (ok: boolean) => void;
  onState?: (state: LessonQuoteState) => void;
  className?: string;
}) {
  const { t } = useI18n();
  const [quote, setQuote] = useState<LessonQuoteBody | null>(null);
  const [failed, setFailed] = useState(false);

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
        onSufficient(body.sufficient);
        onState?.({ ready: true, failed: false, sufficient: body.sufficient });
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
  }, [onSufficient, onState]);

  if (failed)
    return (
      <p className={cn('px-4 pb-2 text-xs text-destructive', className)}>
        {t('saas.quoteFailed')}
      </p>
    );
  if (!quote)
    return (
      <p className={cn('px-4 pb-2 text-xs text-muted-foreground', className)}>
        {t('common.loading')}
      </p>
    );
  return (
    <p
      className={cn(
        'px-4 pb-2 text-xs',
        quote.sufficient ? 'text-muted-foreground' : 'text-destructive',
        className,
      )}
    >
      {t(quote.sufficient ? 'saas.quote' : 'saas.quoteShort', {
        price: formatBalanceYuan(quote.retailMilliYuan),
        balance: formatBalanceYuan(quote.balanceMilliYuan),
      })}
    </p>
  );
}
