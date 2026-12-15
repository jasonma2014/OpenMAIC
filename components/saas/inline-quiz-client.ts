export type ActiveQuizRound = { id: string; version: number };

export async function requestQuiz<T>(payload: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/saas/inline-quiz', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error ?? '暂时无法连接课堂答题服务');
  }
  return response.json();
}
