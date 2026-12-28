'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/lib/hooks/use-i18n';
import { refreshSaasSession } from '@/lib/saas/use-saas-session';
import {
  generationRecordHref,
  PROGRESS_STATUS_KEYS,
  type GenerationJobStatus,
} from '@/lib/saas/workspace-status';
import { useSchoolWorkspace } from './workspace-context';
import { WorkspaceTasks } from './workspace-lessons';
import { SchoolLibrary } from './school-library';
import { CourseVersions } from './course-versions';
import { RosterImport } from './roster-import';
import { AuditTrail } from './audit-trail';
import { CourseKnowledge } from './course-knowledge';
import { SchoolWallet } from './school-wallet';
import type { WorkspaceView } from '@/lib/saas/workspace-view';

export type SchoolView = WorkspaceView;

const VIEW_COPY: Partial<Record<WorkspaceView, { title: string; description: string }>> = {
  classes: { title: '班级管理', description: '管理本校班级及负责老师。' },
  members: { title: '成员管理', description: '处理入校申请，管理本校老师和学生。' },
  wallet: { title: '学校钱包', description: '查看学校余额、充值与收支记录。' },
  knowledge: {
    title: '知识点图谱',
    description: '按课程维护知识点与它们之间的关系；先以草稿加入，审查后才计入正式图谱。',
  },
  settings: { title: '学校设置', description: '管理学校身份，创建或申请加入其他学校。' },
  progress: { title: '备课进度', description: '查看排队、生成中和未完成的课程任务。' },
  library: {
    title: '校内课程库',
    description: '按课名、章节或班级找课，收藏常用课件或复制到其他班级。',
  },
};

export function SchoolDesk({ view = 'home' }: { view?: SchoolView }) {
  const { t } = useI18n();
  const { desk, loading, error: loadError, reload } = useSchoolWorkspace();
  const [error, setError] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [orgName, setOrgName] = useState('');
  const [className, setClassName] = useState('');
  const [adminUserId, setAdminUserId] = useState('');

  async function post(payload: Record<string, unknown>) {
    setError('');
    const response = await fetch('/api/saas/school', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      status?: string;
      orgName?: string;
      title?: string;
      stageId?: string;
    } | null;
    if (!response.ok) {
      setError(body?.error || t('saas.failed'));
      return null;
    }
    await refreshSaasSession();
    await reload();
    return body;
  }

  if (!desk) {
    return (
      <div className="mx-auto max-w-5xl p-4 sm:p-6">
        <p
          role={loadError ? 'alert' : 'status'}
          className={
            loadError
              ? 'rounded-xl border border-destructive/30 px-4 py-3 text-sm text-destructive'
              : 'rounded-xl border px-4 py-3 text-sm text-muted-foreground'
          }
        >
          {loading ? '正在读取学校信息…' : loadError || '暂时无法读取学校信息。'}
        </p>
        {loadError ? (
          <Button type="button" variant="outline" className="mt-3" onClick={() => void reload()}>
            刷新重试
          </Button>
        ) : null}
      </div>
    );
  }

  const isAdmin = desk.role === 'org_admin';
  const isTeacherOrAdmin = desk.role === 'teacher' || isAdmin;
  const allowed =
    view === 'progress' || view === 'library'
      ? !!desk.orgId && isTeacherOrAdmin
      : view === 'members' || view === 'wallet'
        ? isAdmin
        : view === 'classes' || view === 'knowledge'
          ? !!desk.orgId && isTeacherOrAdmin
          : view === 'settings'
            ? true
            : view === 'home';

  if (!allowed) {
    return (
      <div className="mx-auto max-w-5xl p-4 sm:p-6">
        <p role="alert" className="py-12 text-center text-muted-foreground">
          你没有此页面的管理权限
        </p>
      </div>
    );
  }

  const copy = VIEW_COPY[view];
  const manageableClasses = desk.classes.filter(
    (group) => isAdmin || group.adminUserId === desk.userId,
  );
  const defaultAdminUserId = desk.members.find((member) => member.role !== 'student')?.userId ?? '';
  const selectedAdminUserId = adminUserId || defaultAdminUserId;
  const generations = desk.generations.filter(
    (job) => !desk.tasks?.some((task) => task.stageId === job.stageId),
  ) as Array<{
    stageId: string;
    title: string;
    status: GenerationJobStatus;
  }>;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 text-sm sm:p-6">
      {copy ? (
        <div>
          <h1 className="text-xl font-semibold">{copy.title}</h1>
          <p className="mt-1 text-muted-foreground">{copy.description}</p>
        </div>
      ) : null}

      {view === 'progress' ? (
        <section aria-label="备课进度" className="space-y-3">
          <WorkspaceTasks />
          {generations.length ? (
            <ul className="divide-y overflow-hidden rounded-xl border bg-background">
              {generations.map((job) => {
                const status = PROGRESS_STATUS_KEYS[job.status];
                return (
                  <li key={job.stageId}>
                    <Link
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 hover:bg-muted/50 focus-visible:bg-muted/50 sm:px-4"
                      href={generationRecordHref(job.stageId, job.status)}
                      prefetch={false}
                      title={job.title}
                    >
                      <span className="min-w-0 flex-1 break-words font-medium">{job.title}</span>
                      <span className={`shrink-0 text-xs ${status.color}`}>{t(status.key)}</span>
                      <ChevronRight
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                    {job.status === 'succeeded' && (
                      <Link className="text-xs text-primary" href={'/generation/' + job.stageId}>
                        积分明细
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : desk.tasks?.length ? null : (
            <p className="rounded-xl border border-dashed px-4 py-6 text-muted-foreground">
              {t('teacherWorkspace.progressEmpty')}
            </p>
          )}
        </section>
      ) : null}

      {view === 'library' ? (
        <>
          <SchoolLibrary
            key={JSON.stringify([desk.orgId, desk.userId])}
            classes={manageableClasses}
          />
          <CourseVersions />
        </>
      ) : null}

      {view === 'settings' && desk.kind === 'teacher' ? (
        <form
          className="grid max-w-xl gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-[1fr_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            void post({ action: 'create', orgName });
          }}
        >
          <Input
            value={orgName}
            onChange={(event) => setOrgName(event.target.value)}
            placeholder={t('saas.orgName')}
            required
          />
          <Button type="submit">{t('saas.createSchool')}</Button>
        </form>
      ) : null}

      {view === 'settings' ? (
        <form
          className="grid max-w-xl gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-[1fr_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            void post({ action: 'apply', joinCode });
          }}
        >
          <Input
            value={joinCode}
            onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
            placeholder={t('saas.joinCode')}
            required
          />
          <Button type="submit" variant="outline">
            {t('saas.joinSchool')}
          </Button>
        </form>
      ) : null}

      {(view === 'members' || view === 'settings') && desk.joinCode ? (
        <p>
          {t('saas.joinCode')}: <span className="font-mono">{desk.joinCode}</span>
        </p>
      ) : null}

      {view === 'knowledge' && desk.orgId ? (
        <CourseKnowledge key={JSON.stringify([desk.orgId, desk.userId])} />
      ) : null}

      {isAdmin ? (
        <div className="space-y-4">
          {view === 'wallet' && desk.orgId ? (
            <SchoolWallet key={desk.orgId} orgId={desk.orgId} />
          ) : null}
          {view === 'members' ? (
            <>
              <RosterImport onImported={() => void reload()} />
              <AuditTrail />
              <h2 className="font-semibold">入校申请</h2>
              {!desk.requests.length && (
                <p className="rounded-xl bg-muted/40 p-4 text-muted-foreground">暂无待处理申请</p>
              )}
              {desk.requests.map((request) => (
                <div key={request.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    {request.name} {request.email} {t(`saas.role.${request.role}`)}
                    {' · '}
                    {new Date(request.createdAt).toLocaleString()}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      void post({
                        action: 'decide',
                        requestId: request.id,
                        decision: 'approve',
                      })
                    }
                  >
                    {t('saas.approve')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void post({
                        action: 'decide',
                        requestId: request.id,
                        decision: 'reject',
                      })
                    }
                  >
                    {t('saas.reject')}
                  </Button>
                </div>
              ))}
              <h2 className="pt-3 font-semibold">学校成员</h2>
              <div className="divide-y rounded-xl border">
                {desk.members.map((member) => (
                  <div
                    key={member.userId}
                    className="flex flex-wrap items-center justify-between gap-3 p-4"
                  >
                    <div>
                      <p className="font-medium">
                        {member.name}
                        <span className="ml-2 rounded-md bg-muted px-2 py-1 text-xs font-normal text-muted-foreground">
                          {t(`saas.role.${member.role}`)}
                        </span>
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">{member.email}</p>
                    </div>
                    {member.role !== 'org_admin' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void post({ action: 'remove', userId: member.userId })}
                      >
                        {t('saas.removeMember')}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : null}
          {view === 'classes' ? (
            <>
              <h2 className="font-semibold">新建班级</h2>
              <form
                className="grid max-w-xl gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-[1fr_auto]"
                onSubmit={(event) => {
                  event.preventDefault();
                  void post({
                    action: 'class',
                    name: className,
                    adminUserId: selectedAdminUserId,
                  });
                }}
              >
                <Input
                  value={className}
                  onChange={(event) => setClassName(event.target.value)}
                  placeholder={t('saas.className')}
                  required
                />
                <select
                  className="rounded-md border bg-background px-2 py-1"
                  value={selectedAdminUserId}
                  onChange={(event) => setAdminUserId(event.target.value)}
                  required
                >
                  <option value="">{t('saas.classAdmin')}</option>
                  {desk.members
                    .filter((member) => member.role !== 'student')
                    .map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.name}
                      </option>
                    ))}
                </select>
                <Button type="submit" variant="outline">
                  {t('saas.createClass')}
                </Button>
              </form>
            </>
          ) : null}
        </div>
      ) : null}

      {view === 'classes' && desk.classes.length === 0 && (
        <p className="rounded-xl bg-muted/40 p-4 text-muted-foreground">
          暂无班级
          {isAdmin ? '，创建第一个班级后即可开始备课。' : '，请联系学校管理员创建。'}
        </p>
      )}
      {view === 'classes' && desk.classes.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-background">
          {desk.classes.map((group) => (
            <li key={group.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              {group.name} · {group.adminName}
              {isAdmin ? (
                <select
                  aria-label={`${group.name} · ${t('saas.classAdmin')}`}
                  className="ml-2 rounded-md border bg-background px-2 py-1"
                  value={group.adminUserId}
                  onChange={(event) =>
                    void post({
                      action: 'class-admin',
                      classGroupId: group.id,
                      adminUserId: event.target.value,
                    })
                  }
                >
                  {desk.members
                    .filter((member) => member.role !== 'student')
                    .map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.name}
                      </option>
                    ))}
                </select>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
