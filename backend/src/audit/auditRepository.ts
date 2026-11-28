import { pool } from '../db/index.ts';
import { AUDIT_GRADES, AUDIT_ITEMS, AUDIT_RESULTS, AUDIT_SHIFTS, gradeOf, scoreAudit, AUDIT_STATUS, AuditValidationError, type AuditDraft, type AuditGrade, type AuditShift } from './checklist.ts';

// Two new tables; nothing existing is read for writing or changed.
export const AUDIT_REPORT_COLUMNS = `
  id INT AUTO_INCREMENT PRIMARY KEY,
  outlet_id INT NOT NULL,
  outlet_name VARCHAR(255) NOT NULL,
  audit_date DATE NOT NULL,
  shift VARCHAR(10) NOT NULL,
  officer_name VARCHAR(120) NOT NULL,
  result VARCHAR(30) NOT NULL,
  result_notes TEXT NULL,
  checked_by VARCHAR(120) NOT NULL,
  staff_name VARCHAR(120) NOT NULL,
  final_score DECIMAL(5,2) NOT NULL,
  grade CHAR(1) NOT NULL,
  status VARCHAR(30) NOT NULL,
  auditor_id INT NOT NULL,
  auditor_name VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_audit_outlet_day_shift (outlet_id, audit_date, shift),
  INDEX idx_audit_date (audit_date)`;
export const AUDIT_ITEM_COLUMNS = `
  id INT AUTO_INCREMENT PRIMARY KEY,
  report_id INT NOT NULL,
  item_code VARCHAR(5) NOT NULL,
  section_code CHAR(1) NOT NULL,
  item_label VARCHAR(255) NOT NULL,
  grade CHAR(1) NOT NULL,
  score DECIMAL(5,2) NOT NULL,
  note VARCHAR(500) NULL,
  UNIQUE KEY uq_audit_item (report_id, item_code)`;

let ready: Promise<void> | null = null;
export function ensureAuditSchema() {
  if (!ready) ready = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS audit_reports (${AUDIT_REPORT_COLUMNS}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.query(`CREATE TABLE IF NOT EXISTS audit_report_items (${AUDIT_ITEM_COLUMNS}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  })().catch((error) => { ready = null; throw error; });
  return ready;
}

export class AuditConflictError extends Error {}
export type AuditFilter = { outletId?: number | null; startDate?: string | null; endDate?: string | null; shift?: string | null };

const dateOk = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
export function parseAuditFilter(query: Record<string, unknown>): AuditFilter {
  const outletId = query.outletId ? Number(query.outletId) : null;
  if (outletId !== null && (!Number.isSafeInteger(outletId) || outletId <= 0)) throw new AuditValidationError('Outlet tidak valid.');
  const shift = query.shift ? String(query.shift) : null;
  if (shift && !Object.hasOwn(AUDIT_SHIFTS, shift)) throw new AuditValidationError('Shift tidak valid.');
  const startDate = query.startDate ? dateOk(query.startDate) : null, endDate = query.endDate ? dateOk(query.endDate) : null;
  if ((query.startDate && !startDate) || (query.endDate && !endDate)) throw new AuditValidationError('Tanggal tidak valid.');
  if (startDate && endDate && endDate < startDate) throw new AuditValidationError('Tanggal akhir tidak boleh sebelum tanggal mulai.');
  return { outletId, startDate, endDate, shift };
}
function where(filter: AuditFilter) {
  const conditions: string[] = [], params: unknown[] = [];
  if (filter.outletId) { conditions.push('r.outlet_id = ?'); params.push(filter.outletId); }
  if (filter.startDate) { conditions.push('r.audit_date >= ?'); params.push(filter.startDate); }
  if (filter.endDate) { conditions.push('r.audit_date <= ?'); params.push(filter.endDate); }
  if (filter.shift) { conditions.push('r.shift = ?'); params.push(filter.shift); }
  return { sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

export async function auditOutlets() {
  const [rows] = await pool.query('SELECT id, outlet_name AS name FROM outlets WHERE is_active = 1 ORDER BY outlet_name, id');
  return (rows as any[]).map(r => ({ id: Number(r.id), name: String(r.name) }));
}

export async function createAuditReport(draft: AuditDraft, auditor: { id: number; name: string }) {
  await ensureAuditSchema();
  const [outlets] = await pool.query('SELECT id, outlet_name AS name FROM outlets WHERE id = ? AND is_active = 1', [draft.outletId]);
  const outlet = (outlets as any[])[0];
  if (!outlet) throw new AuditValidationError('Outlet tidak ditemukan atau nonaktif.');
  const { finalScore, grade, status } = scoreAudit(draft.items.map(item => item.grade));
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.query('SELECT id FROM audit_reports WHERE outlet_id = ? AND audit_date = ? AND shift = ? FOR UPDATE', [draft.outletId, draft.auditDate, draft.shift]);
    if ((existing as any[]).length) throw new AuditConflictError(`Audit ${outlet.name} tanggal ${draft.auditDate} shift ${AUDIT_SHIFTS[draft.shift]} sudah pernah disubmit.`);
    const [inserted] = await connection.query(`INSERT INTO audit_reports (outlet_id, outlet_name, audit_date, shift, officer_name, result, result_notes, checked_by, staff_name, final_score, grade, status, auditor_id, auditor_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [draft.outletId, outlet.name, draft.auditDate, draft.shift, draft.officerName, draft.result, draft.resultNotes || null,
      draft.checkedBy, draft.staffName, finalScore, grade, status, auditor.id, auditor.name]);
    const reportId = Number((inserted as any).insertId);
    const labels = new Map(AUDIT_ITEMS.map(item => [item.code, item]));
    const rows = draft.items.map(item => [reportId, item.code, labels.get(item.code)!.section, labels.get(item.code)!.label, item.grade, AUDIT_GRADES[item.grade].score, item.note || null]);
    await connection.query(`INSERT INTO audit_report_items (report_id, item_code, section_code, item_label, grade, score, note) VALUES ${rows.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`, rows.flat());
    await connection.commit();
    return getAuditReport(reportId);
  } catch (error: any) {
    await connection.rollback();
    if (error?.code === 'ER_DUP_ENTRY') throw new AuditConflictError(`Audit ${outlet.name} tanggal ${draft.auditDate} shift ${AUDIT_SHIFTS[draft.shift]} sudah pernah disubmit.`);
    throw error;
  } finally { connection.release(); }
}

const SELECT_REPORT = `SELECT r.id, r.outlet_id AS outletId, r.outlet_name AS outletName, DATE_FORMAT(r.audit_date, '%Y-%m-%d') AS auditDate, r.shift, r.officer_name AS officerName,
  r.result, r.result_notes AS resultNotes, r.checked_by AS checkedBy, r.staff_name AS staffName, CAST(r.final_score AS CHAR) AS finalScore, r.grade, r.status,
  r.auditor_id AS auditorId, r.auditor_name AS auditorName, r.created_at AS createdAt FROM audit_reports r`;
const toReport = (r: any) => ({
  id: Number(r.id), outletId: Number(r.outletId), outletName: String(r.outletName), auditDate: String(r.auditDate), shift: String(r.shift) as AuditShift,
  officerName: String(r.officerName), result: String(r.result), resultLabel: AUDIT_RESULTS[r.result as keyof typeof AUDIT_RESULTS] ?? String(r.result),
  resultNotes: r.resultNotes == null ? '' : String(r.resultNotes), checkedBy: String(r.checkedBy), staffName: String(r.staffName),
  finalScore: Number(r.finalScore), grade: String(r.grade) as AuditGrade, status: String(r.status), auditorId: Number(r.auditorId), auditorName: String(r.auditorName),
  createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
});

export async function listAuditReports(filter: AuditFilter) {
  await ensureAuditSchema();
  const w = where(filter);
  const [rows] = await pool.query(`${SELECT_REPORT} ${w.sql} ORDER BY r.audit_date DESC, FIELD(r.shift, 'MALAM', 'SIANG', 'PAGI'), r.id DESC LIMIT 1000`, w.params);
  return (rows as any[]).map(toReport);
}

export async function getAuditReport(id: number) {
  await ensureAuditSchema();
  const [rows] = await pool.query(`${SELECT_REPORT} WHERE r.id = ?`, [id]);
  const report = (rows as any[])[0];
  if (!report) return null;
  const [items] = await pool.query('SELECT item_code AS code, section_code AS section, item_label AS label, grade, CAST(score AS CHAR) AS score, note FROM audit_report_items WHERE report_id = ? ORDER BY section_code, CAST(SUBSTRING(item_code, 2) AS UNSIGNED)', [id]);
  return { ...toReport(report), items: (items as any[]).map(i => ({ code: String(i.code), section: String(i.section), label: String(i.label), grade: String(i.grade) as AuditGrade, score: Number(i.score), note: i.note == null ? '' : String(i.note) })) };
}

// Outlets ranked by their average final score over the filter.
export async function auditRanking(filter: AuditFilter) {
  await ensureAuditSchema();
  const w = where(filter);
  const [rows] = await pool.query(`SELECT r.outlet_id AS outletId, MAX(r.outlet_name) AS outletName, COUNT(*) AS audits, CAST(AVG(r.final_score) AS CHAR) AS average,
    CAST(MIN(r.final_score) AS CHAR) AS lowest, CAST(MAX(r.final_score) AS CHAR) AS highest, DATE_FORMAT(MAX(r.audit_date), '%Y-%m-%d') AS lastAudit
    FROM audit_reports r ${w.sql} GROUP BY r.outlet_id ORDER BY AVG(r.final_score) DESC, COUNT(*) DESC, MAX(r.outlet_name)`, w.params);
  return (rows as any[]).map((r, index) => {
    const average = Math.round(Number(r.average) * 100) / 100;
    const grade = gradeOf(average);
    return { rank: index + 1, outletId: Number(r.outletId), outletName: String(r.outletName), audits: Number(r.audits), average, grade, status: AUDIT_STATUS[grade],
      lowest: Number(r.lowest), highest: Number(r.highest), lastAudit: String(r.lastAudit) };
  });
}

export async function auditDashboard(filter: AuditFilter) {
  await ensureAuditSchema();
  const w = where(filter);
  const [[summary]] = await pool.query(`SELECT COUNT(*) AS audits, CAST(AVG(r.final_score) AS CHAR) AS average FROM audit_reports r ${w.sql}`, w.params) as any;
  const [trend] = await pool.query(`SELECT DATE_FORMAT(r.audit_date, '%Y-%m-%d') AS date, COUNT(*) AS audits, CAST(AVG(r.final_score) AS CHAR) AS average
    FROM audit_reports r ${w.sql} GROUP BY r.audit_date ORDER BY r.audit_date`, w.params);
  const [results] = await pool.query(`SELECT r.result, COUNT(*) AS n FROM audit_reports r ${w.sql} GROUP BY r.result`, w.params);
  const ranking = await auditRanking(filter);
  const average = summary?.average == null ? null : Math.round(Number(summary.average) * 100) / 100;
  return {
    audits: Number(summary?.audits ?? 0), average, grade: average == null ? null : gradeOf(average),
    best: ranking[0] ?? null, worst: ranking.length > 1 ? ranking[ranking.length - 1] : null, ranking,
    trend: (trend as any[]).map(t => ({ date: String(t.date), audits: Number(t.audits), average: Math.round(Number(t.average) * 100) / 100 })),
    results: Object.fromEntries((results as any[]).map(r => [String(r.result), Number(r.n)])),
  };
}
