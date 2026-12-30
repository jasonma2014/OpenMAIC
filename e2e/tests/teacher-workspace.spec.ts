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
  await page.route('**/api/saas/lessons?view=workspace', (route) =>
    route.fulfill({ json: { orgId: admin.orgId, userId: admin.userId, tasks: [], recent: [] } }),
  );
  await page.route('**/api/saas/lessons', (route) => route.fulfill({ json: { lessons: [] } }));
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
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.searchParams.get('view') !== 'workspace') requested.push(url.pathname);
  });
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: '学校功能' });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link', { name: '新建备课' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: /备课进度/ })).toContainText('2');
  await expect(nav.getByRole('link', { name: /成员管理/ })).toContainText('1');
  await expect(nav.getByRole('link', { name: '校内课程库' })).toBeVisible();
  await expect(page.getByText('第六节课不应出现在最近五位')).toHaveCount(0);

  await expect(nav.getByRole('link', { name: /超长课程标题/ })).toHaveCount(0);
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
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await expect(page.getByLabel('筛选年级')).toBeVisible();
  await expect.poll(() => requested.includes('/api/saas/lessons')).toBe(true);

  await page.goto('/');
  await expect(page.getByRole('link', { name: '晶体缺陷与扩散', exact: true })).toHaveCount(0);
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
  await page.route('**/api/saas/quote', (route) =>
    route.fulfill({ json: { retailMilliYuan: 1200, balanceMilliYuan: 20000, sufficient: true } }),
  );
  await page.getByRole('button', { name: '重试生成' }).click();
  await expect(page.getByText(/按整课估算/)).toBeVisible();
  await page.getByRole('button', { name: '确认重试' }).click();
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

test('U21 keeps the start page small, recovers a private draft and links to real visits', async ({
  page,
}) => {
  await page.route('**/api/saas/lessons?view=workspace', (route) =>
    route.fulfill({
      json: {
        orgId: admin.orgId,
        userId: admin.userId,
        recent: [1, 2, 3].map((i) => ({
          stageId: 'lesson-' + i,
          title: '界面案例 ' + i,
          canEdit: i === 1,
          editScene: 'scene6',
          previewScene: 'scene2',
          lastMode: 'edit',
          className: '材料一班',
        })),
        tasks: [
          {
            title: '配图不全',
            stageId: 'lesson-2',
            status: 'succeeded',
            mediaFailed: 2,
            ttsFailed: 0,
          },
        ],
      },
    }),
  );
  await page.goto('/');
  const area = page.getByRole('region', { name: '继续备课' });
  await expect(area.getByRole('article')).toHaveCount(3);
  await expect(area.getByRole('link', { name: '继续编辑' })).toHaveAttribute(
    'href',
    '/classroom/lesson-1?mode=edit&scene=scene6',
  );
  await expect(area.getByRole('link', { name: '预览' }).first()).toHaveAttribute(
    'href',
    '/classroom/lesson-1?mode=preview&scene=scene2',
  );
  await expect(page.getByText(/待处理 1 项/)).toBeVisible();
  await page.locator('#lesson-topic').fill('表面能和界面能');
  await page.getByLabel('年级').fill('大三');
  await page.getByLabel('教学目标').fill('辨别界面');
  await page.reload();
  await expect(page.locator('#lesson-topic')).toHaveValue('表面能和界面能');
  await expect(page.getByLabel('教学目标')).toHaveValue('辨别界面');
  await expect(page.getByText('继续填写')).toBeVisible();
  await page.route('**/api/saas/session', (r) =>
    r.fulfill({ json: { ...admin, userId: 'another-teacher' } }),
  );
  await page.reload();
  await expect(page.locator('#lesson-topic')).toHaveValue('');
  await expect(page.getByLabel('教学目标')).toHaveValue('');
});

test('U21 library uses authorized results, keeps filters and never issues a model request on copy', async ({
  page,
}) => {
  const paid: string[] = [];
  let requests = 0;
  let result = false;
  page.on('request', (r) => {
    if (r.method() === 'POST' && /generation|api\/chat|api\/tts/.test(r.url())) paid.push(r.url());
  });
  const fixture = {
    stageId: 'metal',
    title: '晶界能',
    className: '材料 1 班',
    canEdit: true,
    courseId: 'energy',
    chapterTitle: '第二章',
    courseTitle: '材料科学',
    isPublic: false,
    updatedAt: '2026-12-24',
    grade: '大学',
    subject: '材料',
  };
  await page.route('**/api/saas/lessons**', async (route) => {
    const req = route.request();
    const params = new URL(req.url()).searchParams;
    if (req.method() === 'GET') {
      if (params.get('view')) return route.fulfill({ json: { tasks: [], recent: [] } });
      const hit = !params.get('q') || params.get('q') === '材料';
      return route.fulfill({ json: { lessons: hit ? [{ ...fixture, starred: result }] : [] } });
    }
    const data = req.postDataJSON();
    if (data.action === 'star') {
      result = data.value;
      return route.fulfill({ json: { saved: true } });
    }
    if (data.action === 'reuse') {
      requests++;
      return route.fulfill({ status: 403, json: { error: '没有班级权限' } });
    }
    return route.fulfill({ status: 400 });
  });
  await page.goto('/');
  await page.getByRole('searchbox').fill('材料');
  await page.getByRole('searchbox').press('Enter');
  await expect(page.getByLabel('搜索课程库')).toHaveValue('材料');
  await expect(page.getByText(/第二章/)).toBeVisible();
  await page.getByRole('button', { name: '收藏晶界能' }).click();
  await expect(page.getByRole('button', { name: '取消收藏晶界能' })).toBeVisible();
  await page.getByRole('button', { name: '复制到所选班级' }).click();
  await expect(page.getByRole('dialog')).toContainText('本次复制不收费');
  expect(requests).toBe(0);
  await page.getByRole('button', { name: '确认复制' }).click();
  await expect(page.getByRole('dialog')).toContainText('没有班级权限');
  expect(requests).toBe(1);
  expect(paid).toEqual([]);
});

for (const width of [1280, 320]) {
  test(`U21-j multiline preparation survives class selection and reload at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    if (width === 320) {
      await page.route('**/api/saas/lessons?view=workspace', (route) =>
        route.fulfill({
          json: {
            orgId: admin.orgId,
            userId: admin.userId,
            recent: [{ stageId: 'lesson-1', title: '大学物理' }],
            tasks: [],
          },
        }),
      );
    }
    await page.goto('/');
    const topic = page.locator('#lesson-topic');
    const goals = page.getByRole('textbox', { name: '教学目标', exact: true });
    if (width === 320) await expect(page.getByText('填写年级和教学目标 →')).toBeVisible();
    const visibleLines = (field: typeof topic) =>
      field.evaluate((el) => {
        const style = getComputedStyle(el);
        const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        return (el.clientHeight - padding) / parseFloat(style.lineHeight);
      });
    await expect.poll(() => visibleLines(topic)).toBeGreaterThanOrEqual(6);
    const requirement =
      '模拟法描绘静电场\n' + '记录各测点电势，连接等势线。\n'.repeat(20) + '讨论实验误差。';
    await topic.fill(requirement);
    expect(await visibleLines(topic)).toBeGreaterThan(6);
    expect(await topic.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await page.locator('#lesson-grade').fill('大二');
    const firstThree = '1. 测量电势分布\n2. 说明模拟条件\n3. 理解电场强度';
    await goals.fill(firstThree);
    await goals.press('End');
    await goals.press('Enter');
    await page.keyboard.insertText('4. 描绘电偶极子电场');
    const objectives = firstThree + '\n4. 描绘电偶极子电场';
    await expect(goals).toHaveValue(objectives);
    expect(await visibleLines(goals)).toBeGreaterThanOrEqual(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.getByRole('button', { name: '开始备课' }).click();
    await page.getByRole('link', { name: '返回修改备课信息' }).click();
    await expect(topic).toHaveValue(requirement);
    await expect(goals).toHaveValue(objectives);
    await page.reload();
    await expect(topic).toHaveValue(requirement);
    await expect(goals).toHaveValue(objectives);
  });
}

test('long requirements survive class selection, back, failed submit and retry', async ({
  page,
}) => {
  test.setTimeout(120000);
  const prompt = '特殊性能钢\n' + '结合实际工程案例讲解不同钢种的性能和应用。'.repeat(35);
  const start = page.getByRole('button', { name: '开始备课' });
  const topic = page.locator('#lesson-topic');
  const title = page.getByLabel('课程名', { exact: true });
  const back = page.getByRole('link', { name: '返回修改备课信息' });
  const titles: string[] = [];
  const requests: string[] = [];
  await page.route('**/api/saas/school', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    titles.push(route.request().postDataJSON().title);
    return route.fulfill({
      json: { stageId: 'test-draft', orgId: admin.orgId, classGroupId: 'class-1' },
    });
  });
  let extracts = 0;
  await page.route('**/api/extract-document', async (r) => {
    const form = await new Response(r.request().postDataBuffer(), {
      headers: r.request().headers(),
    }).formData();
    expect(form.get('textOnly')).toBe('true');
    extracts++;
    return extracts === 1
      ? r.fulfill({ status: 500, json: { error: 'Invalid string length' } })
      : r.fulfill({ json: { data: { text: '测试材料' } } });
  });
  await page.route('**/api/saas/lessons/test-draft/generation', (r) => {
    if (r.request().method() === 'GET')
      return r.fulfill({ json: { job: { status: 'queued', progress: 0 } } });
    requests.push(r.request().postDataJSON().requirement);
    return requests.length === 1
      ? r.fulfill({ status: 400, json: { error: '模拟提交失败' } })
      : r.fulfill({ status: 202, json: {} });
  });
  await page.goto('/');
  await topic.fill(prompt);
  await page.locator('#lesson-grade').fill('大三');
  await page.getByLabel('教学目标').fill('解释工程选材');
  await page.getByText('补充信息（选填）').click();
  await page.locator('#lesson-periods').fill('1 课时');
  await page.getByLabel('上传教材附件').setInputFiles({
    name: '钢.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n'),
  });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(title).toHaveValue('特殊性能钢', { timeout: 30000 });
  await expect(page.getByLabel('课程年级')).toHaveValue('大三');
  await title.fill('钢的选材');
  await page.getByLabel('课程科目').fill('工程材料及性能');
  await page.getByLabel('生成旁白音频').check();
  await back.click();
  await expect(topic).toHaveValue(prompt);
  await expect(page.getByLabel('教学目标')).toHaveValue('解释工程选材');
  await expect(page.locator('#lesson-periods')).toHaveValue('1 课时');
  await expect(page.getByText('钢.pdf', { exact: true })).toBeVisible();
  await expect(page.getByText('旁白已开启')).toBeVisible();
  await topic.fill(prompt + '补充案例');
  await start.click();
  await expect(title).toHaveValue('钢的选材');
  await expect(page.getByLabel('课程科目')).toHaveValue('工程材料及性能');
  await expect(start).toBeEnabled();
  await start.click();
  await expect(
    page.getByText('钢.pdf：解析失败，请检查文件能否打开、是否加密，重新上传或重试。'),
  ).toBeVisible();
  await expect(page.getByText('最多扣 540 积分')).toBeVisible();
  expect(titles).toEqual([]);
  expect(requests).toEqual([]);
  await start.click();
  await expect(page.getByText('模拟提交失败')).toBeVisible();
  await page.goBack();
  await expect(topic).toHaveValue(prompt + '补充案例');
  await page.reload();
  await expect(page.getByText('钢.pdf', { exact: true })).toBeVisible();
  await start.click();
  await expect(title).toHaveValue('钢的选材');
  await expect(start).toBeEnabled();
  await start.click();
  await expect(title).toHaveCount(0);
  expect(titles).toEqual(['钢的选材', '钢的选材']);
  expect(requests).toEqual([prompt + '补充案例', prompt + '补充案例']);
  await page.goto('/');
  await expect(topic).toHaveValue('');
});

for (const missingStore of ['none', 'local', 'session']) {
  test(`replace one attachment after second-page error (missing store: ${missingStore})`, async ({
    page,
  }) => {
    test.setTimeout(90000);
    const file = (name: string) => ({
      name,
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n'),
    });
    const start = page.getByRole('button', { name: '开始备课' });
    const upload = page.getByLabel('上传教材附件');
    const title = page.getByLabel('课程名', { exact: true });
    const back = page.getByRole('link', { name: '返回修改备课信息' });
    const fields = {
      topic: '特殊性能钢',
      grade: '大三',
      objectives: '能依据工况选择材料',
      periods: '45 分钟',
      baseline: '大学化学',
      textbook: '工程材料及性能',
    };
    const files: string[] = [];
    await page.route('**/api/extract-document', async (route) => {
      const req = route.request();
      const form = await new Response(req.postDataBuffer(), { headers: req.headers() }).formData();
      const name = (form.get('file') as File).name;
      files.push(name);
      return name === '原件.pdf'
        ? route.fulfill({ status: 422, json: { error: '测试解析失败' } })
        : route.fulfill({ json: { data: { text: '材料' } } });
    });
    await page.goto('/');
    await page.getByText('补充信息（选填）').click();
    for (const [id, value] of Object.entries(fields))
      await page.locator('#lesson-' + id).fill(value);
    await upload.setInputFiles([file('大纲.pdf'), file('原件.pdf')]);
    await start.click();
    await title.fill('钢的选材');
    await page.getByLabel('课程科目').fill('工程材料');
    await page.getByLabel('生成旁白音频').check();
    await start.click();
    await expect(page.getByText(/测试解析失败/)).toBeVisible();
    if (missingStore === 'session')
      await page.evaluate(() => sessionStorage.removeItem('generationSession'));
    if (missingStore === 'local')
      await page.evaluate(() =>
        localStorage.removeItem(JSON.parse(sessionStorage.getItem('generationSession')!).draftKey),
      );
    await back.click();
    const checkFields = async () => {
      for (const [id, value] of Object.entries(fields))
        await expect(page.locator('#lesson-' + id)).toHaveValue(value, { timeout: 8000 });
      await expect(page.getByText('旁白已开启')).toBeVisible();
      await expect(page.getByText('大纲.pdf', { exact: true })).toBeVisible();
    };
    await checkFields();
    await page.getByRole('button', { name: '移除文件 原件.pdf' }).click();
    await upload.setInputFiles(file('替换.pdf'));
    await checkFields();
    await start.click();
    await expect(title).toHaveValue('钢的选材');
    await expect(page.getByLabel('课程科目')).toHaveValue('工程材料');
    await back.click();
    await page.waitForURL('/');
    await page.reload();
    await checkFields();
    await expect(page.getByText('替换.pdf', { exact: true })).toBeVisible();
    await expect(page.getByText('原件.pdf', { exact: true })).toHaveCount(0);
    expect(files).toEqual(['大纲.pdf', '原件.pdf']);
  });
}
