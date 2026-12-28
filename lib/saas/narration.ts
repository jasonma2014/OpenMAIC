/**
 * Explicit, server-only choice for the school worker. A typo must not
 * silently opt a school back into the legacy (possibly paid) pool.
 */
export type SchoolNarrationMode = 'configured' | 'tencent' | 'off';

export function schoolNarrationMode(): SchoolNarrationMode {
  const requested = process.env.SCHOOL_TTS_PROVIDER?.trim().toLowerCase();
  if (!requested || requested === 'configured') return 'configured';
  return requested === 'tencent' ? 'tencent' : 'off';
}
