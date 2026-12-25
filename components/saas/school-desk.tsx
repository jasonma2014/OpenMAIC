'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  BookOpen,
  ChevronRight,
  Clock3,
  GraduationCap,
  Network,
  Users,
  Wallet,
  Settings2,
  School,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/lib/hooks/use-i18n';
import { refreshSaasSession } from '@/lib/saas/use-saas-session';
import type { SchoolGenerationJob } from '@/lib/saas/generation-jobs';
import { isUniversityModePublic } from '@/lib/config/feature-flags';
import { SchoolLibrary } from './school-library';
import { RosterImport } from './roster-import';
import { AuditTrail } from './audit-trail';
import { CourseKnowledge } from './course-knowledge';
import { SchoolWallet } from './school-wallet';

interface DeskState {
  userId: string;
  kind: 'teacher' | 'student';
  role: 'org_admin' | 'teacher' | 'student' | null;
  orgId: string | null;
  orgName: string;
  joinCode: string | null;
  orgs: Array<{ orgId: string; orgName: string; role: string }>;
  pending: Array<{ id: string; orgName: string; role: string }>;
  classes: Array<{ id: string; name: string; adminName: string; adminUserId: string }>;
  members: Array<{ userId: string; name: string; email: string; role: string }>;
  requests: Array<{ id: string; name: string; email: string; role: string; createdAt: number }>;
  generations: Array<Pick<SchoolGenerationJob, 'stageId' | 'status'> & { title: string }>;
  isTest: boolean;
  courses: Array<{
    courseId: string;
    courseTitle: string;
    offeringId: string;
    className: string;
    lessons: Array<{ stageId: string; title: string; order: number }>;
  }>;
}

export type SchoolView = 'home' | 'classes' | 'members' | 'wallet' | 'settings' | 'knowledge';

const generationStatus = {
  queued: { label: '等待执行', color: 'text-muted-foreground' },
  running: { label: '正在生成', color: 'text-primary' },
  succeeded: { label: '已完成', color: 'text-emerald-700 dark:text-emerald-400' },
  failed: { label: '生成未完成', color: 'text-destructive' },
};

export function SchoolDesk({ view = 'home' }: { view?: SchoolView }) {
  const { t } = useI18n();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [desk, setDesk] = useState<DeskState | null>(null);
  const [error, setError] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [orgName, setOrgName] = useState('');
  const [className, setClassName] = useState('');
  const [adminUserId, setAdminUserId] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [confirm, setConfirm] = useState<{
    orgName: string;
    title: string;
    stageId: string;
  } | null>(null);

  const reload = useCallback(async () => {
    const response = await fetch('/api/saas/school', { credentials: 'include', cache: 'no-store' });
    setLoading(false);
    const body = (await response.json().catch(() => null)) as DeskState | null;
    if (!response.ok || !body?.kind) {
      setDesk(null);
      return;
    }
    setDesk(body);
    setAdminUserId(
      (current) =>
        current || body.members?.find((member) => member.role !== 'student')?.userId || '',
    );
  }, []);

  useEffect(() => {
    // reload awaits the HTTP response before setting state; this is an async data load.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload().catch(() => {
      setLoading(false);
      setError('读取学校信息失败，请刷新重试');
    });
  }, [reload]);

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
    if (view === 'home') {
      return (
        <p role="status" className="rounded-xl border bg-background/90 px-4 py-3 text-sm text-muted-foreground">
          {loading ? '正在读取备课进度和校内课程库…' : '暂时无法读取备课进度和校内课程库。'}
        </p>
      );
    }
    return (
      <div className="rounded-2xl border bg-background p-8 text-center">
        <p className="text-muted-foreground">
          {loading ? '正在读取学校信息…' : error || '请先登录后管理学校'}
        </p>
        {!loading && (
          <Link href="/login" className="mt-4 inline-block text-primary underline">
            前往登录
          </Link>
        )}
      </div>
    );
  }

  const menus = [
    {
      id: 'home',
      href: '/',
      label: desk.kind === 'student' ? '上课首页' : '课程与备课',
      icon: BookOpen,
      visible: true,
    },
    {
      id: 'classes',
      href: '/school/classes',
      label: '班级管理',
      icon: GraduationCap,
      visible: !!desk.orgId && desk.role !== 'student' && !!desk.role,
    },
    {
      id: 'knowledge',
      href: '/school/knowledge',
      label: '知识点图谱',
      icon: Network,
      visible: !!desk.orgId && desk.role !== 'student' && !!desk.role,
    },
    {
      id: 'members',
      href: '/school/members',
      label: '成员管理',
      icon: Users,
      visible: desk.role === 'org_admin',
    },
    {
      id: 'wallet',
      href: '/school/wallet',
      label: '学校钱包',
      icon: Wallet,
      visible: desk.role === 'org_admin',
    },
    { id: 'settings', href: '/school/settings', label: '学校设置', icon: Settings2, visible: true },
  ];
  const allowed = menus.some((item) => item.id === view && item.visible);
  const current = menus.find((item) => item.id === view);
  const teacherHome = view === 'home' && !!desk.orgId && !!desk.role && desk.role !== 'student';
  const schoolNavigation = (
    <nav
      aria-label="学校功能"
      className={`flex flex-wrap gap-1 border-border/60 bg-muted/30 px-3 py-2 ${teacherHome ? 'border-t' : 'border-y'}`}
    >
      {menus
        .filter((item) => item.visible)
        .map(({ id, href, label, icon: Icon }) => (
          <Link
            key={id}
            href={href}
            aria-current={view === id ? 'page' : undefined}
            className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm transition-colors ${view === id ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
            {id === 'members' && desk.requests.length > 0 && (
              <span className="rounded-full bg-primary/15 px-1.5 text-xs">
                {desk.requests.length}
              </span>
            )}
          </Link>
        ))}
    </nav>
  );

  return (
    <div className={`w-full overflow-hidden rounded-2xl border border-border/60 bg-background/90 text-sm shadow-sm ${teacherHome ? 'dark:bg-slate-900/80' : 'mb-6'}`}>
      {!teacherHome && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <School size={19} />
            </span>
            <div>
              <p className="font-semibold">{desk.orgName || '我的学校'}</p>
              <p className="text-xs text-muted-foreground">
                {desk.role ? t(`saas.role.${desk.role}`) : '加入学校，开始使用'}
              </p>
            </div>
          </div>
        </div>
      )}
      {!teacherHome && schoolNavigation}
      <div className="space-y-5 p-5 sm:p-6">
        {!allowed ? (
          <p role="alert" className="py-8 text-center text-muted-foreground">
            你没有此页面的管理权限
          </p>
        ) : (
          <>
            {view !== 'home' && (
              <div>
                <h1 className="text-xl font-semibold">{current?.label}</h1>
                <p className="mt-1 text-muted-foreground">
                  {view === 'classes'
                    ? '管理本校班级及负责老师。'
                    : view === 'members'
                      ? '处理入校申请，管理本校老师和学生。'
                      : view === 'wallet'
                        ? '查看学校余额、充值与收支记录。'
                        : view === 'knowledge'
                          ? '按课程维护知识点与它们之间的关系；先以草稿加入，审查后才计入正式图谱。'
                          : '管理学校身份，创建或申请加入其他学校。'}
                </p>
              </div>
            )}
            {view === 'home' && !desk.orgId && (
              <div className="rounded-xl bg-muted/50 p-4">
                <p>你还没有加入学校。</p>
                <Link
                  href="/school/settings"
                  className="mt-2 inline-block font-medium text-primary"
                >
                  {desk.kind === 'teacher' ? '创建或加入学校' : '申请加入学校'} →
                </Link>
              </div>
            )}
            {(view === 'settings' || !desk.orgId) &&
              desk.pending.map((item) => (
                <p key={item.id} className="text-muted-foreground">
                  {t('saas.waitingApproval', { school: item.orgName })}
                </p>
              ))}

            {teacherHome ? (
              <Tabs key={desk.orgId} defaultValue="progress" className="gap-4">
                <TabsList aria-label="备课与课程" className="w-full sm:w-fit">
                  <TabsTrigger value="progress">
                    <Clock3 aria-hidden="true" />
                    备课进度
                  </TabsTrigger>
                  <TabsTrigger value="library">
                    <BookOpen aria-hidden="true" />
                    校内课程库
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="progress">
                  {desk.generations.length ? (
                    <ul className="max-h-80 divide-y overflow-y-auto rounded-xl border">
                      {desk.generations.map((job) => {
                        const status = generationStatus[job.status];
                        return (
                          <li key={job.stageId}>
                            <Link
                              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 hover:bg-muted/50 focus-visible:bg-muted/50 sm:px-4"
                              href={`/generation/${encodeURIComponent(job.stageId)}`}
                            >
                              <span className="min-w-0 flex-1 break-words font-medium">
                                {job.title}
                              </span>
                              <span className={`shrink-0 text-xs ${status.color}`}>
                                {status.label}
                              </span>
                              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="rounded-xl border border-dashed px-4 py-6 text-muted-foreground">
                      开始备课后，生成进度会显示在这里。
                    </p>
                  )}
                </TabsContent>
                <TabsContent value="library" forceMount className="data-[state=inactive]:hidden">
                  <SchoolLibrary
                    classes={desk.classes.filter(
                      (group) => desk.role === 'org_admin' || group.adminUserId === desk.userId,
                    )}
                  />
                </TabsContent>
              </Tabs>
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

            {view === 'settings' && (
              <>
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
              </>
            )}
            {view === 'home' && desk.role === 'student' && desk.orgId ? (
              <section className="space-y-3">
                {desk.isTest ? (
                  <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                    测试账号 · 你的到课与作答不计入正式统计。
                  </p>
                ) : null}
                <h2 className="text-sm font-medium">我的课程</h2>
                <p className="text-xs text-muted-foreground">
                  <Link href="/privacy" className="underline">
                    学习数据说明
                  </Link>
                </p>
                {desk.courses.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    还没有已开放的课程。任课教师发布后会出现在这里。
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {desk.courses.map((course) => (
                      <li key={course.offeringId} className="rounded-xl border p-4">
                        <p className="font-medium">{course.courseTitle}</p>
                        <p className="text-xs text-muted-foreground">{course.className}</p>
                        {course.lessons.length === 0 ? (
                          <p className="mt-2 text-sm text-muted-foreground">
                            教师尚未发布可按课时学习的内容。
                          </p>
                        ) : (
                          <div className="mt-2 flex flex-wrap gap-2">
                            {course.lessons.map((lesson) => (
                              <Link
                                key={lesson.stageId}
                                href={`/classroom/${lesson.stageId}?offeringId=${encodeURIComponent(course.offeringId)}`}
                                className="rounded-lg border px-3 py-1 text-sm"
                              >
                                {lesson.order}. {lesson.title}
                              </Link>
                            ))}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
            {view === 'home' &&
            desk.role === 'student' &&
            desk.orgId &&
            !isUniversityModePublic() ? (
              <form
                className="grid max-w-xl gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-[1fr_auto]"
                onSubmit={(event) => {
                  event.preventDefault();
                  void post({ action: 'course-entry', code: courseCode }).then((body) => {
                    if (body?.status === 'confirm' && body.orgName && body.title && body.stageId) {
                      setConfirm({
                        orgName: body.orgName,
                        title: body.title,
                        stageId: body.stageId,
                      });
                    }
                    if (body?.status === 'join-required') setError(t('saas.joinBeforeCourse'));
                    if (body?.status === 'switch-school') setError(t('saas.switchBeforeCourse'));
                  });
                }}
              >
                <Input
                  value={courseCode}
                  onChange={(event) => setCourseCode(event.target.value.toUpperCase())}
                  placeholder={t('saas.courseCode')}
                  required
                />
                <Button type="submit">{t('saas.enterCourse')}</Button>
              </form>
            ) : null}

            {view === 'home' && confirm ? (
              <div className="rounded-lg border p-3">
                <p>
                  {t('saas.enterCourseConfirm', { school: confirm.orgName, course: confirm.title })}
                </p>
                <div className="mt-2 flex gap-2">
                  <Button
                    type="button"
                    onClick={() => router.push(`/classroom/${confirm.stageId}`)}
                  >
                    {t('saas.confirmEnter')}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setConfirm(null)}>
                    {t('saas.cancelEnter')}
                  </Button>
                </div>
              </div>
            ) : null}

            {(view === 'members' || view === 'settings') && desk.joinCode ? (
              <p>
                {t('saas.joinCode')}: <span className="font-mono">{desk.joinCode}</span>
              </p>
            ) : null}

            {desk.role === 'org_admin' ? (
              <div className="space-y-3">
                {view === 'wallet' && desk.orgId ? (
                  <SchoolWallet key={desk.orgId} orgId={desk.orgId} />
                ) : null}
                {view === 'knowledge' && desk.orgId ? <CourseKnowledge /> : null}
                {view === 'members' && (
                  <>
                    <RosterImport onImported={() => void reload()} />
                    <AuditTrail />
                    <h2 className="font-semibold">入校申请</h2>
                    {!desk.requests.length && (
                      <p className="rounded-xl bg-muted/40 p-4 text-muted-foreground">
                        暂无待处理申请
                      </p>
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
                )}
                {view === 'classes' && (
                  <>
                    <h2 className="font-semibold">新建班级</h2>
                    <form
                      className="grid max-w-xl gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-[1fr_auto]"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void post({ action: 'class', name: className, adminUserId });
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
                        value={adminUserId}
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
                )}
              </div>
            ) : null}

            {view === 'classes' && desk.classes.length === 0 && (
              <p className="rounded-xl bg-muted/40 p-4 text-muted-foreground">
                暂无班级
                {desk.role === 'org_admin'
                  ? '，创建第一个班级后即可开始备课。'
                  : '，请联系学校管理员创建。'}
              </p>
            )}
            {view === 'classes' && desk.classes.length > 0 ? (
              <ul className="divide-y rounded-xl border">
                {desk.classes.map((group) => (
                  <li
                    key={group.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-4"
                  >
                    {group.name} · {group.adminName}
                    {desk.role === 'org_admin' ? (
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
          </>
        )}
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      {teacherHome && schoolNavigation}
    </div>
  );
}
