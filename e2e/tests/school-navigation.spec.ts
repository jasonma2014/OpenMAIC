import { test, expect } from '@playwright/test';
const admin = {
  userId: 'navigation-teacher',
  email: 'navigation@example.test',
  kind: 'teacher',
  role: 'org_admin',
  orgId: 'navigation-school',
  orgName: '长安小学',
  balanceMilliYuan: 80000,
  joinCode: 'TEST1234',
  orgs: [{ orgId: 'navigation-school', orgName: '长安小学', role: 'org_admin' }],
  pending: [],
  classes: [],
  members: [
    {
      userId: 'navigation-teacher',
      name: '王老师',
      email: 'navigation@example.test',
      role: 'org_admin',
    },
  ],
  requests: [],
  generations: [],
};
test('school workspace sidebar separates teaching from administration', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await page.route('**/api/saas/session', (route) => route.fulfill({ json: admin }));
  await page.route('**/api/saas/school', (route) =>
    route.fulfill({
      json:
        route.request().method() === 'POST'
          ? {
              balanceMilliYuan: 80000,
              trialTopupEnabled: true,
              alipayEnabled: false,
              entries: [],
              paymentOrders: [],
            }
          : admin,
    }),
  );
  await page.route('**/api/saas/quote', (route) =>
    route.fulfill({
      json: { retailMilliYuan: 1000, balanceMilliYuan: 80000, sufficient: true },
    }),
  );
  await page.route('**/api/saas/lessons?*', (route) => route.fulfill({ json: { lessons: [] } }));
  await page.goto('/');
  const menu = page.getByRole('navigation', { name: '学校功能' });
  await expect(menu).toBeVisible();
  await expect(page.getByRole('button', { name: '添加测试额度' })).toHaveCount(0);
  await expect(page.getByPlaceholder('班级名称')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '创建学校', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '校内课程库' })).toHaveCount(0);
  await expect(page.getByText('怎么生成一节课')).toHaveCount(0);
  await menu.getByRole('link', { name: '学校钱包' }).click();
  await expect(page).toHaveURL('/school/wallet');
  await expect(page.getByRole('button', { name: '添加测试额度' })).toBeVisible();
  await page.reload();
  await expect(
    page
      .getByRole('navigation', { name: '学校功能' })
      .getByRole('link', { name: '学校钱包', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  const reloadedMenu = page.getByRole('navigation', { name: '学校功能' });
  await reloadedMenu.getByRole('link', { name: '班级管理' }).click();
  await expect(page.getByPlaceholder('班级名称')).toBeVisible();
  await expect(page.getByRole('button', { name: '添加测试额度' })).toHaveCount(0);
  await reloadedMenu.getByRole('link', { name: '成员管理' }).click();
  await expect(page.getByText('暂无待处理申请')).toBeVisible();
  await expect(page.getByText('王老师', { exact: false }).first()).toBeVisible();
  await reloadedMenu.getByRole('link', { name: '学校设置' }).click();
  await expect(page.getByRole('button', { name: '创建学校', exact: true })).toBeVisible();
  await reloadedMenu.getByRole('link', { name: '新建备课' }).click();
  await expect(page).toHaveURL('/');
  await expect(reloadedMenu).toBeVisible();
  await page.locator('#lesson-topic').fill('讲清表面能');
  await page.getByLabel('年级').fill('大三');
  await page.getByLabel('教学目标').fill('能解释镀膜剥落');
  await page.getByRole('button', { name: '开始备课' }).focus();
  await page.screenshot({ path: '/tmp/mingke-menu-desktop.png', fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  const desktopMenu = page.getByRole('navigation', { name: '学校功能' });
  await expect(desktopMenu).toBeHidden();
  const opener = page.getByRole('button', { name: '打开导航菜单' });
  await expect(opener).toBeVisible();
  await opener.click();
  const drawer = page.getByRole('dialog', { name: '导航菜单' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('link', { name: '学校钱包' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: '/tmp/mingke-menu-mobile.png', fullPage: true });
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
  await page.screenshot({ path: '/tmp/mingke-home-mobile.png', fullPage: true });
});
test('teachers can open the graph for a course on their teaching team', async ({ page }) => {
  const teacher = {
    ...admin,
    role: 'teacher',
    orgs: [{ ...admin.orgs[0], role: 'teacher' }],
    members: [],
    joinCode: null,
  };
  await page.route('**/api/saas/session', (route) => route.fulfill({ json: teacher }));
  await page.route('**/api/saas/school', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: teacher });
    const { action, courseId } = route.request().postDataJSON();
    if (action === 'course-list') {
      return route.fulfill({ json: { courses: [{ id: 'surface', title: '材料表面与界面' }] } });
    }
    if (action === 'knowledge-list' && courseId === 'surface') {
      return route.fulfill({ json: { points: [], edges: [] } });
    }
    return route.fulfill({ status: 403 });
  });
  await page.goto('/school/knowledge');
  const graph = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/saas/school') &&
      response.request().method() === 'POST' &&
      response.request().postDataJSON().action === 'knowledge-list',
  );
  await page.getByLabel('选择要编辑的课程').selectOption({ label: '材料表面与界面' });
  expect((await graph).ok()).toBe(true);
  await expect(page.getByLabel('知识点名称')).toBeVisible();
  await expect(page.getByText('从资料抽取知识点（AI）')).toBeVisible();
  await expect(page.getByRole('link', { name: '学校钱包' })).toHaveCount(0);

  await page.route('**/api/saas/school', (route) =>
    route.fulfill({ json: route.request().method() === 'GET' ? teacher : { courses: [] } }),
  );
  await page.reload();
  await expect(page.getByRole('heading', { name: '暂无可编辑的课程' })).toBeVisible();
  await expect(page.getByLabel('选择要编辑的课程')).toHaveCount(0);
});

test('students cannot see management menus or open the wallet page', async ({ page }) => {
  const student = {
    ...admin,
    kind: 'student',
    role: 'student',
    joinCode: null,
    members: [],
    orgs: [{ ...admin.orgs[0], role: 'student' }],
  };
  await page.route('**/api/saas/session', (route) => route.fulfill({ json: student }));
  await page.route('**/api/saas/school', (route) => route.fulfill({ json: student }));
  await page.goto('/school/wallet');
  await expect(page.getByText('你没有此页面的管理权限')).toBeVisible();
  await expect(page.getByRole('link', { name: '学校钱包', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '成员管理', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '添加测试额度' })).toHaveCount(0);
  await page.goto('/school/knowledge');
  await expect(page.getByText('你没有此页面的管理权限')).toBeVisible();
  await expect(page.getByLabel('选择要编辑的课程')).toHaveCount(0);
});
test('anonymous visitors are guided to sign in and never see the lesson form', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await page.route('**/api/saas/session', (route) =>
    route.fulfill({ status: 401, json: { error: 'Sign in required' } }),
  );
  await page.goto('/');
  await expect(page.getByText('登录后即可备课')).toBeVisible();
  await expect(page.getByRole('link', { name: '登录', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '注册教师账号' })).toBeVisible();
  await expect(page.locator('#lesson-topic')).toHaveCount(0);
  await page.goto('/generation-preview');
  await expect(page.getByRole('heading', { name: '请先登录后继续备课' })).toBeVisible();
  await expect(page.getByRole('button', { name: '开始备课' })).toHaveCount(0);
  await page.goto('/school/wallet');
  await expect(page.getByRole('heading', { name: '请先登录后继续' })).toBeVisible();
});
