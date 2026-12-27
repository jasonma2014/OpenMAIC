import { test, expect as baseExpect } from '@playwright/test';
import { Pool } from 'pg';

const expect = baseExpect.configure({ timeout: 15_000 });

// Opt-in integration suite: real local school DB, no model calls or payments.
test.skip(
  process.env.MINGKE_SCHOOL_E2E !== 'true',
  'Requires school-mode local server and database',
);

/**
 * U16-a: the school opens the account, the student does not sign up.
 * Run with MINGKE_UNIVERSITY_E2E=true so the server starts in university mode.
 */
test('a school-issued invite opens the student account and self-signup stays closed', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(15_000);
  const studentContext = await browser.newContext();
  const studentPage = await studentContext.newPage();
  studentPage.setDefaultTimeout(15_000);
  await studentPage.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  const stamp = `mingke-invite-${Date.now()}`;
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL ?? 'postgresql://majian@127.0.0.1:5432/openmaic',
  });
  const orgIds: string[] = [];
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  try {
    // University mode keeps the public student sign-up entry closed.
    await page.goto('/');
    await expect(page.getByText('登录后即可备课')).toBeVisible();
    await expect(page.getByRole('link', { name: '注册教师账号' })).toBeVisible();
    await expect(page.getByRole('link', { name: '学生注册' })).toHaveCount(0);
    await page.screenshot({ path: 'docs/evidence/u03-university-anonymous.png', fullPage: true });
    const studentSignupPage = await page.request.get('/register/student');
    expect(studentSignupPage.status()).toBe(404);
    await page.goto('/register');
    await expect(page.getByRole('button', { name: '学生注册', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '老师注册', exact: true })).toBeVisible();

    await page.goto('/register/teacher');
    await page.getByPlaceholder('姓名', { exact: true }).fill('邀请老师');
    await page.getByPlaceholder('邮箱', { exact: true }).fill(`${stamp}@school.test`);
    await page.getByPlaceholder('密码，至少 8 位').fill('classroom-pass');
    await page.getByPlaceholder('学校名称', { exact: true }).fill('邀请验收学校');
    await page.getByRole('button', { name: '注册', exact: true }).click();
    await page.waitForURL('/');
    const account = await (await page.request.get('/api/saas/school')).json();
    orgIds.push(account.orgId);

    const group = await page.request.post('/api/saas/school', {
      data: { action: 'class', name: '本科一班', adminUserId: account.userId },
    });
    expect(group.status(), await group.text()).toBe(200);
    const classGroupId = (await (await page.request.get('/api/saas/school')).json()).classes[0].id;
    const course = await (
      await page.request.post('/api/saas/school', {
        data: {
          action: 'course-create',
          title: 'WEBGIS 技术与地理信息服务',
          grade: '本科三年级',
          subject: '地理信息',
          chapters: ['空间数据基础'],
        },
      })
    ).json();
    const offering = await page.request.post('/api/saas/school', {
      data: { action: 'offering-create', courseId: course.course.id, classGroupId },
    });
    expect(offering.status(), await offering.text()).toBe(201);
    const offeringId = (await offering.json()).offering.id;
    const invited = await page.request.post('/api/saas/school', {
      data: {
        action: 'invite-student',
        email: `invited-${stamp}@school.test`,
        name: '在册学生',
        offeringId,
      },
    });
    expect(invited.status(), await invited.text()).toBe(201);
    const { invitePath, studentId } = await invited.json();
    // U16-c: the school can mark the seat before the student ever signs in.
    const marked = await page.request.post('/api/saas/school', {
      data: { action: 'test-seat', userId: studentId, isTest: true },
    });
    expect(marked.status(), await marked.text()).toBe(200);

    // The student opens the school's link, sets a password, and lands signed in.
    await studentPage.goto(`http://localhost:3002${invitePath}`);
    await expect(studentPage.getByRole('heading', { name: '设置你的登录密码' })).toBeVisible();
    await studentPage.screenshot({ path: 'docs/evidence/u16a-student-invite.png', fullPage: true });
    await studentPage.getByLabel('密码（至少 8 位）').fill('student-pass-1');
    await studentPage.getByRole('button', { name: '开通并进入' }).click();
    await studentPage.waitForURL('http://localhost:3002/');
    const desk = await (await studentPage.request.get('/api/saas/school')).json();
    expect(desk).toMatchObject({ kind: 'student', orgName: '邀请验收学校', isTest: true });
    await expect(studentPage.getByText('邀请验收学校').first()).toBeVisible();
    // U16-c: the student sees the course they are enrolled in, and the test-seat
    // notice that keeps their answers out of formal statistics.
    await expect(studentPage.getByRole('heading', { name: '我的课程' })).toBeVisible();
    await expect(studentPage.getByText('WEBGIS 技术与地理信息服务')).toBeVisible();
    await expect(studentPage.getByText('教师尚未发布可按课时学习的内容。')).toBeVisible();
    await expect(studentPage.getByText(/测试账号 · 你的到课与作答不计入正式统计/)).toBeVisible();
    await studentPage.waitForTimeout(1500);
    await studentPage.screenshot({
      path: 'docs/evidence/u16c-student-courses.png',
      fullPage: true,
    });
    // U16-e: the learner can read what the platform records.
    await studentPage.getByRole('link', { name: '学习数据说明' }).click();
    await expect(studentPage.getByRole('heading', { name: '学习数据说明' })).toBeVisible();
    await studentPage.screenshot({ path: 'docs/evidence/u16e-privacy-notice.png', fullPage: true });
    await studentPage.goto('http://localhost:3002/');

    // The old course-code shortcut stays closed in university mode.
    const shortcut = await studentPage.request.post('/api/saas/school', {
      data: { action: 'course-entry', code: 'ANYCODE' },
    });
    expect(shortcut.status()).toBe(403);
    // A spent invite cannot be reused.
    const reused = await studentPage.request.post('/api/saas/invite', {
      data: { token: invitePath.split('/').pop(), password: 'student-pass-2' },
    });
    expect(reused.status()).toBeGreaterThanOrEqual(400);
    expect(reused.status()).toBeLessThan(500);

    // U16-d: a pasted roster opens a whole class from the 成员管理 page.
    const rosterContext = await browser.newContext();
    const rosterPage = await rosterContext.newPage();
    rosterPage.setDefaultTimeout(15_000);
    await rosterPage.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
    await page.goto('/school/members');
    await page.getByLabel('要导入的课程').selectOption(course.course.id);
    await page.getByLabel('要导入的教学班').selectOption(offeringId);
    await page
      .getByLabel('学生名册')
      .fill(
        [
          'email,name',
          `roster-${stamp}@school.test,名册学生`,
          'bad-email,坏邮箱',
          'no-name@school.test,',
        ].join('\n'),
      );
    await page.getByRole('button', { name: '导入并开通账号' }).click();
    await expect(page.getByText(/已开通 1 人/)).toBeVisible();
    await expect(page.getByText('第 3 行：邮箱格式不正确')).toBeVisible();
    await expect(page.getByText('第 4 行：请填写学生姓名')).toBeVisible();
    // The desk must refresh the member list so the opened student shows up.
    await expect(page.getByText(`roster-${stamp}@school.test`, { exact: true })).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: 'docs/evidence/u16d-roster-import.png', fullPage: true });
    const rosterLink = await page.getByRole('code').first().textContent();
    expect(rosterLink).toMatch(/\/join\//);
    await rosterPage.goto(`http://localhost:3002${rosterLink}`);
    await expect(rosterPage.getByRole('heading', { name: '设置你的登录密码' })).toBeVisible();
    // Dev route compilation can finish after the server-rendered heading paints;
    // let the client form hydrate before typing into its controlled input.
    await rosterPage.waitForTimeout(800);
    await rosterPage.getByLabel('密码（至少 8 位）').fill('student-pass-1');
    await rosterPage.getByRole('button', { name: '开通并进入' }).click();
    await expect(rosterPage.getByRole('heading', { name: '我的课程' })).toBeVisible();
    await expect.poll(() => new URL(rosterPage.url()).pathname).toBe('/');
    await expect(rosterPage.getByText('WEBGIS 技术与地理信息服务')).toBeVisible();
    await rosterContext.close();
  } finally {
    await studentContext.close();
    const orgs = await pool.query(
      'SELECT m.org_id FROM saas_memberships m JOIN saas_users u ON u.id = m.user_id WHERE u.email = $1',
      [`${stamp}@school.test`],
    );
    for (const row of orgs.rows) if (!orgIds.includes(row.org_id)) orgIds.push(row.org_id);
    for (const orgId of orgIds) {
      await pool.query('DELETE FROM saas_student_invites WHERE org_id = $1', [orgId]);
      // Tables that reference the org must go before it: the lesson-graph
      // links, then the graph, then the audit trail.
      await pool.query('DELETE FROM saas_question_self_assessments WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM saas_lesson_knowledge WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM saas_knowledge_edges WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM saas_knowledge_points WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM saas_audit_events WHERE org_id = $1', [orgId]);
      for (const table of [
        'saas_quiz_submissions',
        'saas_attendance',
        'saas_generation_jobs',
        'saas_course_codes',
        'saas_lessons',
      ])
        await pool.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
      await pool.query('DELETE FROM saas_enrollments WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM saas_offerings WHERE org_id = $1', [orgId]);
      await pool.query(
        'DELETE FROM saas_course_team t USING saas_courses c WHERE t.course_id = c.id AND c.org_id = $1',
        [orgId],
      );
      await pool.query(
        'DELETE FROM saas_course_chapters ch USING saas_courses c WHERE ch.course_id = c.id AND c.org_id = $1',
        [orgId],
      );
      await pool.query('DELETE FROM saas_courses WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM saas_terms WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM saas_departments WHERE org_id = $1', [orgId]);
      for (const table of [
        'saas_class_groups',
        'saas_wallet_topups',
        'saas_ledger',
        'saas_classes',
        'saas_join_requests',
        'saas_sessions',
        'saas_memberships',
        'saas_wallets',
      ])
        await pool.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
      await pool.query('DELETE FROM saas_orgs WHERE id = $1', [orgId]);
    }
    // U16-d: the roster student is this run's unique user too.
    await pool.query('DELETE FROM saas_users WHERE email = ANY($1)', [
      [`${stamp}@school.test`, `invited-${stamp}@school.test`, `roster-${stamp}@school.test`],
    ]);
    await pool.end();
  }
});
