'use client';

import { useEffect, useState } from 'react';

interface AuditEvent {
  id: string;
  actorName: string;
  action: 'results.read' | 'answer.review' | 'roster.import' | 'seat.set';
  targetId: string;
  detail: Record<string, string | number | boolean>;
  createdAt: number;
}

const ACTION_LABELS: Record<AuditEvent['action'], string> = {
  'results.read': '查看班级结果',
  'answer.review': '批阅答案',
  'roster.import': '导入名册',
  'seat.set': '设置测试账号',
};

function describeDetail(event: AuditEvent): string {
  const parts: string[] = [];
  if (event.action === 'results.read') parts.push(`${event.detail.students ?? 0} 名学生`);
  if (event.action === 'roster.import')
    parts.push(
      `开通 ${event.detail.created ?? 0} 人 · 跳过 ${event.detail.skipped ?? 0} 人 · 失败 ${event.detail.errors ?? 0} 行`,
    );
  if (event.action === 'answer.review')
    parts.push(event.detail.correct === true ? '判为正确' : '判为错误');
  if (event.action === 'seat.set')
    parts.push(event.detail.isTest === true ? '标记为测试' : '取消测试标记');
  return parts.join(' · ');
}

/** U16-e: the read-only trail a school administrator can account from. */
export function AuditTrail() {
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/saas/school', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'audit-list', limit: 100 }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || '读取操作记录失败');
        setEvents((body.events as AuditEvent[]) ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取操作记录失败');
      }
    })();
  }, []);

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="font-medium">操作记录</h2>
      <p className="text-sm text-muted-foreground">
        查看班级结果、批阅答案、导入名册、设置测试账号都会留痕，仅学校管理员可见。
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {events === null && !error ? (
        <p className="text-sm text-muted-foreground">正在读取…</p>
      ) : null}
      {events?.length === 0 ? (
        <p className="text-sm text-muted-foreground">还没有操作记录。</p>
      ) : null}
      {events && events.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {events.map((event) => (
            <li key={event.id} className="border-t pt-1 first:border-t-0 first:pt-0">
              <span className="text-muted-foreground">
                {new Date(event.createdAt).toLocaleString('zh-CN')}
              </span>{' '}
              <span>{event.actorName || '未知操作者'}</span>{' '}
              <span className="font-medium">{ACTION_LABELS[event.action]}</span>
              {describeDetail(event) ? (
                <span className="text-muted-foreground"> · {describeDetail(event)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
