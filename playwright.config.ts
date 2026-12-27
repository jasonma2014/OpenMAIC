import { defineConfig, devices } from '@playwright/test';

// MINGKE_UNIVERSITY_E2E boots the local server in university mode so the
// student-invite suite can prove the public sign-up entry is closed.
const universityMode = process.env.MINGKE_UNIVERSITY_E2E === 'true';
const schoolMode = process.env.MINGKE_SCHOOL_E2E === 'true';
if ((schoolMode || universityMode) && !process.env.DATABASE_URL) {
  throw new Error('School integration tests require an isolated DATABASE_URL');
}

// Only the original device-local contracts use the isolated browser harness.
// New tests run against the delivered school layout by default.
const localSpecs = [
  '**/asset-byte-egress-cors.spec.ts',
  '**/classroom-complete-adaptive.spec.ts',
  '**/classroom-interaction.spec.ts',
  '**/full-happy-path.spec.ts',
  '**/generation-flow.spec.ts',
  '**/generation-prompt.spec.ts',
  '**/home-to-generation.spec.ts',
  '**/interactive-component-reference.spec.ts',
  '**/interactive-iframe-keepalive-619.spec.ts',
  '**/interactive-observation-http.spec.ts',
  '**/interactive-observation-lifecycle.spec.ts',
  '**/interactive-state-reference.spec.ts',
  '**/managed-provider-620.spec.ts',
  '**/model-invariant-580.spec.ts',
  '**/model-picker-1447.spec.ts',
  '**/playback-resume-cutover.spec.ts',
  '**/quiz-content-surface-657.spec.ts',
  '**/recent-video-thumbnail.spec.ts',
  '**/settings-kv-persistence.spec.ts',
  '**/slide-content-surface-647.spec.ts',
  '**/slide-editor-double-click-insert.spec.ts',
  '**/slide-scene-creation-gate.spec.ts',
  '**/table-playback-clipping-1365.spec.ts',
];
const suite = process.env.PLAYWRIGHT_SUITE;

export default defineConfig({
  testMatch: suite === 'local' ? localSpecs : undefined,
  testIgnore: suite === 'school' ? localSpecs : undefined,
  testDir: './e2e/tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // CI builds the production bundle in a dedicated workflow step, so this
  // process only drives Chromium. Two workers fit a 4-core runner.
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:3002',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    // In CI the production build runs as a dedicated workflow step before
    // Playwright, so this only boots the already-built server (`pnpm start`).
    // The 120s budget covers startup, not the (much slower) build. Locally we
    // run the dev server.
    command: process.env.CI ? 'pnpm start' : 'pnpm dev',
    url: 'http://localhost:3002',
    reuseExistingServer: !process.env.CI && !universityMode && !schoolMode,
    timeout: 120_000,
    // Enable the MAIC Editor (Pro mode) so editor e2e can reach it. This is a
    // build-time NEXT_PUBLIC_* flag: in CI it must be set on the dedicated
    // `pnpm build` step; locally `pnpm dev` reads it here.
    env: {
      PORT: '3002',
      ...(schoolMode && !process.env.CI ? { OPENMAIC_TRIAL_TOPUP_ENABLED: 'true' } : {}),
      ...(universityMode
        ? { OPENMAIC_UNIVERSITY_MODE: 'true', NEXT_PUBLIC_UNIVERSITY_MODE: 'true' }
        : {}),
      NEXT_PUBLIC_MAIC_EDITOR_ENABLED: 'true',
      // Leave Pi chat unset so the browser suite exercises the shipped default.
      NEXT_PUBLIC_COURSEWARE_REFERENCE_ENABLED: 'true',
      // Durable generation queue: the secret lets the worker script drive jobs,
      // and the stub replaces only the paid model step for the opt-in
      // recovery spec. Both are inert in a production build.
      OPENMAIC_WORKER_SECRET: process.env.OPENMAIC_WORKER_SECRET ?? 'e2e-worker-secret',
      SAAS_GENERATION_STUB: '1',
      SAAS_GENERATION_LEASE_MS: '4000',
    },
  },
});
