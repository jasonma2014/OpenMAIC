export const WORKSPACE_VIEWS = [
  'home',
  'progress',
  'library',
  'classes',
  'members',
  'wallet',
  'settings',
  'knowledge',
] as const;

export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

export const SCHOOL_SECTIONS = [
  'progress',
  'library',
  'classes',
  'members',
  'wallet',
  'settings',
  'knowledge',
] as const;

export function isSchoolSection(value: string): value is (typeof SCHOOL_SECTIONS)[number] {
  return (SCHOOL_SECTIONS as readonly string[]).includes(value);
}
