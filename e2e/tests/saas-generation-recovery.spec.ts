import { PDFDocument } from 'pdf-lib';
import { Document, Packer, Paragraph } from 'docx';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { test, expect as baseExpect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { Pool } from 'pg';

const expect = baseExpect.configure({ timeout: 20_000 });

// The worker drains one global queue, so these cases must not run in parallel
// with each other: a parallel worker would hand one lesson's job to the other
// case's drain.
test.describe.configure({ mode: 'serial' });

// Opt-in recovery suite: real server, real database, real worker process.
// Only the paid model step is stubbed (see lib/saas/generation-stub.ts).
test.skip(
  process.env.MINGKE_SCHOOL_E2E !== 'true' || !process.env.DATABASE_URL,
  'Requires school-mode local server and database',
);

const ORIGIN = 'http://localhost:3002';
const WORKER_SECRET = process.env.OPENMAIC_WORKER_SECRET ?? 'e2e-worker-secret';
const DATABASE_URL = process.env.DATABASE_URL;

function runWorkerOnce(): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn('node', ['scripts/saas-generation-worker.mjs', '--once'], {
      env: {
        ...process.env,
        SAAS_WORKER_URL: ORIGIN,
        OPENMAIC_WORKER_SECRET: WORKER_SECRET,
        SAAS_WORKER_LIMIT: '1',
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += String(chunk)));
    child.stderr.on('data', (chunk) => (output += String(chunk)));
    child.on('close', (code) => resolve({ code, output }));
  });
}

async function prepareTeacher(page: import('@playwright/test').Page, stamp: string) {
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/server-providers')),
    page.goto('/register/teacher'),
  ]);
  await page.getByPlaceholder('姓名', { exact: true }).fill('任务验收老师');
  await page.getByPlaceholder('邮箱', { exact: true }).fill(`${stamp}@school.test`);
  await page.getByPlaceholder('密码，至少 8 位').fill('classroom-pass');
  await page.getByPlaceholder('学校名称', { exact: true }).fill('任务验收学校');
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await page.waitForURL('/');
  const account = await (await page.request.get('/api/saas/school')).json();
  const credit = await page.request.post('/api/saas/school', {
    data: { action: 'top-up', amountMilliYuan: 20_000, requestId: `${stamp}-credit` },
  });
  expect(credit.ok(), await credit.text()).toBe(true);
  await page.request.post('/api/saas/school', {
    data: { action: 'class', name: '任务验收班级', adminUserId: account.userId },
  });
  const desk = await (await page.request.get('/api/saas/school')).json();
  const classGroupId = desk.classes[0].id as string;
  return { account, classGroupId };
}

async function prepareLesson(
  page: import('@playwright/test').Page,
  classGroupId: string,
  title: string,
) {
  const prepared = await page.request.post('/api/saas/school', {
    data: { action: 'prepare-lesson', classGroupId, title, grade: '三年级', subject: '数学' },
  });
  expect(prepared.status()).toBe(201);
  return (await prepared.json()) as { stageId: string };
}

async function insertCrashedJob(
  pool: Pool,
  input: { stageId: string; orgId: string; attempts: number; requirement: string },
) {
  await pool.query(
    `INSERT INTO saas_generation_jobs
       (stage_id, org_id, input, status, progress, attempts, lease_token, lease_expires_at, started_at)
     VALUES ($1, $2, $3::jsonb, 'running', $4::jsonb, $5, 'crashed-executor', now() - interval '10 seconds', now() - interval '60 seconds')
     ON CONFLICT (stage_id) DO UPDATE
       SET status = 'running', attempts = $5, lease_token = 'crashed-executor',
           lease_expires_at = now() - interval '10 seconds', error = NULL`,
    [
      input.stageId,
      input.orgId,
      JSON.stringify({
        requirement: input.requirement,
        lessonBrief: {
          grade: '三年级',
          textbook: '数学',
          periods: '1课时',
          objectives: '能说出分数表示平均分后的几份',
          baseline: '会平均分',
        },
      }),
      JSON.stringify({ step: 'generating_scenes', progress: 45, scenesGenerated: 0 }),
      input.attempts,
    ],
  );
}

async function cleanup(pool: Pool, stamp: string, orgIds: string[]) {
  const orgs = await pool.query<{ org_id: string }>(
    'SELECT m.org_id FROM saas_memberships m JOIN saas_users u ON u.id = m.user_id WHERE u.email = $1',
    [`${stamp}@school.test`],
  );
  for (const row of orgs.rows) if (!orgIds.includes(row.org_id)) orgIds.push(row.org_id);
  for (const orgId of orgIds) {
    const stages = await pool.query<{ stage_id: string }>(
      'SELECT stage_id FROM saas_lessons WHERE org_id = $1',
      [orgId],
    );
    for (const { stage_id } of stages.rows) {
      await pool.query('DELETE FROM saas_generation_jobs WHERE stage_id = $1', [stage_id]);
      await pool.query('DELETE FROM document_stages WHERE id = $1', [stage_id]);
    }
    for (const table of [
      'saas_quiz_submissions',
      'saas_attendance',
      'saas_course_codes',
      'saas_lessons',
    ]) {
      await pool.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
    }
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
}

test('mixed lesson attachments survive individual failures and reach the generation job in order', async ({
  page,
}) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(25_000);
  const stamp = `materials-${Date.now()}`;
  const pool = new Pool({ connectionString: DATABASE_URL });
  const orgIds: string[] = [];
  try {
    const { account, classGroupId } = await prepareTeacher(page, stamp);
    orgIds.push(account.orgId);
    await page.reload();
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Surface energy and contact angle', { x: 50, y: 700 });
    const slides = {
      name: '表面能课件.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(await pdf.save()),
    };
    const legacy = {
      name: '教学大纲.doc',
      mimeType: 'application/msword',
      buffer: await readFile('e2e/fixtures/test-data/legacy-outline.doc'),
    };
    const notes = {
      name: '课堂讲义.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: await Packer.toBuffer(
        new Document({ sections: [{ children: [new Paragraph('比较液滴在玻璃与蜡面上的形状')] }] }),
      ),
    };
    const graphic = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 850;
      canvas.height = 300;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 850, 300);
      ctx.font = '42px sans-serif';
      ctx.fillStyle = '#172554';
      ctx.fillText('接触角 θ 与润湿性', 220, 80);
      ctx.fillText('角度减小', 100, 210);
      ctx.fillText('润湿增强', 560, 210);
      ctx.fillRect(320, 187, 172, 6);
      ctx.beginPath();
      ctx.moveTo(490, 170);
      ctx.lineTo(530, 190);
      ctx.lineTo(490, 210);
      ctx.fill();
      return canvas.toDataURL().split(',')[1];
    });
    const diagram = {
      name: '润湿示意图.png',
      mimeType: 'image/png',
      buffer: Buffer.from(graphic, 'base64'),
    };
    // Only opt into a configured vision endpoint on an isolated school server.
    // The default suite is offline and must not send images to a paid model.
    const visionEnabled = process.env.MATERIAL_VISION_E2E === 'true';
    if (!visionEnabled) {
      // Browser interceptors can omit multipart file bodies. The image is fourth
      // in this ordered batch. APIRequestContext uploads bypass page routing.
      let requestIndex = 0;
      await page.route('**/api/extract-document', async (route) => {
        requestIndex += 1;
        if (requestIndex !== 4) return route.continue();
        await route.fulfill({
          json: { success: true, data: { text: '模拟识别：接触角 θ，箭头由角度减小指向润湿增强' } },
        });
      });
    }
    for (const [file, expected] of [
      [slides, 'Surface energy'],
      [legacy, '毛细现象'],
      [notes, '蜡面'],
    ] as const) {
      const response = await page.request.post('/api/extract-document', {
        headers: { 'x-class-group-id': classGroupId },
        multipart: { purpose: 'school-lesson', file },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
      expect((await response.json()).data.text).toContain(expected);
    }
    if (visionEnabled) {
      const jpg = await sharp(diagram.buffer).jpeg().toBuffer();
      const imageResponse = await page.request.post('/api/extract-document', {
        headers: { 'x-class-group-id': classGroupId },
        multipart: {
          purpose: 'school-lesson',
          file: { name: '单份示意图.jpeg', mimeType: 'image/jpeg', buffer: jpg },
        },
      });
      expect(imageResponse.ok(), await imageResponse.text()).toBeTruthy();
      const transcription = (await imageResponse.json()).data.text;
      expect(transcription).toContain('接触角');
      expect(transcription).toMatch(/箭头|→|⟶|指向|➡|->/);
    }
    await page.locator('#lesson-topic').fill('材料表面与界面');
    await page.getByLabel('年级').fill('大三');
    await page.getByLabel('教学目标').fill('学生能解释接触角和润湿性的关系');
    const upload = page.getByLabel('上传教材附件', { exact: true });
    await upload.setInputFiles([
      slides,
      { ...legacy, buffer: Buffer.from('bad') },
      notes,
      diagram,
      { name: '过期资料.txt', mimeType: 'text/plain', buffer: Buffer.from('REMOVED_SOURCE') },
    ]);
    await expect(page.getByText(notes.name)).toBeVisible();
    if (process.env.MATERIAL_EVIDENCE && visionEnabled)
      await page.screenshot({ path: 'docs/evidence/u21g-mixed.png', fullPage: true });
    await page.getByRole('button', { name: '开始备课' }).click();
    await expect(page.getByRole('region', { name: '教材附件核对' })).toBeVisible();
    const start = page.getByRole('button', { name: '开始备课', exact: true });
    const uploads: string[] = [];
    page.on('request', (req) => {
      if (req.url().endsWith('/extract-document')) uploads.push(req.url());
    });
    await page.getByRole('button', { name: '解析并核对附件' }).click();
    await expect(page.getByText(/教学大纲.doc：文件与 Word 格式不符/)).toBeVisible({
      timeout: 20_000,
    });
    const ready = page.getByText(/已解析 ·/);
    await expect(page.getByRole('button', { name: '重试解析并开始备课' })).toBeEnabled({
      timeout: 100_000,
    });
    await expect(ready).toHaveCount(4);
    await ready.nth(2).click();
    await expect(
      page.getByRole('region', { name: '教材附件核对' }).getByText(/润湿增强/),
    ).toBeVisible();
    expect(
      (await pool.query('SELECT * FROM saas_lessons WHERE org_id = $1', [account.orgId])).rowCount,
    ).toBe(0);
    if (process.env.MATERIAL_EVIDENCE && visionEnabled)
      await page.screenshot({ path: 'docs/evidence/u21g-retry.png', fullPage: true });
    await page.getByRole('button', { name: '移除 过期资料.txt' }).click();
    const replaceWord = page.getByLabel('重新上传 教学大纲.doc', { exact: true });
    await expect(replaceWord).toBeEnabled();
    await replaceWord.setInputFiles(legacy);
    await expect(page.getByText(/教学大纲.doc：/)).toHaveCount(0);
    await page.getByRole('button', { name: '解析并核对附件' }).click();
    await expect(ready).toHaveCount(4);
    await expect(page.getByText(/毛细现象/)).toBeAttached();
    if (process.env.MATERIAL_EVIDENCE && visionEnabled) {
      await ready.nth(1).click();
      await page.screenshot({ path: 'docs/evidence/u21g-replaced.png', fullPage: true });
    }
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/generation') && r.request().method() === 'POST',
      ),
      start.click(),
    ]);
    expect(response.status(), await response.text()).toBe(202);
    expect(uploads).toHaveLength(6);
    const stageId = (await response.json()).job.stageId;
    const saved = await pool.query(
      "SELECT input->'pdfContent'->>'text' AS text FROM saas_generation_jobs WHERE stage_id=$1",
      [stageId],
    );
    const text = saved.rows[0].text;
    expect(text).toMatch(
      /Surface energy[\s\S]*毛细现象[\s\S]*蜡面[\s\S]*接触角[\s\S]*(箭头|→|⟶|指向|➡|->)/,
    );
    expect(text).not.toContain('REMOVED_SOURCE');
    await expect(page.getByRole('link', { name: '预览并修改这节课' })).toBeVisible();
  } finally {
    await cleanup(pool, stamp, orgIds);
    await pool.end();
  }
});

test('school narration is off by default and can be enabled for one lesson', async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = `narration-${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  const pool = new Pool({ connectionString: DATABASE_URL });
  const orgIds: string[] = [];
  try {
    const { account } = await prepareTeacher(page, stamp);
    orgIds.push(account.orgId);
    for (const enableTTS of [false, true]) {
      await page.evaluate(() => {
        sessionStorage.setItem(
          'generationSession',
          JSON.stringify({
            sessionId: 'school-narration-test',
            requirements: {
              requirement: '认识分数',
              lessonBrief: { grade: '三年级', objectives: '理解分数的含义' },
            },
            pdfText: '',
            currentStep: 'generating',
          }),
        );
      });
      await page.goto('/generation-preview');
      const narration = page.getByRole('checkbox', { name: /生成旁白音频/ });
      await expect(narration).not.toBeChecked();
      await expect(page.getByText('预计消耗 24 积分')).toBeVisible();
      await expect(page.getByText('最多扣 48 积分')).toBeVisible();
      if (enableTTS) {
        await narration.check();
        await expect(page.getByText('预计消耗 84 积分')).toBeVisible();
        await expect(page.getByText('最多扣 168 积分')).toBeVisible();
        await page.screenshot({ path: 'docs/evidence/u10-quote.png', fullPage: true });
      }
      const [response] = await Promise.all([
        page.waitForResponse(
          (value) => value.url().endsWith('/generation') && value.request().method() === 'POST',
        ),
        page.getByRole('button', { name: '开始备课' }).click(),
      ]);
      expect(response.status()).toBe(202);
      expect(response.request().postDataJSON()).toMatchObject({
        enableTTS,
        maxPoints: enableTTS ? 168 : 48,
      });
      const stageId = (await response.json()).job.stageId;
      await expect(page.getByRole('link', { name: '预览并修改这节课' })).toBeVisible();
      await expect(page.getByText('实际扣除 2 积分')).toBeVisible();
      await expect(page.getByRole('region', { name: '积分明细' })).toContainText('1 页');
      await expect(page.getByRole('region', { name: '积分明细' })).toContainText(
        enableTTS ? '已释放 166 积分' : '已释放 46 积分',
      );
      if (enableTTS) {
        await page.reload();
        await expect(page.getByText('实际扣除 2 积分')).toBeVisible();
        await page.screenshot({ path: 'docs/evidence/u10-receipt.png', fullPage: true });
      }
      const entries = await pool.query(
        'SELECT retail_milli_yuan FROM saas_ledger WHERE stage_id=$1 AND retail_milli_yuan>0',
        [stageId],
      );
      expect(entries.rows.map((row) => Number(row.retail_milli_yuan))).toEqual([200]);
      const saved = await pool.query<{ data: { autoSynthesizeNarration?: boolean } }>(
        'SELECT data FROM document_stages WHERE id = $1',
        [stageId],
      );
      expect(saved.rows[0]?.data.autoSynthesizeNarration).toBe(enableTTS ? undefined : false);
    }
  } finally {
    try {
      await cleanup(pool, stamp, orgIds);
    } finally {
      await pool.end();
    }
  }
});

test('a crashed executor is replaced and the lesson still completes', async ({ page }) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(20_000);
  const stamp = `generation-recovery-${Date.now()}`;
  const pool = new Pool({
    connectionString: DATABASE_URL,
  });
  const orgIds: string[] = [];
  try {
    const { account, classGroupId } = await prepareTeacher(page, stamp);
    orgIds.push(account.orgId);
    const lesson = await prepareLesson(page, classGroupId, '断点恢复验收课');
    // The previous executor died after one attempt: its lease expired while the
    // job was still marked running.
    await insertCrashedJob(pool, {
      stageId: lesson.stageId,
      orgId: account.orgId,
      attempts: 1,
      requirement: '分数入门（恢复验收）',
    });
    const worker = await runWorkerOnce();
    expect(worker.code, worker.output).toBe(0);
    await expect
      .poll(
        async () =>
          (
            await pool.query<{ status: string; attempts: number }>(
              'SELECT status, attempts FROM saas_generation_jobs WHERE stage_id = $1',
              [lesson.stageId],
            )
          ).rows[0],
      )
      .toMatchObject({ status: 'succeeded', attempts: 2 });
    const job = (
      await pool.query<{
        status: string;
        attempts: number;
        lease_token: string | null;
        lease_expires_at: Date | null;
        checkpoint: unknown;
        error: string | null;
      }>(
        'SELECT status, attempts, lease_token, lease_expires_at, checkpoint, error FROM saas_generation_jobs WHERE stage_id = $1',
        [lesson.stageId],
      )
    ).rows[0];
    expect(job.lease_token).toBeNull();
    expect(job.lease_expires_at).toBeNull();
    expect(job.error).toBeNull();
    expect(
      (
        await pool.query(
          'SELECT 1 FROM stage_meta WHERE stage_id = $1 AND generation_complete = true',
          [lesson.stageId],
        )
      ).rows,
    ).toHaveLength(1);

    await page.goto(`/generation/${lesson.stageId}`);
    await expect(page.getByRole('link', { name: '预览并修改这节课' })).toBeVisible();
    await expect(page.getByText('课程已完成，可以预览和修改')).toBeVisible();
    await page.screenshot({
      path: 'docs/evidence/u02-generation-recovered.png',
      fullPage: true,
    });
    await page.getByRole('link', { name: '预览并修改这节课' }).click();
    await page.getByRole('button', { name: '开始答题' }).click();
    await expect(page.getByText('这份课件由哪条生成任务创建？')).toBeVisible();
    await page.getByRole('button', { name: /A.*后台队列任务/ }).waitFor();
    // The classroom canvas fades in over the chat surface; wait for the quiz
    // card to be fully opaque so the evidence screenshot is readable.
    await expect(page.getByText('这份课件由哪条生成任务创建？')).toBeVisible();
    await page.waitForTimeout(2_500);
    await page.screenshot({
      path: 'docs/evidence/u02-generation-recovered-classroom.png',
      fullPage: true,
    });
  } finally {
    await cleanup(pool, stamp, orgIds);
    await pool.end();
  }
});

test('a legacy running job without a lease is recovered by the worker', async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = `generation-legacy-${Date.now()}`;
  const pool = new Pool({ connectionString: DATABASE_URL });
  const orgIds: string[] = [];
  try {
    const { account, classGroupId } = await prepareTeacher(page, stamp);
    orgIds.push(account.orgId);
    const { stageId } = await prepareLesson(page, classGroupId, '旧版任务恢复');
    await pool.query(
      `INSERT INTO saas_generation_jobs (stage_id, org_id, input, status, progress)
       VALUES ($1, $2, $3, 'running', $4)`,
      [stageId, account.orgId, { requirement: '分数入门' }, { step: 'generating_scenes' }],
    );
    const worker = await runWorkerOnce();
    expect(worker.code, worker.output).toBe(0);
    const { rows } = await pool.query(
      'SELECT status, attempts, lease_token FROM saas_generation_jobs WHERE stage_id = $1',
      [stageId],
    );
    expect(rows[0]).toMatchObject({ status: 'succeeded', attempts: 1, lease_token: null });
  } finally {
    await cleanup(pool, stamp, orgIds);
    await pool.end();
  }
});

test('takeover during a blocked document write rolls back the old executor', async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = `generation-stale-${Date.now()}`;
  const pool = new Pool({ connectionString: DATABASE_URL });
  const orgIds: string[] = [];
  try {
    const { account, classGroupId } = await prepareTeacher(page, stamp);
    orgIds.push(account.orgId);
    const { stageId } = await prepareLesson(page, classGroupId, '失租写入验收');
    const now = Date.now();
    await pool.query(
      `INSERT INTO saas_generation_jobs (stage_id, org_id, input, status, progress, checkpoint)
       VALUES ($1, $2, $3, 'queued', $4, $5)`,
      [
        stageId,
        account.orgId,
        { requirement: 'E2E_FAULT: must resume from checkpoint' },
        { step: 'queued' },
        {
          generated: {
            stage: { id: stageId, name: 'checkpoint-result', createdAt: now, updatedAt: now },
            scenes: [],
          },
        },
      ],
    );
    const locker = await pool.connect();
    let pending: ReturnType<typeof runWorkerOnce> | undefined;
    try {
      await locker.query('BEGIN');
      await locker.query('LOCK TABLE document_stages IN ACCESS EXCLUSIVE MODE');
      const { rows: lockOwner } = await locker.query<{ pid: number }>(
        'SELECT pg_backend_pid() AS pid',
      );
      pending = runWorkerOnce();
      await expect
        .poll(async () => {
          const { rowCount } = await pool.query(
            `SELECT 1 FROM pg_locks l
              WHERE l.relation = 'document_stages'::regclass AND NOT l.granted
                AND $1 = ANY(pg_blocking_pids(l.pid))`,
            [lockOwner[0].pid],
          );
          return rowCount;
        })
        .toBeGreaterThan(0);
      const taken = await pool.query(
        `UPDATE saas_generation_jobs SET lease_token = 'replacement', attempts = attempts + 1,
                lease_expires_at = now() + interval '1 minute'
          WHERE stage_id = $1 AND status = 'running'`,
        [stageId],
      );
      expect(taken.rowCount).toBe(1);
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
      const worker = await pending;
      if (worker) expect(worker.code, worker.output).toBe(0);
    }
    const { rows } = await pool.query(
      `SELECT d.name, m.generation_complete, j.lease_token, j.status, j.checkpoint
         FROM saas_generation_jobs j
         LEFT JOIN document_stages d ON d.id = j.stage_id
         LEFT JOIN stage_meta m ON m.stage_id = j.stage_id
        WHERE j.stage_id = $1`,
      [stageId],
    );
    expect(rows[0]).toMatchObject({ lease_token: 'replacement', status: 'running' });
    expect(rows[0].name).not.toBe('checkpoint-result');
    expect(rows[0].generation_complete).not.toBe(true);
    expect(rows[0].checkpoint).not.toHaveProperty('persisted');

    // Once the replacement's lease expires, the next real worker can still
    // commit the same checkpoint, without invoking the faulting producer.
    await pool.query(
      "UPDATE saas_generation_jobs SET lease_expires_at = now() - interval '1 second' WHERE stage_id = $1",
      [stageId],
    );
    const worker = await runWorkerOnce();
    expect(worker.code, worker.output).toBe(0);
    const completed = await pool.query(
      `SELECT j.status, j.attempts, j.lease_token, d.name, m.generation_complete
         FROM saas_generation_jobs j
         JOIN document_stages d ON d.id = j.stage_id
         JOIN stage_meta m ON m.stage_id = j.stage_id
        WHERE j.stage_id = $1`,
      [stageId],
    );
    expect(completed.rows[0]).toEqual({
      status: 'succeeded',
      attempts: 3,
      lease_token: null,
      name: 'checkpoint-result',
      generation_complete: true,
    });
  } finally {
    await cleanup(pool, stamp, orgIds);
    await pool.end();
  }
});

test('retries stop at the ceiling and the teacher sees an explicit failure', async ({ page }) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(20_000);
  const stamp = `generation-failure-${Date.now()}`;
  const pool = new Pool({
    connectionString: DATABASE_URL,
  });
  const orgIds: string[] = [];
  try {
    const { account, classGroupId } = await prepareTeacher(page, stamp);
    orgIds.push(account.orgId);
    const lesson = await prepareLesson(page, classGroupId, '重试上限验收课');
    // Two attempts already burned; the third one is the last allowed attempt and
    // the stub producer fails on purpose.
    await insertCrashedJob(pool, {
      stageId: lesson.stageId,
      orgId: account.orgId,
      attempts: 2,
      requirement: 'E2E_FAULT 分数入门（失败验收）',
    });
    const worker = await runWorkerOnce();
    expect(worker.code, worker.output).toBe(0);
    await expect
      .poll(
        async () =>
          (
            await pool.query<{ status: string; attempts: number }>(
              'SELECT status, attempts FROM saas_generation_jobs WHERE stage_id = $1',
              [lesson.stageId],
            )
          ).rows[0],
      )
      .toMatchObject({ status: 'failed', attempts: 3 });
    const failed = (
      await pool.query<{ error: string; lease_token: string | null; finished_at: Date | null }>(
        'SELECT error, lease_token, finished_at FROM saas_generation_jobs WHERE stage_id = $1',
        [lesson.stageId],
      )
    ).rows[0];
    expect(failed.error).toContain('已尝试 3 次');
    expect(failed.lease_token).toBeNull();
    expect(failed.finished_at).not.toBeNull();
    // A further drain must not restart an exhausted job.
    const again = await runWorkerOnce();
    expect(again.code, again.output).toBe(0);
    expect(
      (
        await pool.query<{ status: string; attempts: number }>(
          'SELECT status, attempts FROM saas_generation_jobs WHERE stage_id = $1',
          [lesson.stageId],
        )
      ).rows[0],
    ).toMatchObject({ status: 'failed', attempts: 3 });

    await page.goto(`/generation/${lesson.stageId}`);
    await expect(page.getByRole('heading', { name: '生成未完成' })).toBeVisible();
    await expect(page.getByText(/已尝试 3 次/)).toBeVisible();
    await expect(page.getByText('第 3 / 3 次尝试')).toBeVisible();
    await expect(page.getByRole('link', { name: '预览并修改这节课' })).toHaveCount(0);
    await page.screenshot({
      path: 'docs/evidence/u02-generation-failed.png',
      fullPage: true,
    });
    // The seeded crash predates credits. A teacher-requested retry now reserves a quoted amount.
    const balance = async () =>
      Number(
        (
          await pool.query('SELECT balance_milli_yuan FROM saas_wallets WHERE org_id=$1', [
            account.orgId,
          ])
        ).rows[0].balance_milli_yuan,
      );
    const before = await balance();
    await page.getByRole('button', { name: '重试生成' }).click();
    await expect(page.getByRole('region', { name: '确认重试积分' })).toContainText(
      '最多扣 32 积分',
    );
    await page.getByRole('button', { name: '确认重试' }).click();
    await expect(page.getByText('实际扣除 0 积分')).toBeVisible();
    await expect(page.getByText(/本次生成失败，已释放全部 32 积分/)).toBeVisible();
    expect(await balance()).toBe(before);
  } finally {
    await cleanup(pool, stamp, orgIds);
    await pool.end();
  }
});
