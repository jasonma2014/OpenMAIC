import { acceptStudentInvite } from '@/lib/saas/invites';
import { isSaasEnabled } from '@/lib/config/feature-flags';
import { openSaasDb } from '@/lib/saas/db';
import { saasErrorResponse, writeSessionCookie } from '@/lib/saas/http';
import { loadDesk } from '@/lib/saas/desk';
import { apiError, apiSuccess } from '@/lib/server/api-response';

export const runtime = 'nodejs';

/**
 * U16-a: accept a school-issued student invite.
 *
 * This is the only way a student account is opened in university mode. The
 * invite is spent by accepting it, so a leaked link cannot reopen the account.
 */
export async function POST(request: Request) {
  if (!isSaasEnabled()) return apiError('INVALID_REQUEST', 503, '学校服务未启用');
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  try {
    const record =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const db = await openSaasDb();
    const accepted = await acceptStudentInvite(db, {
      token: record.token,
      password: record.password,
    });
    await writeSessionCookie(accepted.token);
    const desk = await loadDesk(db, accepted.token);
    return apiSuccess(desk ? { ...desk } : { userId: accepted.userId }, 201);
  } catch (error) {
    return saasErrorResponse(error);
  }
}
