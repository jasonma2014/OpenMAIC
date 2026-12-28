import { isSaasEnabled } from '@/lib/config/feature-flags';
import { principalForToken } from '@/lib/saas/accounts';
import { lessonQuote, milliYuanPerPoint } from '@/lib/saas/lesson-credits';
import { openSaasDb } from '@/lib/saas/db';
import { principalBody, readSessionToken, saasDisabled, saasErrorResponse } from '@/lib/saas/http';

import { apiError, apiSuccess } from '@/lib/server/api-response';

export const runtime = 'nodejs';

export async function GET() {
  if (!isSaasEnabled()) return saasDisabled();
  try {
    const token = await readSessionToken();
    const principal = token ? await principalForToken(await openSaasDb(), token) : undefined;
    if (!principal) return apiError('UNAUTHENTICATED', 401, 'Sign in required');
    const quote = lessonQuote({ requirement: '', enableImageGeneration: true });
    const retailMilliYuan = quote.estimated * milliYuanPerPoint;
    return apiSuccess({
      ...principalBody(principal),
      quote,
      retailMilliYuan,
      sufficient: principal.balanceMilliYuan >= quote.max * milliYuanPerPoint,
    });
  } catch (error) {
    return saasErrorResponse(error);
  }
}
