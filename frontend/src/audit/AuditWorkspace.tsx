import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronRight, ClipboardCheck, Minus, RefreshCw, Save, Trophy, TrendingDown } from 'lucide-react';
import type { User } from '../types.ts';
import { Button, KpiCard, StateMessage } from '../components/common/UI.tsx';
import { AUDIT_GRADES, AUDIT_ITEMS, AUDIT_RESULTS, AUDIT_SECTIONS, AUDIT_SHIFTS, scoreAudit, type AuditGrade, type AuditResult, type AuditShift } from '../../../backend/src/audit/checklist.ts';

// Shapes returned by /api/audit (backend/src/audit/auditRepository.ts).
export type AuditReport = {
  id: number; outletId: number; outletName: string; auditDate: string; shift: AuditShift; officerName: string; result: AuditResult; resultLabel: string;
  resultNotes: string; checkedBy: string; staffName: string; finalScore: number; grade: AuditGrade; status: string; auditorName: string; createdAt: string;
  items?: { code: string; section: string; label: string; grade: AuditGrade; score: number; note: string }[];
};
export type RankRow = { rank: number; outletId: number; outletName: string; audits: number; average: number; grade: AuditGrade; status: string; lowest: number; highest: number; lastAudit: string };
export type AuditDashboardData = { audits: number; average: number | null; grade: AuditGrade | null; best: RankRow | null; worst: RankRow | null; ranking: RankRow[]; trend: { date: string; audits: number; average: number }[]; results: Record<string, number> };
type Outlet = { id: number; name: string };

async function auditApi<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(`/api/audit${path}`, { credentials: 'same-origin', ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) } }); }
  catch { throw new Error('Server tidak dapat dihubungi.'); }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error || (response.status === 401 ? 'Sesi login berakhir. Silakan login kembali.' : 'Permintaan gagal.'));
  return body as T;
}
const query = (params: Record<string, string | number | null | undefined>) => {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== '') q.set(key, String(value));
  const text = q.toString();
  return text ? `?${text}` : '';
};
export const todayJakarta = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
const monthStart = () => `${todayJakarta().slice(0, 8)}01`;
export const score = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('id-ID', { maximumFractionDigits: 2 });
const dateText = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

export function GradeBadge({ grade }: { grade: AuditGrade | null | undefined }) {
  if (!grade) return <span className="au-grade au-grade--none">—</span>;
  return <span className={`au-grade au-grade--${grade.toLowerCase()}`} title={`${AUDIT_GRADES[grade].label} (${AUDIT_GRADES[grade].range})`}>{grade}</span>;
}
function Panel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="hd-surface fn-panel"><header className="fn-panel-heading"><h2>{title}</h2>{action}</header>{children}</section>;
}
function useOutlets() {
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  useEffect(() => { auditApi<{ outlets: Outlet[] }>('/meta').then(d => setOutlets(d.outlets)).catch(() => setOutlets([])); }, []);
  return outlets;
}

// ---------- Dashboard ----------
export function TrendChart({ points }: { points: { date: string; average: number }[] }) {
  if (!points.length) return <StateMessage>Belum ada audit pada periode ini.</StateMessage>;
  const width = 640, height = 200, pad = { l: 34, r: 12, t: 12, b: 26 };
  const x = (i: number) => pad.l + (points.length === 1 ? (width - pad.l - pad.r) / 2 : (i * (width - pad.l - pad.r)) / (points.length - 1));
  const y = (v: number) => pad.t + ((100 - v) * (height - pad.t - pad.b)) / 100;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.average).toFixed(1)}`).join(' ');
  const every = Math.max(1, Math.ceil(points.length / 8));
  return <svg className="au-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Grafik tren nilai audit">
    {[0, 60, 80, 90, 100].map(v => <g key={v}><line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} className="au-chart-grid" /><text x={pad.l - 6} y={y(v) + 3} textAnchor="end" className="au-chart-label">{v}</text></g>)}
    <path d={line} className="au-chart-line" />
    {points.map((p, i) => <g key={p.date}><circle cx={x(i)} cy={y(p.average)} r={3.5} className="au-chart-dot"><title>{`${dateText(p.date)}: ${score(p.average)}`}</title></circle>
      {i % every === 0 && <text x={x(i)} y={height - 8} textAnchor="middle" className="au-chart-label">{p.date.slice(8, 10)}/{p.date.slice(5, 7)}</text>}</g>)}
  </svg>;
}
export function RankingTable({ rows, onOutlet }: { rows: RankRow[]; onOutlet?: (outletId: number) => void }) {
  if (!rows.length) return <StateMessage>Belum ada outlet yang diaudit pada periode ini.</StateMessage>;
  return <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Rank</th><th>Outlet</th><th className="fn-right">Audit</th><th className="fn-right">Rata-rata</th><th>Grade</th><th>Status</th><th className="fn-right">Terendah</th><th className="fn-right">Tertinggi</th><th>Audit terakhir</th></tr></thead>
    <tbody>{rows.map(r => <tr key={r.outletId}><th scope="row">#{r.rank}</th><td>{onOutlet ? <button className="au-link" onClick={() => onOutlet(r.outletId)}>{r.outletName}</button> : r.outletName}</td><td className="fn-right">{r.audits}</td><td className="fn-right fn-money">{score(r.average)}</td><td><GradeBadge grade={r.grade} /></td><td>{r.status}</td><td className="fn-right">{score(r.lowest)}</td><td className="fn-right">{score(r.highest)}</td><td>{dateText(r.lastAudit)}</td></tr>)}</tbody></table></div>;
}
function PeriodFields({ start, end, onChange }: { start: string; end: string; onChange: (start: string, end: string) => void }) {
  return <div className="au-period"><label>Dari<input className="hd-input" type="date" value={start} max={end} onChange={e => onChange(e.target.value, end)} /></label><label>Sampai<input className="hd-input" type="date" value={end} min={start} onChange={e => onChange(start, e.target.value)} /></label></div>;
}
function AuditDashboard({ onOpenHistory }: { onOpenHistory: (outletId: number) => void }) {
  const [period, setPeriod] = useState({ start: monthStart(), end: todayJakarta() });
  const [data, setData] = useState<AuditDashboardData | null>(null), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true; setError('');
    auditApi<AuditDashboardData>(`/dashboard${query({ startDate: period.start, endDate: period.end })}`).then(d => { if (active) setData(d); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [period, revision]);
  return <div className="fn-workspace">
    <header className="fn-heading"><div><p className="fn-eyebrow">AUDITOR · HD MANAGEMENT SYSTEM</p><h1>Dashboard Auditor</h1><p className="fn-muted">Kebersihan dan kelengkapan peralatan seluruh outlet dari audit harian.</p></div><Button onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} />Muat ulang</Button></header>
    <section className="hd-surface fn-filters"><PeriodFields start={period.start} end={period.end} onChange={(start, end) => start && end && start <= end && setPeriod({ start, end })} /></section>
    {error && <StateMessage kind="error">{error}</StateMessage>}
    {!data && !error && <StateMessage kind="loading">Memuat dashboard audit…</StateMessage>}
    {data && <>
      <div className="au-kpis">
        <KpiCard label="Jumlah audit" value={data.audits} icon={ClipboardCheck} />
        <KpiCard label="Rata-rata nilai" value={<>{score(data.average)} <GradeBadge grade={data.grade} /></>} tone="info" />
        <KpiCard label="Outlet terbaik" value={data.best?.outletName ?? '—'} icon={Trophy} tone="success" description={data.best ? `Rata-rata ${score(data.best.average)} · grade ${data.best.grade}` : undefined} />
        <KpiCard label="Outlet terendah" value={data.worst?.outletName ?? '—'} icon={TrendingDown} tone="danger" description={data.worst ? `Rata-rata ${score(data.worst.average)} · grade ${data.worst.grade}` : 'Perlu minimal 2 outlet diaudit'} />
      </div>
      <Panel title="Tren nilai audit (rata-rata per hari)"><div className="au-chart-wrap"><TrendChart points={data.trend} /></div>
        <p className="fn-section-note">Hasil: {Object.entries(AUDIT_RESULTS).map(([key, label]) => `${label} ${data.results[key] ?? 0}`).join(' · ')}</p></Panel>
      <Panel title="Ranking seluruh outlet"><RankingTable rows={data.ranking} onOutlet={onOpenHistory} /></Panel>
    </>}
  </div>;
}

// ---------- Form ----------
type ItemAnswer = { grade: AuditGrade | ''; note: string };
const blankAnswers = () => Object.fromEntries(AUDIT_ITEMS.map(item => [item.code, { grade: '', note: '' }])) as Record<string, ItemAnswer>;
function AuditForm({ currentUser, onSaved }: { currentUser: User; onSaved: (report: AuditReport) => void }) {
  const outlets = useOutlets();
  const [head, setHead] = useState({ outletId: '', auditDate: todayJakarta(), shift: '' as AuditShift | '', officerName: '' });
  const [answers, setAnswers] = useState<Record<string, ItemAnswer>>(blankAnswers);
  const [end, setEnd] = useState({ result: '' as AuditResult | '', resultNotes: '', checkedBy: currentUser.name, staffName: '' });
  const [error, setError] = useState(''), [saving, setSaving] = useState(false), [saved, setSaved] = useState<AuditReport | null>(null);
  const graded = AUDIT_ITEMS.filter(item => answers[item.code].grade);
  const live = useMemo(() => graded.length ? scoreAudit(graded.map(item => answers[item.code].grade as AuditGrade)) : null, [answers]);
  const setAnswer = (code: string, patch: Partial<ItemAnswer>) => setAnswers(old => ({ ...old, [code]: { ...old[code], ...patch } }));
  const missing = AUDIT_ITEMS.length - graded.length;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError('');
    if (missing) { setError(`Masih ada ${missing} poin yang belum diberi nilai.`); document.getElementById(`au-item-${AUDIT_ITEMS.find(item => !answers[item.code].grade)!.code}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    setSaving(true);
    try {
      const { report } = await auditApi<{ report: AuditReport }>('/reports', { method: 'POST', body: JSON.stringify({ ...head, outletId: Number(head.outletId), ...end, staffName: end.staffName || head.officerName,
        items: AUDIT_ITEMS.map(item => ({ code: item.code, grade: answers[item.code].grade, note: answers[item.code].note })) }) });
      setSaved(report); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { setError(e instanceof Error ? e.message : 'Laporan gagal disimpan.'); } finally { setSaving(false); }
  };
  const reset = () => { setSaved(null); setAnswers(blankAnswers()); setHead(h => ({ ...h, outletId: '', shift: '', officerName: '' })); setEnd({ result: '', resultNotes: '', checkedBy: currentUser.name, staffName: '' }); };

  if (saved) return <div className="fn-workspace"><Panel title="Laporan audit tersimpan">
    <div className="au-saved"><CheckCircle2 size={28} className="au-saved-icon" /><div><p><strong>{saved.outletName}</strong> · {dateText(saved.auditDate)} · Shift {AUDIT_SHIFTS[saved.shift]}</p><p className="au-final">Nilai akhir <strong>{score(saved.finalScore)}</strong> <GradeBadge grade={saved.grade} /> {saved.status} · {saved.resultLabel}</p></div></div>
    <div className="fn-disabled-actions"><Button variant="primary" onClick={reset}>Isi audit berikutnya</Button><Button onClick={() => onSaved(saved)}>Lihat detail laporan<ChevronRight size={14} /></Button></div>
  </Panel></div>;

  return <form className="fn-workspace au-form" onSubmit={submit}>
    <header className="fn-heading"><div><p className="fn-eyebrow">AUDITOR · HD MANAGEMENT SYSTEM</p><h1>Form Audit Harian</h1><p className="fn-muted">Checklist kebersihan &amp; kelengkapan peralatan outlet. Semua poin wajib diberi nilai.</p></div></header>
    <Panel title="Identitas audit"><div className="au-grid">
      <label>Outlet *<select required className="hd-input" value={head.outletId} onChange={e => setHead({ ...head, outletId: e.target.value })}><option value="">Pilih outlet</option>{outlets.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>Tanggal *<input required className="hd-input" type="date" max={todayJakarta()} value={head.auditDate} onChange={e => setHead({ ...head, auditDate: e.target.value })} /></label>
      <label>Shift *<select required className="hd-input" value={head.shift} onChange={e => setHead({ ...head, shift: e.target.value as AuditShift })}><option value="">Pilih shift</option>{Object.entries(AUDIT_SHIFTS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Nama petugas *<input required maxLength={120} className="hd-input" value={head.officerName} onChange={e => setHead({ ...head, officerName: e.target.value })} placeholder="Petugas outlet yang bertugas" /></label>
    </div></Panel>
    <p className="au-legend">{(Object.keys(AUDIT_GRADES) as AuditGrade[]).map(g => <span key={g}><GradeBadge grade={g} /> {AUDIT_GRADES[g].label} ({AUDIT_GRADES[g].range})</span>)}</p>
    {AUDIT_SECTIONS.map(section => <Panel key={section.code} title={`${section.code}. ${section.title}`}><ol className="au-items">
      {AUDIT_ITEMS.filter(item => item.section === section.code).map((item, index) => { const answer = answers[item.code]; return <li key={item.code} id={`au-item-${item.code}`} className={`au-item${answer.grade ? '' : ' au-item--empty'}`}>
        <div className="au-item-label"><span className="au-item-no">{index + 1}.</span>{item.label}</div>
        <div className="au-choices" role="radiogroup" aria-label={`Nilai ${item.code} ${item.label}`}>{(Object.keys(AUDIT_GRADES) as AuditGrade[]).map(g =>
          <label key={g} className={`au-choice au-choice--${g.toLowerCase()}${answer.grade === g ? ' is-active' : ''}`} title={`${AUDIT_GRADES[g].label} (${AUDIT_GRADES[g].range})`}><input type="radio" name={`grade-${item.code}`} value={g} checked={answer.grade === g} onChange={() => setAnswer(item.code, { grade: g })} />{g}</label>)}</div>
        <input className="hd-input au-note" maxLength={500} placeholder="Catatan / temuan (opsional)" aria-label={`Catatan ${item.code}`} value={answer.note} onChange={e => setAnswer(item.code, { note: e.target.value })} />
      </li>; })}
    </ol></Panel>)}
    <Panel title="Hasil audit"><div className="au-grid">
      <fieldset className="au-results"><legend>Hasil *</legend>{Object.entries(AUDIT_RESULTS).map(([key, label]) => <label key={key} className={end.result === key ? 'is-active' : ''}><input type="radio" name="result" required value={key} checked={end.result === key} onChange={() => setEnd({ ...end, result: key as AuditResult })} />{label}</label>)}</fieldset>
      <label className="au-wide">Catatan / peralatan rusak{end.result === 'PERALATAN_RUSAK' && ' *'}<textarea className="hd-input" rows={3} maxLength={2000} required={end.result === 'PERALATAN_RUSAK'} value={end.resultNotes} onChange={e => setEnd({ ...end, resultNotes: e.target.value })} placeholder="Tulis peralatan yang rusak atau hal yang perlu ditindaklanjuti" /></label>
      <label>Diperiksa oleh *<input required maxLength={120} className="hd-input" value={end.checkedBy} onChange={e => setEnd({ ...end, checkedBy: e.target.value })} /></label>
      <label>Petugas *<input maxLength={120} className="hd-input" value={end.staffName} placeholder={head.officerName || 'Nama petugas outlet'} onChange={e => setEnd({ ...end, staffName: e.target.value })} required={!head.officerName} /></label>
    </div></Panel>
    <div className="hd-surface au-summary" aria-live="polite">
      <div><span>Terisi</span><strong>{graded.length}/{AUDIT_ITEMS.length}</strong></div>
      <div><span>Nilai akhir</span><strong>{live ? score(live.finalScore) : '—'}</strong></div>
      <div><span>Grade</span><strong><GradeBadge grade={live?.grade} /></strong></div>
      <div><span>Status</span><strong>{live?.status ?? '—'}</strong></div>
      <Button type="submit" variant="primary" disabled={saving}><Save size={14} />{saving ? 'Menyimpan…' : 'Submit laporan'}</Button>
    </div>
    {error && <StateMessage kind="error">{error}</StateMessage>}
  </form>;
}

// ---------- History & detail ----------
export function AuditDetail({ report }: { report: AuditReport }) {
  return <>
    <div className="au-detail-head">
      <dl className="fn-definition"><dt>Outlet</dt><dd>{report.outletName}</dd><dt>Tanggal / shift</dt><dd>{dateText(report.auditDate)} · {AUDIT_SHIFTS[report.shift]}</dd><dt>Nama petugas</dt><dd>{report.officerName}</dd><dt>Auditor</dt><dd>{report.auditorName}</dd></dl>
      <div className="au-score-box"><span>Nilai akhir</span><strong>{score(report.finalScore)}</strong><GradeBadge grade={report.grade} /><em>{report.status}</em></div>
    </div>
    {AUDIT_SECTIONS.map(section => <div key={section.code} className="fn-table-wrap au-detail-section"><table className="fn-table"><thead><tr><th colSpan={2}>{section.code}. {section.title}</th><th>Nilai</th><th className="fn-right">Skor</th><th>Catatan</th></tr></thead><tbody>
      {(report.items ?? []).filter(item => item.section === section.code).map(item => <tr key={item.code}><th scope="row">{item.code}</th><td className="fn-wrap">{item.label}</td><td><GradeBadge grade={item.grade} /> {AUDIT_GRADES[item.grade].label}</td><td className="fn-right">{score(item.score)}</td><td className="fn-wrap">{item.note || '—'}</td></tr>)}
    </tbody></table></div>)}
    <dl className="fn-definition au-detail-foot"><dt>Hasil</dt><dd><strong>{report.resultLabel}</strong></dd><dt>Catatan / peralatan rusak</dt><dd>{report.resultNotes || '—'}</dd><dt>Diperiksa oleh</dt><dd>{report.checkedBy}</dd><dt>Petugas</dt><dd>{report.staffName}</dd></dl>
  </>;
}
function ReportPage({ id, onBack }: { id: number; onBack: () => void }) {
  const [report, setReport] = useState<AuditReport | null>(null), [error, setError] = useState('');
  useEffect(() => { auditApi<{ report: AuditReport }>(`/reports/${id}`).then(d => setReport(d.report)).catch(e => setError(e.message)); }, [id]);
  return <div className="fn-workspace">
    <header className="fn-heading"><div><p className="fn-eyebrow">RIWAYAT AUDIT</p><h1>Detail laporan audit</h1></div><Button onClick={onBack}>Kembali ke riwayat</Button></header>
    {error && <StateMessage kind="error">{error}</StateMessage>}
    {!report && !error && <StateMessage kind="loading">Memuat laporan…</StateMessage>}
    {report && <Panel title={`${report.outletName} · ${dateText(report.auditDate)} · Shift ${AUDIT_SHIFTS[report.shift]}`}><div className="au-detail"><AuditDetail report={report} /></div></Panel>}
  </div>;
}

// The whole calendar month before the one `today` is in, as YYYY-MM-DD strings.
export function previousMonth(today: string) {
  const [year, month] = today.split('-').map(Number);
  const y = month === 1 ? year - 1 : year, m = month === 1 ? 12 : month - 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}
// Rank of every outlet in two periods side by side.
export function compareRankings(current: RankRow[], previous: RankRow[]) {
  const before = new Map(previous.map(r => [r.outletId, r]));
  const rows = current.map(r => ({ ...r, previous: before.get(r.outletId) ?? null }));
  const gone = previous.filter(r => !current.some(c => c.outletId === r.outletId)).map(r => ({ ...r, rank: 0, audits: 0, average: NaN, previous: r }));
  return [...rows, ...gone];
}
function RankingCompare() {
  const [periodA, setA] = useState(() => previousMonth(todayJakarta()));
  const [periodB, setB] = useState({ start: monthStart(), end: todayJakarta() });
  const [rows, setRows] = useState<ReturnType<typeof compareRankings> | null>(null), [error, setError] = useState('');
  useEffect(() => {
    let active = true; setError('');
    Promise.all([periodA, periodB].map(p => auditApi<{ ranking: RankRow[] }>(`/ranking${query({ startDate: p.start, endDate: p.end })}`)))
      .then(([a, b]) => { if (active) setRows(compareRankings(b.ranking, a.ranking)); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [periodA, periodB]);
  return <Panel title="Perbandingan ranking outlet per periode">
    <div className="au-compare-periods"><div><strong>Periode pembanding</strong><PeriodFields start={periodA.start} end={periodA.end} onChange={(start, end) => start && end && start <= end && setA({ start, end })} /></div>
      <div><strong>Periode dinilai</strong><PeriodFields start={periodB.start} end={periodB.end} onChange={(start, end) => start && end && start <= end && setB({ start, end })} /></div></div>
    {error && <StateMessage kind="error">{error}</StateMessage>}
    {rows && (rows.length ? <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet</th><th className="fn-right">Rank dinilai</th><th className="fn-right">Nilai</th><th className="fn-right">Rank pembanding</th><th className="fn-right">Nilai</th><th>Perubahan</th></tr></thead><tbody>
      {rows.map(r => { const moved = r.previous && r.rank ? r.previous.rank - r.rank : null; return <tr key={r.outletId}><th scope="row">{r.outletName}</th><td className="fn-right">{r.rank ? `#${r.rank}` : '—'}</td><td className="fn-right">{Number.isNaN(r.average) ? '—' : <>{score(r.average)} <GradeBadge grade={r.grade} /></>}</td>
        <td className="fn-right">{r.previous ? `#${r.previous.rank}` : '—'}</td><td className="fn-right">{r.previous ? <>{score(r.previous.average)} <GradeBadge grade={r.previous.grade} /></> : '—'}</td>
        <td>{moved == null ? (r.rank ? <span className="fn-muted">baru diaudit</span> : <span className="fn-muted">tidak diaudit</span>) : moved > 0 ? <span className="au-up"><ArrowUp size={13} />naik {moved}</span> : moved < 0 ? <span className="au-down"><ArrowDown size={13} />turun {-moved}</span> : <span className="fn-muted"><Minus size={13} />tetap</span>}</td></tr>; })}
    </tbody></table></div> : <StateMessage>Belum ada audit pada kedua periode.</StateMessage>)}
  </Panel>;
}
function AuditHistory({ onOpen, initialOutletId }: { onOpen: (id: number) => void; initialOutletId: number | null }) {
  const outlets = useOutlets();
  const [filter, setFilter] = useState({ outletId: initialOutletId ? String(initialOutletId) : '', startDate: '', endDate: '', shift: '' });
  const [reports, setReports] = useState<AuditReport[] | null>(null), [error, setError] = useState('');
  useEffect(() => {
    let active = true; setError('');
    auditApi<{ reports: AuditReport[] }>(`/reports${query(filter)}`).then(d => { if (active) setReports(d.reports); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [filter]);
  const outletName = outlets.find(o => String(o.id) === filter.outletId)?.name;
  return <div className="fn-workspace">
    <header className="fn-heading"><div><p className="fn-eyebrow">AUDITOR · HD MANAGEMENT SYSTEM</p><h1>Riwayat Audit</h1><p className="fn-muted">{outletName ? `Riwayat outlet ${outletName}.` : 'Pilih outlet untuk melihat riwayat outlet itu saja.'}</p></div></header>
    <section className="hd-surface fn-filters au-filters">
      <label>Outlet<select className="hd-input" value={filter.outletId} onChange={e => setFilter({ ...filter, outletId: e.target.value })}><option value="">Semua outlet</option>{outlets.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>Dari tanggal<input className="hd-input" type="date" value={filter.startDate} max={filter.endDate || undefined} onChange={e => setFilter({ ...filter, startDate: e.target.value })} /></label>
      <label>Sampai tanggal<input className="hd-input" type="date" value={filter.endDate} min={filter.startDate || undefined} onChange={e => setFilter({ ...filter, endDate: e.target.value })} /></label>
      <label>Shift<select className="hd-input" value={filter.shift} onChange={e => setFilter({ ...filter, shift: e.target.value })}><option value="">Semua shift</option>{Object.entries(AUDIT_SHIFTS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    </section>
    {error && <StateMessage kind="error">{error}</StateMessage>}
    {!reports && !error && <StateMessage kind="loading">Memuat riwayat…</StateMessage>}
    {reports && <Panel title={`Laporan audit (${reports.length})`}>{reports.length ? <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Tanggal</th><th>Shift</th><th>Outlet</th><th>Petugas</th><th className="fn-right">Nilai</th><th>Grade</th><th>Status</th><th>Hasil</th><th>Auditor</th><th /></tr></thead><tbody>
      {reports.map(r => <tr key={r.id} className="au-row" onClick={() => onOpen(r.id)}><td>{dateText(r.auditDate)}</td><td>{AUDIT_SHIFTS[r.shift]}</td><th scope="row">{r.outletName}</th><td>{r.officerName}</td><td className="fn-right fn-money">{score(r.finalScore)}</td><td><GradeBadge grade={r.grade} /></td><td>{r.status}</td><td>{r.resultLabel}</td><td>{r.auditorName}</td><td><Button variant="ghost" aria-label={`Detail audit ${r.outletName} ${r.auditDate}`} onClick={e => { e.stopPropagation(); onOpen(r.id); }}><ChevronRight size={14} /></Button></td></tr>)}
    </tbody></table></div> : <StateMessage>Belum ada laporan audit untuk filter ini.</StateMessage>}</Panel>}
    <RankingCompare />
  </div>;
}

export function AuditWorkspace({ currentUser, activeTab, pathname, onNavigatePath }: { currentUser: User; activeTab: string; pathname: string; onNavigatePath: (path: string) => void }) {
  const [historyOutlet, setHistoryOutlet] = useState<number | null>(null);
  const reportId = Number(pathname.match(/^\/auditor\/riwayat\/(\d+)$/)?.[1] || 0) || null;
  if (activeTab === 'audit-form') return <AuditForm currentUser={currentUser} onSaved={report => onNavigatePath(`/auditor/riwayat/${report.id}`)} />;
  if (activeTab === 'history') return reportId ? <ReportPage id={reportId} onBack={() => onNavigatePath('/auditor/riwayat')} /> : <AuditHistory key={historyOutlet ?? 'all'} initialOutletId={historyOutlet} onOpen={id => onNavigatePath(`/auditor/riwayat/${id}`)} />;
  return <AuditDashboard onOpenHistory={outletId => { setHistoryOutlet(outletId); onNavigatePath('/auditor/riwayat'); }} />;
}
