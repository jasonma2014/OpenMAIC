import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

import { isSaasEnabled, isUniversityMode } from '@/lib/config/feature-flags';
import {
  SaasConflictError,
  SaasInputError,
  deleteSession,
  principalForToken,
  signupCreditMilliYuan,
  type SaasPrincipal,
} from '@/lib/saas/accounts';
import { loadDesk, startAccountSession, switchAccountOrg } from '@/lib/saas/desk';
import {
  SchoolError,
  applyToSchool,
  confirmCourseEntry,
  createClassGroup,
  createSchool,
  decideJoinRequest,
  loginWithEmail,
  registerEmailAccount,
  removeMember,
} from '@/lib/saas/school';
import { schoolRepository } from '@/lib/saas/school-store';
import { prepareLesson } from '@/lib/saas/lessons';
import {
  addCourseChapter,
  addCourseTeamMember,
  createCourse,
  createCourseVersion,
  createOffering,
  enrollStudent,
  getCourseVersion,
  getOffering,
  listCourseChapters,
  listCourseVersions,
  listCourses,
  listEnrollments,
  listOfferings,
  publishCourseVersion,
} from '@/lib/saas/courses';
import { readWallet, rechargeTrialWallet } from '@/lib/saas/wallet';
import { setTestSeat } from '@/lib/saas/data-origin';
import { createStudentInvite, revokeStudentEnrollment } from '@/lib/saas/invites';
import { importStudentRoster } from '@/lib/saas/roster';
import { listAuditEvents } from '@/lib/saas/audit';
import {
  addKnowledgeEdge,
  courseCoverage,
  createKnowledgePoint,
  deleteKnowledgePoint,
  listKnowledgeEdges,
  listKnowledgePoints,
  listPointResources,
  exportKnowledgeGraph,
  importKnowledgeGraph,
  listSelfAssessments,
  mergeKnowledgePoints,
  setLessonKnowledgeMapping,
  submitSelfAssessment,
  updateKnowledgePoint,
} from '@/lib/saas/knowledge';
import { extractKnowledgePoints } from '@/lib/saas/knowledge-extract';
import { createKnowledgeGenerator } from '@/lib/saas/knowledge-generator';
import { SAAS_SESSION_COOKIE, sessionCookieOptions } from '@/lib/saas/cookie';
import { openSaasDb } from '@/lib/saas/db';
import { apiError, apiSuccess } from '@/lib/server/api-response';

export function saasDisabled(): NextResponse {
  return apiError('INVALID_REQUEST', 404, 'Not found');
}

export function principalBody(principal: SaasPrincipal): Record<string, unknown> {
  return {
    userId: principal.userId,
    email: principal.email,
    orgId: principal.orgId,
    orgName: principal.orgName,
    role: principal.role,
    balanceMilliYuan: principal.balanceMilliYuan,
  };
}

export async function readSessionToken(): Promise<string> {
  const cookieStore = await cookies();
  return cookieStore.get(SAAS_SESSION_COOKIE)?.value ?? '';
}

export async function writeSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SAAS_SESSION_COOKIE, token, sessionCookieOptions());
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SAAS_SESSION_COOKIE, '', { ...sessionCookieOptions(), maxAge: 0 });
}

export function saasErrorResponse(error: unknown): NextResponse {
  if (error instanceof SaasInputError) return apiError('INVALID_REQUEST', 400, error.message);
  if (error instanceof SaasConflictError) return apiError('INVALID_REQUEST', 409, error.message);
  if (error instanceof SchoolError)
    return apiError('INVALID_REQUEST', 400, schoolMessage(error.reason));
  console.error('SaaS action failed', error);
  return apiError('INTERNAL_ERROR', 503, 'SaaS database is unavailable');
}

function schoolMessage(reason: SchoolError['reason']): string {
  if (reason === 'email-taken') return '这个邮箱已经注册过';
  if (reason === 'already-member') return '你已经在这所学校里';
  if (reason === 'forbidden') return '没有权限做这件事';
  if (reason === 'invalid-name') return '请填写姓名';
  return '没有找到这所学校或这节课';
}

function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}

export async function registerFromBody(body: unknown): Promise<NextResponse> {
  if (!isSaasEnabled()) return saasDisabled();
  const record = asRecord(body);
  if (isUniversityMode() && record.kind === 'student')
    return apiError('INVALID_REQUEST', 403, '高校版暂不开放学生自注册');
  try {
    const db = await openSaasDb();
    const { token, user } = await db.transaction(async (tx) => {
      const schools = schoolRepository(tx);
      const user = await registerEmailAccount({
        email: record.email,
        password: record.password,
        name: record.name,
        kind: record.kind,
        schools,
      });
      let orgId: string | null = null;
      if (record.kind === 'teacher' && record.action === 'create') {
        const school = await createSchool({
          userId: user.id,
          orgName: record.orgName,
          now: Date.now(),
          schools,
          signupCredit: signupCreditMilliYuan(process.env.OPENMAIC_SAAS_SIGNUP_CREDIT_MILLI_YUAN),
        });
        orgId = school.id;
      } else if (typeof record.joinCode === 'string' && record.joinCode.trim() !== '') {
        await applyToSchool({
          userId: user.id,
          joinCode: record.joinCode,
          now: Date.now(),
          schools,
        });
      }
      return { token: await startAccountSession(tx, user.id, orgId), user };
    });
    await writeSessionCookie(token);
    const desk = await loadDesk(db, token);
    return apiSuccess(desk ? { ...desk } : { userId: user.id }, 201);
  } catch (error) {
    return saasErrorResponse(error);
  }
}

export async function loginFromBody(body: unknown): Promise<NextResponse> {
  if (!isSaasEnabled()) return saasDisabled();
  const record = asRecord(body);
  try {
    const db = await openSaasDb();
    const schools = schoolRepository(db);
    const user = await loginWithEmail({
      email: record.email,
      password: record.password,
      schools,
    });
    if (!user) return apiError('INVALID_CREDENTIALS', 401, '邮箱或密码不正确');
    const token = await startAccountSession(db, user.id, null);
    await writeSessionCookie(token);
    const desk = await loadDesk(db, token);
    return apiSuccess(desk ? { ...desk } : { userId: user.id });
  } catch (error) {
    return saasErrorResponse(error);
  }
}

export async function logoutCurrentSession(): Promise<NextResponse> {
  if (!isSaasEnabled()) return saasDisabled();
  try {
    const token = await readSessionToken();
    if (token) await deleteSession(await openSaasDb(), token);
    await clearSessionCookie();
    return apiSuccess({ signedOut: true });
  } catch (error) {
    return saasErrorResponse(error);
  }
}

export async function currentSession(): Promise<NextResponse> {
  if (!isSaasEnabled()) return saasDisabled();
  try {
    const token = await readSessionToken();
    const db = await openSaasDb();
    const desk = token ? await loadDesk(db, token) : null;
    if (desk) return apiSuccess({ ...desk });
    const principal = token ? await principalForToken(db, token) : undefined;
    if (!principal) return apiError('UNAUTHENTICATED', 401, 'Sign in required');
    return apiSuccess(principalBody(principal));
  } catch (error) {
    return saasErrorResponse(error);
  }
}

export async function schoolActionFromBody(body: unknown): Promise<NextResponse> {
  if (!isSaasEnabled()) return saasDisabled();
  const record = asRecord(body);
  try {
    const token = await readSessionToken();
    const database = await openSaasDb();
    return await database.transaction(async (db) => {
      const desk = token ? await loadDesk(db, token) : null;
      if (!desk) return apiError('UNAUTHENTICATED', 401, 'Sign in required');
      const schools = schoolRepository(db);
      const action = record.action;
      if (
        isUniversityMode() &&
        desk.kind === 'student' &&
        (action === 'apply' || action === 'course-entry')
      )
        return apiError('INVALID_REQUEST', 403, '高校版暂不开放学生自助加入和课程码入口');
      if (action === 'wallet' || action === 'top-up') {
        if (!desk.orgId) throw new SchoolError('forbidden');
        return apiSuccess(
          action === 'wallet'
            ? await readWallet(db, desk.orgId, desk.userId)
            : await rechargeTrialWallet(db, {
                orgId: desk.orgId,
                userId: desk.userId,
                amountMilliYuan: record.amountMilliYuan,
                requestId: record.requestId,
              }),
        );
      } else if (action === 'create') {
        const school = await createSchool({
          userId: desk.userId,
          orgName: record.orgName,
          now: Date.now(),
          schools,
          signupCredit: signupCreditMilliYuan(process.env.OPENMAIC_SAAS_SIGNUP_CREDIT_MILLI_YUAN),
        });
        await switchAccountOrg(db, token, school.id);
      } else if (action === 'apply') {
        await applyToSchool({
          userId: desk.userId,
          joinCode: record.joinCode,
          now: Date.now(),
          schools,
        });
      } else if (action === 'decide') {
        if (record.decision !== 'approve' && record.decision !== 'reject') {
          return apiError('INVALID_REQUEST', 400, '请选择通过或拒绝');
        }
        if (typeof record.requestId !== 'string')
          return apiError('INVALID_REQUEST', 400, '缺少申请');
        const request = await schools.findRequest(record.requestId);
        if (!request || request.orgId !== desk.orgId) throw new SchoolError('forbidden');
        await decideJoinRequest({
          requestId: record.requestId,
          actorUserId: desk.userId,
          decision: record.decision,
          schools,
        });
      } else if (action === 'remove') {
        if (!desk.orgId || typeof record.userId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少要移出的人');
        }
        await removeMember({
          orgId: desk.orgId,
          actorUserId: desk.userId,
          userId: record.userId,
          schools,
        });
      } else if (action === 'test-seat') {
        // U16-b: mark a student membership as a test seat so their answers never
        // count as formal learning data. Authority is checked against the stored
        // membership inside setTestSeat.
        if (!desk.orgId || typeof record.userId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少要标记的学生');
        }
        if (typeof record.isTest !== 'boolean') {
          return apiError('INVALID_REQUEST', 400, '请说明是否为测试账号');
        }
        await setTestSeat(
          db,
          { userId: desk.userId, orgId: desk.orgId },
          record.userId,
          record.isTest,
        );
      } else if (action === 'invite-student') {
        // U16-a: the school opens the student account and the enrollment in one
        // act, so an invited student is exactly an enrolled student.
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        const invite = await createStudentInvite(
          db,
          { userId: desk.userId, orgId: desk.orgId },
          { email: record.email, name: record.name, offeringId: record.offeringId },
        );
        return apiSuccess(
          {
            invitePath: `/join/${invite.token}`,
            studentId: invite.studentId,
            expiresAt: invite.expiresAt,
          },
          201,
        );
      } else if (action === 'revoke-enrollment') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        if (typeof record.offeringId !== 'string' || typeof record.userId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少教学班或学生');
        }
        await revokeStudentEnrollment(
          db,
          { userId: desk.userId, orgId: desk.orgId },
          record.offeringId,
          record.userId,
        );
      } else if (action === 'import-roster') {
        // U16-d: one paste opens accounts for a whole class. The invite paths are
        // returned once; nothing stores the plaintext token.
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        const report = await importStudentRoster(
          db,
          { userId: desk.userId, orgId: desk.orgId },
          { offeringId: record.offeringId, csv: record.csv },
        );
        return apiSuccess(
          {
            created: report.created.map((row) => ({
              line: row.line,
              email: row.email,
              invitePath: `/join/${row.token}`,
            })),
            skipped: report.skipped,
            errors: report.errors,
          },
          201,
        );
      } else if (action === 'audit-list') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        const limit = typeof record.limit === 'number' ? record.limit : 100;
        const events = await listAuditEvents(db, { userId: desk.userId, orgId: desk.orgId }, limit);
        if (!events) return apiError('INVALID_REQUEST', 403, '只有学校管理员可以查看操作记录');
        return apiSuccess({ events });
      } else if (action === 'knowledge-list') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        const actor = { userId: desk.userId, orgId: desk.orgId };
        return apiSuccess({
          points: await listKnowledgePoints(db, actor, record.courseId),
          edges: await listKnowledgeEdges(db, actor, record.courseId),
          coverage: await courseCoverage(db, actor, record.courseId),
        });
      } else if (action === 'knowledge-create') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        return apiSuccess(
          {
            point: await createKnowledgePoint(
              db,
              { userId: desk.userId, orgId: desk.orgId },
              {
                courseId: record.courseId,
                title: record.title,
                summary: record.summary,
                sourceRef: record.sourceRef,
                kind: record.kind,
                standardAnswer: record.standardAnswer,
              },
            ),
          },
          201,
        );
      } else if (action === 'knowledge-update') {
        if (!desk.orgId || typeof record.pointId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少知识点');
        }
        await updateKnowledgePoint(db, { userId: desk.userId, orgId: desk.orgId }, record.pointId, {
          title: record.title,
          summary: record.summary,
          status: record.status,
          standardAnswer: record.standardAnswer,
        });
      } else if (action === 'question-assess') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        return apiSuccess(
          {
            assessment: await submitSelfAssessment(
              db,
              { userId: desk.userId, orgId: desk.orgId, role: desk.role ?? undefined },
              {
                questionId: record.questionId,
                lessonId: record.lessonId,
                answer: record.answer,
                rating: record.rating,
              },
            ),
          },
          201,
        );
      } else if (action === 'question-assessments') {
        if (!desk.orgId || typeof record.questionId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少问题');
        }
        return apiSuccess({
          assessments: await listSelfAssessments(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.questionId,
          ),
        });
      } else if (action === 'knowledge-delete') {
        if (!desk.orgId || typeof record.pointId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少知识点');
        }
        await deleteKnowledgePoint(db, { userId: desk.userId, orgId: desk.orgId }, record.pointId);
      } else if (action === 'knowledge-edge') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        return apiSuccess(
          {
            edge: await addKnowledgeEdge(
              db,
              { userId: desk.userId, orgId: desk.orgId },
              {
                courseId: record.courseId,
                fromId: record.fromId,
                toId: record.toId,
                kind: record.kind,
              },
            ),
          },
          201,
        );
      } else if (action === 'knowledge-extract') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        return apiSuccess(
          await extractKnowledgePoints(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            {
              courseId: record.courseId,
              text: record.text,
              kind: record.kind,
              generate: createKnowledgeGenerator(),
            },
          ),
          201,
        );
      } else if (action === 'knowledge-resources') {
        if (!desk.orgId || typeof record.pointId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少知识点');
        }
        return apiSuccess({
          resources: await listPointResources(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.pointId,
          ),
        });
      } else if (action === 'knowledge-export') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        return apiSuccess({
          graph: await exportKnowledgeGraph(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.courseId,
          ),
        });
      } else if (action === 'knowledge-import') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        return apiSuccess({
          imported: await importKnowledgeGraph(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            { courseId: record.courseId, graph: record.graph },
          ),
        });
      } else if (action === 'knowledge-merge') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        return apiSuccess(
          {
            merge: await mergeKnowledgePoints(
              db,
              { userId: desk.userId, orgId: desk.orgId },
              {
                courseId: record.courseId,
                fromId: record.fromId,
                intoId: record.intoId,
              },
            ),
          },
          200,
        );
      } else if (action === 'lesson-map') {
        if (!desk.orgId) return apiError('INVALID_REQUEST', 400, '请先加入学校');
        return apiSuccess({
          mapping: await setLessonKnowledgeMapping(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            {
              stageId: record.stageId,
              chapterId: record.chapterId,
              pointIds: record.pointIds,
            },
          ),
        });
      } else if (action === 'class') {
        if (!desk.orgId || typeof record.adminUserId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '请选择班级管理员');
        }
        await createClassGroup({
          actorUserId: desk.userId,
          orgId: desk.orgId,
          name: record.name,
          adminUserId: record.adminUserId,
          schools,
        });
      } else if (action === 'course-create') {
        if (!desk.orgId) throw new SchoolError('forbidden');
        return apiSuccess(
          {
            course: await createCourse(
              db,
              { userId: desk.userId, orgId: desk.orgId },
              {
                title: record.title,
                grade: record.grade,
                subject: record.subject,
                departmentId: record.departmentId,
                chapters: record.chapters,
              },
            ),
          },
          201,
        );
      } else if (action === 'course-list') {
        if (!desk.orgId) throw new SchoolError('forbidden');
        return apiSuccess({
          courses: await listCourses(db, { userId: desk.userId, orgId: desk.orgId }),
        });
      } else if (action === 'course-chapter') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        return apiSuccess(
          {
            chapter: await addCourseChapter(
              db,
              { userId: desk.userId, orgId: desk.orgId },
              record.courseId,
              { title: record.title },
            ),
          },
          201,
        );
      } else if (action === 'course-chapters') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        return apiSuccess({
          chapters: await listCourseChapters(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.courseId,
          ),
        });
      } else if (action === 'workspace-team') {
        if (
          !desk.orgId ||
          desk.role !== 'org_admin' ||
          typeof record.courseId !== 'string' ||
          typeof record.userId !== 'string'
        )
          throw new SchoolError('forbidden');
        const added = await db.query(
          `INSERT INTO saas_course_team(course_id,user_id,role)
           SELECT c.id, m.user_id, 'teacher' FROM saas_courses c
           JOIN saas_memberships m ON m.org_id=c.org_id AND m.user_id=$2 AND m.role='teacher'
           JOIN saas_memberships a ON a.org_id=c.org_id AND a.user_id=$3 AND a.role='org_admin'
           WHERE c.id=$1 AND c.org_id=$4
           ON CONFLICT DO NOTHING RETURNING role`,
          [record.courseId, record.userId, desk.userId, desk.orgId],
        );
        if (!added.rows.length) {
          const existing = await db.query(
            `SELECT 1 FROM saas_course_team t JOIN saas_courses c ON c.id=t.course_id
             JOIN saas_memberships m ON m.org_id=c.org_id AND m.user_id=t.user_id AND m.role='teacher'
             WHERE t.course_id=$1 AND t.user_id=$2 AND c.org_id=$3`,
            [record.courseId, record.userId, desk.orgId],
          );
          if (!existing.rows.length) throw new SchoolError('forbidden');
        }
        return apiSuccess({ added: !!added.rows.length });
      } else if (action === 'course-team') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        return apiSuccess(
          await addCourseTeamMember(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.courseId,
            { userId: record.userId, role: record.role },
          ),
        );
      } else if (action === 'course-version-create') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        return apiSuccess(
          {
            version: await createCourseVersion(
              db,
              { userId: desk.userId, orgId: desk.orgId },
              record.courseId,
              { changeSummary: record.changeSummary },
            ),
          },
          201,
        );
      } else if (action === 'course-version-publish') {
        if (
          !desk.orgId ||
          typeof record.courseId !== 'string' ||
          typeof record.versionId !== 'string'
        ) {
          return apiError('INVALID_REQUEST', 400, '缺少课程版本');
        }
        return apiSuccess({
          version: await publishCourseVersion(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.courseId,
            record.versionId,
          ),
        });
      } else if (action === 'course-version-list') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        return apiSuccess({
          versions: await listCourseVersions(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.courseId,
          ),
        });
      } else if (action === 'course-version-get') {
        if (
          !desk.orgId ||
          typeof record.courseId !== 'string' ||
          typeof record.versionId !== 'string'
        ) {
          return apiError('INVALID_REQUEST', 400, '缺少课程版本');
        }
        return apiSuccess({
          version: await getCourseVersion(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.courseId,
            record.versionId,
          ),
        });
      } else if (action === 'offering-create') {
        if (!desk.orgId) throw new SchoolError('forbidden');
        return apiSuccess(
          {
            offering: await createOffering(
              db,
              { userId: desk.userId, orgId: desk.orgId },
              {
                courseId: record.courseId,
                classGroupId: record.classGroupId,
                termId: record.termId,
              },
            ),
          },
          201,
        );
      } else if (action === 'offering-list') {
        if (!desk.orgId || typeof record.courseId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少课程');
        }
        return apiSuccess({
          offerings: await listOfferings(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.courseId,
          ),
        });
      } else if (action === 'offering-get') {
        if (!desk.orgId || typeof record.offeringId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少开课');
        }
        return apiSuccess({
          offering: await getOffering(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.offeringId,
          ),
        });
      } else if (action === 'offering-enroll') {
        if (!desk.orgId || typeof record.offeringId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少开课');
        }
        return apiSuccess(
          await enrollStudent(db, { userId: desk.userId, orgId: desk.orgId }, record.offeringId, {
            userId: record.userId,
            email: record.email,
          }),
          201,
        );
      } else if (action === 'offering-enrollments') {
        if (!desk.orgId || typeof record.offeringId !== 'string') {
          return apiError('INVALID_REQUEST', 400, '缺少开课');
        }
        return apiSuccess({
          enrollments: await listEnrollments(
            db,
            { userId: desk.userId, orgId: desk.orgId },
            record.offeringId,
          ),
        });
      } else if (action === 'prepare-lesson') {
        if (!desk.orgId) throw new SchoolError('forbidden');
        if (desk.role !== 'org_admin' && desk.role !== 'teacher')
          return apiError('INVALID_REQUEST', 403, '没有权限创建备课');
        return apiSuccess(
          await prepareLesson(db, {
            userId: desk.userId,
            orgId: desk.orgId,
            classGroupId: record.classGroupId,
            title: record.title,
            grade: record.grade,
            subject: record.subject,
            courseId: record.courseId,
            chapterId: record.chapterId,
            offeringId: record.offeringId,
          }),
          201,
        );
      } else if (action === 'class-admin') {
        if (
          desk.role !== 'org_admin' ||
          !desk.orgId ||
          typeof record.classGroupId !== 'string' ||
          typeof record.adminUserId !== 'string'
        ) {
          throw new SchoolError('forbidden');
        }
        const updated = await db.query<{ id: string }>(
          `UPDATE saas_class_groups SET admin_user_id = $3
         WHERE id = $1 AND org_id = $2
           AND EXISTS (SELECT 1 FROM saas_memberships WHERE org_id = $2 AND user_id = $3 AND role IN ('org_admin', 'teacher'))
         RETURNING id`,
          [record.classGroupId, desk.orgId, record.adminUserId],
        );
        if (!updated.rows.length) throw new SchoolError('forbidden');
        // U03: the class teacher also joins the team of every course taught in
        // that class, so reassigning a class keeps content permissions with
        // the person now responsible for it.
        await db.query(
          `INSERT INTO saas_course_team (course_id, user_id, role)
           SELECT DISTINCT o.course_id, $3, 'teacher'
             FROM saas_offerings o
            WHERE o.org_id = $2 AND o.class_group_id = $1
           ON CONFLICT (course_id, user_id) DO UPDATE
             SET role = CASE WHEN saas_course_team.role = 'owner' THEN 'owner' ELSE 'teacher' END`,
          [record.classGroupId, desk.orgId, record.adminUserId],
        );
      } else if (action === 'course-entry') {
        const entry = await confirmCourseEntry({
          userId: desk.userId,
          currentOrgId: desk.orgId,
          code: record.code,
          schools,
        });
        return apiSuccess(entry);
      } else if (action === 'switch') {
        if (typeof record.orgId !== 'string') return apiError('INVALID_REQUEST', 400, '请选择学校');
        const switched = await switchAccountOrg(db, token, record.orgId);
        if (!switched) return apiError('INVALID_REQUEST', 400, '你还不是这所学校的成员');
      } else {
        return apiError('INVALID_REQUEST', 400, '无法识别的操作');
      }
      const next = await loadDesk(db, token);
      return apiSuccess(next ? { ...next } : { userId: desk.userId });
    });
  } catch (error) {
    return saasErrorResponse(error);
  }
}
