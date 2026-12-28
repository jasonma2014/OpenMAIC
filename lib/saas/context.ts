import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage<{ orgId: string; stageId?: string; included?: boolean }>();

/** Bind the rest of this request's async work to an organization wallet. */
export function enterSaasOrg(orgId: string): void {
  storage.enterWith({ ...storage.getStore(), orgId });
}

/**
 * Keep the organization on work that Next schedules after the response,
 * such as `after()` classroom jobs and chat streams.
 */
export function runWithSaasOrg<T>(orgId: string | undefined, fn: () => T): T {
  if (!orgId) return fn();
  return storage.run({ orgId }, fn);
}

/** Bind provider usage to the originating lesson, including delayed usage callbacks. */
export function runWithSaasJob<T>(orgId: string, stageId: string, fn: () => T): T {
  return storage.run({ orgId, stageId }, fn);
}

export function withMaterialParsing<T>(fn: () => T): T {
  const scope = storage.getStore();
  return scope ? storage.run({ ...scope, included: true }, fn) : fn();
}

export function isMaterialParsing() {
  return storage.getStore()?.included === true;
}

export function currentSaasOrgId(): string | undefined {
  return storage.getStore()?.orgId;
}

export function currentSaasStageId(): string | undefined {
  return storage.getStore()?.stageId;
}
