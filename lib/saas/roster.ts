import { SaasInputError, type SaasDb } from './accounts';
import { SchoolError } from './school';
import { createStudentInvite } from './invites';
import { getOffering } from './courses';
import { recordAuditEvent } from './audit';

type Actor = { userId: string; orgId: string; role?: 'org_admin' | 'teacher' | 'student' };

export interface RosterCreated {
  line: number;
  email: string;
  token: string;
}

export interface RosterSkipped {
  line: number;
  email: string;
  reason: string;
}

export interface RosterError {
  line: number;
  reason: string;
}

export interface RosterReport {
  created: RosterCreated[];
  skipped: RosterSkipped[];
  errors: RosterError[];
}

const MAX_ROWS = 200;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseRoster(csv: unknown): Array<{ line: number; cells: string[] }> {
  if (typeof csv !== 'string') throw new SaasInputError('请粘贴名册');
  const rows = csv
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .map((row, index) => ({ line: index + 1, cells: row.split(',').map((cell) => cell.trim()) }))
    .filter((row) => row.cells.some((cell) => cell !== ''));
  if (rows.length === 0) throw new SaasInputError('名册是空的');
  if (rows[0].cells[0]?.toLowerCase() === 'email' || rows[0].cells[0] === '邮箱') rows.shift();
  if (rows.length > MAX_ROWS) {
    throw new SaasInputError(`一次最多导入 ${MAX_ROWS} 人，请分批`);
  }
  return rows;
}

export async function importStudentRoster(
  db: SaasDb,
  actor: Actor,
  input: { offeringId: unknown; csv: unknown },
): Promise<RosterReport> {
  const offeringId = typeof input.offeringId === 'string' ? input.offeringId : '';
  if (!offeringId) throw new SaasInputError('请选择教学班');
  await getOffering(db, actor, offeringId);

  const report: RosterReport = { created: [], skipped: [], errors: [] };
  const seen = new Set<string>();
  for (const row of parseRoster(input.csv)) {
    const [rawEmail = '', rawName = ''] = row.cells;
    const email = rawEmail.toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      report.errors.push({ line: row.line, reason: '邮箱格式不正确' });
      continue;
    }
    if (seen.has(email)) {
      report.errors.push({ line: row.line, reason: '文件内邮箱重复' });
      continue;
    }
    seen.add(email);
    const name = rawName.trim();
    if (!name) {
      report.errors.push({ line: row.line, reason: '请填写学生姓名' });
      continue;
    }
    const existing = await db.query<{ id: string }>(
      'SELECT u.id FROM saas_users u JOIN saas_memberships m ON m.user_id = u.id AND m.org_id = $1 WHERE u.email = $2',
      [actor.orgId, email],
    );
    if (existing.rows[0]) {
      report.skipped.push({ line: row.line, email, reason: '已有账号' });
      continue;
    }
    try {
      const invite = await createStudentInvite(db, actor, {
        email,
        name,
        offeringId,
        source: 'csv',
      });
      report.created.push({ line: row.line, email, token: invite.token });
    } catch (error) {
      if (!(error instanceof SchoolError)) throw error;
      report.errors.push({
        line: row.line,
        reason: error.reason === 'email-taken' ? '已有账号' : '无法开通',
      });
    }
  }
  await recordAuditEvent(db, {
    orgId: actor.orgId,
    actorId: actor.userId,
    action: 'roster.import',
    targetId: offeringId,
    detail: {
      created: report.created.length,
      skipped: report.skipped.length,
      errors: report.errors.length,
    },
  });
  return report;
}
