import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Navbar } from '../src/components/common/Navbar.tsx';
import { AuditDetail, AuditForm, ChangeLog, RankingTable, TrendChart, compareRankings, previousMonth, sectionsOfReport, type AuditReport, type RankRow } from '../src/audit/AuditWorkspace.tsx';
import { FormatEditor } from '../src/audit/AuditFormats.tsx';
import { AuditReportSheet } from '../src/audit/PrintableAuditReport.tsx';
import { AUDIT_ITEMS, AUDIT_SECTIONS, itemsOf, scoreAudit, validateAudit, validateFormat, AuditValidationError } from '../../backend/src/audit/checklist.ts';

const auditor = { id: 12, name: 'Auditor Satu', email: 'auditor@fixture.invalid', role: 'AUDITOR' as const };

test('checklist: six sections, 24 points, every point once', () => {
  assert.deepEqual(AUDIT_SECTIONS.map(s => [s.code, s.items.length]), [['A', 4], ['B', 4], ['C', 4], ['D', 5], ['E', 3], ['F', 4]]);
  assert.equal(new Set(AUDIT_ITEMS.map(i => i.code)).size, 24);
});

test('score: average of the grades gives the final score, grade and status', () => {
  assert.deepEqual(scoreAudit(Array(24).fill('A')), { finalScore: 95, grade: 'A', status: 'Lulus' });
  assert.deepEqual(scoreAudit(['A', 'B']), { finalScore: 90, grade: 'A', status: 'Lulus' });
  assert.deepEqual(scoreAudit(['B', 'C']), { finalScore: 77.5, grade: 'C', status: 'Perlu Perbaikan' });
  assert.deepEqual(scoreAudit(['C', 'D']), { finalScore: 50, grade: 'D', status: 'Tidak Lulus' });
});

test('validation: every point graded, broken equipment needs a note', () => {
  const base = { outletId: 3, auditDate: '2026-11-20', shift: 'PAGI', officerName: 'Rina', result: 'SIAP_BUKA', checkedBy: 'Auditor', staffName: 'Rina', items: AUDIT_ITEMS.map(i => ({ code: i.code, grade: 'B', note: '' })) };
  assert.equal(validateAudit(base).items.length, 24);
  assert.throws(() => validateAudit({ ...base, items: base.items.slice(1) }), AuditValidationError);
  assert.throws(() => validateAudit({ ...base, items: [...base.items, { code: 'Z9', grade: 'A' }] }), AuditValidationError);
  assert.throws(() => validateAudit({ ...base, result: 'PERALATAN_RUSAK' }), /Catatan/);
  assert.throws(() => validateAudit({ ...base, auditDate: '2026-02-30' }), /Tanggal/);
});

test('sidebar: the Auditor sees only Dashboard Auditor, Form Audit, Riwayat Audit and Format Checklist', () => {
  const html = renderToStaticMarkup(<Navbar currentUser={auditor} activeNav="audit-form" onNavigate={() => {}} onLogout={() => {}}>x</Navbar>);
  for (const id of ['nav-dashboard', 'nav-audit-form', 'nav-history', 'nav-audit-formats']) assert.ok(html.includes(`id="${id}"`), id);
  for (const text of ['Dashboard Auditor', 'Form Audit', 'Riwayat Audit', 'Auditor']) assert.ok(html.includes(text), text);
  for (const other of ['nav-inventory', 'nav-requests', 'nav-finance', 'nav-users', 'nav-finance-dashboard']) assert.ok(!html.includes(`id="${other}"`), other);
});

test('form: every point has A–D and a note, identity and result fields are there', () => {
  const html = renderToStaticMarkup(<AuditForm currentUser={auditor} sections={AUDIT_SECTIONS} outlets={[{ id: 3, name: 'Cisalak' }]} onSaved={() => {}} />);
  assert.equal((html.match(/type="radio" name="grade-/g) ?? []).length, 24 * 4);
  assert.equal((html.match(/aria-label="Catatan [A-F]\d"/g) ?? []).length, 24);
  for (const text of ['Outlet *', 'Tanggal *', 'Shift *', 'Nama petugas *', 'Siap Buka', 'Perlu Dibersihkan', 'Ada Peralatan Rusak', 'Catatan / peralatan rusak', 'Diperiksa oleh *', 'Petugas *', 'value="Auditor Satu"', 'Wajan / Deep Fryer bersih, tidak berkerak', 'Alat pemadam / P3K tersedia', '0/24']) assert.ok(html.includes(text), text);
});

const rank = (rank: number, outletId: number, outletName: string, average: number): RankRow => ({ rank, outletId, outletName, audits: 2, average, grade: average >= 90 ? 'A' : average >= 80 ? 'B' : 'C', status: 'Lulus', lowest: average - 5, highest: average + 5, lastAudit: '2026-11-20' });

test('dashboard pieces: ranking table and trend chart', () => {
  const html = renderToStaticMarkup(<RankingTable rows={[rank(1, 3, 'Cisalak', 91.5), rank(2, 4, 'Aboh', 70)]} />);
  for (const text of ['#1', 'Cisalak', '91,5', '#2', 'Aboh']) assert.ok(html.includes(text), text);
  const chart = renderToStaticMarkup(<TrendChart points={[{ date: '2026-11-19', average: 80 }, { date: '2026-11-20', average: 90 }]} />);
  assert.equal((chart.match(/<circle/g) ?? []).length, 2);
  assert.ok(renderToStaticMarkup(<TrendChart points={[]} />).includes('Belum ada audit'));
});

test('ranking comparison: rank in both periods, new and missing outlets', () => {
  const rows = compareRankings([rank(1, 4, 'Aboh', 92), rank(2, 3, 'Cisalak', 85), rank(3, 5, 'Kawalu', 70)], [rank(1, 3, 'Cisalak', 90), rank(2, 4, 'Aboh', 80), rank(3, 6, 'Tamansari', 75)]);
  assert.deepEqual(rows.map(r => [r.outletName, r.rank, r.previous?.rank ?? null]), [['Aboh', 1, 2], ['Cisalak', 2, 1], ['Kawalu', 3, null], ['Tamansari', 0, 3]]);
  assert.deepEqual(previousMonth('2026-11-28'), { start: '2026-10-01', end: '2026-10-31' });
  assert.deepEqual(previousMonth('2026-01-05'), { start: '2025-12-01', end: '2025-12-31' });
});

test('detail: every point with its grade, score and note, the final score and the result', () => {
  const report: AuditReport = { id: 1, outletId: 3, outletName: 'Cisalak', auditDate: '2026-11-20', shift: 'PAGI', officerName: 'Rina', result: 'PERALATAN_RUSAK', resultLabel: 'Ada Peralatan Rusak',
    resultNotes: 'Termometer mati', checkedBy: 'Auditor Satu', staffName: 'Rina', finalScore: 83.54, grade: 'B', status: 'Lulus', auditorName: 'Auditor Satu', createdAt: '2026-11-20T03:00:00Z',
    items: AUDIT_ITEMS.map(i => ({ code: i.code, section: i.section, sectionTitle: i.sectionTitle, label: i.label, grade: i.code === 'A3' ? 'D' : 'B', score: i.code === 'A3' ? 30 : 85, note: i.code === 'A3' ? 'Termometer mati' : '' })) };
  const html = renderToStaticMarkup(<AuditDetail report={report} />);
  assert.equal((html.match(/<th scope="row">[A-F]\d<\/th>/g) ?? []).length, 24);
  for (const text of ['Cisalak', 'Pagi', '83,54', 'Lulus', 'Ada Peralatan Rusak', 'Termometer mati', 'Termometer berfungsi', 'Buruk', 'Auditor Satu']) assert.ok(html.includes(text), text);
});

const sample = (): AuditReport => ({ id: 7, outletId: 3, outletName: 'Cisalak', auditDate: '2026-11-20', shift: 'SIANG', officerName: 'Rina', result: 'PERALATAN_RUSAK', resultLabel: 'Ada Peralatan Rusak',
  resultNotes: 'Termometer mati', checkedBy: 'Auditor Satu', staffName: 'Rina', finalScore: 83.54, grade: 'B', status: 'Lulus', auditorName: 'Auditor Satu', createdAt: '2026-11-20T03:00:00Z', formatName: 'Point Checking Harian Outlet',
  items: AUDIT_ITEMS.map(i => ({ code: i.code, section: i.section, sectionTitle: i.sectionTitle, label: i.label, grade: i.code === 'A3' ? 'D' : 'B', score: i.code === 'A3' ? 30 : 85, note: i.code === 'A3' ? 'Termometer mati' : '' })),
  changes: [{ id: 2, action: 'UPDATE', actorName: 'Auditor Dua', changedAt: '2026-11-21T02:00:00Z', summary: 'Diubah: Hasil · nilai 80 (B) → 83.54 (B)' }, { id: 1, action: 'CREATE', actorName: 'Auditor Satu', changedAt: '2026-11-20T03:00:00Z', summary: 'Laporan dibuat' }] });

test('cetak A4: identity, every checklist point A–F with its mark and note, score, result and signatures', () => {
  const html = renderToStaticMarkup(<AuditReportSheet report={sample()} appName="HD Hub" printedAt={new Date('2026-11-22T03:00:00Z')} />);
  assert.equal((html.match(/class="pa-section"/g) ?? []).length, 6, 'categories A–F');
  assert.equal((html.match(/<td class="pa-mark">✓<\/td>/g) ?? []).length, 24, 'one mark per point');
  for (const text of ['POINT CHECKING', 'HD Hub', 'AUD-00007', 'Cisalak', 'Nama petugas', 'Rina', 'A. Peralatan Goreng', 'F. Kelengkapan Stok Peralatan', 'Alat pemadam / P3K tersedia', 'Termometer mati', '83,54', 'Grade <b>B</b>', 'Ada Peralatan Rusak', 'Diperiksa Oleh', 'Petugas', 'Auditor Satu']) assert.ok(html.includes(text), text);
  assert.match(html, /<span class="pa-box">✓<\/span>Siang/, 'shift ticked');
  assert.match(html, /<span class="pa-box">✓<\/span>Ada Peralatan Rusak/, 'result ticked');
  assert.ok(!html.includes('hd-sidebar') && !html.includes('<button'), 'no app chrome on the sheet');
});

test('edit form: prefilled from the saved report on its own points', () => {
  const report = sample();
  const html = renderToStaticMarkup(<AuditForm currentUser={auditor} sections={sectionsOfReport(report.items!)} outlets={[]} report={report} onSaved={() => {}} onCancel={() => {}} />);
  for (const text of ['Edit Laporan Audit', 'Simpan perubahan', 'value="Rina"', 'Termometer mati', 'Cisalak (nonaktif)', '24/24']) assert.ok(html.includes(text), text);
  assert.equal((html.match(/checked=""/g) ?? []).length, 24 + 1, 'every grade and the result are chosen');
});

test('change log: who changed what and when', () => {
  const html = renderToStaticMarkup(<ChangeLog changes={sample().changes!} />);
  for (const text of ['Diubah', 'Auditor Dua', 'nilai 80 (B) → 83.54 (B)', 'Dibuat', 'Auditor Satu']) assert.ok(html.includes(text), text);
});

test('format: validation gives letters by position; editor shows categories, points and their order controls', () => {
  const format = validateFormat({ name: ' Audit Singkat ', sections: [{ title: 'Kasir', items: ['Uang kembalian'] }, { title: 'Dapur', items: ['Kompor', 'Lantai'] }] });
  assert.deepEqual([format.name, format.sections.map(s => s.code), itemsOf(format.sections).map(i => i.code)], ['Audit Singkat', ['A', 'B'], ['A1', 'B1', 'B2']]);
  assert.throws(() => validateFormat({ name: 'x', sections: [{ title: 'Dapur', items: ['  '] }] }), AuditValidationError);
  assert.throws(() => validateFormat({ name: 'x', sections: [] }), AuditValidationError);
  const html = renderToStaticMarkup(<FormatEditor draft={{ id: 1, name: 'Audit Singkat', description: '', sections: [{ title: 'Kasir', items: ['Uang kembalian'] }, { title: 'Dapur', items: ['Kompor', 'Lantai'] }] }} onChange={() => {}} onSave={() => {}} onCancel={() => {}} saving={false} error="" usedBy={3} />);
  for (const text of ['sudah dipakai 3 laporan', 'Judul kategori A', 'Judul kategori B', 'Poin B2', 'Naikkan kategori B', 'Turunkan poin B1', 'Tambah poin', 'Tambah kategori', 'Simpan format']) assert.ok(html.includes(text), text);
});
