import {
  lessonQuote,
  measureDelivery,
  settleCredits,
  milliYuanPerPoint,
  type CreditBill,
} from './lesson-credits';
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
  retryQuote?: ReturnType<typeof lessonQuote>;
  title?: string;
  credits?: CreditBill;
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
  return `生成未完成（已尝试 ${attempts} 次）。请检查备课内容后重试。`;
}

async function authorize(db: SaasDb, actor: Actor, stageId: string) {
  const lesson = await db.query<{ title: string }>(
    `SELECT l.title FROM saas_lessons l ${lessonScope}
      WHERE ${visibleLesson} AND l.stage_id=$3 AND (mem.role='org_admin' OR g.admin_user_id=$2)`,
    [actor.orgId, actor.userId, stageId],
  );
  if (!lesson.rows[0]) throw new SchoolError('forbidden');
  return lesson.rows[0].title;
}

export class InsufficientCredits extends Error {}

async function reserve(tx: SaasDb, orgId: string, max: number) {
  const result = await tx.query(
    `UPDATE saas_wallets
        SET balance_milli_yuan = balance_milli_yuan - $2
      WHERE org_id = $1 AND balance_milli_yuan >= $2
      RETURNING org_id`,
    [orgId, max * milliYuanPerPoint],
  );
  if (!result.rows.length)
    throw new InsufficientCredits('学校可用积分不足，本次需要预留 ' + max + ' 积分。');
}

// The caller locks the job and changes its status in this same transaction.
async function finishBill(tx: SaasDb, stageId: string, success: boolean) {
  const { rows } = await tx.query<{
    org_id: string;
    credit_bill: CreditBill;
    scenes: NonNullable<SchoolGenerationCheckpoint['generated']>['scenes'] | null;
    assets: SchoolGenerationCheckpoint['assets'] | null;
  }>(
    `SELECT org_id, credit_bill,
            CASE WHEN $2 THEN checkpoint->'generated'->'scenes' END AS scenes,
            CASE WHEN $2 THEN checkpoint->'assets' END AS assets
       FROM saas_generation_jobs WHERE stage_id=$1 AND credit_bill->>'state'='held'
       FOR UPDATE`,
    [stageId, success],
  );
  const row = rows[0];
  if (!row) return;
  const { scenes, assets, org_id: orgId, credit_bill: held } = row;
  const planned = held.planned;
  const bill = settleCredits(
    held,
    success
      ? measureDelivery(
          {
            enableTTS: planned.chars > 0,
            enableImageGeneration: planned.images > 0,
            enableVideoGeneration: planned.videos > 0,
          },
          scenes ?? [],
          assets ?? {},
        )
      : undefined,
  );
  await tx.query('UPDATE saas_generation_jobs SET credit_bill=$2::jsonb WHERE stage_id=$1', [
    stageId,
    JSON.stringify(bill),
  ]);
  await tx.query(
    'UPDATE saas_wallets SET balance_milli_yuan=balance_milli_yuan+$2 WHERE org_id=$1',
    [orgId, (bill.max - bill.actual) * milliYuanPerPoint],
  );
  if (bill.actual) {
    await tx.query(
      `INSERT INTO saas_ledger (id,org_id,kind,cost_milli_yuan,retail_milli_yuan,stage_id)
       VALUES ($1,$2,'lesson_generation',0,$3,$4)`,
      ['lesson:' + stageId, orgId, bill.actual * milliYuanPerPoint, stageId],
    );
  }
}

export async function startSchoolGeneration(
  db: SaasDb,
  actor: Actor,
  stageId: string,
  input: GenerateClassroomInput,
) {
  await authorize(db, actor, stageId);
  let brief: ReturnType<typeof assertLessonBrief>;
  try {
    brief = assertLessonBrief(input.lessonBrief);
  } catch (error) {
    if (error instanceof LessonCraftError) throw new SaasInputError('请填写年级和教学目标');
    throw error;
  }
  const prepared = {
    ...input,
    lessonBrief: brief,
    requirement: composeLessonRequirement(brief, input.requirement),
  };
  if (!prepared.requirement.trim()) throw new SaasInputError('请填写备课要求');
  const credits: CreditBill = { ...lessonQuote(input), state: 'held' };
  const created = await db.transaction(async (tx) => {
    const inserted = await tx.query<{ stage_id: string }>(
      `INSERT INTO saas_generation_jobs (stage_id, org_id, input, status, progress, credit_bill)
       VALUES ($1, $2, $3::jsonb, 'queued', $4::jsonb, $5::jsonb)
       ON CONFLICT (stage_id) DO NOTHING RETURNING stage_id`,
      [
        stageId,
        actor.orgId,
        JSON.stringify(prepared),
        JSON.stringify({ step: 'queued', progress: 0, scenesGenerated: 0 }),
        JSON.stringify(credits),
      ],
    );
    if (inserted.rows.length) {
      await reserve(tx, actor.orgId, credits.max);
      await rememberLessonBrief(tx, stageId, brief);
    }
    return inserted.rows.length === 1;
  });
  return {
    created,
    job: await readSchoolGeneration(db, actor, stageId),
  };
}

export async function readSchoolGeneration(
  db: SaasDb,
  actor: Actor,
  stageId: string,
): Promise<SchoolGenerationJob | null> {
  const title = await authorize(db, actor, stageId);
  const found = await db.query<{
    status: SchoolGenerationJob['status'];
    retry_options: GenerateClassroomInput | null;
    credit_bill: CreditBill | null;
    progress: SchoolGenerationProgress;
    saved_outline: boolean;
    saved_pages: number;
    error: string | null;
    attempts: number;
  }>(
    `SELECT status, progress, error, attempts, credit_bill,
            CASE WHEN status='failed' AND credit_bill IS NULL THEN input - 'pdfContent' END AS retry_options,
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
        title,
        ...(row.credit_bill ? { credits: row.credit_bill } : {}),
        ...(row.retry_options ? { retryQuote: lessonQuote(row.retry_options) } : {}),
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
  return db.transaction(async (tx) => {
    const claimed = await tx.query<{
      credit_bill: CreditBill | null;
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
      RETURNING org_id, input, attempts, checkpoint,credit_bill`,
      [stageId, leaseToken, leaseMs, maxAttempts, retryFailedAttempt ?? null],
    );
    const row = claimed.rows[0];
    if (!row) return null;
    if (retryFailedAttempt !== undefined) {
      // A user-requested retry is a new reservation. Legacy jobs have no frozen quote.
      const snapshot = row.credit_bill ?? lessonQuote(row.input);
      await reserve(tx, row.org_id, snapshot.max);
      const held: CreditBill = {
        rates: snapshot.rates,
        version: snapshot.version,
        estimated: snapshot.estimated,
        max: snapshot.max,
        planned: snapshot.planned,
        state: 'held',
      };
      await tx.query('UPDATE saas_generation_jobs SET credit_bill=$2::jsonb WHERE stage_id=$1', [
        stageId,
        JSON.stringify(held),
      ]);
    }
    return {
      stageId,
      orgId: row.org_id,
      input: row.input,
      attempt: row.attempts,
      maxAttempts: Math.max(maxAttempts, row.attempts),
      leaseToken,
      checkpoint: row.checkpoint ?? {},
    };
  });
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
  return db.transaction(async (tx) => {
    const done = await tx.query<{ stage_id: string }>(
      `UPDATE saas_generation_jobs
        SET status = 'succeeded',
            progress = progress || '{"step":"completed","progress":100}'::jsonb,
            error = NULL,

            lease_token = NULL,
            lease_expires_at = NULL,
            finished_at = now(),
            updated_at = now()
      WHERE stage_id = $1 AND lease_token = $2 AND status = 'running'
      RETURNING stage_id`,
      [stageId, leaseToken],
    );
    if (!done.rows.length) return false;
    await finishBill(tx, stageId, true);
    await tx.query("UPDATE saas_generation_jobs SET checkpoint='{}'::jsonb WHERE stage_id=$1", [
      stageId,
    ]);
    return true;
  });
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
  return db.transaction(async (tx) => {
    const found = await tx.query<{ attempts: number }>(
      "SELECT attempts FROM saas_generation_jobs WHERE stage_id = $1 AND lease_token = $2 AND status = 'running' FOR UPDATE",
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
    await tx.query(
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
    if (!canRetry) await finishBill(tx, stageId, false);
    return canRetry ? 'retried' : 'failed';
  });
}

/**
 * Sweep leases that expired without an executor. Stale jobs below the retry
 * ceiling go back to the queue; exhausted ones become explicit failures.
 * Returns the number of jobs whose state changed.
 */
export async function reclaimExpiredSchoolGenerationJobs(db: SaasDb): Promise<number> {
  const maxAttempts = generationMaxAttempts();
  return db.transaction(async (tx) => {
    const requeued = await tx.query(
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
    const failed = await tx.query<{ stage_id: string }>(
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
    const exhausted = await tx.query<{ stage_id: string }>(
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
    for (const job of [...failed.rows, ...exhausted.rows])
      await finishBill(tx, job.stage_id, false);
    return (
      (requeued.rows?.length ?? 0) + (failed.rows?.length ?? 0) + (exhausted.rows?.length ?? 0)
    );
  });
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
  retryFailedAttempt?: number | ClaimedSchoolGenerationJob,
): Promise<boolean> {
  const job =
    typeof retryFailedAttempt === 'object'
      ? retryFailedAttempt
      : await claimSchoolGenerationJob(db, stageId, retryFailedAttempt);
  if (job && job.stageId !== stageId) throw new Error('Lesson lease mismatch');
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
