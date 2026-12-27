import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';

test.skip(
  process.env.MINGKE_UNIVERSITY_E2E !== 'true' || !process.env.DATABASE_URL,
  'Requires university mode and an isolated PostgreSQL database',
);

async function school(page: Page, data: Record<string, unknown>, status: number) {
  const response = await page.request.post('/api/saas/school', { data });
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

test('teacher runs an inline quiz in one class while the other class stays isolated', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(process.env.U20_LOAD_E2E === 'true' ? 240_000 : 120_000);
  const stamp = Date.now();
  const origin = 'http://localhost:3002';
  const contexts = await Promise.all(Array.from({ length: 3 }, () => browser.newContext()));
  try {
    page.setDefaultTimeout(20_000);
    await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
    await page.goto('/register/teacher');
    await page.getByPlaceholder('姓名', { exact: true }).fill('互动题教师');
    await page
      .getByPlaceholder('邮箱', { exact: true })
      .fill(`inline-teacher-${stamp}@school.test`);
    await page.getByPlaceholder('密码，至少 8 位').fill('classroom-pass');
    await page.getByPlaceholder('学校名称', { exact: true }).fill('互动题验收学校');
    await page.getByRole('button', { name: '注册', exact: true }).click();
    await page.waitForURL('/');
    const account = await (await page.request.get('/api/saas/school')).json();
    for (const name of ['甲班', '乙班']) {
      await school(page, { action: 'class', name, adminUserId: account.userId }, 200);
    }
    const { classes } = await (await page.request.get('/api/saas/school')).json();
    const { course } = await school(
      page,
      {
        action: 'course-create',
        title: '人工智能通识',
        grade: '本科',
        subject: '计算机',
        chapters: ['数据集'],
      },
      201,
    );
    const offerings = [];
    for (const name of ['甲班', '乙班']) {
      const classGroupId = classes.find((group: { name: string }) => group.name === name).id;
      const { offering } = await school(
        page,
        {
          action: 'offering-create',
          classGroupId,
          courseId: course.id,
        },
        201,
      );
      offerings.push({ id: offering.id as string, classGroupId: classGroupId as string });
    }

    const { stageId } = await school(
      page,
      {
        action: 'prepare-lesson',
        classGroupId: offerings[0].classGroupId,
        courseId: course.id,
        offeringId: offerings[0].id,
        title: '训练集与测试集',
        grade: '本科',
        subject: '计算机',
      },
      201,
    );
    const now = Date.now();
    const scenes = [0, 1, 2].map((order) => ({
      id: `inline-${stamp}-${order}`,
      stageId,
      type: 'slide',
      title: `数据集第 ${order + 1} 页`,
      order,
      actions: [],
      content: {
        type: 'slide',
        canvas: {
          id: `canvas-${order}`,
          viewportSize: 1000,
          viewportRatio: 0.5625,
          theme: {
            backgroundColor: '#ffffff',
            themeColors: ['#123456'],
            fontColor: '#000000',
            fontName: 'Arial',
          },
          elements: [],
        },
      },
    }));
    const saved = await page.request.put(`/api/persistence/documents/${stageId}`, {
      data: {
        stage: { id: stageId, name: '训练集与测试集', createdAt: now, updatedAt: now },
        scenes,
        outline: { outlines: [], generationComplete: true, createdAt: now, updatedAt: now },
      },
    });
    expect(saved.status(), await saved.text()).toBe(204);
    const published = await page.request.post(`/api/stages/${stageId}/publish`);
    expect(published.ok(), await published.text()).toBe(true);

    const students: Page[] = [];
    for (const [i, context] of contexts.entries()) {
      const student = await context.newPage();
      students.push(student);
      await student.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
      const offeringId = offerings[i === 2 ? 0 : i].id;
      const { invitePath, studentId } = await school(
        page,
        {
          action: 'invite-student',
          email: `inline-${stamp}-${i}@school.test`,
          name: `学生 ${i}`,
          offeringId,
        },
        201,
      );
      if (i === 2)
        await school(page, { action: 'test-seat', userId: studentId, isTest: true }, 200);
      student.setDefaultTimeout(20_000);
      const activation = await student.request.post(origin + '/api/saas/invite', {
        data: { token: invitePath.split('/').at(-1), password: 'student-pass-1' },
      });
      expect(activation.status(), await activation.text()).toBe(201);
      await student.goto(origin + '/');
      await student.getByRole('link', { name: /训练集与测试集/ }).click();
      await expect(student).toHaveURL(new RegExp(`offeringId=${offeringId}`), { timeout: 30_000 });
    }

    await page.goto(`/classroom/${stageId}`);
    await page.getByRole('button', { name: '互动答题', exact: true }).click();
    const panel = page.getByRole('region', { name: '教师互动答题' });
    await panel.getByText('编辑本页题目（含答案）', { exact: true }).click();
    await panel.getByLabel('题干', { exact: true }).fill('最终评估使用哪组数据？');
    await panel.getByLabel('选项 1', { exact: true }).fill('训练集');
    await panel.getByLabel('选项 2', { exact: true }).fill('测试集');
    await panel.getByLabel('选项 2 为正确答案').check();
    await panel.getByLabel('解析', { exact: true }).fill('测试集留作最终评估。');
    await panel.getByRole('button', { name: '保存题目' }).click();
    await panel.getByRole('button', { name: '教师试答' }).click();
    await panel.getByRole('button', { name: '测试集', exact: true }).click();
    await expect(panel).toContainText('回答正确');
    await page.screenshot({ path: 'docs/evidence/u20-teacher-preview.png' });

    await panel.getByLabel('授课班级').selectOption(offerings[0].id);
    await panel.getByRole('button', { name: '发给甲班' }).click();
    const studentPanel = students[0].getByRole('region', { name: '课件内互动答题' });
    await expect(studentPanel).toContainText('最终评估使用哪组数据？', { timeout: 20_000 });
    await expect(panel).toContainText('距自动收题');
    await expect(studentPanel).toContainText('距收题');
    const otherClass = await students[1].request.post('/api/saas/inline-quiz', {
      data: { action: 'current', stageId, offeringId: offerings[1].id, teacher: false },
    });
    expect(await otherClass.json()).toMatchObject({ round: null });
    await expect(students[1].getByRole('region', { name: '课件内互动答题' })).toHaveCount(0);
    await students[1].screenshot({ path: 'docs/evidence/u20-other-class.png' });
    // Commit the student's answer on the real server, then drop only its response.
    const endpoint = '**/api/saas/inline-quiz';
    let lostReceipt = false;
    await students[0].route(endpoint, async (route) => {
      if (route.request().postDataJSON()?.action !== 'submit' || lostReceipt) {
        await route.continue();
        return;
      }
      const savedAnswer = await route.fetch();
      lostReceipt = savedAnswer.ok();
      await route.abort('connectionreset');
    });
    const testSeatAccess = await students[2].request.post('/api/saas/inline-quiz', {
      data: { action: 'current', stageId, offeringId: offerings[0].id, teacher: false },
    });
    expect(await testSeatAccess.json()).toMatchObject({ round: null });
    await studentPanel.getByRole('radio', { name: '测试集' }).check();
    await studentPanel.getByRole('button', { name: '提交答案' }).click();
    await expect(studentPanel).toContainText('已提交，等待老师公布');
    expect(lostReceipt).toBe(true);
    await students[0].unroute(endpoint);

    await expect(studentPanel).not.toContainText('正确答案');
    await students[0].screenshot({ path: 'docs/evidence/u20-student-receipt.png' });
    const studentContext = students[0].context();
    await studentContext.setOffline(true);
    await expect(studentPanel).toContainText('连接中断');
    await studentContext.setOffline(false);
    await expect(studentPanel).not.toContainText('连接中断');
    await students[0].reload();
    await expect(studentPanel).toContainText('已提交，等待老师公布');

    await page.reload();
    await expect(panel.getByLabel('授课班级')).toHaveValue(offerings[0].id);
    await expect(panel).toContainText('作答中');
    await expect(panel).toContainText('已提交 1/1');
    await page.screenshot({ path: 'docs/evidence/u20-teacher-recovered.png' });
    await expect(panel).toContainText('已提交 1/1');
    await panel.getByRole('button', { name: '收题', exact: true }).click();
    await expect(panel).toContainText('已收题');
    await page.screenshot({ path: 'docs/evidence/u20-closed.png' });
    await panel.getByRole('button', { name: '公布答案' }).click();
    await expect(studentPanel).toContainText('测试集留作最终评估。');
    await expect(panel).toContainText('正确率 100%');
    await page.screenshot({ path: 'docs/evidence/u20-revealed.png' });

    if (process.env.U20_LOAD_E2E === 'true') {
      const clients: APIRequestContext[] = [];
      try {
        // Seat zero has already activated its real account. Create 59 additional
        // isolated cookie jars and provision them in batches outside measurement.
        for (let start = 1; start < 60; start += 8) {
          await Promise.all(
            Array.from({ length: Math.min(8, 60 - start) }, async (_, offset) => {
              const index = start + offset;
              const client = await request.newContext({ baseURL: origin });
              clients.push(client);
              const { invitePath } = await school(
                page,
                {
                  action: 'invite-student',
                  email: `inline-load-${stamp}-${index}@school.test`,
                  name: `压测学生 ${index}`,
                  offeringId: offerings[0].id,
                },
                201,
              );
              const activation = await client.post('/api/saas/invite', {
                data: { token: invitePath.split('/').at(-1), password: 'student-pass-1' },
              });
              expect(activation.status(), await activation.text()).toBe(201);
            }),
          );
        }
        const members = [students[0].request, ...clients];
        const measurements = [];
        const quiz = async (client: APIRequestContext, data: Record<string, unknown>) => {
          const response = await client.post('/api/saas/inline-quiz', { data, timeout: 10_000 });
          expect(response.ok(), await response.text()).toBe(true);
          return response.json();
        };
        const { draft } = await quiz(page.request, {
          action: 'draft',
          stageId,
          sceneId: scenes[0].id,
        });
        const p95 = (values: number[]) =>
          Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]);

        for (let index = 0; index < 3; index += 1) {
          const offeringId = offerings[0].id;
          const { roundId } = await quiz(page.request, {
            action: 'open',
            stageId,
            sceneId: scenes[0].id,
            offeringId,
            requestId: `load-${stamp}-${index}`,
            revision: draft.revision,
            origin: 'formal',
          });
          const start = performance.now();
          const delivery = await Promise.all(
            members.map(async (client) => {
              const result = await quiz(client, {
                action: 'current',
                stageId,
                offeringId,
                teacher: false,
              });
              expect(result.round.id).toBe(roundId);
              expect(result.round.question).not.toHaveProperty('correctOptionId');
              return performance.now() - start;
            }),
          );
          const started = performance.now();
          const submissions = await Promise.all(
            members.map(async (client, seat) => {
              const sent = performance.now();
              const data = {
                action: 'submit',
                roundId,
                optionId: draft.question.options[seat % 2].id,
              };
              const { receipt } = await quiz(client, data);
              return { receipt, milliseconds: performance.now() - sent, data };
            }),
          );
          const completed = performance.now();
          await expect
            .poll(
              async () => {
                const { round } = await quiz(page.request, {
                  action: 'round',
                  roundId,
                  teacher: true,
                });
                return round.progress.submitted;
              },
              { timeout: 3000, intervals: [100, 200, 500] },
            )
            .toBe(60);

          const aggregateMs = Math.round(performance.now() - completed);
          expect(new Set(submissions.map(({ receipt }) => receipt.receipt_id)).size).toBe(60);
          const { status, version } = await quiz(page.request, {
            action: 'transition',
            roundId,
            operation: 'close',
            version: 1,
          });
          expect(status).toBe('CLOSED');
          expect(version).toBe(2);
          const retries = await Promise.all(
            members.map((client, seat) =>
              quiz(client, {
                ...submissions[seat].data,
                optionId: draft.question.options[(seat + 1) % 2].id,
              }),
            ),
          );
          expect(retries.map(({ receipt }) => receipt)).toEqual(
            submissions.map(({ receipt }) => receipt),
          );
          const { round } = await quiz(page.request, { action: 'round', roundId, teacher: true });
          expect(round.statistics).toMatchObject({ submitted: 60, accuracy: 50 });
          const forbidden = await students[1].request.post('/api/saas/inline-quiz', {
            data: { action: 'round', roundId, teacher: false },
          });
          expect(forbidden.status()).toBe(404);
          measurements.push({
            round: index + 1,
            seats: 60,
            acknowledged: 60,
            receiptRetries: 60,
            deliveryApiP95Ms: p95(delivery),
            receiptApiP95Ms: p95(submissions.map(({ milliseconds }) => milliseconds)),
            submitWindowMs: Math.round(completed - started),
            aggregateMs,
          });
        }
        await testInfo.attach('u20-http-load-measurements', {
          body: JSON.stringify(measurements, null, 2),
          contentType: 'application/json',
        });
        console.log('U20 HTTP load', JSON.stringify(measurements));
        for (const result of measurements) {
          expect(result.deliveryApiP95Ms).toBeLessThanOrEqual(3000);
          expect(result.receiptApiP95Ms).toBeLessThanOrEqual(2000);
          expect(result.submitWindowMs).toBeLessThanOrEqual(10_000);
          expect(result.aggregateMs).toBeLessThanOrEqual(3000);
        }
      } finally {
        await Promise.allSettled(clients.map((client) => client.dispose()));
      }
    }
    const historyResponse = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'current', stageId, offeringId: offerings[0].id, teacher: true },
    });
    expect(historyResponse.ok()).toBe(true);
    const previousRound = (await historyResponse.json()).round;

    await page.getByRole('switch', { name: '编辑课程' }).click();
    const sourceTile = page.getByTestId('scene-item').filter({ hasText: '数据集第 1 页' });
    await sourceTile.getByTestId('slide-nav-more').click();
    await page.getByRole('menuitem', { name: '复制', exact: true }).click();
    const copied = page.getByTestId('scene-item').filter({ hasText: /数据集第 1 页.*副本/ });
    await expect(copied).toHaveAttribute('data-active', 'true');
    const openEditor = () => page.locator('summary').filter({ hasText: '本页互动题' }).click();
    await openEditor();
    await expect(page.getByLabel('题干', { exact: true })).toHaveValue('最终评估使用哪组数据？');
    await expect(page.getByText('本页有变动，请复核并保存题目。')).toBeVisible();
    await page.screenshot({ path: 'docs/evidence/u20-copied-draft.png' });

    const original = page
      .getByTestId('scene-item')
      .filter({ hasText: '数据集第 1 页' })
      .filter({ hasNotText: '副本' });
    await original.getByTestId('slide-nav-more').click();
    const confirmation = page.waitForEvent('dialog').then(async (dialog) => {
      expect(dialog.message()).toContain('已有课堂作答仍会保留');
      await dialog.accept();
    });
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    await confirmation;
    await expect(original).toHaveCount(0);

    await page.getByTestId('scene-item').filter({ hasText: '数据集第 2 页' }).click();
    await openEditor();
    await expect
      .poll(async () => {
        const response = await page.request.post('/api/saas/inline-quiz', {
          data: { action: 'unbound', stageId },
        });
        const result = await response.json();
        return (result.questions ?? []).map((item: { sceneId: string }) => item.sceneId);
      })
      .toContain(scenes[0].id);
    await page.getByRole('button', { name: '查找待重新绑定的题目' }).click();
    await page.getByRole('button', { name: '绑定到本页' }).click();
    await expect(page.getByLabel('题干', { exact: true })).toHaveValue('最终评估使用哪组数据？');
    await expect(page.getByText('本页有变动，请复核并保存题目。')).toBeVisible();
    await page.screenshot({ path: 'docs/evidence/u20-rebound-draft.png' });
    await page.getByRole('button', { name: '保存题目' }).click();
    await expect(page.getByText('本页有变动，请复核并保存题目。')).toHaveCount(0);

    const preserved = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'round', roundId: previousRound.id, teacher: true },
    });
    expect(preserved.ok(), await preserved.text()).toBe(true);
    expect((await preserved.json()).round).toMatchObject({
      sceneId: scenes[0].id,
      status: previousRound.status,
      progress: previousRound.progress,
    });
    await page.getByRole('switch', { name: '完成编辑' }).click();
    await page.getByRole('button', { name: '互动答题', exact: true }).click();
    await panel.getByLabel('授课班级').selectOption(offerings[0].id);
    await panel.getByText('编辑本页题目（含答案）', { exact: true }).click();
    await panel.getByRole('button', { name: '发给甲班' }).click();
    await expect(panel).toContainText(`已提交 0/${process.env.U20_LOAD_E2E === 'true' ? 60 : 1}`);
    const launched = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'current', stageId, offeringId: offerings[0].id, teacher: true },
    });
    expect((await launched.json()).round).toMatchObject({ sceneId: scenes[1].id, status: 'OPEN' });
    await panel.getByRole('button', { name: '收题', exact: true }).click();
    await expect(panel).toContainText('已收题');
    await panel.getByLabel('作废原因').fill('本轮是更正验证');
    await panel.getByRole('button', { name: '作废本轮' }).click();
    await expect(panel).toContainText('已作废');
    await panel.getByText('课堂答题历史', { exact: true }).click();
    await panel.getByRole('button', { name: /已作废.*最终评估使用哪组数据/ }).click();
    const historical = panel.getByRole('region', { name: '历史轮次详情' });
    await expect(historical).toContainText('本轮是更正验证');
    await expect(historical).not.toContainText('正确率');
    await panel.getByRole('button', { name: /已公布.*最终评估使用哪组数据/ }).click();
    await expect(historical).toContainText('公布时间');
    await expect(historical).toContainText('正确率 100%');
    await page.screenshot({ path: 'docs/evidence/u20-round-history.png' });
    await panel.getByLabel('测试轮次').check();
    await panel.getByRole('button', { name: '发给甲班' }).click();
    await expect(panel).toContainText('测试数据 · 作答中 · 已提交 0/1');
    const currentTest = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'current', stageId, offeringId: offerings[0].id, teacher: true },
    });
    const { round: testRound } = await currentTest.json();
    const formalAccess = await students[0].request.post('/api/saas/inline-quiz', {
      data: { action: 'round', roundId: testRound.id, teacher: false },
    });
    expect(formalAccess.status()).toBe(404);
    await students[2].reload();
    const jumpToTest = students[2].getByRole('button', { name: '前往互动题所在页' });
    const testPanel = students[2].getByRole('region', { name: '课件内互动答题' });
    await expect(jumpToTest.or(testPanel).first()).toBeVisible();
    if (await jumpToTest.isVisible()) await jumpToTest.click();
    await expect(testPanel).toContainText('测试数据，不计入正式统计');
    await testPanel.getByRole('radio', { name: '测试集' }).check();
    await testPanel.getByRole('button', { name: '提交答案' }).click();
    await expect(panel).toContainText('已提交 1/1');
    await panel.getByRole('button', { name: '收题', exact: true }).click();
    await expect(panel).toContainText('测试数据 · 已收题');
    await panel.getByLabel('数据范围').selectOption('test_student');
    await expect(panel.getByRole('button', { name: /已收题.*最终评估使用哪组数据/ })).toHaveCount(
      1,
    );
    await page.screenshot({ path: 'docs/evidence/u20-test-seat-isolation.png' });
    const targetDraft = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'draft', stageId, sceneId: scenes[1].id },
    });
    const { draft: revised } = await targetDraft.json();
    const launchBody = {
      action: 'open',
      stageId,
      sceneId: scenes[1].id,
      offeringId: offerings[0].id,
      revision: revised.revision,
      origin: 'test_student',
    };
    const launches = await Promise.all(
      ['first', 'second'].map((requestId) =>
        page.request.post('/api/saas/inline-quiz', { data: { ...launchBody, requestId } }),
      ),
    );
    expect(launches.map((res) => res.status()).sort()).toEqual([200, 409]);
    const { roundId: competingRoundId } = await launches.find((res) => res.ok())!.json();
    const [answer, close] = await Promise.all([
      students[2].request.post('/api/saas/inline-quiz', {
        data: {
          action: 'submit',
          roundId: competingRoundId,
          optionId: revised.question.correctOptionId,
        },
      }),
      page.request.post('/api/saas/inline-quiz', {
        data: { action: 'transition', roundId: competingRoundId, operation: 'close', version: 1 },
      }),
    ]);
    expect(close.ok(), await close.text()).toBe(true);
    expect([200, 409]).toContain(answer.status());
    const lateRetry = await students[2].request.post('/api/saas/inline-quiz', {
      data: {
        action: 'submit',
        roundId: competingRoundId,
        optionId: revised.question.correctOptionId,
      },
    });
    expect(lateRetry.status()).toBe(answer.status());
    if (answer.ok())
      expect((await lateRetry.json()).receipt).toEqual((await answer.json()).receipt);
    const committed = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'round', roundId: competingRoundId, teacher: true },
    });
    expect((await committed.json()).round).toMatchObject({
      status: 'CLOSED',
      statistics: { submitted: answer.ok() ? 1 : 0 },
    });

    // Reorder pages in the editor. The question stays bound to the same
    // stable page ID, then class B can start this page from zero while
    // class A keeps its own closed round snapshot.
    await page.getByRole('switch', { name: '编辑课程' }).click();
    const editorScenes = page.locator('[data-testid="scene-item"][role="button"]');
    const secondPage = editorScenes.filter({ hasText: '数据集第 2 页' });
    const firstPageCopy = editorScenes.filter({ hasText: /数据集第 1 页.*副本/ });
    await expect(secondPage).toBeVisible();
    const sourceBox = await secondPage.boundingBox();
    const targetBox = await firstPageCopy.boundingBox();
    expect(sourceBox && targetBox).toBeTruthy();
    await page.mouse.move(
      sourceBox!.x + sourceBox!.width / 2,
      sourceBox!.y + sourceBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + 8, { steps: 20 });
    await page.mouse.up();
    await expect(editorScenes.first()).toContainText('数据集第 2 页');
    await expect
      .poll(async () => {
        const response = await page.request.get(
          `/api/persistence/documents/${stageId}?t=${Date.now()}`,
        );
        return (await response.json()).scenes?.[0]?.id;
      })
      .toBe(scenes[1].id);
    await page.screenshot({ path: 'docs/evidence/u20-sorted-page.png' });
    await page.getByRole('switch', { name: '完成编辑' }).click();
    await page.getByRole('button', { name: '互动答题', exact: true }).click();
    await panel.getByLabel('授课班级').selectOption(offerings[1].id);
    await panel.getByText('编辑本页题目（含答案）', { exact: true }).click();
    await expect(panel.getByText('本页有变动，请复核并保存题目。')).toHaveCount(0);
    await panel.getByRole('button', { name: '发给乙班' }).click();
    await expect(panel).toContainText('作答中');
    await expect(panel).toContainText('已提交 0/1');
    const otherClassRoundResponse = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'current', stageId, offeringId: offerings[1].id, teacher: true },
    });
    const otherClassRound = (await otherClassRoundResponse.json()).round;
    expect(otherClassRound).toMatchObject({ sceneId: scenes[1].id, status: 'OPEN' });
    const previousClassRound = await page.request.post('/api/saas/inline-quiz', {
      data: { action: 'current', stageId, offeringId: offerings[0].id, teacher: true },
    });
    expect((await previousClassRound.json()).round).toMatchObject({
      id: competingRoundId,
      status: 'CLOSED',
    });
    await students[1].reload();
    const classBJump = students[1].getByRole('button', { name: '前往互动题所在页' });
    const classBPanel = students[1].getByRole('region', { name: '课件内互动答题' });
    await expect(classBJump.or(classBPanel).first()).toBeVisible();
    if (await classBJump.isVisible()) await classBJump.click();
    await expect(classBPanel).toContainText('最终评估使用哪组数据？');
    await panel.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(panel).toContainText('距自动收题');
    await expect(panel).toContainText('已提交 0/1');
    await page.screenshot({ path: 'docs/evidence/u20-sorted-other-class.png' });
    await panel.getByRole('button', { name: '收题', exact: true }).click();
    await expect(panel).toContainText('已收题');
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
