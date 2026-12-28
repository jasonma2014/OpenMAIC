import { lessonScope, visibleLesson } from './lesson-scope';
import { isProviderQuotaExhausted } from '@openmaic/generation';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Queryable } from '@openmaic/storage/document/pg';
import { encodeJson } from '@openmaic/storage/pg-json';

import { SaasInputError, type SaasDb } from './accounts';
import { SchoolError } from './school';
import { assertLessonBrief, composeLessonRequirement, LessonCraftError } from './lesson-craft';
import { rememberLessonBrief } from './lesson-brief';
import type {
  ClassroomDraft,
  GenerateClassroomInput,
  GenerateClassroomResult,
} from '@/lib/server/classroom-generation';

type Actor = { userId: string; orgId: string };
export interface SchoolGenerationProgress {
  itemsCompleted?: number;
  itemsTotal?: number;
  mediaFailed?: number;
  ttsFailed?: number;
  ttsStopped?: 'quota' | 'unavailable';
  step: string;
  progress: number;
  scenesGenerated: number;
  totalScenes?: number;
  failureKind?: 'model_quota';
}
export interface SchoolGenerationJob extends SchoolGenerationProgress {
  stageId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  attempts: number;
  maxAttempts: number;
  error?: string;
  savedOutline?: boolean;
  savedPages?: number;
}

/**
 * Durable breakpoints for one generation job.
 *
 * `draft` holds the outline, completed scenes and pending body while generating.
 * `generated` keeps the classroom produced by the model so a retry after a
 * crash can skip the paid generation step instead of paying for it twice.
 * `assets` maps a generated media URL to the asset id it was imported as, so
 * a retried import reuses the stored bytes. `persisted` marks the document
 * write, which is the last step before the job completes.
 */
export interface SchoolGenerationCheckpoint {
  draft?: ClassroomDraft;
  generated?: {
    stage: GenerateClassroomResult['stage'];
    scenes: GenerateClassroomResult['scenes'];
    /** Absent on legacy checkpoints, whose media lives under the lesson ID. */
    mediaClassroomId?: string;
  };
  assets?: Record<string, string>;
  persisted?: boolean;
}

/** One lease held by one executor. Only the token owner may write the result. */
export interface ClaimedSchoolGenerationJob {
  stageId: string;
  orgId: string;
  input: GenerateClassroomInput;
  attempt: number;
  maxAttempts: number;
  leaseToken: string;
  checkpoint: SchoolGenerationCheckpoint;
}

/** Control handle handed to the producer so it can checkpoint and stay alive. */
export interface SchoolGenerationControl {
  attempt: number;
  maxAttempts: number;
  checkpoint: SchoolGenerationCheckpoint;
  saveCheckpoint: (next: SchoolGenerationCheckpoint) => Promise<void>;
  /** Fence the document transaction and checkpoint it in the same commit. */
  checkpointDocument: (tx: Queryable) => Promise<void>;
  heartbeat: () => Promise<boolean>;
  leaseLost: () => boolean;
}

/** Thrown when another executor took the lease; the loser must stop writing. */
export class GenerationLeaseLostError extends Error {
  constructor(readonly stageId: string) {
    super('Generation lease was taken over by another executor');
    this.name = 'GenerationLeaseLostError';
  }
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw || !/^[0-9]+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** How long one executor may hold a job before the next one may take over. */
export function generationLeaseMs(): number {
  return envInt('SAAS_GENERATION_LEASE_MS', 60_000);
}

/** Bounded retries so one broken lesson cannot loop forever. */
export function generationMaxAttempts(): number {
  return envInt('SAAS_GENERATION_MAX_ATTEMPTS', 3);
}

function terminalFailureMessage(attempts: number): string {
  return `生成未完成（已尝试 ${attempts} 次）。已发生的模型调用费用已按实际用量入账，可在学校钱包流水中追溯。`;
}

async function authorize(db: SaasDb, actor: Actor, stageId: string) {
  const lesson = await db.query<{ class_group_id: string }>(
    `SELECT l.class_group_id FROM saas_lessons l ${lessonScope}
      WHERE ${visibleLesson} AND l.stage_id=$3 AND (mem.role='org_admin' OR g.admin_user_id=$2)`,
    [actor.orgId, actor.userId, stageId],
  );
  if (!lesson.rows[0]) throw new SchoolError('forbidden');
}

export async function startSchoolGeneration(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  input: GenerateClassroomInput,
) {
  await authorize(db, actor, stageId);
  let prepared = input;
  try {
    const brief = assertLessonBrief(input.lessonBrief);
    prepared = {
      ...input,
      lessonBrief: brief,
      requirement: composeLessonRequirement(brief, input.requirement),
    };
    await rememberLessonBrief(db, stageId, brief);
  } catch (error) {
    if (error instanceof LessonCraftError) throw new SaasInputError('请填写年级和教学目标');
    throw error;
  }
  if (!prepared.requirement.trim()) throw new SaasInputError('请填写备课要求');
  const inserted = await db.query<{ stage_id: string }>(
    `INSERT INTO saas_generation_jobs (stage_id, org_id, input, status, progress)
     VALUES ($1, $2, $3::jsonb, 'queued', $4::jsonb) ON CONFLICT (stage_id) DO NOTHING RETURNING stage_id`,
    [
      stageId,
      actor.orgId,
      JSON.stringify(prepared),
      JSON.stringify({ step: 'queued', progress: 0, scenesGenerated: 0 }),
    ],
  );
  return {
    created: inserted.rows.length === 1,
    job: await readSchoolGeneration(db, actor, stageId),
  };
}

export async function readSchoolGeneration(
  db: SaasDb,
  actor: Actor,
  stageId: string,
): Promise<SchoolGenerationJob | null> {
  await authorize(db, actor, stageId);
  const found = await db.query<{
    status: SchoolGenerationJob['status'];
    progress: SchoolGenerationProgress;
    saved_outline: boolean;
    saved_pages: number;
    error: string | null;
    attempts: number;
  }>(
    `SELECT status, progress, error, attempts,
            checkpoint->'draft'->'plan' IS NOT NULL AS saved_outline,
            coalesce(jsonb_array_length(checkpoint->'draft'->'scenes'),jsonb_array_length(checkpoint->'generated'->'scenes'),0) AS saved_pages
       FROM saas_generation_jobs WHERE stage_id = $1 AND org_id = $2`,
    [stageId, actor.orgId],
  );
  const row = found.rows[0];
  return row
    ? {
        stageId,
        status: row.status,
        ...row.progress,
        ...(row.saved_outline ? { savedOutline: true } : {}),
        ...(row.saved_pages ? { savedPages: row.saved_pages } : {}),
        attempts: row.attempts,
        maxAttempts: Math.max(generationMaxAttempts(), row.attempts),
        ...(row.error ? { error: row.error } : {}),
      }
    : null;
}

// Pre-lease `running` jobs also need recovery: neither column was populated
// by the old executor. Drain those executors before switching worker versions.
const ABANDONED_RUNNING = `status = 'running'
  AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= now())`;

/** Take a queued or abandoned job, or reopen an exact failed attempt on operator request. */
export async function claimSchoolGenerationJob(
  db: SaasDb,
  stageId: string,
  retryFailedAttempt?: number,
): Promise<ClaimedSchoolGenerationJob | null> {
  const leaseToken = randomUUID();
  const leaseMs = generationLeaseMs();
  const maxAttempts = generationMaxAttempts();
  const claimed = await db.query<{
    org_id: string;
    input: GenerateClassroomInput;
    attempts: number;
    checkpoint: SchoolGenerationCheckpoint | null;
  }>(
    `UPDATE saas_generation_jobs
        SET status = 'running',
            attempts = attempts + 1,
            progress = progress - 'failureKind' - 'ttsStopped',
            lease_token = $2,
            lease_expires_at = now() + ($3::int * interval '1 millisecond'),
            started_at = coalesce(started_at, now()),
            error = NULL,
            finished_at = NULL,
            updated_at = now()
      WHERE stage_id = $1
        AND (($5::int IS NULL AND attempts < $4 AND (status = 'queued' OR (${ABANDONED_RUNNING})))
          OR (status = 'failed' AND attempts = $5::int AND lease_token IS NULL))
      RETURNING org_id, input, attempts, checkpoint`,
    [stageId, leaseToken, leaseMs, maxAttempts, retryFailedAttempt ?? null],
  );
  const row = claimed.rows[0];
  if (!row) return null;
  return {
    stageId,
    orgId: row.org_id,
    input: row.input,
    attempt: row.attempts,
    maxAttempts: Math.max(maxAttempts, row.attempts),
    leaseToken,
    checkpoint: row.checkpoint ?? {},
  };
}

/** Oldest queued job, for an executor that drains the queue itself. */
export async function nextQueuedSchoolGenerationJob(
  db: SaasDb,
): Promise<{ stageId: string; orgId: string } | null> {
  const found = await db.query<{ stage_id: string; org_id: string }>(
    `SELECT stage_id, org_id FROM saas_generation_jobs
      WHERE status = 'queued' AND attempts < $1 ORDER BY updated_at LIMIT 1`,
    [generationMaxAttempts()],
  );
  const row = found.rows[0];
  return row ? { stageId: row.stage_id, orgId: row.org_id } : null;
}

/** Extend the lease. Returns false once another executor owns the job. */
export async function heartbeatSchoolGenerationJob(
  db: SaasDb,
  stageId: string,
  leaseToken: string,
): Promise<boolean> {
  const beat = await db.query<{ stage_id: string }>(
    `UPDATE saas_generation_jobs
        SET lease_expires_at = now() + ($3::int * interval '1 millisecond'), updated_at = now()
      WHERE stage_id = $1 AND lease_token = $2 AND status = 'running'
      RETURNING stage_id`,
    [stageId, leaseToken, generationLeaseMs()],
  );
  return beat.rows.length === 1;
}

/** Persist a breakpoint. Refused when the lease was lost. */
export async function saveSchoolGenerationCheckpoint(
  db: { query(sql: string, params: unknown[]): Promise<{ rows: unknown[] }> },
  stageId: string,
  leaseToken: string,
  checkpoint: SchoolGenerationCheckpoint,
): Promise<void> {
  const saved = await db.query(
    `UPDATE saas_generation_jobs
        SET checkpoint = $3::jsonb, updated_at = now()
      WHERE stage_id = $1 AND lease_token = $2 AND status = 'running'
      RETURNING stage_id`,
    [stageId, leaseToken, encodeJson(checkpoint, 'school generation checkpoint')],
  );
  if (!saved.rows.length) throw new GenerationLeaseLostError(stageId);
}

function isTransientCheckpointError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = 'code' in error ? error.code : undefined;
  return (
    (typeof code === 'string' &&
      (/^08[A-Z0-9]{3}$/.test(code) ||
        ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', '57P01', '57P02', '57P03', '40001', '40P01'].includes(
          code,
        ))) ||
    /^(?:Connection terminated(?: unexpectedly)?|timeout exceeded when trying to connect)$/i.test(
      error.message,
    )
  );
}

/** Finish the job. Only the lease owner can, so results cannot be overwritten. */
export async function completeSchoolGenerationJob(
  db: SaasDb,
  stageId: string,
  leaseToken: string,
): Promise<boolean> {
  const done = await db.query<{ stage_id: string }>(
    `UPDATE saas_generation_jobs
        SET status = 'succeeded',
            progress = progress || '{"step":"completed","progress":100}'::jsonb,
            error = NULL,
            checkpoint = '{}'::jsonb,
            lease_token = NULL,
            lease_expires_at = NULL,
            finished_at = now(),
            updated_at = now()
      WHERE stage_id = $1 AND lease_token = $2 AND status = 'running'
      RETURNING stage_id`,
    [stageId, leaseToken],
  );
  return done.rows.length === 1;
}

/**
 * Record a failed attempt. Below the retry ceiling the job goes back to the
 * queue for any executor; at the ceiling it becomes an explicit failure with a
 * message the teacher can act on.
 */
export async function failSchoolGenerationJob(
  db: SaasDb,
  stageId: string,
  leaseToken: string,
  input: { errors: unknown; retryable?: boolean },
): Promise<'retried' | 'failed' | 'lost'> {
  const found = await db.query<{ attempts: number }>(
    "SELECT attempts FROM saas_generation_jobs WHERE stage_id = $1 AND lease_token = $2 AND status = 'running'",
    [stageId, leaseToken],
  );
  const row = found.rows[0];
  if (!row) return 'lost';
  const attempts = row.attempts;
  const storageFull =
    input.errors instanceof Error && 'code' in input.errors && input.errors.code === '53100';
  const providerQuota = isProviderQuotaExhausted(input.errors);
  const canRetry =
    !storageFull &&
    !providerQuota &&
    (input.retryable ?? true) &&
    attempts < generationMaxAttempts();
  const message = storageFull
    ? '数据库存储空间不足，备课任务未完成。请恢复数据库容量后再重试。'
    : providerQuota
      ? '模型可用额度已用完，已停止自动重试。请联系管理员确认免费额度或更换可用模型，再手动重试。'
      : terminalFailureMessage(attempts);
  await db.query(
    `UPDATE saas_generation_jobs
        SET status = $3,
            error = $4,
            progress = progress || jsonb_build_object('failedStep',progress->>'step') || $5::jsonb,
            lease_token = NULL,
            lease_expires_at = NULL,
            finished_at = CASE WHEN $3 = 'failed' THEN now() ELSE NULL END,
            updated_at = now()
      WHERE stage_id = $1 AND lease_token = $2`,
    [
      stageId,
      leaseToken,
      canRetry ? 'queued' : 'failed',
      canRetry ? null : message,
      JSON.stringify(
        canRetry
          ? { step: 'retrying' }
          : { step: 'failed', ...(providerQuota && { failureKind: 'model_quota' }) },
      ),
    ],
  );
  if (!canRetry)
    console.error('School generation failed', {
      stageId,
      attempts,
      errors: providerQuota ? 'MODEL_QUOTA' : input.errors,
    });
  return canRetry ? 'retried' : 'failed';
}

/**
 * Sweep leases that expired without an executor. Stale jobs below the retry
 * ceiling go back to the queue; exhausted ones become explicit failures.
 * Returns the number of jobs whose state changed.
 */
export async function reclaimExpiredSchoolGenerationJobs(db: SaasDb): Promise<number> {
  const maxAttempts = generationMaxAttempts();
  const requeued = await db.query(
    `UPDATE saas_generation_jobs
        SET status = 'queued',
            error = NULL,
            progress = progress || '{"step":"retrying"}'::jsonb,
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = now()
      WHERE ${ABANDONED_RUNNING}
        AND attempts < $1
      RETURNING stage_id`,
    [maxAttempts],
  );
  const failed = await db.query(
    `UPDATE saas_generation_jobs
        SET status = 'failed',
            error = $2,
            progress = progress || '{"step":"failed"}'::jsonb,
            lease_token = NULL,
            lease_expires_at = NULL,
            finished_at = now(),
            updated_at = now()
      WHERE ${ABANDONED_RUNNING}
        AND attempts >= $1
      RETURNING stage_id`,
    [maxAttempts, terminalFailureMessage(maxAttempts)],
  );
  // A queued job whose attempt ceiling is already reached can never be
  // claimed. Resolve it instead of letting it block the queue head forever.
  const exhausted = await db.query(
    `UPDATE saas_generation_jobs
        SET status = 'failed',
            error = $2,
            progress = progress || '{"step":"failed"}'::jsonb,
            lease_token = NULL,
            lease_expires_at = NULL,
            finished_at = now(),
            updated_at = now()
      WHERE status = 'queued' AND attempts >= $1
      RETURNING stage_id`,
    [maxAttempts, terminalFailureMessage(maxAttempts)],
  );
  return (requeued.rows?.length ?? 0) + (failed.rows?.length ?? 0) + (exhausted.rows?.length ?? 0);
}

/**
 * Run one job under a fresh lease. Exactly one executor wins the claim; the
 * losers return without touching the document, the result or the ledger.
 */
export async function runSchoolGeneration(
  db: SaasDb,
  stageId: string,
  produce: (
    input: GenerateClassroomInput,
    onProgress: (progress: SchoolGenerationProgress) => Promise<void>,
    control: SchoolGenerationControl,
  ) => Promise<void>,
  retryFailedAttempt?: number,
): Promise<boolean> {
  const job = await claimSchoolGenerationJob(db, stageId, retryFailedAttempt);
  if (!job) return false;
  const leaseMs = generationLeaseMs();
  let lost = false;
  let checkpoint = job.checkpoint;
  const heartbeat = async () => {
    const held = await heartbeatSchoolGenerationJob(db, stageId, job.leaseToken);
    if (!held) lost = true;
    return held;
  };
  const timer = setInterval(
    () => void heartbeat().catch((error) => console.error('Generation heartbeat failed', error)),
    Math.max(Math.floor(leaseMs / 3), 250),
  );
  timer.unref?.();
  const control: SchoolGenerationControl = {
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    get checkpoint() {
      return checkpoint;
    },
    saveCheckpoint: async (next) => {
      // The guarded UPDATE is idempotent even if PostgreSQL committed it
      // before a connection dropped. Retain the generated result for a retry.
      for (const retryDelay of [250, 750, 0]) {
        if (lost) throw new GenerationLeaseLostError(stageId);
        try {
          await saveSchoolGenerationCheckpoint(db, stageId, job.leaseToken, next);
          break;
        } catch (error) {
          if (!retryDelay || !isTransientCheckpointError(error)) throw error;
          await delay(retryDelay);
        }
      }
      checkpoint = next;
    },
    checkpointDocument: (tx) =>
      saveSchoolGenerationCheckpoint(tx, stageId, job.leaseToken, {
        ...checkpoint,
        persisted: true,
      }),
    heartbeat,
    leaseLost: () => lost,
  };
  try {
    await produce(
      job.input,
      async (progress) => {
        if (lost) throw new GenerationLeaseLostError(stageId);
        await db.query(
          'UPDATE saas_generation_jobs SET progress = progress || $2::jsonb, updated_at = now() WHERE stage_id = $1 AND lease_token = $3',
          [stageId, JSON.stringify(progress), job.leaseToken],
        );
      },
      control,
    );
    if (!(await completeSchoolGenerationJob(db, stageId, job.leaseToken))) {
      throw new GenerationLeaseLostError(stageId);
    }
    return true;
  } catch (error) {
    if (lost || error instanceof GenerationLeaseLostError) {
      // Another executor owns the job now; its result must win.
      return false;
    }
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    const errorCode = typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : '';
    const reason = isProviderQuotaExhausted(error)
      ? 'MODEL_QUOTA'
      : error instanceof Error
        ? error.message
        : 'Unknown error';
    console.error(
      `School generation attempt failed (stage=${stageId}, attempt=${job.attempt}): ${errorCode} ${reason}`,
    );
    await failSchoolGenerationJob(db, stageId, job.leaseToken, {
      errors: error,
      retryable: retryFailedAttempt === undefined,
    });
    return true;
  } finally {
    clearInterval(timer);
  }
}
