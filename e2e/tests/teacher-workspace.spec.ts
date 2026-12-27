import { test, expect } from '@playwright/test';

const admin = {
  userId: 'teacher-1',
  name: '王老师',
  email: 'teacher@school.test',
  kind: 'teacher',
  role: 'org_admin',
  orgId: 'org-1',
  orgName: '知序演示学校',
  balanceMilliYuan: 500000,
  joinCode: 'JOIN1234',
  orgs: [{ orgId: 'org-1', orgName: '知序演示学校', role: 'org_admin' }],
  pending: [],
  classes: [
    { id: 'class-1', name: '材料 25 级 1 班', adminUserId: 'teacher-1', adminName: '王老师' },
  ],
  members: [
    { userId: 'teacher-1', name: '王老师', email: 'teacher@school.test', role: 'org_admin' },
  ],
  requests: [
    {
      id: 'req-1',
      userId: 'u-2',
      name: '李老师',
      email: 'li@school.test',
      role: 'teacher',
      createdAt: 1,
    },
  ],
  generations: [
    { stageId: 'job-running', title: '材料表面与界面', status: 'running' },
    { stageId: 'job-done', title: '晶体缺陷与扩散', status: 'succeeded' },
    {
      stageId: 'job-failed',
      title:
        '超长课程标题：以材料表面与界面为例，从表面能、润湿行为到硬质镀膜剥落案例的完整课堂设计',
      status: 'failed',
    },
    { stageId: 'job-done-2', title: '金属的塑性变形', status: 'succeeded' },
    { stageId: 'job-queued', title: '材料表征方法', status: 'queued' },
    { stageId: 'job-hidden', title: '第六节课不应出现在最近五位', status: 'succeeded' },
  ],
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await page.route('**/api/saas/session', (route) => route.fulfill({ json: admin }));
  await page.route('**/api/saas/school', (route) => route.fulfill({ json: admin }));
  await page.route('**/api/saas/quote', (route) =>
    route.fulfill({
      json: { retailMilliYuan: 13968000, balanceMilliYuan: 500000000, sufficient: true },
    }),
  );
});

test('teacher home focuses on preparation and keeps progress and library in the sidebar', async ({
  page,
}) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: '学校功能' });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link', { name: '新建备课' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: /备课进度/ })).toContainText('2');
  await expect(nav.getByRole('link', { name: /成员管理/ })).toContainText('1');
  await expect(nav.getByRole('link', { name: '校内课程库' })).toBeVisible();
  await expect(page.getByText('第六节课不应出现在最近五位')).toHaveCount(0);
  await expect(page.getByText('生成中').first()).toBeVisible();
  await expect(page.getByText('失败').first()).toBeVisible();
  const longTitle =
    '超长课程标题：以材料表面与界面为例，从表面能、润湿行为到硬质镀膜剥落案例的完整课堂设计';
  await expect(nav.getByRole('link', { name: longTitle })).toHaveAttribute('title', longTitle);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByText('怎么生成一节课')).toHaveCount(0);
  await expect(page.locator('#lesson-topic')).toBeVisible();
  await expect(page.getByText('旁白关闭')).toBeVisible();
  await expect(page.getByRole('button', { name: '开始备课' })).toBeEnabled();
  // Opening the home page must not load the full library.
  expect(requested).not.toContain('/api/saas/lessons');

  await page.getByRole('button', { name: '开始备课' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '请输入课程需求' })).toBeVisible();
  await page.locator('#lesson-topic').fill('讲清表面能，用硬质镀膜剥落作案例。');
  await page.getByLabel('年级').fill('大三');
  await page.getByRole('button', { name: '开始备课' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '请填写年级和教学目标' })).toBeVisible();
  await page.getByLabel('教学目标').fill('能解释镀膜为什么会剥落');

  await page.getByText('补充信息（选填）').click();
  await page.locator('#lesson-textbook').fill('《材料科学基础》第 3 章');
  await page.locator('#lesson-periods').fill('2 课时');
  await page.getByText('补充信息（选填）').click();
  await page.getByText('补充信息（选填）').click();
  await expect(page.locator('#lesson-textbook')).toHaveValue('《材料科学基础》第 3 章');
  await expect(page.locator('#lesson-periods')).toHaveValue('2 课时');

  await page.locator('input[type=file][aria-label="上传教材附件"]').setInputFiles({
    name: '第三章-表面与界面.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n% fake\n'),
  });
  await expect(page.getByText('第三章-表面与界面.pdf')).toBeVisible();
  await page.getByRole('button', { name: /移除文件/ }).click();
  await expect(page.getByText('第三章-表面与界面.pdf')).toHaveCount(0);

  await page.getByRole('button', { name: '旁白关闭' }).click();
  await expect(page.getByRole('button', { name: '旁白已开启' })).toBeVisible();
  await page.getByRole('button', { name: '更多课堂设置' }).click();
  await expect(page.getByRole('button', { name: '深度交互' })).toBeVisible();
  await expect(page.getByLabel('个人资料').first()).toBeVisible();

  await nav.getByRole('link', { name: /备课进度/ }).click();
  await expect(page).toHaveURL('/school/progress', { timeout: 20_000 });
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: '备课进度' })).toBeVisible();
  await expect(main.getByRole('link', { name: /晶体缺陷与扩散/ })).toHaveAttribute(
    'href',
    '/classroom/job-done',
  );
  await expect(main.getByRole('link', { name: /超长课程标题/ })).toHaveAttribute(
    'href',
    '/generation/job-failed',
  );

  await nav.getByRole('link', { name: '校内课程库' }).click();
  await expect(page).toHaveURL('/school/library', { timeout: 20_000 });
  await expect(page.getByLabel('筛选年级')).toBeVisible();
  expect(requested).toContain('/api/saas/lessons');

  await page.goto('/');
  await expect(page.getByRole('link', { name: '晶体缺陷与扩散', exact: true })).toHaveAttribute(
    'href',
    '/classroom/job-done',
  );
});

test('opening a failed record only reads progress and retries after an explicit click', async ({
  page,
}) => {
  let retried = false;
  let retryPosts = 0;
  let progressGets = 0;
  const failedJob = {
    stageId: 'job-failed',
    status: 'failed',
    step: 'failed',
    progress: 35,
    scenesGenerated: 2,
    totalScenes: 8,
    attempts: 3,
    maxAttempts: 3,
    error: '生成未完成（已尝试 3 次）。已发生的模型调用费用已按实际用量入账。',
  };
  await page.route('**/api/saas/lessons/job-failed/generation', async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      if (body?.retry === true) {
        retryPosts += 1;
        retried = true;
        await route.fulfill({ status: 202, json: { job: failedJob, retrying: true } });
        return;
      }
      throw new Error('Unexpected generation POST without an explicit retry');
    }
    progressGets += 1;
    await route.fulfill({
      json: {
        job: retried
          ? {
              ...failedJob,
              status: 'running',
              step: 'generating_scenes',
              progress: 45,
              attempts: 4,
              error: undefined,
            }
          : failedJob,
      },
    });
  });
  await page.goto('/generation/job-failed');
  await expect(page.getByText('生成未完成', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '重试生成' })).toBeVisible();
  expect(progressGets).toBeGreaterThan(0);
  expect(retryPosts).toBe(0);
  await page.reload();
  await expect(page.getByRole('button', { name: '重试生成' })).toBeVisible();
  expect(retryPosts).toBe(0);
  await page.getByRole('button', { name: '重试生成' }).click();
  await expect.poll(() => retryPosts).toBe(1);
  await expect(page.getByText('正在生成课件和讲解').first()).toBeVisible();
});

test('mobile drawer opens from the top bar, closes with Escape, and fits 320px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: '学校功能' })).toHaveCount(0);
  const opener = page.getByRole('button', { name: '打开导航菜单' });
  await expect(opener).toBeVisible();
  await opener.click();
  const drawer = page.getByRole('dialog', { name: '导航菜单' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('link', { name: '校内课程库' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(page.locator('#lesson-topic')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('signed-out visitors get the entry card while stale sessions cannot mount the generator', async ({
  page,
}) => {
  await page.unroute('**/api/saas/session');
  await page.unroute('**/api/saas/school');
  await page.route('**/api/saas/session', (route) =>
    route.fulfill({ status: 401, json: { error: 'Sign in required' } }),
  );
  await page.goto('/');
  await expect(page.getByText('登录后即可备课')).toBeVisible();
  await expect(page.locator('#lesson-topic')).toHaveCount(0);
  await page.goto('/generation-preview');
  await expect(page.getByRole('heading', { name: '请先登录后继续备课' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /生成旁白音频/ })).toHaveCount(0);
});
