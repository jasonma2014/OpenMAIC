'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ChevronDown,
  ChevronRight,
  ImagePlus,
  Loader2,
  Paperclip,
  Plus,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { nanoid } from 'nanoid';

import { AgentBar } from '@/components/agent/agent-bar';
import { BrandLockup } from '@/components/brand/brand-lockup';
import { InteractiveModeButton } from '@/components/generation/interactive-mode-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LessonQuote, type LessonQuoteState } from '@/components/saas/lesson-quote';
import { isUniversityModePublic } from '@/lib/config/feature-flags';
import { ContinueLessons, LibrarySearch, WorkspaceTasks } from './workspace-lessons';
import { useI18n } from '@/lib/hooks/use-i18n';
import {
  courseMaterialFingerprint,
  dedupeCourseMaterialFiles,
} from '@/lib/document/course-materials';
import { normalizeDocumentMimeType } from '@/lib/document/mime';
import { useSettingsStore } from '@/lib/store/settings';
import { useUserProfileStore } from '@/lib/store/user-profile';
import type {
  SelectedCourseMaterial,
  SessionDocumentSource,
  UserRequirements,
} from '@/lib/types/generation';
import {
  pendingPreparation,
  readPreparationDraft,
  teacherDraftKey,
  type LessonSelection,
} from '@/lib/saas/preparation-draft';
import { deleteDocumentBlob, loadDocumentBlob, storeDocumentBlob } from '@/lib/utils/image-storage';
import { cn } from '@/lib/utils';
import { getAcceptStringForProviders, isMimeSupportedByProviders } from '@/lib/document/mime';
import {
  MAX_DOCUMENT_BUNDLE_FILES,
  MAX_DOCUMENT_BUNDLE_TOTAL_SIZE_BYTES,
} from '@/lib/document/bundle';
import { WEB_SEARCH_PROVIDERS, isWebSearchProviderConfigured } from '@/lib/web-search/constants';
import { toast } from 'sonner';
import { useSaasSession, signOutSaas } from '@/lib/saas/use-saas-session';
import { resolvePreparationAccess } from '@/lib/saas/workspace-access';
import type { SaasAccount } from '@/lib/saas/session-state';
import { SchoolWorkspaceProvider, useSchoolWorkspace } from './workspace-context';
import { WorkspaceShell } from './workspace-shell';

const MAX_COURSE_MATERIAL_SIZE_MB = 50;
const MAX_COURSE_MATERIAL_SIZE_BYTES = MAX_COURSE_MATERIAL_SIZE_MB * 1024 * 1024;

interface FormState {
  courseMaterials: SelectedCourseMaterial[];
  requirement: string;
  grade: string;
  textbook: string;
  periods: string;
  objectives: string;
  baseline: string;
  interactiveMode: boolean;
}

const initialFormState: FormState = {
  courseMaterials: [],
  requirement: '',
  grade: '',
  textbook: '',
  periods: '',
  objectives: '',
  baseline: '',
  interactiveMode: false,
};

const requiredBriefFields = ['grade', 'objectives'] as const;
const optionalBriefFields = ['textbook', 'periods', 'baseline'] as const;
type BriefField = (typeof requiredBriefFields)[number] | (typeof optionalBriefFields)[number];

function LessonFieldLabel({ field, required }: { field: BriefField | 'topic'; required: boolean }) {
  const { t } = useI18n();
  const label = field === 'topic' ? t('teacherWorkspace.topicLabel') : t(`upload.${field}`);
  return (
    <label
      htmlFor={`lesson-${field}`}
      className="flex items-baseline gap-1.5 text-[13px] font-medium"
    >
      {label}
      <span
        aria-hidden="true"
        className={cn(
          'text-xs font-normal',
          required ? 'text-indigo-700 dark:text-indigo-300' : 'text-muted-foreground',
        )}
      >
        {required ? '*' : t('upload.optional')}
      </span>
    </label>
  );
}

/** Public entry point used by `app/page.tsx` when school mode is on. */
export function SaasHomePage() {
  const { t } = useI18n();
  const session = useSaasSession();
  const access = resolvePreparationAccess(session);

  if (access === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50 dark:bg-slate-950">
        <p role="status" className="text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      </div>
    );
  }
  if (access === 'signed-out' || access === 'off') return <SignedOutHome />;
  if (access === 'student' && session.status === 'signed-in') {
    return <StudentHome account={session.account} />;
  }
  if (access === 'unjoined') {
    return (
      <SchoolWorkspaceProvider>
        <WorkspaceShell view="home">
          <UnjoinedPanel />
        </WorkspaceShell>
      </SchoolWorkspaceProvider>
    );
  }
  if (access !== 'allowed') return <SignedOutHome />;
  return (
    <SchoolWorkspaceProvider>
      <WorkspaceShell view="home">
        <TeacherHomeForm
          key={
            session.status === 'signed-in'
              ? JSON.stringify([session.account.orgId, session.account.userId])
              : undefined
          }
        />
      </WorkspaceShell>
    </SchoolWorkspaceProvider>
  );
}

export function SignedOutHome() {
  const { t } = useI18n();
  const universityMode = isUniversityModePublic();
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-gradient-to-b from-slate-50 to-slate-100 px-4 py-12 dark:from-slate-950 dark:to-slate-900">
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute left-1/4 top-0 size-96 rounded-full bg-blue-500/10 blur-3xl" />
        <div className="absolute bottom-0 right-1/4 size-96 rounded-full bg-teal-500/10 blur-3xl" />
      </div>
      <main className="relative z-10 w-full max-w-lg rounded-2xl border border-border/60 bg-background/90 p-6 text-center shadow-xl backdrop-blur sm:p-8">
        <div className="mb-6 flex justify-center">
          <BrandLockup size="hero" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {t('teacherWorkspace.loginToPrepare')}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {t('teacherWorkspace.loginToPrepareHint')}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button asChild>
            <Link href="/login">{t('saas.loginTitle')}</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/register/teacher">{t('teacherWorkspace.registerTeacher')}</Link>
          </Button>
          {!universityMode ? (
            <Button asChild variant="ghost">
              <Link href="/register/student">{t('saas.register-studentTitle')}</Link>
            </Button>
          ) : null}
        </div>
      </main>
    </div>
  );
}

function StudentHome({ account }: { account: SaasAccount }) {
  const { t } = useI18n();
  const router = useRouter();
  const universityMode = isUniversityModePublic();
  const [courseCode, setCourseCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<{
    orgName: string;
    title: string;
    stageId: string;
  } | null>(null);
  const courses = account.courses ?? [];
  return (
    <div className="min-h-dvh bg-slate-50 dark:bg-slate-950">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 bg-background/95 px-4 py-3 sm:px-8">
        <BrandLockup size="rail" />
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            {account.name?.trim() || account.email}
          </span>
          <span>{t('saas.role.student')}</span>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => {
              void signOutSaas().then(() => router.push('/login'));
            }}
          >
            {t('teacherWorkspace.signOut')}
          </button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 text-sm sm:px-8">
        <div>
          <h1 className="text-xl font-semibold">{t('saas.studentHomeTitle')}</h1>
          <p className="mt-1 text-muted-foreground">{account.orgName}</p>
        </div>
        {account.isTest ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
            测试账号 · 你的到课与作答不计入正式统计。
          </p>
        ) : null}
        <section className="space-y-3">
          <h2 className="font-semibold">{t('teacherWorkspace.myCourses')}</h2>
          <p className="text-xs text-muted-foreground">
            <Link href="/privacy" className="underline">
              学习数据说明
            </Link>
          </p>
          {courses.length === 0 ? (
            <p className="text-muted-foreground">
              还没有已开放的课程。任课教师发布后会出现在这里。
            </p>
          ) : (
            <ul className="space-y-3">
              {courses.map((course) => (
                <li key={course.offeringId} className="rounded-xl border bg-background p-4">
                  <p className="font-medium">{course.courseTitle}</p>
                  <p className="text-xs text-muted-foreground">{course.className}</p>
                  {course.lessons.length === 0 ? (
                    <p className="mt-2 text-muted-foreground">教师尚未发布可按课时学习的内容。</p>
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
        {!universityMode ? (
          <section className="space-y-3">
            <h2 className="font-semibold">{t('teacherWorkspace.enterCourseByCode')}</h2>
            <form
              className="grid max-w-xl gap-3 rounded-xl border bg-background p-4 sm:grid-cols-[1fr_auto]"
              onSubmit={async (event) => {
                event.preventDefault();
                if (pending) return;
                setPending(true);
                setError('');
                try {
                  const response = await fetch('/api/saas/school', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ action: 'course-entry', code: courseCode }),
                  });
                  const body = (await response.json().catch(() => null)) as {
                    error?: string;
                    status?: string;
                    orgName?: string;
                    title?: string;
                    stageId?: string;
                  } | null;
                  if (!response.ok) throw new Error(body?.error || t('saas.failed'));
                  if (body?.status === 'confirm' && body.orgName && body.title && body.stageId) {
                    setConfirm({
                      orgName: body.orgName,
                      title: body.title,
                      stageId: body.stageId,
                    });
                  }
                  if (body?.status === 'join-required') setError(t('saas.joinBeforeCourse'));
                  if (body?.status === 'switch-school') setError(t('saas.switchBeforeCourse'));
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('saas.failed'));
                } finally {
                  setPending(false);
                }
              }}
            >
              <Input
                value={courseCode}
                onChange={(event) => setCourseCode(event.target.value.toUpperCase())}
                placeholder={t('saas.courseCode')}
                required
              />
              <Button type="submit" disabled={pending}>
                {t('saas.enterCourse')}
              </Button>
            </form>
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
            {confirm ? (
              <div className="rounded-lg border bg-background p-3">
                <p>
                  {t('saas.enterCourseConfirm', {
                    school: confirm.orgName,
                    course: confirm.title,
                  })}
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
          </section>
        ) : null}
      </main>
    </div>
  );
}

export function UnjoinedPanel() {
  const { t } = useI18n();
  const session = useSaasSession();
  const { desk, loading, error, reload } = useSchoolWorkspace();
  const account = session.status === 'signed-in' ? session.account : null;
  const displayName =
    account?.name?.trim() || account?.email || t('profile.defaultTeacherNickname');
  const roleLabel = account?.role ? t(`saas.role.${account.role}`) : t('saas.kind.teacher');
  return (
    <div className="mx-auto w-full max-w-2xl space-y-5 p-4 text-sm sm:p-8">
      <div>
        <h1 className="text-xl font-semibold">{t('teacherWorkspace.unjoinedTitle')}</h1>
        <p className="mt-1 text-muted-foreground">{t('teacherWorkspace.unjoinedHint')}</p>
      </div>
      <div className="rounded-xl border bg-background p-4">
        <p className="font-medium">{displayName}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {account?.email} · {roleLabel}
        </p>
      </div>
      {loading && !desk ? (
        <p role="status" className="text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : null}
      {error ? (
        <>
          <p role="alert" className="text-destructive">
            {error}
          </p>
          <Button type="button" variant="outline" onClick={() => void reload()}>
            {t('teacherWorkspace.retry')}
          </Button>
        </>
      ) : null}
      {desk?.pending.map((item) => (
        <p
          key={item.id}
          className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200"
        >
          {t('saas.waitingApproval', { school: item.orgName })}
        </p>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link href="/school/settings">{t('teacherWorkspace.joinOrCheckStatus')}</Link>
        </Button>
      </div>
    </div>
  );
}

function TeacherHomeForm() {
  const { t } = useI18n();
  const router = useRouter();
  const session = useSaasSession();
  const { desk, loading, error: loadError, reload } = useSchoolWorkspace();
  const [form, setForm] = useState<FormState>(initialFormState);
  const [error, setError] = useState<string | null>(null);
  const [preparingGenerate, setPreparingGenerate] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [narrationOn, setNarrationOn] = useState(false);
  const [quoteOk, setQuoteOk] = useState(false);
  const [quoteKey, setQuoteKey] = useState(0);
  const [quoteState, setQuoteState] = useState<LessonQuoteState>({
    ready: false,
    failed: false,
    sufficient: false,
  });
  const materialInputRef = useRef<HTMLInputElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const webSearchEnabled = useSettingsStore((s) => s.webSearchEnabled);
  const setWebSearchEnabled = useSettingsStore((s) => s.setWebSearchEnabled);
  const webSearchProviderId = useSettingsStore((s) => s.webSearchProviderId);
  const webSearchProvidersConfig = useSettingsStore((s) => s.webSearchProvidersConfig);
  const pdfProviderId = useSettingsStore((s) => s.pdfProviderId);
  const avatar = useUserProfileStore((s) => s.avatar);
  const setAvatar = useUserProfileStore((s) => s.setAvatar);
  const nickname = useUserProfileStore((s) => s.nickname);
  const setNickname = useUserProfileStore((s) => s.setNickname);
  const bio = useUserProfileStore((s) => s.bio);
  const setBio = useUserProfileStore((s) => s.setBio);

  const activeDocumentProviderIds = useMemo(
    () => [pdfProviderId, 'plain-text'] as const,
    [pdfProviderId],
  );
  const acceptForCurrentProvider = useMemo(
    () => getAcceptStringForProviders(activeDocumentProviderIds),
    [activeDocumentProviderIds],
  );
  const webSearchAvailable = useMemo(
    () =>
      Object.values(WEB_SEARCH_PROVIDERS).some((provider) =>
        isWebSearchProviderConfigured(provider, webSearchProvidersConfig[provider.id]),
      ),
    [webSearchProvidersConfig],
  );

  const draftKey =
    session.status === 'signed-in' && session.account.orgId
      ? teacherDraftKey(session.account.orgId, session.account.userId)
      : '';
  const [draftTime, setDraftTime] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  const [restored, setRestored] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const changed = useRef(false);
  const handoff = useRef<string | undefined>(undefined);
  const selection = useRef<LessonSelection | undefined>(undefined);
  const storedFiles = useRef(new Map<string, string>());
  const [restoringFiles, setRestoringFiles] = useState(false);
  const draftReady = useRef(false);
  useEffect(() => {
    if (!draftKey || draftReady.current || session.status !== 'signed-in') return;
    draftReady.current = true;
    const brief = session.account.lessonBrief;
    try {
      const value = readPreparationDraft(draftKey);
      if (value && typeof value.savedAt === 'string' && !changed.current) {
        const fields = { ...initialFormState };
        for (const key of [
          'requirement',
          ...requiredBriefFields,
          ...optionalBriefFields,
        ] as const) {
          if (typeof value.fields?.[key] === 'string') fields[key] = value.fields[key];
        }
        fields.interactiveMode = value.fields?.interactiveMode === true;
        const pending = pendingPreparation(draftKey, value.handoffId);
        handoff.current = pending?.sessionId;
        selection.current = pending?.selection ?? value.selection;
        const fromPicker = pending && value.savedAt === pending.draftSavedAt;
        if (fromPicker && pending.requirements.lessonBrief)
          fields.grade = pending.requirements.lessonBrief.grade;
        setNarrationOn(
          fromPicker ? pending.schoolNarrationEnabled === true : value.narrationOn === true,
        );
        setForm(fields);
        setDraftTime(value.savedAt);
        const names: string[] = Array.isArray(value.files)
          ? value.files.filter((f: unknown) => typeof f === 'string')
          : [];
        setMissing(names);
        const sources: SessionDocumentSource[] =
          pending?.documentSources ??
          (Array.isArray(value.documentSources) ? value.documentSources : []);
        if (sources.length && names.length) {
          setRestoringFiles(true);
          void Promise.all(
            names.map(async (name, index) => {
              const source = sources.find(
                (item) => item.id === value.fileIds?.[index] && item.name === name,
              );
              if (!source) return null;
              const blob = await loadDocumentBlob(source.storageKey).catch(() => null);
              if (!blob || blob.size !== source.size) return null;
              const file = new File([blob], name, {
                type: source.mimeType,
                lastModified: source.lastModified,
              });
              storedFiles.current.set(source.id, source.storageKey);
              return {
                id: source.id,
                name,
                file,
                type: file.type,
                size: file.size,
                lastModified: file.lastModified,
                order: index + 1,
              };
            }),
          ).then((items) => {
            setForm((prev) => ({
              ...prev,
              courseMaterials: items.filter((item) => item !== null),
            }));
            setMissing(names.filter((_, i) => !items[i]));
            setRestoringFiles(false);
          });
        }
        setRestored(true);
        setExpanded(true);
        return;
      }
    } catch {
      /* Browser storage may be unavailable. */
    }
    if (brief)
      setForm((prev) =>
        prev.grade || prev.objectives
          ? prev
          : { ...prev, grade: brief.grade, objectives: brief.objectives },
      );
  }, [draftKey, session]);
  const saveDraft = useCallback(
    (savedAt: string, handoffId?: string, sources?: SessionDocumentSource[]) => {
      const { courseMaterials, ...fields } = form;
      localStorage.setItem(
        draftKey,
        JSON.stringify({
          savedAt,
          fields,
          handoffId,
          selection: selection.current,
          documentSources:
            sources ??
            courseMaterials.flatMap(({ id, name, size, type, lastModified, order }) => {
              const storageKey = storedFiles.current.get(id);
              return storageKey
                ? [{ id, name, size, mimeType: type, lastModified, order, storageKey }]
                : [];
            }),
          narrationOn,
          files: [...missing, ...courseMaterials.map((m) => m.name)],
          fileIds: [...missing.map(() => null), ...courseMaterials.map((m) => m.id)],
        }),
      );
      setDraftTime(savedAt);
    },
    [form, draftKey, missing, narrationOn],
  );

  useEffect(() => {
    if (!draftKey || !draftReady.current || restoringFiles || !changed.current) return;
    try {
      saveDraft(new Date().toISOString(), handoff.current);
    } catch {
      setDraftTime('failed');
    }
  }, [saveDraft, draftKey, restoringFiles]);

  const updateForm = useCallback(<K extends keyof FormState>(field: K, value: FormState[K]) => {
    changed.current = true;
    setForm((prev) => ({ ...prev, [field]: value }));
  }, []);

  const addCourseMaterials = (files: File[]) => {
    if (preparingGenerate || restoringFiles) return;
    changed.current = true;
    const dedupedFiles = dedupeCourseMaterialFiles(form.courseMaterials, files);
    const startOrder = form.courseMaterials.length + 1;
    const additions = dedupedFiles.map((file, index) => ({
      id: nanoid(8),
      file,
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      type: file.type,
      order: startOrder + index,
    }));
    if (additions.length === 0) return;
    setMissing((names) => names.filter((name) => !additions.some((file) => file.name === name)));
    setForm((prev) => {
      const missing = additions.filter((addition) => {
        if (prev.courseMaterials.some((item) => item.id === addition.id)) return false;
        return !prev.courseMaterials.some(
          (item) => courseMaterialFingerprint(item) === courseMaterialFingerprint(addition),
        );
      });
      if (missing.length === 0) return prev;
      return { ...prev, courseMaterials: [...prev.courseMaterials, ...missing] };
    });
  };

  const removeCourseMaterial = useCallback(
    (id: string) => {
      if (preparingGenerate || restoringFiles) return;
      changed.current = true;
      setForm((prev) => ({
        ...prev,
        courseMaterials: prev.courseMaterials
          .filter((item) => item.id !== id)
          .map((item, index) => ({ ...item, order: index + 1 })),
      }));
    },
    [preparingGenerate, restoringFiles],
  );

  const handleMaterialFiles = (incomingFiles: File[]) => {
    if (preparingGenerate || restoringFiles) return;
    const supportedFiles = incomingFiles.filter((file) =>
      isMimeSupportedByProviders(
        { mimeType: file.type, fileName: file.name },
        activeDocumentProviderIds,
      ),
    );
    if (supportedFiles.length === 0) {
      setError(t('upload.unsupportedCourseMaterial'));
      return;
    }
    if (supportedFiles.length !== incomingFiles.length) {
      setError(t('upload.unsupportedCourseMaterial'));
      return;
    }
    if (supportedFiles.some((file) => file.size > MAX_COURSE_MATERIAL_SIZE_BYTES)) {
      setError(t('upload.fileTooLarge'));
      return;
    }
    const deduped = dedupeCourseMaterialFiles(form.courseMaterials, supportedFiles);
    if (form.courseMaterials.length + deduped.length > MAX_DOCUMENT_BUNDLE_FILES) {
      setError(t('upload.courseMaterialCountLimit', { n: MAX_DOCUMENT_BUNDLE_FILES }));
      return;
    }
    const totalSize =
      form.courseMaterials.reduce((sum, item) => sum + item.size, 0) +
      deduped.reduce((sum, file) => sum + file.size, 0);
    if (totalSize > MAX_DOCUMENT_BUNDLE_TOTAL_SIZE_BYTES) {
      setError(
        t('upload.courseMaterialTotalSizeLimit', {
          n: Math.floor(MAX_DOCUMENT_BUNDLE_TOTAL_SIZE_BYTES / 1024 / 1024),
        }),
      );
      return;
    }
    setError(null);
    addCourseMaterials(deduped);
  };

  const briefComplete = requiredBriefFields.every((key) => form[key].trim());
  const filledExtras = optionalBriefFields.filter((key) => form[key].trim());
  const isAdmin = desk?.role === 'org_admin';
  const manageableClasses =
    desk?.classes.filter((group) => isAdmin || group.adminUserId === desk.userId) ?? [];
  const authorized =
    session.status === 'signed-in' &&
    (session.account.role === 'teacher' || session.account.role === 'org_admin') &&
    !!desk?.orgId;
  const canSubmit =
    authorized && quoteOk && manageableClasses.length > 0 && !preparingGenerate && !restoringFiles;
  const canGenerate = canSubmit && !!form.requirement.trim() && briefComplete;

  const acceptQuote = useCallback((ok: boolean) => setQuoteOk(ok), []);
  const handleQuoteState = useCallback((state: LessonQuoteState) => setQuoteState(state), []);

  const renderBriefField = (key: BriefField, required: boolean) => (
    <div key={key} className="min-w-0 space-y-1">
      <LessonFieldLabel field={key} required={required} />
      <input
        id={`lesson-${key}`}
        required={required}
        value={form[key]}
        onChange={(event) => updateForm(key, event.target.value)}
        placeholder={t(`upload.${key}Example`)}
        className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-[13px] placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
      />
    </div>
  );

  const handleGenerate = async () => {
    if (preparingGenerate || restoringFiles) return;
    if (!authorized) {
      setError(t('teacherWorkspace.generateNotAllowed'));
      return;
    }
    if (!form.requirement.trim()) {
      setError(t('upload.requirementRequired'));
      return;
    }
    if (!briefComplete) {
      setError(t('upload.lessonBriefRequired'));
      return;
    }
    if (manageableClasses.length === 0) {
      setError(t('teacherWorkspace.noClasses'));
      return;
    }
    if (missing.length) {
      setError('请重新选择附件或确认不再使用。');
      return;
    }
    if (!quoteOk) {
      setError(t('teacherWorkspace.quoteNotReady'));
      return;
    }
    setError(null);
    const frozenMaterials = [...form.courseMaterials].sort((a, b) => a.order - b.order);
    const settingsSnapshot = useSettingsStore.getState();
    const frozenPdfProviderId = settingsSnapshot.pdfProviderId;
    const frozenPdfProviderConfig = settingsSnapshot.pdfProvidersConfig?.[frozenPdfProviderId]
      ? {
          apiKey: settingsSnapshot.pdfProvidersConfig[frozenPdfProviderId].apiKey,
          baseUrl: settingsSnapshot.pdfProvidersConfig[frozenPdfProviderId].baseUrl,
          accessKeyId: settingsSnapshot.pdfProvidersConfig[frozenPdfProviderId].accessKeyId,
          accessKeySecret: settingsSnapshot.pdfProvidersConfig[frozenPdfProviderId].accessKeySecret,
        }
      : undefined;
    setPreparingGenerate(true);
    try {
      const userProfile = useUserProfileStore.getState();
      const requirements: UserRequirements = {
        requirement: form.requirement,
        lessonBrief: {
          grade: form.grade.trim(),
          textbook: form.textbook.trim(),
          periods: form.periods.trim(),
          objectives: form.objectives.trim(),
          baseline: form.baseline.trim(),
        },
        userNickname: userProfile.nickname || undefined,
        userBio: userProfile.bio || undefined,
        webSearch: settingsSnapshot.webSearchEnabled || undefined,
        interactiveMode: form.interactiveMode,
      };
      let documentSources: SessionDocumentSource[] | undefined;
      let pdfProviderIdSnapshot: string | undefined;
      let pdfProviderConfig:
        | { apiKey?: string; baseUrl?: string; accessKeyId?: string; accessKeySecret?: string }
        | undefined;
      if (frozenMaterials.length > 0) {
        pdfProviderIdSnapshot = frozenPdfProviderId;
        pdfProviderConfig = frozenPdfProviderConfig;
        const storedDocumentKeys: string[] = [];
        try {
          documentSources = [];
          for (const [index, item] of frozenMaterials.entries()) {
            const reused = storedFiles.current.get(item.id);
            const storageKey = reused ?? (await storeDocumentBlob(item.file));
            if (!reused) storedDocumentKeys.push(storageKey);
            documentSources.push({
              id: item.id,
              name: item.name,
              size: item.size,
              lastModified: item.lastModified,
              mimeType: normalizeDocumentMimeType({
                mimeType: item.file.type,
                fileName: item.file.name,
              }),
              order: index + 1,
              storageKey,
              providerId: pdfProviderIdSnapshot,
            });
          }
        } catch (err) {
          await Promise.allSettled(storedDocumentKeys.map((key) => deleteDocumentBlob(key)));
          throw err;
        }
      }
      const draftSavedAt = new Date().toISOString();
      const sessionState = {
        draftKey,
        draftSavedAt,
        selection: selection.current,
        sessionId: nanoid(),
        requirements,
        pdfText: '',
        pdfImages: [],
        imageStorageIds: [],
        documentSources,
        pdfStorageKey: documentSources?.[0]?.storageKey,
        pdfFileName: documentSources?.[0]?.name,
        documentMimeType: documentSources?.[0]?.mimeType,
        pdfProviderId: pdfProviderIdSnapshot,
        pdfProviderConfig,
        sceneOutlines: null,
        currentStep: 'generating' as const,
        schoolNarrationEnabled: narrationOn,
      };
      sessionStorage.setItem('generationSession', JSON.stringify(sessionState));
      try {
        saveDraft(draftSavedAt, sessionState.sessionId, documentSources);
      } catch {
        // The in-tab handoff can restore the form even when local storage is full.
        setDraftTime('failed');
      }
      changed.current = false;
      router.push('/generation-preview');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('upload.generateFailed'));
    } finally {
      setPreparingGenerate(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (canGenerate && !preparingGenerate) void handleGenerate();
    }
  };

  const handleAvatar = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t('profile.fileTooLarge'));
      return;
    }
    if (!file.type.startsWith('image/')) {
      toast.error(t('profile.invalidFileType'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const image = new window.Image();
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 128;
        const context = canvas.getContext('2d');
        if (!context) return;
        const scale = Math.max(128 / image.width, 128 / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        context.drawImage(image, (128 - width) / 2, (128 - height) / 2, width, height);
        setAvatar(canvas.toDataURL('image/jpeg', 0.85));
      };
      image.src = reader.result as string;
    };
    reader.readAsDataURL(file);
    event.target.value = '';
  };

  if (!desk) {
    return (
      <div className="mx-auto max-w-[840px] p-4 sm:p-8">
        {loadError ? (
          <>
            <p
              role="alert"
              className="rounded-xl border border-destructive/30 p-4 text-sm text-destructive"
            >
              {loadError}
            </p>
            <Button type="button" variant="outline" className="mt-3" onClick={() => void reload()}>
              {t('teacherWorkspace.retry')}
            </Button>
          </>
        ) : (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            {loading ? t('common.loading') : loadError}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[840px] px-3 py-5 sm:px-6 sm:py-8">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="shrink-0 text-lg font-semibold tracking-tight">
          {t('teacherWorkspace.newLesson')}
        </h1>
        <div className="ml-auto flex justify-end min-w-0 flex-1">
          <LibrarySearch />
        </div>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="text-xs">
              {t('teacherWorkspace.help')}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-[min(320px,calc(100vw-2rem))] text-xs leading-relaxed"
          >
            <p className="mb-2 font-semibold">{t('teacherWorkspace.helpTitle')}</p>
            <ol className="space-y-1.5 text-muted-foreground">
              <li>{t('teacherWorkspace.helpStep1')}</li>
              <li>{t('teacherWorkspace.helpStep2')}</li>
              <li>{t('teacherWorkspace.helpStep3')}</li>
            </ol>
          </PopoverContent>
        </Popover>
      </div>

      <WorkspaceTasks compact />
      {draftTime ? (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {restored ? (
            <button
              type="button"
              className="font-medium text-primary"
              onClick={() => {
                setExpanded(true);
                document.getElementById('lesson-topic')?.focus();
              }}
            >
              继续填写
            </button>
          ) : null}
          {draftTime === 'failed'
            ? '浏览器未能保存草稿，请先保留输入内容'
            : '草稿仅保存在此浏览器 · ' + new Date(draftTime).toLocaleString()}
          <button
            type="button"
            disabled={restoringFiles || preparingGenerate}
            className="ml-auto hover:underline"
            onClick={() => {
              if (!window.confirm('清空当前备课草稿和附件选择？')) return;
              try {
                localStorage.removeItem(draftKey);
              } catch {
                setError('清除草稿失败');
                return;
              }
              if (handoff.current && pendingPreparation(draftKey, handoff.current))
                sessionStorage.removeItem('generationSession');
              handoff.current = undefined;
              selection.current = undefined;
              storedFiles.current.clear();
              changed.current = false;
              setExpanded(true);
              setForm(initialFormState);
              setMissing([]);
              setDraftTime('');
              setRestored(false);
              setNarrationOn(false);
              setError(null);
              setMoreOpen(false);
            }}
          >
            清空草稿
          </button>
        </div>
      ) : null}
      {restoringFiles ? (
        <p role="status">正在恢复教材附件…</p>
      ) : missing.length ? (
        <p role="status" className="mb-3 text-sm text-amber-700">
          请重新选择附件：{missing.join('、')}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => {
              changed.current = true;
              setMissing([]);
            }}
          >
            不再使用
          </button>
        </p>
      ) : null}
      <form
        onFocus={() => setExpanded(true)}
        noValidate
        className="space-y-4 rounded-2xl border border-border/70 bg-background/95 p-4 shadow-sm sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          void handleGenerate();
        }}
      >
        <div className="space-y-1.5">
          <LessonFieldLabel field="topic" required />
          <textarea
            id="lesson-topic"
            aria-label={t('teacherWorkspace.topicLabel')}
            required
            rows={desk?.recent?.length && !expanded && !form.requirement ? 1 : 3}
            value={form.requirement}
            onChange={(event) => updateForm('requirement', event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('upload.topicExample')}
            className="min-h-[54px] w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-[13px] leading-relaxed placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>
        {desk?.recent?.length && !expanded && !form.requirement && !restored ? (
          <button
            className="text-sm text-primary hover:underline"
            type="button"
            onClick={() => {
              setExpanded(true);
              document.getElementById('lesson-topic')?.focus();
            }}
          >
            填写年级和教学目标 →
          </button>
        ) : null}
        <div
          className={
            desk?.recent?.length && !expanded && !form.requirement && !restored
              ? 'hidden'
              : 'contents'
          }
        >
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            {renderBriefField('grade', true)}
            {renderBriefField('objectives', true)}
          </div>

          <details
            open={(restored && filledExtras.length > 0) || undefined}
            className="group rounded-lg border border-border/70 bg-muted/10"
          >
            <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-3 py-2.5 text-[13px] text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="size-3.5 transition-transform group-open:rotate-90"
                aria-hidden="true"
              />
              <span className="font-medium text-foreground">
                {t('teacherWorkspace.extraDetails')}
              </span>
              <span className="truncate text-xs">
                {filledExtras.length
                  ? filledExtras.map((key) => t(`upload.${key}`)).join(' · ')
                  : t('upload.optional')}
              </span>
            </summary>
            <div className="grid gap-x-4 gap-y-3 border-t border-border/60 p-3 md:grid-cols-3">
              {optionalBriefFields.map((key) => renderBriefField(key, false))}
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={materialInputRef}
              type="file"
              multiple
              accept={acceptForCurrentProvider}
              aria-label={t('teacherWorkspace.uploadMaterials')}
              className="hidden"
              disabled={preparingGenerate}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                if (files.length > 0) handleMaterialFiles(files);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={preparingGenerate}
              onClick={() => materialInputRef.current?.click()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border/70 px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Paperclip className="size-3.5" aria-hidden="true" />
              {t('teacherWorkspace.addMaterials')}
            </button>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-pressed={narrationOn}
                  title={t('teacherWorkspace.narrationHint')}
                  onClick={() => {
                    changed.current = true;
                    setNarrationOn((value) => !value);
                  }}
                  disabled={preparingGenerate}
                  className={cn(
                    'inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                    narrationOn
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300'
                      : 'border-border/70 text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {narrationOn ? (
                    <Volume2 className="size-3.5" aria-hidden="true" />
                  ) : (
                    <VolumeX className="size-3.5" aria-hidden="true" />
                  )}
                  {narrationOn
                    ? t('teacherWorkspace.narrationOn')
                    : t('teacherWorkspace.narrationOff')}
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-64 text-xs">
                {t('teacherWorkspace.narrationHint')}
              </TooltipContent>
            </Tooltip>
            <button
              type="button"
              aria-expanded={moreOpen}
              aria-controls="more-class-settings"
              onClick={() => setMoreOpen((value) => !value)}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border/70 px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              {t('teacherWorkspace.moreSettings')}
              <ChevronDown
                className={cn('size-3.5 transition-transform', moreOpen && 'rotate-180')}
                aria-hidden="true"
              />
            </button>
          </div>

          {form.courseMaterials.length > 0 ? (
            <ul aria-label={t('teacherWorkspace.attachedMaterials')} className="space-y-1.5">
              {[...form.courseMaterials]
                .sort((a, b) => a.order - b.order)
                .map((item) => (
                  <li
                    key={item.id}
                    className="flex min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs"
                  >
                    <Paperclip
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate" title={item.name}>
                      {item.name}
                    </span>
                    <button
                      type="button"
                      disabled={preparingGenerate}
                      aria-label={`${t('toolbar.removeCourseMaterial')} ${item.name}`}
                      onClick={() => removeCourseMaterial(item.id)}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
            </ul>
          ) : null}

          {moreOpen ? (
            <div
              id="more-class-settings"
              className="space-y-4 overflow-hidden rounded-xl border border-border/70 bg-muted/10 p-3"
            >
              <div className="flex flex-wrap items-center gap-3">
                <img
                  src={avatar}
                  alt=""
                  className="size-10 rounded-full object-cover ring-1 ring-border/60"
                />
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  aria-label={t('profile.chooseAvatar')}
                  onChange={handleAvatar}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => avatarInputRef.current?.click()}
                >
                  <ImagePlus className="size-3.5" aria-hidden="true" />
                  {t('profile.chooseAvatar')}
                </Button>
                <label className="flex min-w-[160px] flex-1 items-center gap-2 text-xs text-muted-foreground">
                  <span className="shrink-0">{t('profile.title')}</span>
                  <Input
                    value={nickname}
                    onChange={(event) => setNickname(event.target.value)}
                    placeholder={t('profile.defaultTeacherNickname')}
                    maxLength={40}
                    aria-label={t('profile.title')}
                    className="h-8 text-xs"
                  />
                </label>
              </div>
              <div className="flex max-w-full flex-wrap items-center gap-2">
                <div className="max-w-full overflow-x-auto pb-1">
                  <AgentBar />
                </div>
                <InteractiveModeButton
                  pressed={form.interactiveMode}
                  label={t('toolbar.interactiveModeLabel')}
                  onPressedChange={(pressed) => updateForm('interactiveMode', pressed)}
                />
              </div>
              {webSearchAvailable ? (
                <button
                  type="button"
                  aria-pressed={webSearchEnabled}
                  onClick={() => setWebSearchEnabled(!webSearchEnabled)}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
                    webSearchEnabled
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300'
                      : 'border-border/70 text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {t('toolbar.webSearchProvider')}
                  {webSearchEnabled && webSearchProviderId ? ` · ${webSearchProviderId}` : ''}
                </button>
              ) : null}
              <textarea
                value={bio}
                onChange={(event) => setBio(event.target.value)}
                placeholder={t('profile.bioPlaceholder')}
                aria-label={t('profile.title')}
                rows={3}
                className="w-full resize-y rounded-md border border-input bg-background px-2.5 py-1.5 text-xs placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
            </div>
          ) : null}

          {manageableClasses.length === 0 ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200"
            >
              <span>{t('teacherWorkspace.noClasses')}</span>
              {isAdmin ? (
                <Link href="/school/classes" className="font-medium underline">
                  {t('teacherWorkspace.goToClasses')}
                </Link>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}

          <div className="flex flex-col gap-3 border-t border-border/60 pt-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">
                {t('teacherWorkspace.expectedFee')} · {t('teacherWorkspace.availableBalance')}
              </div>
              <LessonQuote
                key={quoteKey}
                onSufficient={acceptQuote}
                onState={handleQuoteState}
                className="px-0 pb-0"
              />
              {quoteState.ready && quoteState.failed ? (
                <button
                  type="button"
                  onClick={() => setQuoteKey((value) => value + 1)}
                  className="text-xs text-primary underline"
                >
                  {t('teacherWorkspace.recheckQuote')}
                </button>
              ) : null}
              {quoteState.ready && !quoteState.failed && !quoteState.sufficient ? (
                <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                  <span>
                    {isAdmin
                      ? t('teacherWorkspace.quoteInsufficientAdmin')
                      : t('teacherWorkspace.quoteInsufficientTeacher')}
                  </span>
                  {isAdmin ? (
                    <Link href="/school/wallet" className="text-primary underline">
                      {t('teacherWorkspace.goToWallet')}
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button
              type="submit"
              disabled={!canSubmit}
              className={cn(
                'inline-flex h-10 min-w-[128px] shrink-0 items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-medium transition-all',
                canSubmit
                  ? 'bg-primary text-primary-foreground shadow-sm hover:opacity-90'
                  : 'cursor-not-allowed bg-muted text-muted-foreground/50',
              )}
            >
              {preparingGenerate ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  {t('teacherWorkspace.preparing')}
                </>
              ) : (
                <>
                  {t('teacherWorkspace.startPreparing')}
                  <Plus className="size-4" aria-hidden="true" />
                </>
              )}
            </button>
          </div>
        </div>
      </form>
      <ContinueLessons />
    </div>
  );
}
