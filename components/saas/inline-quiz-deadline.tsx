'use client';

import { useEffect, useState } from 'react';

/**
 * Countdown to the server-enforced round deadline. The server is the source
 * of truth; this only mirrors the remaining time using the server clock
 * offset supplied with the round, and warns during the last minute.
 */
export function InlineQuizDeadline({
  deadline,
  serverNow,
  prefix = '距自动收题',
}: {
  deadline: string;
  serverNow?: string;
  prefix?: string;
}) {
  const [now, setNow] = useState<number | null>(null);
  const [skew, setSkew] = useState(0);

  useEffect(() => {
    const sync = () => {
      const local = Date.now();
      setSkew(serverNow ? Date.parse(serverNow) - local : 0);
      setNow(local);
    };
    sync();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [serverNow]);

  if (now === null) return null;
  const remaining = Date.parse(deadline) - (now + skew);
  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  const text =
    remaining <= 0
      ? '已到自动收题时间，正在刷新状态。'
      : remaining <= 60_000
        ? `即将自动收题（剩余 ${seconds} 秒）`
        : `${prefix} ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <p role="timer" className="text-xs text-muted-foreground">
      {text}
    </p>
  );
}
