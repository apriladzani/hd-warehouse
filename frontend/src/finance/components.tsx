import React, { useEffect, useRef, useState } from 'react';
import { X, RefreshCw, ChevronRight, ChevronDown, Database, Info, Paperclip } from 'lucide-react';
import { Button, StateMessage } from '../components/common/UI.tsx';
import { FORMULA_TEXT, LABELS, TOTAL_ROWS, dateText, modeLabel, periodText, statusText, unitLabel, unavailableValue, valueText, formatMoney, sourceText, type Detail, type Metric, type Value, type Filter, type Report, type OutletOption, type Unit } from './model.ts';

export function Status({ value = 'Missing', label }: { value?: string; label?: string }) { return <span className={`fn-status fn-status--${value.toLowerCase()}`}>{label ?? statusText(value)}</span>; }
// Yellow mark in the corner of a card or cell whose data is not complete yet
// (Missing: nothing in, counted Rp0; Partial: part of it in). Nothing when complete.
export function DataFlag({ value }: { value?: Value }) {
  if (!value || value.status === 'Available') return null;
  const text = `${value.status === 'Missing' ? 'Data missing — dihitung Rp0' : 'Data belum lengkap — angka dari data yang sudah ada'}${value.reasons.length ? `: ${value.reasons.join(' ')}` : ''}`;
  return <span className="fn-flag" title={text} aria-label={text} role="img" />;
}
export function Panel({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return <section className="hd-surface fn-panel"><header className="fn-panel-heading"><h2>{title}</h2>{action}</header>{children}</section>;
}
// `dirty`: something typed is not saved yet, so X, Escape and a click outside ask
// first. `busy`: a save is running, the window stays until it is done.
const FIELDS = 'input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';
export function Modal({ title, children, onClose, wide = false, dirty = false, busy = false }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean; dirty?: boolean; busy?: boolean }) {
  const [asking, setAsking] = useState(false);
  const back = useRef<HTMLElement | null>(null);
  const resume = () => { setAsking(false); back.current?.focus(); };
  const request = () => {
    if (busy) return;
    if (asking) return resume();
    if (!dirty) return onClose();
    back.current = document.activeElement as HTMLElement | null; setAsking(true);
  };
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(request); close.current = request;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    (ref.current?.querySelector<HTMLElement>('.fn-modal-body')?.querySelector<HTMLElement>(FIELDS) ?? ref.current?.querySelector<HTMLElement>('button'))?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
      if (event.key !== 'Tab') return;
      const elements = Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]') ?? []).filter(el => el.getClientRects().length);
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; previous?.focus(); };
  }, []);
  return <div className="fn-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) request(); }}><div ref={ref} className={`fn-modal hd-surface${wide ? ' fn-modal--wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="fn-modal-title"><header className="fn-panel-heading"><h2 id="fn-modal-title">{title}</h2><Button aria-label="Tutup" onClick={request} disabled={busy}><X size={16} /></Button></header>{asking && <div className="fn-modal-ask" role="alert"><span><strong>Isian belum disimpan.</strong> Kalau ditutup sekarang, isian ini hilang.</span><div className="fn-actions"><Button autoFocus onClick={resume}>Lanjut mengisi</Button><Button variant="primary" onClick={onClose}>Buang isian</Button></div></div>}<div className="fn-modal-body">{children}</div></div></div>;
}

export function Filters({ filter, onChange, outlets, hideMode = false }: { filter: Filter; onChange: (filter: Filter) => void; outlets: OutletOption[]; hideMode?: boolean }) {
  const [start, setStart] = useState(filter.startDate), [end, setEnd] = useState(filter.endDate);
  const invalid = !start || !end || start > end;
  const pending = !invalid && (start !== filter.startDate || end !== filter.endDate);
  const picker = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (event: Event) => { if (picker.current?.open && !picker.current.contains(event.target as Node)) picker.current.open = false; };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && picker.current?.open) { picker.current.open = false; picker.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, []);
  const toggle = (id: number) => {
    const selected = filter.outletIds ?? [];
    const next = selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id];
    onChange({ ...filter, outletIds: next.length ? next : null });
  };
  const chosen = filter.outletIds?.map(id => unitLabel({ type: 'OUTLET', outletId: id }, outlets));
  return <section className="hd-surface fn-filters" aria-label="Filter Finance bersama">
    <div className="fn-filter-top">{hideMode ? <span className="fn-muted">Cash Flow: seluruh perusahaan (outlet + Warehouse)</span> : <div className="fn-segments" role="group" aria-label="Tampilan">{(['ALL', 'OUTLET', 'WAREHOUSE'] as const).map(mode => <button type="button" key={mode} aria-pressed={filter.mode === mode} onClick={() => onChange({ ...filter, mode })}>{modeLabel(mode)}</button>)}</div>}<span className="fn-muted">Periode bisnis · Asia/Jakarta</span></div>
    <form className="fn-filter-fields" onSubmit={e => { e.preventDefault(); if (!invalid) onChange({ ...filter, startDate: start, endDate: end }); }}>
      <label>Tanggal mulai<input className="hd-input" type="date" required value={start} onChange={e => setStart(e.target.value)} /></label>
      <label>Tanggal akhir<input className="hd-input" type="date" required value={end} min={start} onChange={e => setEnd(e.target.value)} /></label>
      <div className="fn-outlets"><span>Outlet</span><details ref={picker}><summary className="hd-input"><span>{chosen ? (chosen.length === 1 ? chosen[0] : `${chosen.length} outlet dipilih`) : 'Semua Outlet'}</span><ChevronDown size={14} aria-hidden="true" /></summary><div className="fn-outlet-options"><label><input type="checkbox" checked={filter.outletIds === null} onChange={() => onChange({ ...filter, outletIds: null })} />Semua Outlet</label>{outlets.map(outlet => <label key={outlet.id}><input type="checkbox" checked={filter.outletIds?.includes(outlet.id) ?? false} onChange={() => toggle(outlet.id)} />{outlet.name}{outlet.isActive === false ? ' (nonaktif)' : ''}</label>)}{!outlets.length && <p className="fn-muted">Daftar outlet belum termuat.</p>}</div></details></div>
      <Button type="submit" disabled={invalid}>Terapkan periode</Button>
    </form>
    {pending && <p className="fn-filter-hint" role="status">Periode baru belum diterapkan. Klik <strong>Terapkan periode</strong> untuk memuatnya.</p>}
    {invalid && <p className="fn-filter-hint fn-error" role="alert">Tanggal awal dan akhir harus valid; tanggal akhir tidak boleh lebih awal.</p>}
    <p className="fn-filter-caption">Filter aktif: {modeLabel(filter.mode)} · {periodText(filter)} · {chosen?.join(', ') ?? 'Semua Outlet'}. {filter.mode === 'ALL' ? 'Keseluruhan = semua outlet terpilih + Warehouse.' : filter.mode === 'WAREHOUSE' ? 'Hanya biaya Warehouse (gudang pusat).' : 'Hanya outlet.'} Berlaku untuk semua halaman Finance.</p>
  </section>;
}
export function Loading({ label = 'Memuat laporan Finance' }: { label?: string }) { return <div className="fn-skeleton" role="status" aria-label={label}><span /><span /><span /><span /></div>; }
export function ApiState({ loading, error, reload }: { loading: boolean; error: string | null; reload: () => void }) {
  if (loading) return <Loading />;
  if (!error) return null;
  return <div className="fn-api-state"><StateMessage kind="error">{error} Tidak ada angka pengganti yang ditampilkan.</StateMessage><Button onClick={reload}><RefreshCw size={14} />Coba lagi</Button></div>;
}

// Components with their amount, status and the sources the backend used.
export function MetricTable({ keys, report, onDetail }: { keys: Metric[]; report: Report | null; onDetail: (key: Metric) => void }) {
  return <div className="fn-table-wrap"><table className="fn-table fn-metrics"><thead><tr><th>Kode</th><th>Komponen</th><th className="fn-right">Nominal</th><th>Status</th><th>Sumber data</th><th>Detail</th></tr></thead><tbody>{keys.map(key => {
    const value = report?.metrics[key] ?? unavailableValue;
    return <tr key={key} className={TOTAL_ROWS.includes(key) ? 'fn-total-row' : ''}><th scope="row">{key}</th><td>{LABELS[key]}{FORMULA_TEXT[key] && <span className="fn-formula"> = {FORMULA_TEXT[key]}</span>}</td><td className="fn-money"><button type="button" className="fn-value-link" aria-label={`Nominal ${key} ${valueText(value)}, lihat rincian`} onClick={() => onDetail(key)}><span>{valueText(value)}</span></button></td><td><Status value={value.status} /></td><td>{sourceText(report?.sources[key])}</td><td><Button variant="ghost" aria-label={`Detail ${key}`} onClick={() => onDetail(key)}><ChevronRight size={14} /></Button></td></tr>;
  })}</tbody></table></div>;
}
// Sharing profit: EBITDA × a percent and EBIT × a percent, both 30% unless
// changed. The percent is typed in the row and kept in this browser only.
export const SHARING_ROWS = [
  { id: 'SP1', label: 'Sharing Profit 1', base: 'EBITDA' as Metric },
  { id: 'SP2', label: 'Sharing Profit 2', base: 'EBIT' as Metric },
];
export const DEFAULT_SHARING_PERCENT = 30;
export function parsePercent(text: string): number | null {
  const clean = text.replace('%', '').replace(',', '.').trim();
  if (!clean || !/^\d+(\.\d+)?$/.test(clean)) return null;
  const value = Number(clean);
  return value >= 0 && value <= 100 ? value : null;
}
export const shareOf = (amount: string | null | undefined, percent: number) => (Number(amount ?? 0) * percent / 100).toFixed(6);
const SHARING_KEY = 'hd-finance-sharing-profit';
function useSharing() {
  const [values, setValues] = useState<Record<string, string>>(() => { try { return JSON.parse(localStorage.getItem(SHARING_KEY) || '{}'); } catch { return {}; } });
  const set = (key: string, value: string) => setValues(old => { const next = { ...old, [key]: value }; try { localStorage.setItem(SHARING_KEY, JSON.stringify(next)); } catch { /* not kept */ } return next; });
  return [values, set] as const;
}

// `total` adds the Total keseluruhan column: the filter's total, the same
// number as the component tables (Keseluruhan leaves internal sales out).
// `sharing` adds the Sharing Profit 1 and 2 rows under the codes.
export function UnitTable({ report, keys = ['SI', 'CI', 'DC', 'EBITDA', 'EBIT'], onDetail, total = false, sharing = false }: { report: Report | null; keys?: Metric[]; onDetail: (key: Metric, unit: Unit | null) => void; total?: boolean; sharing?: boolean }) {
  const [percents, setPercent] = useSharing();
  if (!report?.byUnit.length) return <StateMessage>Tidak ada unit pada filter ini.</StateMessage>;
  // Codes run down the rows, units run across the columns.
  const units = report.byUnit.map(row => ({ row, name: unitLabel(row.unit, report.outlets) }));
  const cell = (key: Metric, value: Value | undefined, unit: Unit | null, name: string) => {
    const v = value ?? unavailableValue;
    // The backend keeps the sum of what has come in even when part of the
    // period is still missing: that sum is shown, what is missing counts as 0.
    return <button className="fn-value-link fn-flagged" onClick={() => onDetail(key, unit)} aria-label={`${key} ${name}: ${valueText(v)}`}>
      <span>{valueText(v)}</span><DataFlag value={v} />
    </button>;
  };
  const percentOf = (id: string) => percents[id] === undefined ? DEFAULT_SHARING_PERCENT : parsePercent(percents[id]);
  const shareCell = (value: Value | undefined, percent: number | null) => {
    const v = value ?? unavailableValue;
    return percent === null ? '—' : formatMoney(shareOf(v.amount ?? '0', percent));
  };
  const label = (key: Metric) => <th scope="row" title={LABELS[key]}>{key}{LABELS[key] !== key && <> <span className="fn-formula">{LABELS[key]}</span></>}</th>;
  return <div className="fn-table-wrap"><table className="fn-table fn-pivot"><thead><tr><th>Kode</th>{units.map(({ name }) => <th key={name} className="fn-right">{name}</th>)}{total && <th className="fn-right fn-grand">Total keseluruhan</th>}</tr></thead><tbody>{keys.map(key =>
    <tr key={key} className={TOTAL_ROWS.includes(key) ? 'fn-total-row' : ''}>{label(key)}{units.map(({ row, name }) => <td className="fn-right" key={name}>{cell(key, row.metrics[key], row.unit, name)}</td>)}{total && <td className="fn-right fn-grand">{cell(key, report.metrics[key], null, 'Total keseluruhan')}</td>}</tr>
  )}{sharing && SHARING_ROWS.map(({ id, label: name, base }) => {
    const percent = percentOf(id);
    return <tr key={id} className="fn-sharing-row"><th scope="row">{name} <span className="fn-formula">= {base} ×</span>
      <label className="fn-share-input"><input className="hd-input" inputMode="decimal" aria-label={`Persen ${name}`} value={percents[id] ?? String(DEFAULT_SHARING_PERCENT)} onChange={e => setPercent(id, e.target.value)} aria-invalid={percent === null} />%</label></th>
      {units.map(({ row, name: unit }) => <td className="fn-right fn-money" key={unit}>{shareCell(row.metrics[base], percent)}</td>)}
      {total && <td className="fn-right fn-grand fn-money">{shareCell(report.metrics[base], percent)}</td>}</tr>;
  })}</tbody></table></div>;
}

// One notice for everything the totals still miss: gaps to look at (an unmapped
// HD Outlet outlet, a failed sync …) and units without any input in the period,
// counted as Rp0. Closed it is one line, so the figures stay in view.
export function DataNotice({ report, keys = [] }: { report: Report; keys?: Metric[] }) {
  const rows = report.notices.map(n => ({ unit: n.unit, metrics: n.metrics.filter(m => keys.includes(m)) })).filter(n => n.metrics.length);
  if (report.complete && !report.issues.length && !rows.length) return null;
  const counts = [report.issues.length && `${report.issues.length} hal perlu dicek`, rows.length && `${rows.length} unit belum ada input`].filter(Boolean).join(' · ');
  return <details className="fn-notice"><summary><Info size={16} aria-hidden="true" /><span><strong>Data belum lengkap</strong>{counts && ` · ${counts}`}</span><ChevronDown size={14} className="fn-notice-chevron" aria-hidden="true" /></summary>
    <div className="fn-notice-body">
      {!report.complete && <p>Sebagian data belum masuk (<span className="fn-flag fn-flag--inline" aria-hidden="true" /> tanda kuning): yang belum ada dihitung Rp0, yang sudah ada tetap dijumlahkan. Klik angkanya untuk melihat data apa yang belum masuk.</p>}
      {report.issues.length > 0 && <><h3>Perlu dicek</h3><ul>{report.issues.map((i, n) => <li key={n}>{i.reason}</li>)}</ul></>}
      {rows.length > 0 && <><h3>Belum ada input pada periode ini, dihitung Rp0</h3><ul>{rows.map(n => <li key={n.unit.type === 'WAREHOUSE' ? 'W' : n.unit.outletId}><strong>{unitLabel(n.unit, report.outlets)}</strong>: {n.metrics.map(m => `${m} ${LABELS[m]}`).join(', ')}</li>)}</ul></>}
    </div></details>;
}

// Keseluruhan: what Warehouse sold to the outlets in scope is internal; it
// leaves SI and COGS of the totals, CI does not change.
export function EliminationNote({ report }: { report: Report }) {
  const amount = report.elimination?.amount;
  if (report.filter.mode !== 'ALL' || !amount || /^0(\.0+)?$/.test(amount)) return null;
  return <p className="fn-section-note"><Info size={13} className="fn-inline" /> Keseluruhan: penjualan internal Warehouse → Outlet sebesar <strong>{formatMoney(amount)}</strong> dikeluarkan dari total SI dan COGS (sudah tercatat sebagai SI Warehouse sekaligus COGS outlet). CI, EBITDA, dan EBIT tidak berubah.</p>;
}

export const attachmentUrl = (name: string) => `/api/finance/v2/transactions/attachments/${encodeURIComponent(name)}`;

// Drill-down: the component's value, then its sub-codes (LC01, LC02 …) and each entry.
export function DetailView({ metric, value, sources, unit, detail, loading, error, onRetry, outlets }: { metric: Metric; value: Value; sources: readonly string[]; unit: Unit | null; detail: Detail | null; loading: boolean; error: string | null; onRetry?: () => void; outlets: OutletOption[] }) {
  return <>
    <div className="fn-detail-value"><div><span>{metric} · {LABELS[metric]}{unit ? ` · ${unitLabel(unit, outlets)}` : ''}</span><strong>{valueText(value)}</strong>{FORMULA_TEXT[metric] && <span>{metric} = {FORMULA_TEXT[metric]}</span>}</div><Status value={value.status} /></div>
    <p><Database size={14} className="fn-inline" /> Sumber data: {sourceText(sources)}</p>
    {value.reasons.length > 0 && <ul className="fn-reasons">{value.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>}
    {loading && <Loading />}
    {error && <div className="fn-api-state"><StateMessage kind="error">Rincian gagal dimuat. {error}</StateMessage>{onRetry && <Button onClick={onRetry}><RefreshCw size={14} />Coba lagi</Button>}</div>}
    {detail && <>
      <h3 className="fn-subheading">Per kode</h3>
      {detail.accounts.length ? <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Kode</th><th>Nama</th><th className="fn-right">Nominal</th><th className="fn-right">Entri</th><th>Sumber</th></tr></thead><tbody>{detail.accounts.map(a => <tr key={a.code}><th scope="row">{a.code}</th><td>{a.name}</td><td className="fn-money">{formatMoney(a.amount)}</td><td className="fn-right">{a.count}</td><td>{sourceText(a.sources)}</td></tr>)}</tbody></table></div> : <StateMessage>Belum ada entri untuk komponen ini pada filter aktif.</StateMessage>}
      {detail.entries.length > 0 && <><h3 className="fn-subheading">Entri ({detail.entries.length})</h3><div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Tanggal</th><th>Unit</th><th>Kode</th><th className="fn-right">Nominal</th><th>Keterangan</th><th>Sumber</th><th>Ref.</th></tr></thead><tbody>{detail.entries.slice(0, 500).map(e => <tr key={e.id}><td>{dateText(e.date)}</td><td>{unitLabel(e.unit, outlets)}</td><td>{e.accountCode}</td><td className="fn-money">{formatMoney(e.amount)}</td><td className="fn-wrap">{e.notes}</td><td>{e.source}</td><td>{e.reference}{e.attachment && <> <a href={attachmentUrl(e.attachment)} target="_blank" rel="noreferrer" aria-label="Lampiran"><Paperclip size={13} /></a></>}</td></tr>)}</tbody></table></div>{detail.entries.length > 500 && <p className="fn-muted">Menampilkan 500 entri terbaru dari {detail.entries.length}. Persempit periode atau outlet untuk melihat semuanya.</p>}</>}
    </>}
  </>;
}
