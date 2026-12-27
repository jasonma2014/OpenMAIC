import { expect, type Locator } from '@playwright/test';

// Classroom iframes are scaled with the slide. Map the local target center
// to viewport pixels so a real mouse click lands on the intended control.
export async function clickScaledFrame(iframe: Locator, selector: string) {
  const target = iframe.contentFrame().locator(selector);
  await expect(target).toBeVisible();
  await iframe.scrollIntoViewIfNeeded();
  const [box, size, center] = await Promise.all([
    iframe.boundingBox(),
    iframe.evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight })),
    target.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }),
  ]);
  if (!box || !size.width || !size.height) throw new Error('Missing interactive frame geometry');
  await iframe
    .page()
    .mouse.click(
      box.x + (center.x * box.width) / size.width,
      box.y + (center.y * box.height) / size.height,
    );
}
