import { pool } from '../db/index.ts';
import { AUDIT_GRADES, AUDIT_RESULTS, AUDIT_SECTIONS, AUDIT_SHIFTS, DEFAULT_FORMAT_NAME, gradeOf, itemsOf, scoreAudit, AUDIT_STATUS, AuditValidationError, validateAudit, validateFormat,
  type AuditDraft, type AuditGrade, type AuditSection, type AuditShift } from './checklist.ts';

// Audit module tables only; nothing outside the audit module is written.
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
  format_id INT NULL,
  format_name VARCHAR(150) NULL,
  updated_at TIMESTAMP NULL,
  updated_by_name VARCHAR(255) NULL,
  UNIQUE KEY uq_audit_outlet_day_shift (outlet_id, audit_date, shift),
  INDEX idx_audit_date (audit_date),
  INDEX idx_audit_format (format_id)`;
export const AUDIT_ITEM_COLUMNS = `
  id INT AUTO_INCREMENT PRIMARY KEY,
  report_id INT NOT NULL,
  item_code VARCHAR(5) NOT NULL,
  section_code CHAR(1) NOT NULL,
  item_label VARCHAR(255) NOT NULL,
  grade CHAR(1) NOT NULL,
  score DECIMAL(5,2) NOT NULL,
  note VARCHAR(500) NULL,
  section_title VARCHAR(150) NULL,
  UNIQUE KEY uq_audit_item (report_id, item_code)`;
// Checklist formats. The categories and points are kept as JSON; a report
// copies the labels it used, so editing a format never changes old reports.
export const AUDIT_FORMAT_COLUMNS = `
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  description VARCHAR(500) NULL,
  sections_json LONGTEXT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 0,
  created_by_name VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by_name VARCHAR(255) NULL,
  updated_at TIMESTAMP NULL`;
// Who changed which report when (create, edit, delete), with what changed.
export const AUDIT_CHANGE_COLUMNS = `
  id INT AUTO_INCREMENT PRIMARY KEY,
  report_id INT NOT NULL,
  action VARCHAR(10) NOT NULL,
  actor_id INT NOT NULL,
  actor_name VARCHAR(255) NOT NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  summary VARCHAR(1000) NOT NULL,
  details LONGTEXT NULL,
  INDEX idx_audit_change_report (report_id)`;

const TABLE = (name: string, columns: string) => pool.query(`CREATE TABLE IF NOT EXISTS ${name} (${columns}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
let ready: Promise<void> | null = null;
export function ensureAuditSchema() {
  if (!ready) ready = (async () => {
    await TABLE('audit_reports', AUDIT_REPORT_COLUMNS);
    await TABLE('audit_report_items', AUDIT_ITEM_COLUMNS);
    await TABLE('audit_formats', AUDIT_FORMAT_COLUMNS);
    await TABLE('audit_report_changes', AUDIT_CHANGE_COLUMNS);
    // Tables made by the first release lack the later columns.
    const add = async (table: string, column: string, definition: string) => {
      const [found] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE ?`, [column]);
      if (!(found as any[]).length) await pool.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    await add('audit_reports', 'format_id', 'INT NULL');
    await add('audit_reports', 'format_name', 'VARCHAR(150) NULL');
    await add('audit_reports', 'updated_at', 'TIMESTAMP NULL');
    await add('audit_reports', 'updated_by_name', 'VARCHAR(255) NULL');
    await add('audit_report_items', 'section_title', 'VARCHAR(150) NULL');
    await seedDefaultFormat();
  })().catch((error) => { ready = null; throw error; });
  return ready;
}
// The Point Checking list becomes the first, active format; reports saved
// before formats existed are linked to it (they used exactly that list).
export async function seedDefaultFormat(executor: { query: (sql: string, values?: unknown[]) => Promise<any> } = pool) {
  const [[count]] = await executor.query('SELECT COUNT(*) AS n FROM audit_formats');
  if (Number(count.n)) return;
  const [inserted] = await executor.query("INSERT INTO audit_formats (name, description, sections_json, is_active, created_by_name) VALUES (?, ?, ?, 1, 'Sistem')",
    [DEFAULT_FORMAT_NAME, 'Checklist kebersihan & kelengkapan peralatan outlet (A–F).', JSON.stringify(AUDIT_SECTIONS)]);
  const id = Number(inserted.insertId);
  await executor.query('UPDATE audit_reports SET format_id = ?, format_name = ? WHERE format_id IS NULL', [id, DEFAULT_FORMAT_NAME]);
  for (const section of AUDIT_SECTIONS) await executor.query('UPDATE audit_report_items SET section_title = ? WHERE section_title IS NULL AND section_code = ?', [section.title, section.code]);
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


export class AuditNotFoundError extends Error {}
type Actor = { id: number; name: string };
const iso = (value: unknown) => value == null ? null : value instanceof Date ? value.toISOString() : String(value);

const toFormat = (r: any) => {
  const sections = JSON.parse(String(r.sections)) as AuditSection[];
  return { id: Number(r.id), name: String(r.name), description: r.description == null ? '' : String(r.description), isActive: Number(r.isActive) === 1, sections,
    itemCount: itemsOf(sections).length, reportCount: Number(r.reportCount ?? 0), createdByName: r.createdByName == null ? null : String(r.createdByName), createdAt: iso(r.createdAt),
    updatedByName: r.updatedByName == null ? null : String(r.updatedByName), updatedAt: iso(r.updatedAt) };
};
const SELECT_FORMAT = `SELECT f.id, f.name, f.description, f.sections_json AS sections, f.is_active AS isActive, f.created_by_name AS createdByName, f.created_at AS createdAt,
  f.updated_by_name AS updatedByName, f.updated_at AS updatedAt, (SELECT COUNT(*) FROM audit_reports r WHERE r.format_id = f.id) AS reportCount FROM audit_formats f`;
export async function listFormats() {
  await ensureAuditSchema();
  const [rows] = await pool.query(`${SELECT_FORMAT} ORDER BY f.is_active DESC, f.name, f.id`);
  return (rows as any[]).map(toFormat);
}
export async function getFormat(id: number) {
  await ensureAuditSchema();
  const [rows] = await pool.query(`${SELECT_FORMAT} WHERE f.id = ?`, [id]);
  const row = (rows as any[])[0];
  if (!row) throw new AuditNotFoundError('Format audit tidak ditemukan.');
  return toFormat(row);
}
export async function activeFormat() {
  await ensureAuditSchema();
  const [rows] = await pool.query(`${SELECT_FORMAT} WHERE f.is_active = 1 ORDER BY f.id LIMIT 1`);
  const row = (rows as any[])[0];
  return row ? toFormat(row) : null;
}
export async function createFormat(input: unknown, actor: Actor) {
  await ensureAuditSchema();
  const format = validateFormat(input);
  const [inserted] = await pool.query('INSERT INTO audit_formats (name, description, sections_json, is_active, created_by_name) VALUES (?, ?, ?, 0, ?)',
    [format.name, format.description || null, JSON.stringify(format.sections), actor.name]);
  return getFormat(Number((inserted as any).insertId));
}
export async function updateFormat(id: number, input: unknown, actor: Actor) {
  await getFormat(id);
  const format = validateFormat(input);
  await pool.query('UPDATE audit_formats SET name = ?, description = ?, sections_json = ?, updated_by_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [format.name, format.description || null, JSON.stringify(format.sections), actor.name, id]);
  return getFormat(id);
}
// One format is active: the one the Form Audit fills.
export async function activateFormat(id: number, actor: Actor) {
  await getFormat(id);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('UPDATE audit_formats SET is_active = 0 WHERE is_active = 1 AND id <> ?', [id]);
    await connection.query('UPDATE audit_formats SET is_active = 1, updated_by_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [actor.name, id]);
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  return getFormat(id);
}
export async function deleteFormat(id: number) {
  const format = await getFormat(id);
  if (format.reportCount) throw new AuditConflictError(`Format "${format.name}" sudah dipakai ${format.reportCount} laporan dan tidak dapat dihapus.`);
  if (format.isActive) throw new AuditConflictError(`Format "${format.name}" sedang aktif. Aktifkan format lain dulu sebelum menghapusnya.`);
  await pool.query('DELETE FROM audit_formats WHERE id = ?', [id]);
  return { deleted: id };
}


const duplicate = (outletName: string, draft: AuditDraft) => new AuditConflictError(`Audit ${outletName} tanggal ${draft.auditDate} shift ${AUDIT_SHIFTS[draft.shift]} sudah ada.`);
async function outletOf(id: number, mustBeActive: boolean) {
  const [outlets] = await pool.query(`SELECT id, outlet_name AS name FROM outlets WHERE id = ?${mustBeActive ? ' AND is_active = 1' : ''}`, [id]);
  const outlet = (outlets as any[])[0];
  if (!outlet) throw new AuditValidationError('Outlet tidak ditemukan atau nonaktif.');
  return { id: Number(outlet.id), name: String(outlet.name) };
}
async function logChange(connection: any, reportId: number, action: 'CREATE' | 'UPDATE' | 'DELETE', actor: Actor, summary: string, details: unknown) {
  await connection.query('INSERT INTO audit_report_changes (report_id, action, actor_id, actor_name, summary, details) VALUES (?, ?, ?, ?, ?, ?)',
    [reportId, action, actor.id, actor.name, summary.slice(0, 1000), JSON.stringify(details)]);
}

// A new report fills the active format; the report keeps its own copy of the points.
export async function createAuditReport(input: unknown, auditor: Actor) {
  const format = await activeFormat();
  if (!format) throw new AuditValidationError('Belum ada format checklist aktif. Aktifkan format di menu Format Checklist.');
  const points = itemsOf(format.sections);
  const draft = validateAudit(input, points);
  const outlet = await outletOf(draft.outletId, true);
  const { finalScore, grade, status } = scoreAudit(draft.items.map(item => item.grade));
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.query('SELECT id FROM audit_reports WHERE outlet_id = ? AND audit_date = ? AND shift = ? FOR UPDATE', [draft.outletId, draft.auditDate, draft.shift]);
    if ((existing as any[]).length) throw duplicate(outlet.name, draft);
    const [inserted] = await connection.query(`INSERT INTO audit_reports (outlet_id, outlet_name, audit_date, shift, officer_name, result, result_notes, checked_by, staff_name, final_score, grade, status, auditor_id, auditor_name, format_id, format_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [draft.outletId, outlet.name, draft.auditDate, draft.shift, draft.officerName, draft.result, draft.resultNotes || null,
      draft.checkedBy, draft.staffName, finalScore, grade, status, auditor.id, auditor.name, format.id, format.name]);
    const reportId = Number((inserted as any).insertId);
    const byCode = new Map(points.map(point => [point.code, point]));
    const rows = draft.items.map(item => { const point = byCode.get(item.code)!; return [reportId, item.code, point.section, point.sectionTitle, point.label, item.grade, AUDIT_GRADES[item.grade].score, item.note || null]; });
    await connection.query(`INSERT INTO audit_report_items (report_id, item_code, section_code, section_title, item_label, grade, score, note) VALUES ${rows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`, rows.flat());
    await logChange(connection, reportId, 'CREATE', auditor, `Laporan dibuat · nilai ${finalScore} (${grade})`, { finalScore, grade });
    await connection.commit();
    return getAuditReport(reportId);
  } catch (error: any) {
    await connection.rollback();
    if (error?.code === 'ER_DUP_ENTRY') throw duplicate(outlet.name, draft);
    throw error;
  } finally { connection.release(); }
}

const FIELD_LABELS: Record<string, string> = { outletName: 'Outlet', auditDate: 'Tanggal', shift: 'Shift', officerName: 'Nama petugas', result: 'Hasil', resultNotes: 'Catatan / peralatan rusak', checkedBy: 'Diperiksa oleh', staffName: 'Petugas' };
// Edits a report on its own points (the format it was filled with), scores it
// again and logs what changed.
export async function updateAuditReport(id: number, input: unknown, actor: Actor) {
  const before = await getAuditReport(id);
  if (!before) throw new AuditNotFoundError('Laporan audit tidak ditemukan.');
  const draft = validateAudit(input, before.items.map(item => ({ code: item.code, label: item.label })));
  const outlet = draft.outletId === before.outletId ? { id: before.outletId, name: before.outletName } : await outletOf(draft.outletId, true);
  const { finalScore, grade, status } = scoreAudit(draft.items.map(item => item.grade));
  const after = { outletName: outlet.name, auditDate: draft.auditDate, shift: draft.shift, officerName: draft.officerName, result: draft.result, resultNotes: draft.resultNotes, checkedBy: draft.checkedBy, staffName: draft.staffName };
  const fields = Object.keys(after).filter(key => String((before as any)[key] ?? '') !== String((after as any)[key] ?? ''))
    .map(key => ({ field: FIELD_LABELS[key], from: (before as any)[key] ?? '', to: (after as any)[key] ?? '' }));
  const items = draft.items.flatMap(item => {
    const old = before.items.find(i => i.code === item.code)!;
    return old.grade !== item.grade || old.note !== item.note ? [{ code: item.code, label: old.label, from: { grade: old.grade, note: old.note }, to: { grade: item.grade, note: item.note } }] : [];
  });
  if (!fields.length && !items.length) return before;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [clash] = await connection.query('SELECT id FROM audit_reports WHERE outlet_id = ? AND audit_date = ? AND shift = ? AND id <> ? FOR UPDATE', [draft.outletId, draft.auditDate, draft.shift, id]);
    if ((clash as any[]).length) throw duplicate(outlet.name, draft);
    await connection.query(`UPDATE audit_reports SET outlet_id = ?, outlet_name = ?, audit_date = ?, shift = ?, officer_name = ?, result = ?, result_notes = ?, checked_by = ?, staff_name = ?,
      final_score = ?, grade = ?, status = ?, updated_at = CURRENT_TIMESTAMP, updated_by_name = ? WHERE id = ?`, [draft.outletId, outlet.name, draft.auditDate, draft.shift, draft.officerName,
      draft.result, draft.resultNotes || null, draft.checkedBy, draft.staffName, finalScore, grade, status, actor.name, id]);
    for (const item of items) await connection.query('UPDATE audit_report_items SET grade = ?, score = ?, note = ? WHERE report_id = ? AND item_code = ?',
      [item.to.grade, AUDIT_GRADES[item.to.grade as AuditGrade].score, item.to.note || null, id, item.code]);
    const parts = [...fields.map(f => f.field), ...(items.length ? [`${items.length} poin checklist`] : [])];
    const scoreChange = before.finalScore !== finalScore ? ` · nilai ${before.finalScore} (${before.grade}) → ${finalScore} (${grade})` : '';
    await logChange(connection, id, 'UPDATE', actor, `Diubah: ${parts.join(', ')}${scoreChange}`, { fields, items, score: { from: before.finalScore, to: finalScore, gradeFrom: before.grade, gradeTo: grade } });
    await connection.commit();
  } catch (error: any) {
    await connection.rollback();
    if (error?.code === 'ER_DUP_ENTRY') throw duplicate(outlet.name, draft);
    throw error;
  } finally { connection.release(); }
  return getAuditReport(id);
}

// Deletes a report and its points; the change log keeps who deleted it and a copy.
export async function deleteAuditReport(id: number, actor: Actor) {
  const report = await getAuditReport(id);
  if (!report) throw new AuditNotFoundError('Laporan audit tidak ditemukan.');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('DELETE FROM audit_report_items WHERE report_id = ?', [id]);
    await connection.query('DELETE FROM audit_reports WHERE id = ?', [id]);
    await logChange(connection, id, 'DELETE', actor, `Laporan ${report.outletName} ${report.auditDate} shift ${AUDIT_SHIFTS[report.shift]} dihapus (nilai ${report.finalScore}, ${report.grade})`, { report: { ...report, changes: undefined } });
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  return { deleted: id };
}

const SELECT_REPORT = `SELECT r.id, r.outlet_id AS outletId, r.outlet_name AS outletName, DATE_FORMAT(r.audit_date, '%Y-%m-%d') AS auditDate, r.shift, r.officer_name AS officerName,
  r.result, r.result_notes AS resultNotes, r.checked_by AS checkedBy, r.staff_name AS staffName, CAST(r.final_score AS CHAR) AS finalScore, r.grade, r.status,
  r.auditor_id AS auditorId, r.auditor_name AS auditorName, r.created_at AS createdAt, r.format_id AS formatId, r.format_name AS formatName,
  r.updated_at AS updatedAt, r.updated_by_name AS updatedByName FROM audit_reports r`;
const toReport = (r: any) => ({
  id: Number(r.id), outletId: Number(r.outletId), outletName: String(r.outletName), auditDate: String(r.auditDate), shift: String(r.shift) as AuditShift,
  officerName: String(r.officerName), result: String(r.result), resultLabel: AUDIT_RESULTS[r.result as keyof typeof AUDIT_RESULTS] ?? String(r.result),
  resultNotes: r.resultNotes == null ? '' : String(r.resultNotes), checkedBy: String(r.checkedBy), staffName: String(r.staffName),
  finalScore: Number(r.finalScore), grade: String(r.grade) as AuditGrade, status: String(r.status), auditorId: Number(r.auditorId), auditorName: String(r.auditorName),
  createdAt: iso(r.createdAt)!, formatId: r.formatId == null ? null : Number(r.formatId), formatName: r.formatName == null ? DEFAULT_FORMAT_NAME : String(r.formatName),
  updatedAt: iso(r.updatedAt), updatedByName: r.updatedByName == null ? null : String(r.updatedByName),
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
  const [items] = await pool.query(`SELECT item_code AS code, section_code AS section, section_title AS sectionTitle, item_label AS label, grade, CAST(score AS CHAR) AS score, note
    FROM audit_report_items WHERE report_id = ? ORDER BY section_code, CAST(SUBSTRING(item_code, 2) AS UNSIGNED)`, [id]);
  const [changes] = await pool.query('SELECT id, action, actor_name AS actorName, changed_at AS changedAt, summary FROM audit_report_changes WHERE report_id = ? ORDER BY changed_at DESC, id DESC', [id]);
  return { ...toReport(report),
    items: (items as any[]).map(i => ({ code: String(i.code), section: String(i.section), sectionTitle: i.sectionTitle == null ? String(i.section) : String(i.sectionTitle), label: String(i.label), grade: String(i.grade) as AuditGrade, score: Number(i.score), note: i.note == null ? '' : String(i.note) })),
    changes: (changes as any[]).map(c => ({ id: Number(c.id), action: String(c.action), actorName: String(c.actorName), changedAt: iso(c.changedAt)!, summary: String(c.summary) })),
  };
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
