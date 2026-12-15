'use client';

import Script from 'next/script';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineQuizTeacher } from '@/components/saas/inline-quiz-teacher';
import { requestQuiz } from '@/components/saas/inline-quiz-client';
import {
  insertPowerPointQuizSlide,
  linkSelectedPowerPointQuizSlide,
  readSelectedPowerPointQuizBinding,
  readPowerPointPages,
  type PowerPointHost,
} from '@/lib/powerpoint/inline-quiz-host';
import { inlineQuestionSchema, type InlineQuestion } from '@/lib/saas/inline-quiz-model';

type OfficeWindow = Window & {
  Office?: {
    onReady(callback: (info: { host: string | null }) => void): void;
    context?: { requirements: { isSetSupported(name: string, version: string): boolean } };
  };
  PowerPoint?: PowerPointHost;
};
type PageText = { id: string; text: string };
type Recommendation = {
  pageId: string;
  evidence: string;
  reason: string;
  question: InlineQuestion;
};

function ignoreActiveRound() {}

export default function PowerPointQuizTaskPane() {
  const [host, setHost] = useState<PowerPointHost>();
  const [stageId, setStageId] = useState('');
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [audience, setAudience] = useState('');
  const [minutes, setMinutes] = useState(45);
  const [pages, setPages] = useState<PageText[]>([]);
  const [recommendation, setRecommendation] = useState<Recommendation>();
  const [targetId, setTargetId] = useState('');
  const [connectedStage, setConnectedStage] = useState('');
  const [onlineSlides, setOnlineSlides] = useState<{ id: string; title: string }[]>([]);
  const [onlineSlideId, setOnlineSlideId] = useState('');
  const [useClassroom, setUseClassroom] = useState(false);
  const [classroomRevision, setClassroomRevision] = useState(0);
  const [inserted, setInserted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('等待 PowerPoint 连接。');
  function selectOnlineSlide(id: string) {
    setOnlineSlideId(id);
  }
  async function restoreSelectedPage() {
    if (!host || busy) return;
    setBusy(true);
    setUseClassroom(false);
    setConnectedStage('');
    setOnlineSlideId('');
    try {
      const selected = await readSelectedPowerPointQuizBinding(host);
      if (selected.kind !== 'linked') {
        setStatus(
          selected.kind === 'copied'
            ? '这是复制的题页，请复核后重新关联。'
            : '所选题页未关联知序题目。',
        );
        return;
      }
      const { stageId: stage, sceneId } = selected.binding;
      const { draft } = await requestQuiz<{ draft: { question: InlineQuestion | null } | null }>({
        action: 'draft',
        stageId: stage,
        sceneId,
      });
      if (!draft?.question) {
        setStatus('关联题目已移除，请重新选择课件页。');
        return;
      }
      const { slides } = await requestQuiz<{ slides: { id: string; title: string }[] }>({
        action: 'slides',
        stageId: stage,
      });
      if (!slides.some(({ id }) => id === sceneId)) {
        setStatus('关联课件页已不存在，请重新选择。');
        return;
      }
      setStageId(stage);
      setConnectedStage(stage);
      setOnlineSlides(slides);
      setOnlineSlideId(sceneId);
      setUseClassroom(true);
      setStatus('已找回所选 PPT 题页的知序题目。');
    } catch (error) {
      setStatus((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function linkSelectedPage() {
    if (!host || busy || !onlineSlideId || connectedStage !== stageId.trim()) return;
    setBusy(true);
    try {
      const { draft } = await requestQuiz<{
        draft: { question: InlineQuestion | null; needsReview?: boolean } | null;
      }>({
        action: 'draft',
        stageId: connectedStage,
        sceneId: onlineSlideId,
      });
      if (!draft?.question || draft.needsReview) {
        setStatus('请先保存并复核所选知序课件页的题目。');
        return;
      }
      await linkSelectedPowerPointQuizSlide(host, {
        stageId: connectedStage,
        sceneId: onlineSlideId,
      });
      setStatus('题页已关联。请保存演示文稿以保留关联。');
    } catch (error) {
      setStatus((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const field = 'block w-full rounded border bg-background px-2 py-1';
  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <Script
        src="https://appsforoffice.microsoft.com/lib/1/hosted/office.js"
        strategy="afterInteractive"
        onReady={() => {
          const officeWindow = window as OfficeWindow;
          officeWindow.Office?.onReady(({ host: product }) => {
            if (
              product !== 'PowerPoint' ||
              !officeWindow.PowerPoint ||
              !officeWindow.Office?.context?.requirements.isSetSupported('PowerPointApi', '1.10')
            ) {
              setStatus('请在支持 PowerPointApi 1.10 的 PowerPoint 中打开加载项。');
              return;
            }
            setHost(officeWindow.PowerPoint);
            setStatus('已连接 PowerPoint。');
          });
        }}
        onError={() => setStatus('无法加载 Office 服务，请检查网络。')}
      />
      <h1 className="text-lg font-semibold">知序互动答题</h1>
      <form
        className="space-y-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!host || busy) return;
          setBusy(true);
          setRecommendation(undefined);
          setInserted(false);
          try {
            const currentPages = await readPowerPointPages(host);
            setPages(currentPages);
            const result = await requestQuiz<{ recommendation: Recommendation | null }>({
              action: 'recommend',
              stageId,
              presentation: { title, objective, audience, minutes, pages: currentPages },
            });
            setRecommendation(result.recommendation ?? undefined);
            setTargetId(result.recommendation?.pageId ?? '');
            setStatus(
              result.recommendation
                ? '请复核题目、引用和插入位置。'
                : '暂无可靠推荐，请检查课件文字或网络。',
            );
          } catch (error) {
            setStatus((error as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block">
          知序课节 ID
          <input
            className={field}
            value={stageId}
            required
            onChange={(event) => setStageId(event.target.value)}
          />
        </label>
        <label className="block">
          课堂标题
          <input
            className={field}
            value={title}
            required
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="block">
          教学目标
          <textarea
            className={field}
            value={objective}
            required
            maxLength={1000}
            onChange={(event) => setObjective(event.target.value)}
          />
        </label>
        <label className="block">
          学生类型
          <input
            className={field}
            value={audience}
            required
            maxLength={200}
            onChange={(event) => setAudience(event.target.value)}
          />
        </label>
        <label className="block">
          授课分钟
          <input
            className={field}
            type="number"
            min={1}
            max={300}
            value={minutes}
            required
            onChange={(event) => setMinutes(event.target.valueAsNumber)}
          />
        </label>
        <Button type="submit" disabled={!host || busy}>
          读取课件并推荐互动题
        </Button>
      </form>
      {host && (
        <section className="space-y-2 border-t pt-3" aria-label="知序课堂连接">
          <Button
            type="button"
            variant="outline"
            disabled={!stageId.trim() || busy}
            onClick={async () => {
              const requestedStage = stageId.trim();
              setBusy(true);
              setUseClassroom(false);
              try {
                const result = await requestQuiz<{ slides: { id: string; title: string }[] }>({
                  action: 'slides',
                  stageId: requestedStage,
                });
                setConnectedStage(requestedStage);
                setOnlineSlides(result.slides);
                setOnlineSlideId('');
                setStatus(
                  result.slides.length
                    ? '请选择学生作答所在的知序课件页。'
                    : '该课节没有可绑定的课件页。',
                );
              } catch (error) {
                setStatus((error as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            连接知序课堂
          </Button>
          <Button
            type="button"
            variant="outline"
            className="ml-2"
            disabled={busy}
            onClick={() => void restoreSelectedPage()}
          >
            打开 PPT 所选题页的关联
          </Button>
          {connectedStage === stageId.trim() && onlineSlideId && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void linkSelectedPage()}
            >
              关联 PPT 所选题页
            </Button>
          )}
          {connectedStage === stageId.trim() && onlineSlides.length > 0 && (
            <label className="block">
              学生作答所在页
              <select
                className={field}
                value={onlineSlideId}
                disabled={busy || useClassroom}
                onChange={(event) => setOnlineSlideId(event.target.value)}
              >
                <option value="">请选择课件页</option>
                {onlineSlides.map((slide) => (
                  <option key={slide.id} value={slide.id}>
                    {slide.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {connectedStage === stageId.trim() && onlineSlideId && !useClassroom && (
            <Button type="button" size="sm" variant="outline" onClick={() => setUseClassroom(true)}>
              打开班级答题控制
            </Button>
          )}
          {connectedStage === stageId.trim() && onlineSlideId && useClassroom && (
            <InlineQuizTeacher
              key={`${connectedStage}:${onlineSlideId}:${classroomRevision}`}
              stageId={connectedStage}
              sceneId={onlineSlideId}
              onActiveRoundChange={ignoreActiveRound}
              navigate={selectOnlineSlide}
            />
          )}
        </section>
      )}
      <p role="status" className="text-sm">
        {status}
      </p>
      {recommendation && (
        <section className="space-y-2 rounded border p-3">
          <fieldset className="space-y-2" disabled={busy}>
            <legend className="font-medium">复核互动题</legend>
            <label className="block">
              题干
              <textarea
                className={field}
                maxLength={500}
                value={recommendation.question.prompt}
                onChange={(event) =>
                  setRecommendation({
                    ...recommendation,
                    question: { ...recommendation.question, prompt: event.target.value },
                  })
                }
              />
            </label>
            {recommendation.question.options.map((option, index) => (
              <div className="flex items-center gap-2" key={option.id}>
                <input
                  type="radio"
                  name="ppt-quiz-correct"
                  aria-label={`选项 ${index + 1} 为正确答案`}
                  checked={recommendation.question.correctOptionId === option.id}
                  onChange={() =>
                    setRecommendation({
                      ...recommendation,
                      question: { ...recommendation.question, correctOptionId: option.id },
                    })
                  }
                />
                <input
                  className={field}
                  maxLength={200}
                  aria-label={`选项 ${index + 1}`}
                  value={option.label}
                  onChange={(event) =>
                    setRecommendation({
                      ...recommendation,
                      question: {
                        ...recommendation.question,
                        options: recommendation.question.options.map((item) =>
                          item.id === option.id ? { ...item, label: event.target.value } : item,
                        ),
                      },
                    })
                  }
                />
              </div>
            ))}
            <label className="block">
              解析
              <textarea
                className={field}
                maxLength={1000}
                value={recommendation.question.explanation}
                onChange={(event) =>
                  setRecommendation({
                    ...recommendation,
                    question: { ...recommendation.question, explanation: event.target.value },
                  })
                }
              />
            </label>
            <p className="text-sm">独立题页只显示题干与选项。</p>
          </fieldset>
          <p className="text-sm">推荐依据 · {recommendation.evidence}</p>
          <p className="text-sm">{recommendation.reason}</p>
          <label>
            插入到哪一页之后
            <select
              className={field}
              value={targetId}
              onChange={(event) => setTargetId(event.target.value)}
            >
              {pages.map((page, index) => (
                <option key={page.id} value={page.id}>
                  第 {index + 1} 页
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2">
            <Button
              disabled={busy || !host || inserted}
              onClick={async () => {
                const target = pages.find((page) => page.id === targetId);
                if (!host || !target || busy) return;
                const validated = inlineQuestionSchema.safeParse(recommendation.question);
                if (!validated.success) {
                  setStatus('请检查题干、重复选项和正确答案。');
                  return;
                }
                setBusy(true);
                try {
                  await insertPowerPointQuizSlide(host, target, validated.data);
                  setInserted(true);
                  setStatus('题页已插入到当前演示文稿。');
                } catch (error) {
                  setStatus((error as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {inserted ? '题页已插入' : '插入独立题页'}
            </Button>
            {connectedStage === stageId.trim() && onlineSlideId && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  const validated = inlineQuestionSchema.safeParse(recommendation.question);
                  if (!validated.success) {
                    setStatus('请先复核题干、选项和正确答案。');
                    return;
                  }
                  setBusy(true);
                  try {
                    const current = await requestQuiz<{
                      pageVersion: string;
                      draft: { revision: number; question: InlineQuestion | null } | null;
                    }>({ action: 'draft', stageId: connectedStage, sceneId: onlineSlideId });
                    if (
                      current.draft?.question &&
                      !window.confirm('用当前题目替换所选知序页面的现有题目？')
                    )
                      return;
                    await requestQuiz({
                      action: 'save',
                      stageId: connectedStage,
                      sceneId: onlineSlideId,
                      pageVersion: current.pageVersion,
                      revision: current.draft?.revision ?? 0,
                      question: validated.data,
                    });
                    setClassroomRevision((revision) => revision + 1);
                    setUseClassroom(true);
                    setStatus('题目已保存到所选知序页面。可打开班级答题控制发题。');
                  } catch (error) {
                    setStatus((error as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                保存到知序课件页
              </Button>
            )}
            <Button variant="outline" disabled={busy} onClick={() => setRecommendation(undefined)}>
              舍弃推荐
            </Button>
          </div>
        </section>
      )}
    </main>
  );
}
