export type GenerationJobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** Status labels used by the progress page (kept from the existing desk). */
export const PROGRESS_STATUS_KEYS: Record<
  GenerationJobStatus,
  { key: string; color: string }
> = {
  queued: { key: 'teacherWorkspace.taskWaiting', color: 'text-muted-foreground' },
  running: { key: 'teacherWorkspace.taskGenerating', color: 'text-primary' },
  succeeded: { key: 'teacherWorkspace.taskSucceeded', color: 'text-emerald-700 dark:text-emerald-400' },
  failed: { key: 'teacherWorkspace.taskFailedFull', color: 'text-destructive' },
};

export function generationRecordHref(
  stageId: string,
  status: GenerationJobStatus,
): string {
  return status === 'succeeded'
    ? `/classroom/${encodeURIComponent(stageId)}`
    : `/generation/${encodeURIComponent(stageId)}`;
}
