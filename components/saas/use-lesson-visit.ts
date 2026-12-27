'use client';
import { useEffect } from 'react';
import { useStageStore } from '@/lib/store';
import type { SchoolLibraryLesson } from '@/lib/saas/lesson-library';
import { toast } from 'sonner';

// Only a loaded page counts as an open. The library owns the bookmark, not
// the shared scene document; opening another teacher's preview must be private.
export function useLessonVisit(
  stageId: string,
  ready: boolean,
  userId: string | undefined,
  orgId: string | null,
) {
  useEffect(() => {
    if (!ready || !userId || !orgId) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: string | undefined;
    let sending = false;
    let didEdit = false;
    const params = new URLSearchParams(window.location.search);
    async function connect() {
      const result = await fetch('/api/saas/lessons?' + new URLSearchParams({ stageId }), {
        cache: 'no-store',
      });
      if (!result.ok || disposed) return;
      const body = await result.json();
      const lesson = body.lesson as SchoolLibraryLesson;
      if (body.orgId !== orgId || body.userId !== userId) return;
      const state = useStageStore.getState();
      if (!lesson || disposed || state.stage?.id !== stageId || !state.scenes.length) return;
      const mode = lesson.canEdit && params.get('mode') === 'edit' ? 'edit' : 'preview';
      const scene =
        params.get('issue') ||
        (mode === 'edit' ? lesson.editScene : lesson.previewScene) ||
        params.get('scene');
      if (!scene && params.has('mode')) state.setCurrentSceneId(state.scenes[0].id);
      if (scene) {
        const target = state.scenes.find((s) => s.id === scene);
        if (!target) toast.message('上次停留的页面已删除，已回到本节第一页。');
        state.setCurrentSceneId(target?.id ?? state.scenes[0].id);
      }
      const flush = async () => {
        if (!pending || sending) return;
        const body = pending;
        pending = undefined;
        sending = true;
        didEdit = false;
        try {
          const r = await fetch('/api/saas/lessons', {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body,
          });
          if (!r.ok) throw new Error();
        } catch {
          if (!disposed) toast.error('未能记录备课位置，请检查网络或课程权限。');
        } finally {
          sending = false;
          if (pending) void flush();
        }
      };
      const save = (edited: boolean) => {
        const data = useStageStore.getState();
        if (
          data.stage?.id !== stageId ||
          !data.currentSceneId ||
          !data.scenes.some((s) => s.id === data.currentSceneId)
        )
          return;
        didEdit = didEdit || edited;
        const actual = data.mode === 'edit' && lesson.canEdit ? 'edit' : mode;
        pending = JSON.stringify({
          action: 'visit',
          orgId,
          userId,
          stageId,
          mode: actual,
          sceneId: data.currentSceneId,
          edited: didEdit && actual === 'edit',
        });
        clearTimeout(timer);
        timer = setTimeout(() => void flush(), 400);
      };
      save(false);

      const stop = useStageStore.subscribe((next, prev) => {
        if (next.stage?.id !== stageId || !next.currentSceneId) return;
        const modified = next.scenes !== prev.scenes && next.mode === 'edit';

        if (modified || next.currentSceneId !== prev.currentSceneId || next.mode !== prev.mode) {
          save(modified);
        }
      });
      const onHide = () => {
        void flush();
      };
      window.addEventListener('pagehide', onHide);
      unsubscribe = () => {
        stop();
        window.removeEventListener('pagehide', onHide);
        clearTimeout(timer);
        void flush();
      };
    }
    void connect().catch(() => {
      /* Other classroom variants do not have a school lesson. */
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [stageId, ready, userId, orgId]);
}
