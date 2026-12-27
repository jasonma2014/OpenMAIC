import { test, expect as baseExpect } from '@playwright/test';
const expect = baseExpect.configure({ timeout: 15_000 });
import { Pool } from 'pg';

// Opt-in integration suite: real local school DB, no model calls or payments.
test.skip(
  process.env.MINGKE_SCHOOL_E2E !== 'true' || !process.env.DATABASE_URL,
  'Requires school-mode local server and database',
);

test('teacher prepares, revises, publishes and reuses a course; approved student attends and submits', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  await page
    .context()
    .route(/\/api\/(tts|chat|generate|voice|grade-quiz)(\/|\?|$)/, (route) => route.abort());
  const stamp = `mingke-e2e-${Date.now()}`;
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
  });
  const studentContext = await browser.newContext();
  await studentContext.route(/\/api\/(tts|chat|generate|voice|grade-quiz)(\/|\?|$)/, (route) =>
    route.abort(),
  );
  const studentPage = await studentContext.newPage();
  studentPage.setDefaultTimeout(15_000);
  const orgIds: string[] = [];
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await studentPage.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  try {
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/server-providers')),
      page.goto('/register/teacher'),
    ]);
    await page.getByPlaceholder('姓名', { exact: true }).fill('验收老师');
    await page.getByPlaceholder('邮箱', { exact: true }).fill(`${stamp}@school.test`);
    await page.getByPlaceholder('密码，至少 8 位').fill('classroom-pass');
    await page.getByPlaceholder('学校名称', { exact: true }).fill('知序验收学校');
    await page.getByRole('button', { name: '注册', exact: true }).click();
    await page.waitForURL('/');
    const account = await (await page.request.get('/api/saas/school')).json();
    orgIds.push(account.orgId);
    await expect(page.getByRole('button', { name: '添加测试额度' })).toHaveCount(0);
    await page
      .getByRole('navigation', { name: '学校功能' })
      .getByRole('link', { name: '学校钱包' })
      .click();
    await expect(page.getByRole('region', { name: '学校钱包' })).toBeVisible();
    await expect(page.getByRole('button', { name: '新建文件夹' })).toHaveCount(0);
    const balance = account.balanceMilliYuan;
    await page.getByRole('button', { name: '添加测试额度' }).click();
    await expect
      .poll(
        async () => (await (await page.request.get('/api/saas/school')).json()).balanceMilliYuan,
      )
      .toBe(balance + 10_000);
    // Exercise checkout UI without merchant credentials or any external payment request.
    await expect(page.getByRole('button', { name: '支付宝充值', exact: true })).toHaveCount(0);
    await page.route('**/api/saas/school', async (route) => {
      if (
        route.request().method() === 'POST' &&
        route.request().postDataJSON()?.action === 'wallet'
      ) {
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: {
            ...(await response.json()),
            alipayEnabled: true,
            alipaySandbox: true,
            paymentOrders: [],
          },
        });
      } else await route.continue();
    });
    await page.route('**/api/saas/payments/alipay', async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({ amountMilliYuan: 50_000 });
      await route.fulfill({
        status: 201,
        json: {
          orderId: 'browser-test-order',
          status: 'pending',
          paymentUrl: 'https://openapi-sandbox.dl.alipaydev.com/gateway.do?test=local-only',
          sandbox: true,
        },
      });
    });
    await page.reload();
    await page.getByLabel('支付宝充值金额').selectOption('50000');
    await page.getByRole('button', { name: '支付宝充值', exact: true }).click();
    await expect(page.getByRole('link', { name: '前往支付宝收银台' })).toHaveAttribute(
      'href',
      /openapi-sandbox\.dl\.alipaydev\.com/,
    );
    await expect(page.getByText('支付宝沙箱：仅供联调，不发生真实付款。')).toBeVisible();
    await page.unrouteAll({ behavior: 'wait' });
    await page.reload();
    await page
      .getByRole('navigation', { name: '学校功能' })
      .getByRole('link', { name: '班级管理' })
      .click();
    await page.getByPlaceholder('班级名称').fill('三年一班');
    await page.getByRole('button', { name: '创建班级' }).click();
    await expect
      .poll(async () => (await (await page.request.get('/api/saas/school')).json()).classes.length)
      .toBe(1);
    const desk = await (await page.request.get('/api/saas/school')).json();
    const prepared = await page.request.post('/api/saas/school', {
      data: {
        action: 'prepare-lesson',
        classGroupId: desk.classes[0].id,
        title: '分数入门',
        grade: '三年级',
        subject: '数学',
      },
    });
    expect(prepared.status()).toBe(201);
    const lesson = await prepared.json();
    const now = Date.now();
    const scene = {
      id: `${stamp}-quiz`,
      stageId: lesson.stageId,
      type: 'quiz',
      title: '分数练习',
      order: 0,
      content: {
        type: 'quiz',
        questions: [
          {
            id: 'q1',
            type: 'single',
            question: '一半怎么表示？',
            options: [
              { value: 'A', label: '1/2' },
              { value: 'B', label: '1/3' },
            ],
            answer: ['A'],
            analysis: '平均分成两份取一份。',
          },
          {
            id: 'q2',
            type: 'short_answer',
            question: '为什么一半要用 1/2 表示？',
            analysis: '把整体平均分成两份，取其中一份。',
            points: 2,
          },
        ],
      },
      actions: [{ id: 'speech-1', type: 'speech', text: '今天认识分数。' }],
    };
    const saved = await page.request.put(`/api/persistence/documents/${lesson.stageId}`, {
      data: {
        stage: { id: lesson.stageId, name: '分数入门', createdAt: now, updatedAt: now },
        scenes: [
          scene,
          {
            id: `${stamp}-slide`,
            stageId: lesson.stageId,
            type: 'slide',
            title: '分数配图',
            order: 1,
            content: {
              type: 'slide',
              canvas: {
                id: 'canvas',
                viewportSize: 1000,
                viewportRatio: 0.5625,
                theme: {
                  backgroundColor: '#ffffff',
                  themeColors: ['#123456'],
                  fontColor: '#000000',
                  fontName: 'Arial',
                },
                elements: [
                  {
                    id: 'image-1',
                    type: 'image',
                    left: 20,
                    top: 20,
                    width: 200,
                    height: 200,
                    rotate: 0,
                    fixedRatio: true,
                    src: 'https://example.test/old-image.png',
                  },
                ],
              },
            },
          },
        ],
        outline: { outlines: [], generationComplete: true, createdAt: now, updatedAt: now },
      },
    });
    expect(saved.status(), await saved.text()).toBe(204);
    await pool.query('UPDATE stage_meta SET generation_complete = true WHERE stage_id = $1', [
      lesson.stageId,
    ]);
    await page.goto(`/classroom/${lesson.stageId}`);
    await page.getByRole('button', { name: '修改这节课' }).click();
    await page.getByLabel('讲解文本').fill('把一个整体平均分成两份，每一份就是二分之一。');
    await page.getByRole('button', { name: '保存这句讲解' }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
    await page
      .getByRole('textbox', { name: '题目', exact: true })
      .first()
      .fill('把整体平分两份，其中一份怎样表示？');
    await page.getByRole('button', { name: '保存这道练习' }).first().click();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/persistence/documents/${lesson.stageId}`)).json())
            .scenes[0].content.questions[0].question,
      )
      .toBe('把整体平分两份，其中一份怎样表示？');
    await page.getByRole('combobox', { name: '要修改的页面' }).selectOption(`${stamp}-slide`);
    await expect(page.getByText('更换配图 1')).toBeVisible();
    await page.waitForTimeout(300);
    await page.getByLabel('更换配图 1').setInputFiles({
      name: 'new.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhWQAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await expect
      .poll(
        async () =>
          (
            await (
              await page.request.get(`/api/persistence/documents/${lesson.stageId}?t=${Date.now()}`)
            ).json()
          ).scenes[1].content.canvas.elements[0].src,
      )
      .toMatch(/^ast_/);
    await page.getByRole('button', { name: '回到课堂试听' }).click();
    await page.getByRole('button', { name: '发出课程码' }).click();
    const code = await page.getByRole('textbox', { name: '课程码', exact: true }).inputValue();
    expect(code.length).toBeGreaterThan(0);

    const registered = await studentPage.request.post('http://localhost:3002/api/saas/register', {
      data: {
        email: `student-${stamp}@school.test`,
        password: 'classroom-pass',
        name: '验收学生',
        kind: 'student',
        joinCode: account.joinCode,
      },
    });
    expect(registered.status()).toBe(201);
    expect(
      (
        await studentPage.request.get(
          `http://localhost:3002/api/persistence/documents/${lesson.stageId}`,
        )
      ).status(),
    ).toBe(401);
    await page.goto('/');
    await page
      .getByRole('navigation', { name: '学校功能' })
      .getByRole('link', { name: '成员管理' })
      .click();
    await page.getByRole('button', { name: '通过', exact: true }).click();
    await studentPage.goto('http://localhost:3002/');
    await expect(studentPage.getByRole('button', { name: '添加测试额度' })).toHaveCount(0);
    await studentPage.getByPlaceholder('课程码', { exact: true }).fill(code);
    await studentPage.getByRole('button', { name: '进入课程', exact: true }).click();
    await expect(studentPage.getByText('你将进入知序验收学校的「分数入门」')).toBeVisible();
    await studentPage.getByRole('button', { name: '确认进入' }).click();
    await expect(studentPage.getByRole('button', { name: '修改这节课' })).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)).json())
            .students.length,
      )
      .toBe(1);
    await studentPage.getByRole('button', { name: '开始答题' }).click();
    await studentPage.getByRole('button', { name: /A.*1\/2/ }).click();
    await studentPage
      .getByPlaceholder('请在此输入你的回答...')
      .fill('把整体平均分成两份，取其中一份。');
    await studentPage.getByRole('button', { name: '提交答案' }).click();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)).json())
            .students[0].correct,
      )
      .toBe(1);
    // U01: copying the analysis must not be auto-graded as correct, and the
    // learner's review screen must show the pending state instead of "错误".
    await expect(studentPage.getByText('待批阅').first()).toBeVisible();
    await expect(
      (await (await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)).json())
        .students[0],
    ).toMatchObject({ pendingReview: 1 });
    // Bring the unreviewed written answer into view so the evidence screenshot
    // shows the pending card rather than only the graded choice question.
    await studentPage.getByText('为什么一半要用 1/2 表示？').scrollIntoViewIfNeeded();
    await studentPage.getByText('待批阅').first().waitFor();
    await studentPage.screenshot({
      path: 'docs/evidence/u01-student-review-pending.png',
      fullPage: true,
    });
    // U03: the teacher opens the same course through their own identity as a
    // preview, answers the quiz, and sees the preview badge. The submission is
    // stored with is_preview and never appears in formal student results.
    await page.goto(`/classroom/${lesson.stageId}`);
    await expect(page.getByText('教师预览 · 数据不计入正式统计')).toBeVisible();
    await page.getByRole('button', { name: '开始答题' }).click();
    await page.getByRole('button', { name: /A.*1\/2/ }).click();
    await page.getByPlaceholder('请在此输入你的回答...').fill('教师预览作答');
    await page.getByRole('button', { name: '提交答案' }).click();
    await expect(page.getByText('待批阅').first()).toBeVisible();
    // Let the review card's fade-in settle so the evidence screenshot is readable.
    await page.waitForTimeout(2000);
    await page.screenshot({
      path: 'docs/evidence/u03-teacher-preview.png',
      fullPage: true,
    });
    const previewReport = await (
      await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)
    ).json();
    expect(previewReport.students).toHaveLength(1);
    expect(previewReport.students[0]).toMatchObject({
      name: '验收学生',
      correct: 1,
      pendingReview: 1,
    });
    expect(previewReport.preview).toEqual({ attendance: 1, submissions: 1 });

    // Teacher reviews the written answer through the classroom results dialog.
    await page.getByRole('button', { name: '上课结果' }).click();
    await expect(page.getByRole('dialog')).toContainText('上课结果');
    await expect(page.getByRole('dialog')).toContainText('教师预览 1 次到课 · 1 份作答');
    await expect(page.getByRole('dialog')).toContainText('以上均不计入正式统计');
    await page.getByText(/已答 2\/2/).click();
    await expect(page.getByRole('button', { name: '判为正确', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText('待批 1');
    await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
    await page.screenshot({
      path: 'docs/evidence/u03-preview-stats-excluded.png',
      fullPage: true,
    });
    await page.screenshot({
      path: 'docs/evidence/u16e-results-no-email.png',
      fullPage: true,
    });
    await page.screenshot({
      path: 'docs/evidence/u01-teacher-results-pending.png',
      fullPage: true,
    });
    await page.getByRole('button', { name: '判为正确', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await (await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)).json())
            .students[0].pendingReview,
      )
      .toBe(0);
    await expect(page.getByRole('dialog')).toContainText('对 2 · 错 0 · 待批 0');
    await page.screenshot({
      path: 'docs/evidence/u01-teacher-results-reviewed.png',
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Close' }).click();
    // U16-e: the administrator can account for who read or changed results.
    await page.goto('/school/members');
    await expect(page.getByRole('heading', { name: '操作记录' })).toBeVisible();
    await expect(page.getByText('查看班级结果').first()).toBeVisible();
    await page.getByRole('heading', { name: '操作记录' }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'docs/evidence/u16e-audit-list.png', fullPage: true });
    // U06-b: a knowledge point starts as a draft and only counts once reviewed.
    await page.goto('/school/knowledge');
    await page.getByLabel('选择要编辑的课程').selectOption({ index: 1 });
    await page.getByLabel('知识点名称').fill('分数的意义');
    await page.getByLabel('资料来源').fill('教材 p.12');
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '分数的意义 名称' })).toBeVisible();
    await expect(page.getByText('草稿').first()).toBeVisible();
    await page.getByRole('button', { name: '通过审查' }).click();
    await expect(page.getByText('已审查').first()).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'docs/evidence/u06b-knowledge-ui.png', fullPage: true });
    // U06-b step 3: pasted material becomes drafts, in the order it was given.
    await page.getByText('从资料抽取知识点（AI）').click();
    await page
      .getByLabel('用于抽取知识点的资料')
      .fill(
        '分数的意义：把一个整体平均分\n分数单位：表示其中一份的数\n同分母分数加减法：分母不变分子相加减',
      );
    await page.getByRole('button', { name: '抽取' }).click();
    await expect(page.getByText('新增 3 个知识点、2 条关系')).toBeVisible();
    await expect(
      page.getByRole('textbox', { name: '分数单位：表示其中一份的数 名称' }),
    ).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'docs/evidence/u06b-knowledge-extract.png', fullPage: true });
    // U06-a: a duplicate point merges into the keeper, and its relations go with it.
    await page.getByLabel('知识点名称').fill('分数的意义与表示');
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '分数的意义与表示 名称' })).toBeVisible();
    await page.getByText('合并重复知识点').click();
    await page.getByLabel('要被合并的知识点').selectOption({ label: '分数的意义与表示' });
    await page.getByLabel('保留的知识点').selectOption({ label: '分数的意义' });
    await page.getByRole('button', { name: '合并', exact: true }).click();
    await expect(page.getByText(/已合并：改接 \d+ 条关系/)).toBeVisible();
    await expect(page.getByRole('textbox', { name: '分数的意义与表示 名称' })).toHaveCount(0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'docs/evidence/u06a-knowledge-merge.png', fullPage: true });
    // U06-c: every point can show its linked courseware, and an import's
    // reported counts are the truth about what arrived.
    await page.getByText('关联课件与资源').first().click();
    await expect(page.getByText('没有关联的课件').first()).toBeVisible();
    const schoolCourses = (
      await (
        await page.request.post('/api/saas/school', { data: { action: 'course-list' } })
      ).json()
    ).courses as { id: string; title: string }[];
    const graphCourse = schoolCourses.find((course) => course.title === '分数入门');
    expect(graphCourse).toBeDefined();
    const graphImport = await (
      await page.request.post('/api/saas/school', {
        data: {
          action: 'knowledge-import',
          courseId: graphCourse!.id,
          graph: {
            points: [
              { title: '通分', summary: '把异分母化成同分母再比较或加减', status: 'draft' },
              { title: '约分', summary: '用公因数缩小分子与分母', status: 'draft' },
            ],
            edges: [{ from: '约分', to: '通分', kind: 'prerequisite' }],
          },
        },
      })
    ).json();
    expect(graphImport.imported).toMatchObject({ pointsCreated: 2, edgesCreated: 1 });
    await page.reload();
    await page.getByLabel('选择要编辑的课程').selectOption({ index: 1 });
    await expect(page.getByRole('textbox', { name: '通分 名称' })).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'docs/evidence/u06c-knowledge-resources.png', fullPage: true });
    // U06-d: objectives and questions live in the same graph; a covers edge
    // feeds the coverage panel, and the question shows its standard answer.
    await page.getByLabel('节点类型').selectOption('objective');
    await page.getByLabel('目标名称').fill('能说出常见投影的适用场景');
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByText('目标、问题与思政点')).toBeVisible();
    await page.getByLabel('节点类型').selectOption('question');
    await page.getByLabel('问题').fill('通分为什么要先找最小公倍数？');
    await page.getByLabel('标准答案').fill('通分时用最小公倍数作公分母，结果才能最简');
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByText(/标准答案：通分时用最小公倍数/)).toBeVisible();
    // Coverage counts approved nodes only; review the objective through the
    // API so the panel's formal-graph rule is exercised, not bypassed.
    const graphState = await (
      await page.request.post('/api/saas/school', {
        data: { action: 'knowledge-list', courseId: graphCourse!.id },
      })
    ).json();
    const draftObjective = (
      graphState.points as { id: string; kind: string; status: string }[]
    ).find((point) => point.kind === 'objective' && point.status === 'draft');
    expect(draftObjective).toBeDefined();
    await page.request.post('/api/saas/school', {
      data: { action: 'knowledge-update', pointId: draftObjective!.id, status: 'approved' },
    });
    await page.reload();
    await page.getByLabel('选择要编辑的课程').selectOption({ index: 1 });
    await expect(page.getByText(/缺口：\d+ 个知识点/)).toBeVisible();
    // U06-e: ideological candidates are drafted by AI and only a teacher's
    // review makes them count; the disclaimer is on the panel itself.
    await page.getByText('从资料抽取知识点（AI）').click();
    await page.getByLabel(/提炼思政元素/).check();
    await page
      .getByLabel('用于抽取知识点的资料')
      .fill('测量人员的严谨作风：每一条基准线都要复核两次，任何一步都不能凭感觉');
    await page.getByRole('button', { name: '抽取' }).click();
    await expect(page.getByText('新增 1 个知识点、0 条关系')).toBeVisible();
    await expect(page.getByText(/严谨作风|严谨求实|一丝不苟/).first()).toBeVisible();
    await expect(page.getByText('AI 生成初稿，未经审核不构成教学承诺')).toBeVisible();
    await expect(page.getByText('思政', { exact: true }).first()).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'docs/evidence/u06e-ideological.png', fullPage: true });
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'docs/evidence/u06d-objective-question.png', fullPage: true });
    // Return to the school desk so the remaining library steps keep their nav.
    await page.goto('/');
    const report = await (
      await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)
    ).json();
    expect(report.students[0]).toMatchObject({
      name: '验收学生',
      completed: 2,
      correct: 2,
      pendingReview: 0,
    });
    expect(
      (
        await studentPage.request.put(
          `http://localhost:3002/api/persistence/documents/${lesson.stageId}/scenes/${scene.id}`,
          { data: scene },
        )
      ).status(),
    ).toBe(403);

    // U16-b: a seat the school marks as a test account must stay out of formal
    // results, and the teacher's dialog has to say so.
    const seatContext = await browser.newContext();
    await seatContext.route(/\/api\/(tts|chat|generate|voice|grade-quiz)(\/|\?|$)/, (route) =>
      route.abort(),
    );
    const seatPage = await seatContext.newPage();
    seatPage.setDefaultTimeout(15_000);
    await seatPage.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
    try {
      const seatRegistered = await seatPage.request.post(
        'http://localhost:3002/api/saas/register',
        {
          data: {
            email: `seat-${stamp}@school.test`,
            password: 'classroom-pass',
            name: '测试席位',
            kind: 'student',
            joinCode: account.joinCode,
          },
        },
      );
      expect(seatRegistered.status()).toBe(201);
      const seatAccount = await (
        await seatPage.request.get('http://localhost:3002/api/saas/school')
      ).json();
      await page.goto('/');
      await page
        .getByRole('navigation', { name: '学校功能' })
        .getByRole('link', { name: '成员管理' })
        .click();
      await page.getByRole('button', { name: '通过', exact: true }).click();
      // The approval round-trip and the mark are two requests; wait for the
      // membership before marking the seat.
      await expect
        .poll(async () =>
          (await (await page.request.get('/api/saas/school')).json()).members.some(
            (row: { email: string }) => row.email === seatAccount.email,
          ),
        )
        .toBe(true);
      const marked = await page.request.post('/api/saas/school', {
        data: { action: 'test-seat', userId: seatAccount.userId, isTest: true },
      });
      expect(marked.status(), await marked.text()).toBe(200);
      await seatPage.goto('http://localhost:3002/');
      await seatPage.getByPlaceholder('课程码', { exact: true }).fill(code);
      await seatPage.getByRole('button', { name: '进入课程', exact: true }).click();
      await seatPage.getByRole('button', { name: '确认进入' }).click();
      await seatPage.getByRole('button', { name: '开始答题' }).click();
      await seatPage.getByRole('button', { name: /A.*1\/2/ }).click();
      await seatPage.getByPlaceholder('请在此输入你的回答...').fill('测试席位作答');
      await seatPage.getByRole('button', { name: '提交答案' }).click();
      await expect
        .poll(
          async () =>
            (await (await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)).json())
              .testSeats.submissions,
        )
        .toBe(1);
      const mixed = await (
        await page.request.get(`/api/saas/lessons/${lesson.stageId}/results`)
      ).json();
      expect(mixed.students.map((row: { name: string }) => row.name)).toEqual(['验收学生']);
      expect(mixed.testSeats).toMatchObject({ attendance: 1, submissions: 1 });
      await page.goto(`/classroom/${lesson.stageId}`);
      await page.getByRole('button', { name: '上课结果' }).click();
      await expect(page.getByRole('dialog')).toContainText('测试账号');
      await expect(page.getByRole('dialog')).toContainText('以上均不计入正式统计');
      await page.waitForTimeout(600);
      await page.screenshot({
        path: 'docs/evidence/u16b-test-seat-excluded.png',
        fullPage: true,
      });
      await page.getByRole('button', { name: 'Close' }).click();
    } finally {
      await seatContext.close();
    }
    await page.goto('/');

    await expect(page.getByRole('button', { name: '新建文件夹' })).toHaveCount(0);
    await page
      .getByRole('navigation', { name: '学校功能' })
      .getByRole('link', { name: '校内课程库' })
      .click();
    await expect(page).toHaveURL('/school/library');
    await page.getByRole('button', { name: '筛选', exact: true }).click();
    await page.getByLabel('筛选年级').fill('三年级');
    await page.getByLabel('筛选科目').fill('数学');
    await page.getByRole('button', { name: '复制到所选班级' }).click();
    await page.getByRole('button', { name: '确认复制' }).click();
    await page.waitForURL(/\/classroom\//);
    const copyId = page.url().split('/').at(-1)!;
    expect(copyId).not.toBe(lesson.stageId);
    await expect(page.getByRole('button', { name: '修改这节课' })).toBeVisible();
    expect((await (await page.request.get(`/api/stage-meta/${copyId}`)).json()).isPublic).toBe(
      false,
    );
    // U21: an actual classroom visit, not a router prefetch, moves the user's recent list.
    await expect
      .poll(
        async () => {
          const summary = await page.request.get('/api/saas/lessons?view=workspace');
          return (await summary.json()).recent?.[0]?.stageId;
        },
        { timeout: 20000 },
      )
      .toBe(copyId);
    await page.goto('/');
    await expect(
      page
        .getByRole('region', { name: '继续备课' })
        .getByRole('link', { name: '分数入门', exact: true })
        .first(),
    ).toBeVisible();
    await page.screenshot({ path: 'docs/evidence/u21-continue.png', fullPage: true });
    const secondSchool = await (
      await page.request.post('/api/saas/school', {
        data: { action: 'create', orgName: '知序验收第二校' },
      })
    ).json();
    orgIds.push(secondSchool.orgId);
    await page.goto('/');
    await page.getByRole('combobox', { name: '切换当前学校' }).selectOption(account.orgId);
    await expect
      .poll(async () => (await (await page.request.get('/api/saas/school')).json()).orgId)
      .toBe(account.orgId);
    await page
      .getByRole('navigation', { name: '学校功能' })
      .getByRole('link', { name: '校内课程库' })
      .click();
    await expect(page.getByRole('link', { name: '分数入门', exact: true }).first()).toBeVisible();
  } finally {
    await studentContext.close();
    // Only this test's unique users and schools are removed.
    const orgs = await pool.query(
      'SELECT m.org_id FROM saas_memberships m JOIN saas_users u ON u.id = m.user_id WHERE u.email = $1',
      [`${stamp}@school.test`],
    );
    for (const row of orgs.rows) if (!orgIds.includes(row.org_id)) orgIds.push(row.org_id);
    for (const orgId of orgIds) {
      const entries = await pool.query(
        'SELECT content_hash FROM asset_entries WHERE principal = $1',
        [orgId],
      );
      await pool.query('DELETE FROM asset_entries WHERE principal = $1', [orgId]);
      for (const entry of entries.rows)
        await pool.query(
          'UPDATE asset_blobs SET unreferenced_at = now() WHERE content_hash = $1 AND NOT EXISTS (SELECT 1 FROM asset_entries WHERE content_hash = $1)',
          [entry.content_hash],
        );
      const stages = await pool.query('SELECT stage_id FROM saas_lessons WHERE org_id = $1', [
        orgId,
      ]);
      for (const { stage_id } of stages.rows)
        await pool.query('DELETE FROM document_stages WHERE id = $1', [stage_id]);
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
      // U03: remove course structure before its class groups.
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
    await pool.query(
      'DELETE FROM saas_sessions WHERE user_id IN (SELECT id FROM saas_users WHERE email = ANY($1))',
      [[`${stamp}@school.test`, `student-${stamp}@school.test`, `seat-${stamp}@school.test`]],
    );
    await pool.query('DELETE FROM saas_users WHERE email = ANY($1)', [
      [`${stamp}@school.test`, `student-${stamp}@school.test`, `seat-${stamp}@school.test`],
    ]);
    await pool.end();
  }
});
