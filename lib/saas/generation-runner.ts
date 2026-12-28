import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { generateClassroom } from '@/lib/server/classroom-generation';
import { CLASSROOMS_DIR } from '@/lib/server/classroom-storage';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { getOwnerScopedDocumentStore } from '@/lib/server/agent-runtime/owner-scoped-documents';
import { markStageGenerationComplete } from '@/lib/persistence/stage-meta';
import { importGeneratedMedia } from './generated-document';
import { isGenerationStubEnabled, stubClassroom } from './generation-stub';
import { runSchoolGeneration, type ClaimedSchoolGenerationJob } from './generation-jobs';
import { runWithSaasJob } from './context';
import { openSaasDb } from './db';

/**
 * Produce one school lesson under a job lease.
 *
 * The paid model call and the document write are separated by durable
 * checkpoints: a retry after a crash reuses the generated classroom and the
 * imported media instead of paying the provider again. Only the executor that
 * still owns the lease may finish the job.
 */
export async function generateSchoolLesson(
  stageId: string,
  orgId: string,
  baseUrl: string,
  retryFailedAttempt?: number | ClaimedSchoolGenerationJob,
) {
  const db = await openSaasDb();
  return runWithSaasJob(orgId, stageId, () => {
    const produce: Parameters<typeof runSchoolGeneration>[2] = async (
      input,
      onProgress,
      control,
    ) => {
      if (control.checkpoint.persisted) return;
      const provider = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
      const stub = isGenerationStubEnabled();
      let generated = control.checkpoint.generated;
      if (!generated) {
        if (stub) {
          await onProgress({ step: 'generating_scenes', progress: 55, scenesGenerated: 1 });
          generated = await stubClassroom(input.requirement, stageId);
        } else {
          const result = await generateClassroom(input, {
            baseUrl,
            stageId,
            draft: control.checkpoint.draft,
            saveDraft: async (draft) => {
              await control.saveCheckpoint({ ...control.checkpoint, draft });
            },
            // The job can only report completion after its document commits.
            onProgress: async (progress) => {
              if (progress.step !== 'completed') await onProgress(progress);
            },
          });
          generated = {
            stage: result.stage,
            scenes: result.scenes,
            mediaClassroomId: result.mediaClassroomId,
          };
        }
        // Replace the text draft in the same guarded write. Don't retain a
        // second copy of the scenes once the media pass is complete.
        await control.saveCheckpoint({ generated });
      }
      const assets = { ...(control.checkpoint.assets ?? {}) };
      const recordAsset = async (url: string, assetId: string) => {
        assets[url] = assetId;
        await control.saveCheckpoint({ ...control.checkpoint, assets: { ...assets } });
      };
      const mediaClassroomId = generated.mediaClassroomId ?? stageId;
      const scenes = await importGeneratedMedia(generated.scenes, mediaClassroomId, async (url) => {
        const cached = assets[url];
        if (cached) return cached;
        // Only a real generation writes local media files, so the classroom
        // directory is resolved lazily: a stub or a lesson without media must
        // not fail here.
        const base = await realpath(path.resolve(CLASSROOMS_DIR, mediaClassroomId));
        const pathname = new URL(url, baseUrl).pathname;
        const suffix = decodeURIComponent(
          pathname.slice(`/api/classroom-media/${encodeURIComponent(mediaClassroomId)}/`.length),
        );
        const filename = await realpath(path.resolve(base, suffix));
        if (!filename.startsWith(base + path.sep)) throw new Error('Invalid generated media path');
        const bytes = await readFile(filename);
        const mime: Record<string, string> = {
          '.mp3': 'audio/mpeg',
          '.wav': 'audio/wav',
          '.ogg': 'audio/ogg',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.webp': 'image/webp',
          '.mp4': 'video/mp4',
          '.webm': 'video/webm',
        };
        const contentType = mime[path.extname(filename)] ?? 'application/octet-stream';
        const assetId = await provider.assetStore.put(
          { key: orgId },
          new Blob([new Uint8Array(bytes)], { type: contentType }),
          { contentType },
        );
        await recordAsset(url, assetId);
        return assetId;
      });
      const store = await getOwnerScopedDocumentStore(orgId, async (tx, phase) => {
        if (phase !== 'beforeCommit') return;
        // The token-guarded UPDATE locks the job row until COMMIT. A takeover
        // during document I/O makes it fail and rolls back the whole write.
        await control.checkpointDocument(tx);
        if (!(await markStageGenerationComplete(tx, stageId))) {
          throw new Error('Generated lesson has no live stage metadata');
        }
      });
      const stage = {
        ...generated.stage,
        ...(input.enableTTS === false ? { autoSynthesizeNarration: false } : {}),
      };
      await store.saveDocument({
        stage,
        scenes,
        outline: {
          outlines: [],
          requirement: input.requirement,
          producer: 'server-job',
          producerRef: stageId,
          generationComplete: true,
          createdAt: generated.stage.createdAt,
          updatedAt: Date.now(),
        },
      });
    };
    return runSchoolGeneration(db, stageId, produce, retryFailedAttempt);
  });
}
