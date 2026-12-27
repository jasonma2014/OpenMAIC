import type { SettingsSection } from '@/lib/types/settings';

/** School accounts only expose general settings, including for saved deep links. */
const CUSTOMER_SECTIONS = new Set<SettingsSection>(['general']);

export function visibleSettingsSection(
  section: SettingsSection,
  platformManaged: boolean,
): SettingsSection {
  if (!platformManaged || CUSTOMER_SECTIONS.has(section)) return section;
  return 'general';
}
