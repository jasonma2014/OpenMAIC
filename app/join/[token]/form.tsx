'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

export function StudentInviteForm({ token }: { token: string }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <main className="min-h-[100dvh] flex items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
      <form
        className="w-full max-w-sm space-y-4 rounded-2xl border bg-background p-6 shadow-sm"
        onSubmit={async (event) => {
          event.preventDefault();
          setError('');
          setPending(true);
          try {
            const response = await fetch('/api/saas/invite', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ token, password }),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(body.error || '邀请已失效，请联系任课教师');
            // A fresh document after the credential change: the session cookie is
            // new, so a client-side push would keep the previous render tree
            // (and its signed-out assumptions).
            window.location.assign('/');
          } catch (err) {
            setError(err instanceof Error ? err.message : '邀请已失效，请联系任课教师');
          } finally {
            setPending(false);
          }
        }}
      >
        <h1 className="text-xl font-semibold">设置你的登录密码</h1>
        <p className="text-sm text-muted-foreground">
          学校已为你开通课程账号。设置密码后即可进入本人已选课程。
        </p>
        <p className="text-xs text-muted-foreground">
          <Link href="/privacy" className="underline">
            了解平台记录哪些学习数据
          </Link>
        </p>
        <label className="block text-sm" htmlFor="invite-password">
          密码（至少 8 位）
        </label>
        <input
          id="invite-password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="w-full rounded-lg border px-3 py-2 text-sm"
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="submit" className="w-full" disabled={pending}>
          {pending ? '正在开通…' : '开通并进入'}
        </Button>
      </form>
    </main>
  );
}
