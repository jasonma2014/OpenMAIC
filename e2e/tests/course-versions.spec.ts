import { test, expect as baseExpect } from '@playwright/test';
import { Pool } from 'pg';

const expect = baseExpect.configure({ timeout: 15_000 });

// Opt-in integration suite: real local school DB, no model calls or payments.
test.skip(
  process.env.MINGKE_SCHOOL_E2E !== 'true' || !process.env.DATABASE_URL,
  'Requires school-mode local server and database',
);

test('teacher saves immutable course snapshots and publishes one version at a time', async ({
  page,
}) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(15_000);
  const stamp = `course-versions-${Date.now()}`;
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
  });
  const orgIds: string[] = [];
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  try {
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/server-providers')),
      page.goto('/register/teacher'),
    ]);
    await page.getByPlaceholder('姓名', { exact: true }).fill('版本验收老师');
    await page.getByPlaceholder('邮箱', { exact: true }).fill(`${stamp}@school.test`);
    await page.getByPlaceholder('密码，至少 8 位').fill('classroom-pass');
    await page.getByPlaceholder('学校名称', { exact: true }).fill('版本验收学校');
    await page.getByRole('button', { name: '注册', exact: true }).click();
    await page.waitForURL('/');
    const account = await (await page.request.get('/api/saas/school')).json();
    orgIds.push(account.orgId);

    const group = await page.request.post('/api/saas/school', {
      data: { action: 'class', name: '版本班', adminUserId: account.userId },
    });
    expect(group.status(), await group.text()).toBe(200);
    const desk = await (await page.request.get('/api/saas/school')).json();
    const classGroupId = desk.classes[0].id as string;
    const created = await page.request.post('/api/saas/school', {
      data: {
        action: 'course-create',
        title: '版本验收课程',
        grade: '大三',
        subject: '材料科学',
        chapters: ['第一章 表面', '第二章 界面'],
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const course = (await created.json()).course as { id: string };
    const chaptersResponse = await page.request.post('/api/saas/school', {
      data: { action: 'course-chapters', courseId: course.id },
    });
    const chapters = (await chaptersResponse.json()).chapters as Array<{
      id: string;
      title: string;
    }>;
    const offeringResponse = await page.request.post('/api/saas/school', {
      data: { action: 'offering-create', courseId: course.id, classGroupId },
    });
    expect(offeringResponse.status(), await offeringResponse.text()).toBe(201);
    const offeringId = (await offeringResponse.json()).offering.id as string;
    const lesson = await page.request.post('/api/saas/school', {
      data: {
        action: 'prepare-lesson',
        classGroupId,
        courseId: course.id,
        chapterId: chapters[0].id,
        offeringId,
        title: '第一课 表面能',
        grade: '大三',
        subject: '材料科学',
      },
    });
    expect(lesson.status(), await lesson.text()).toBe(201);

    await page.goto('/school/library');
    const panel = page.getByRole('region', { name: '课程版本' });
    await expect(panel).toBeVisible();
    await panel.getByLabel('选择要版本化的课程').selectOption({ label: '版本验收课程' });
    await panel.getByLabel('版本说明').fill('第一版课程结构');
    await panel.getByRole('button', { name: '保存草稿版本' }).click();
    await expect(panel.getByText('v1', { exact: true })).toBeVisible();
    await expect(panel.getByText('草稿', { exact: true })).toBeVisible();
    await expect(panel.getByText(/第一版课程结构 · 版本验收老师/)).toBeVisible();
    await panel.getByRole('button', { name: '查看', exact: true }).click();
    await expect(panel.getByText('v1 快照 · 2 章 · 1 节课')).toBeVisible();
    await expect(panel.getByText('章节：第一章 表面 / 第二章 界面')).toBeVisible();
    await expect(panel.getByText('课件：第一课 表面能（版本班）')).toBeVisible();

    // Edit the live course after the snapshot; v1 must still show its captured shape.
    await page.request.post('/api/saas/school', {
      data: { action: 'course-chapter', courseId: course.id, title: '第三章 镀膜' },
    });
    await panel.getByRole('button', { name: '查看', exact: true }).click();
    await expect(panel.getByText('v1 快照 · 2 章 · 1 节课')).toBeVisible();

    await panel.getByRole('button', { name: '发布此版本' }).click();
    await expect(panel.getByText('已发布', { exact: true })).toBeVisible();
    await expect(panel.getByText(/发布人 版本验收老师/)).toBeVisible();

    await panel.getByLabel('版本说明').fill('第二版增加镀膜章节');
    await panel.getByRole('button', { name: '保存草稿版本' }).click();
    await expect(panel.getByText('v2', { exact: true })).toBeVisible();
    await expect(panel.getByText('草稿', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: '发布此版本' }).click();
    await expect(panel.getByText('已归档', { exact: true })).toBeVisible();
    await expect(panel.getByText('已发布', { exact: true })).toBeVisible();

    // New draft snapshot (v2) keeps three chapters; the saved v1 detail stays two.
    await panel.getByRole('button', { name: '查看', exact: true }).first().click();
    await expect(panel.getByText('v2 快照 · 3 章 · 1 节课')).toBeVisible();
    await panel.getByRole('button', { name: '查看', exact: true }).last().click();
    await expect(panel.getByText('v1 快照 · 2 章 · 1 节课')).toBeVisible();

    const versions = await pool.query<{ version: number; status: string }>(
      'SELECT version, status FROM saas_course_versions WHERE course_id = $1 ORDER BY version',
      [course.id],
    );
    expect(versions.rows).toEqual([
      { version: 1, status: 'archived' },
      { version: 2, status: 'published' },
    ]);
    await panel.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
    await page.screenshot({ path: 'docs/evidence/u03-course-versions.png', fullPage: true });
  } finally {
    for (const orgId of orgIds) {
      for (const table of [
        'saas_quiz_submissions',
        'saas_attendance',
        'saas_generation_jobs',
        'saas_course_codes',
        'saas_lessons',
      ]) {
        await pool.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
      }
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
      await pool.query('DELETE FROM saas_course_versions WHERE org_id = $1', [orgId]);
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
      ]) {
        await pool.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
      }
      await pool.query('DELETE FROM saas_orgs WHERE id = $1', [orgId]);
    }
    await pool.query(
      'DELETE FROM saas_sessions WHERE user_id IN (SELECT id FROM saas_users WHERE email = $1)',
      [`${stamp}@school.test`],
    );
    await pool.query('DELETE FROM saas_users WHERE email = $1', [`${stamp}@school.test`]);
    await pool.end();
  }
});
