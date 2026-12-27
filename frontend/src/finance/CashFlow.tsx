import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, History, Pencil, Plus, Printer, RefreshCw, Trash2, X } from 'lucide-react';
import { Button, StateMessage } from '../components/common/UI.tsx';
import { Modal, Panel } from './components.tsx';
import { financeGet, financeWrite } from './api.ts';
import { dateText, formatMoney, periodText, type Filter, type OutletOption } from './model.ts';

// Cash Flow (backend/src/finance/cashFlow.ts): Saldo awal + Penerimaan −
// Pengeluaran = Saldo akhir, per Cash on Hand / Cash on Bank / Petty Cash.
// Sales Income, Other Income, Expense/DC and Warehouse vendor purchases come
// from the existing data. Profit Income and Sharing Profit are shown as a
// reference figure and typed in here when the money is actually received.
const API = '/api/finance/v2/cashflow';
export const CASH_ACCOUNTS = { CASH: 'Cash on Hand', BANK: 'Cash on Bank', PETTY: 'Petty Cash' } as const;
export type CashAccount = keyof typeof CASH_ACCOUNTS;
const ACCOUNTS = Object.keys(CASH_ACCOUNTS) as CashAccount[];
export const MANUAL_KINDS = {
  PROFIT_INCOME: 'Profit Income (diterima)', SHARING_PROFIT: 'Sharing Profit (diterima)', ASSET_SALE: 'Penjualan Aset', PARTNERSHIP_SALE: 'Penjualan Paket Kemitraan', LOAN_IN: 'Pinjaman (diterima)',
  ASSET_PURCHASE: 'Pembelian Aset', LOAN_PAYMENT: 'Pembayaran Pinjaman', DIVIDEND: 'Pembayaran Dividen', OWNER_WITHDRAWAL: 'Owner Withdrawal', TRANSFER: 'Transfer antar kas',
} as const;
type ManualKind = keyof typeof MANUAL_KINDS;
const RECEIPT_KINDS: string[] = ['SALES_INCOME', 'OTHER_INCOME', 'PROFIT_INCOME', 'SHARING_PROFIT', 'ASSET_SALE', 'PARTNERSHIP_SALE', 'LOAN_IN'];
const CATEGORY_LABEL: Record<string, string> = {
  SALES_INCOME: 'Sales Income', OTHER_INCOME: 'Other Income', PROFIT_INCOME: 'Profit Income', SHARING_PROFIT: 'Sharing Profit',
  ASSET_SALE: 'Penjualan Aset', PARTNERSHIP_SALE: 'Penjualan Paket Kemitraan', LOAN_IN: 'Pinjaman',
  EXPENSE: 'Expense / DC', VENDOR_PURCHASE: 'Pembelian Warehouse (vendor)', ASSET_PURCHASE: 'Pembelian Aset', LOAN_PAYMENT: 'Pembayaran Pinjaman', DIVIDEND: 'Pembayaran Dividen', OWNER_WITHDRAWAL: 'Owner Withdrawal', TRANSFER: 'Transfer antar kas',
};
const AUTO_NOTE: Record<string, string> = {
  SALES_INCOME: 'Otomatis dari laporan HD Outlet: QR + transfer → Bank; tunai + pengeluaran outlet → Cash on Hand. Promo dan kekurangan setor tidak dihitung.',
  OTHER_INCOME: 'Otomatis: OI yang diinput di Commercial Income.',
  PROFIT_INCOME: 'Dicatat manual saat uang diterima (angka acuan ada di bawah).',
  SHARING_PROFIT: 'Dicatat manual saat uang diterima (angka acuan ada di bawah).',
  EXPENSE: 'Otomatis: Distribution Cost. Pengeluaran HD Outlet dari kas tunai outlet, biaya lain dari Bank.',
  VENDOR_PURCHASE: 'Otomatis: pembelian Warehouse. Transfer → Bank, Tunai → Cash on Hand, tanggal pembelian. Tempo tidak dihitung.',
};
type Balances = Record<CashAccount, string> & { total?: string };
type Sum = { total: string; byAccount: Record<CashAccount, string> };
type Row = Sum & { category: string; label: string; groups?: (Sum & { group: string })[] };
export type Line = { id: string; date: string; category: string; label: string; account: CashAccount; toAccount?: CashAccount | null; amount: string; outletId: number | null; outletName: string | null; group?: string | null; source: string; reference: string; notes: string; manual: boolean; version?: number; itemName?: string | null };
export type CashFlowData = {
  opening: Balances & { total: string }; closing: Balances & { total: string }; openingSetOn: string | null;
  receipts: Row[]; payments: Row[]; totalReceipts: Sum; totalPayments: Sum; transfers: { total: string; count: number; byAccount?: Record<CashAccount, string> };
  byOutlet: { outletId: number | null; name: string; receipts: string; payments: string; net: string }[];
  lines: Line[]; filtered: null | { totalReceipts: Sum; totalPayments: Sum };
  salesInfo?: SalesInfo; vendor?: VendorInfo | null; reference?: Reference;
  complete: boolean; issues: { reason: string }[];
};
export type SalesInfo = { reports: number; income: string; bank: string; cash: string; tunai: string; outletExpense: string; promo: string; shortage: string; unbookedExpense: string; withoutPayments: number; withoutPaymentsAmount: string };
export type VendorInfo = { tempo: { count: number; amount: string; items: { code: string; date: string; amount: string; vendor: string }[] }; unknownMethod: { count: number; amount: string } };
export type SharingRate = { from: string; sharing1: number; sharing2: number };
export type Reference = {
  profitIncome: string; profitIncomeReceived: string;
  sharing: { start: string; end: string; sharing1: number; sharing2: number; ebitda: string; ebit: string; sp1: string; sp2: string; total: string }[];
  sharingTotal: string; sharingReceived: string; rates: SharingRate[];
};

// Rupiah typed by a person: "2500000", "2500000.50", "2.500.000", "2.500.000,50",
// "2500000,5". A comma is the decimal mark (dots are then thousands); without a
// comma, a dot followed by exactly three digits is a thousands dot, any other
// dot is the decimal mark. Returns the plain number text, or null.
export function parseAmount(text: string): string | null {
  let t = text.trim().replace(/^Rp\s*/i, '').replace(/\s/g, '');
  if (!t) return null;
  if (t.includes(',')) { if ((t.match(/,/g) ?? []).length > 1) return null; t = t.replace(/\./g, '').replace(',', '.'); }
  else if ((t.match(/\./g) ?? []).length > 1 || /^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return /^\d+(\.\d+)?$/.test(t) ? t : null;
}
// A stored amount ("2500000.500000") as an input shows it: no thousands dots,
// comma decimal, so parseAmount reads it back to the same value.
export function amountInput(value: string | null | undefined): string {
  if (!value) return '';
  const [whole, fraction = ''] = String(value).replace(/^-/, '').split('.');
  const kept = fraction.replace(/0+$/, '');
  return `${String(value).startsWith('-') ? '-' : ''}${whole.replace(/^0+(?=\d)/, '')}${kept ? `,${kept}` : ''}`;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
// Harian / Mingguan (Senin–Minggu) / Bulanan / Tahunan around a date.
export function periodRange(kind: 'day' | 'week' | 'month' | 'year', day: string): [string, string] {
  const d = utc(day);
  if (kind === 'day') return [day, day];
  if (kind === 'week') { const back = (d.getUTCDay() + 6) % 7; const start = new Date(d.getTime() - back * 86400000); return [iso(start), iso(new Date(start.getTime() + 6 * 86400000))]; }
  if (kind === 'month') return [`${day.slice(0, 7)}-01`, iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)))];
  return [`${day.slice(0, 4)}-01-01`, `${day.slice(0, 4)}-12-31`];
}
const signed = (l: Line) => l.category === 'TRANSFER' ? '' : RECEIPT_KINDS.includes(l.category) ? 'in' : 'out';
// Net of the transfers per kind of cash (out of `account`, into `toAccount`).
export function transferNet(lines: Line[]): Record<CashAccount, bigint> {
  const net = { CASH: 0n, BANK: 0n, PETTY: 0n } as Record<CashAccount, bigint>;
  const units = (v: string) => BigInt(v.replace('-', '').replace('.', '')) * (v.startsWith('-') ? -1n : 1n);
  for (const l of lines) if (l.category === 'TRANSFER') { net[l.account] -= units(l.amount); if (l.toAccount) net[l.toAccount] += units(l.amount); }
  return net;
}

export function cashFlowCsv(data: CashFlowData, start: string, end: string) {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows: unknown[][] = [['Cash Flow', `${start} s.d. ${end}`], [], ['Bagian', 'Uraian', ...ACCOUNTS.map(a => CASH_ACCOUNTS[a]), 'Total']];
  rows.push(['A. Saldo awal', '', ...ACCOUNTS.map(a => data.opening[a]), data.opening.total]);
  for (const r of data.receipts) rows.push(['B. Penerimaan', r.label, ...ACCOUNTS.map(a => r.byAccount[a]), r.total]);
  rows.push(['B. Penerimaan', 'Total penerimaan', ...ACCOUNTS.map(a => data.totalReceipts.byAccount[a]), data.totalReceipts.total]);
  for (const r of data.payments) { rows.push(['C. Pengeluaran', r.label, ...ACCOUNTS.map(a => r.byAccount[a]), r.total]); for (const g of r.groups ?? []) rows.push(['C. Pengeluaran', `  ${g.group}`, ...ACCOUNTS.map(a => g.byAccount[a]), g.total]); }
  rows.push(['C. Pengeluaran', 'Total pengeluaran', ...ACCOUNTS.map(a => data.totalPayments.byAccount[a]), data.totalPayments.total]);
  rows.push(['D. Saldo akhir', '', ...ACCOUNTS.map(a => data.closing[a]), data.closing.total]);
  rows.push([], ['Tanggal', 'Jenis', 'Uraian', 'Outlet', 'Kas', 'Ke kas', 'Masuk', 'Keluar', 'Sumber', 'Referensi', 'Keterangan']);
  for (const l of data.lines) rows.push([l.date, CATEGORY_LABEL[l.category], l.label, l.outletName ?? '', CASH_ACCOUNTS[l.account], l.toAccount ? CASH_ACCOUNTS[l.toAccount] : '', signed(l) === 'in' ? l.amount : l.category === 'TRANSFER' ? l.amount : '', signed(l) === 'out' ? l.amount : '', l.source, l.reference, l.notes]);
  return '﻿' + rows.map(r => r.map(q).join(',')).join('\n');
}

const empty = { date: '', category: 'LOAN_IN' as ManualKind, account: 'BANK' as CashAccount, toAccount: 'PETTY' as CashAccount, outletId: '', itemName: '', amount: '', notes: '', reference: '', reason: '' };
type Draft = typeof empty & { id?: string; version?: number };
type Mode = 'in' | 'out' | 'transfer';
// Penerimaan and pengeluaran have their own form: each lists only its own kinds.
const MODE_KINDS: Record<Mode, ManualKind[]> = {
  in: (Object.keys(MANUAL_KINDS) as ManualKind[]).filter(k => RECEIPT_KINDS.includes(k)),
  out: (Object.keys(MANUAL_KINDS) as ManualKind[]).filter(k => k !== 'TRANSFER' && !RECEIPT_KINDS.includes(k)),
  transfer: ['TRANSFER'],
};
const MODE_TITLE: Record<Mode, string> = { in: 'Penerimaan', out: 'Pengeluaran', transfer: 'Transfer antar kas' };
const modeOf = (k: string): Mode => k === 'TRANSFER' ? 'transfer' : RECEIPT_KINDS.includes(k) ? 'in' : 'out';

export function CashFlowPage({ filter, onFilter, outlets, canEdit, refresh = 0 }: { filter: Filter; onFilter: (f: Filter) => void; outlets: OutletOption[]; canEdit: boolean; refresh?: number }) {
  const [category, setCategory] = useState('');
  // The list of transactions is long: closed until asked for (picking a kind in the report opens it).
  const [showLines, setShowLines] = useState(false);
  // Picking a kind also goes to that list, which is far below the report.
  const linesRef = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<object | null>(null);
  const pick = (c: string) => { setCategory(c); setShowLines(true); setJump({}); };
  const openDraft = (d: Draft) => { setNotice(''); setDraft(d); setUntouched(d); };
  const create = (mode: Mode) => { setFormError(''); openDraft({ ...empty, date: filter.endDate, category: MODE_KINDS[mode][0] }); };
  // The numbers stay on screen while other ones load, so they keep the filter they belong to.
  const [loaded, setLoaded] = useState<{ data: CashFlowData; query: string; startDate: string; endDate: string; category: string } | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(false), [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null), [untouched, setUntouched] = useState<Draft | null>(null), [busy, setBusy] = useState(false), [formError, setFormError] = useState(''), [notice, setNotice] = useState('');
  const [trail, setTrail] = useState<{ title: string; rows: any[] } | null>(null);
  const [remove, setRemove] = useState<Line | null>(null), [reason, setReason] = useState(''), [removeError, setRemoveError] = useState('');
  const [printing, setPrinting] = useState(false);
  const query = `?startDate=${filter.startDate}&endDate=${filter.endDate}${filter.outletIds ? `&outletIds=${filter.outletIds.join(',')}` : ''}${category ? `&category=${category}` : ''}`;
  useEffect(() => {
    let active = true; setLoading(true); setError('');
    financeGet(`${API}${query}`).then(d => { if (active) setLoaded({ data: d, query, startDate: filter.startDate, endDate: filter.endDate, category }); }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, revision, refresh]);
  const data = loaded?.data ?? null;
  const outdated = !!loaded && loaded.query !== query, stale = outdated || loading || !!error;
  useEffect(() => {
    if (!jump || !linesRef.current) return;
    linesRef.current.scrollIntoView({ block: 'start' }); linesRef.current.focus({ preventScroll: true });
    // Again once the new list is in: the panels above it can change height.
    if (!outdated || error) setJump(null);
  }, [jump, outdated, error]);
  const reload = () => setRevision(v => v + 1);
  const preset = (kind: 'day' | 'week' | 'month' | 'year') => { const [startDate, endDate] = periodRange(kind, filter.endDate); onFilter({ ...filter, startDate, endDate }); };

  const activePreset = (['day', 'week', 'month', 'year'] as const).find(k => { const [a, b] = periodRange(k, filter.endDate); return a === filter.startDate && b === filter.endDate; });

  const save = async () => {
    if (!draft) return;
    const amount = parseAmount(draft.amount);
    if (amount === null) { setFormError('Nominal tidak valid. Contoh: 2500000, 2.500.000, 2500000,50 atau 2500000.50.'); return; }
    setBusy(true); setFormError('');
    const body = { date: draft.date, category: draft.category, account: draft.account, toAccount: draft.category === 'TRANSFER' ? draft.toAccount : null, outletId: draft.outletId ? Number(draft.outletId) : null,
      itemName: draft.itemName, amount, notes: draft.notes, reference: draft.reference, ...(draft.id ? { version: draft.version, reason: draft.reason } : {}) };
    try {
      await financeWrite(draft.id ? `${API}/transactions/${draft.id}` : `${API}/transactions`, draft.id ? 'PUT' : 'POST', body);
      setNotice(draft.id ? 'Transaksi diubah.' : 'Transaksi disimpan.'); setDraft(null); reload();
    } catch (e) { setFormError(e instanceof Error ? e.message : 'Gagal menyimpan.'); }
    finally { setBusy(false); }
  };
  const confirmRemove = async () => {
    if (!remove) return;
    setBusy(true); setRemoveError('');
    try { await financeWrite(`${API}/transactions/${remove.id.slice(2)}`, 'DELETE', { version: remove.version, reason }); setNotice('Transaksi dihapus (riwayatnya tetap tersimpan).'); setRemove(null); reload(); }
    catch (e) { setRemoveError(e instanceof Error ? e.message : 'Gagal menghapus.'); }
    finally { setBusy(false); }
  };
  const askRemove = (l: Line) => { setReason(''); setRemoveError(''); setRemove(l); };
  const showHistory = async (line: Line) => {
    try { setTrail({ title: line.label, rows: await financeGet(`${API}/transactions/${line.id.slice(2)}/history`) }); } catch (e) { setNotice(e instanceof Error ? e.message : 'Riwayat gagal dimuat.'); }
  };
  const edit = (l: Line) => openDraft({ ...empty, id: l.id.slice(2), version: l.version, date: l.date, category: l.category as ManualKind, account: l.account, toAccount: l.toAccount ?? 'PETTY', outletId: l.outletId ? String(l.outletId) : '',
    itemName: l.itemName ?? '', amount: amountInput(l.amount), notes: l.notes, reference: l.reference, reason: '' });
  const exportCsv = () => {
    if (!data) return;
    const url = URL.createObjectURL(new Blob([cashFlowCsv(data, filter.startDate, filter.endDate)], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a'); a.href = url; a.download = `cash-flow-${filter.startDate}-${filter.endDate}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  // Transfers of the whole company (not the filtered list), so each row adds up.
  const net = data ? (data.transfers.byAccount ? Object.fromEntries(ACCOUNTS.map(a => [a, data.transfers.byAccount![a]])) as Record<CashAccount, string> : null) : null;

  return <>
    <Panel title="Periode & jenis" action={<div className="fn-actions">
      {(['day', 'week', 'month', 'year'] as const).map(k => <Button key={k} aria-pressed={activePreset === k} className={activePreset === k ? 'cf-preset-on' : ''} onClick={() => preset(k)}>{{ day: 'Harian', week: 'Mingguan', month: 'Bulanan', year: 'Tahunan' }[k]}</Button>)}
      <label className="fn-inline-field">Jenis<select className="hd-input" aria-label="Jenis transaksi" value={category} onChange={e => setCategory(e.target.value)}><option value="">Semua jenis</option>{Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <Button onClick={exportCsv} disabled={!data || stale}><Download size={14} />Export CSV</Button>
      <Button onClick={() => setPrinting(true)} disabled={!data || stale}><Printer size={14} />Cetak A4</Button>
      {canEdit && <>
        <Button variant="primary" onClick={() => create('in')}><Plus size={14} />Penerimaan</Button>
        <Button variant="primary" onClick={() => create('out')}><Plus size={14} />Pengeluaran</Button>
        <Button onClick={() => create('transfer')}><Plus size={14} />Transfer antar kas</Button>
      </>}
    </div>}>
      <p className="fn-section-note">Periode {periodText(filter)}. Harian/Mingguan/Bulanan/Tahunan memakai tanggal akhir filter. Saldo selalu untuk seluruh perusahaan; filter outlet dan jenis mempersempit daftar transaksi dan ringkasan per outlet.</p>
      {notice && <p className="fn-section-note" role="status">{notice}</p>}
    </Panel>

    <OpeningBalances refresh={refresh} canEdit={canEdit} onChanged={reload} defaultDate={filter.startDate} />

    <CashFlowStatus loading={loading || outdated && !error} error={error} wanted={filter} shown={loaded} onRetry={reload} />

    {data && <div className={`fn-workspace cf-results${stale ? ' is-stale' : ''}`} aria-busy={loading}>
      {!data.complete && <div className="fn-notice" role="status"><span className="fn-flag fn-flag--inline" aria-hidden="true" /><span>Sebagian data sumber belum masuk; yang belum ada dihitung Rp0. Lihat Dashboard untuk rinciannya.</span></div>}
      {!data.openingSetOn && <div className="fn-notice" role="status"><span>Saldo awal belum diisi: dihitung Rp0. Isi di bagian <strong>Saldo awal</strong> di atas.</span></div>}
      <section className="fn-kpis" aria-label="Ringkasan Cash Flow">
        <div><span>Saldo awal</span><strong>{formatMoney(data.opening.total)}</strong></div>
        <div><span>Total penerimaan</span><strong>{formatMoney(data.totalReceipts.total)}</strong></div>
        <div><span>Total pengeluaran</span><strong>{formatMoney(data.totalPayments.total)}</strong></div>
        <div><span>Saldo akhir</span><strong>{formatMoney(data.closing.total)}</strong></div>
      </section>

      <Panel title="Saldo per kas"><div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Kas</th><th className="fn-right">Saldo awal</th><th className="fn-right">Penerimaan</th><th className="fn-right">Pengeluaran</th><th className="fn-right">Transfer</th><th className="fn-right">Saldo akhir</th></tr></thead><tbody>
        {ACCOUNTS.map(a => <tr key={a}><th scope="row">{CASH_ACCOUNTS[a]}</th><td className="fn-money">{formatMoney(data.opening[a])}</td><td className="fn-money">{formatMoney(data.totalReceipts.byAccount[a])}</td><td className="fn-money">{formatMoney(data.totalPayments.byAccount[a])}</td><td className="fn-money">{net ? formatMoney(net[a]) : '—'}</td><td className="fn-money">{formatMoney(data.closing[a])}</td></tr>)}
        <tr className="fn-total-row"><th scope="row">Total</th><td className="fn-money">{formatMoney(data.opening.total)}</td><td className="fn-money">{formatMoney(data.totalReceipts.total)}</td><td className="fn-money">{formatMoney(data.totalPayments.total)}</td><td className="fn-money">Rp0</td><td className="fn-money">{formatMoney(data.closing.total)}</td></tr>
      </tbody></table></div></Panel>

      <Panel title="Laporan Cash Flow"><CashFlowStatement data={data} onPick={pick} onAdd={canEdit ? create : undefined} /></Panel>

      {data.salesInfo && <SalesInfoPanel info={data.salesInfo} />}
      {data.vendor !== undefined && <VendorInfoPanel info={data.vendor} />}
      {data.reference && <ReferencePanel reference={data.reference} canEdit={canEdit} onChanged={reload} defaultDate={filter.startDate} />}

      <Panel title="Per outlet"><div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet / unit</th><th className="fn-right">Penerimaan</th><th className="fn-right">Pengeluaran</th><th className="fn-right">Bersih</th></tr></thead><tbody>
        {data.byOutlet.map(o => <tr key={o.outletId ?? o.name}><th scope="row">{o.name}</th><td className="fn-money">{formatMoney(o.receipts)}</td><td className="fn-money">{formatMoney(o.payments)}</td><td className="fn-money">{formatMoney(o.net)}</td></tr>)}
        {!data.byOutlet.length && <tr><td colSpan={4}>Tidak ada transaksi pada filter ini.</td></tr>}
      </tbody></table></div></Panel>

      <div ref={linesRef} tabIndex={-1} className="cf-lines"><Panel title={`Transaksi${loaded?.category ? ` · ${CATEGORY_LABEL[loaded.category]}` : ''} (${data.lines.length})`} action={<div className="fn-actions">{category && <Button onClick={() => setCategory('')}>Tampilkan semua jenis</Button>}<Button aria-expanded={showLines} onClick={() => setShowLines(v => !v)}>{showLines ? 'Sembunyikan' : 'Tampilkan'}</Button></div>}>{!showLines ? <p className="fn-section-note fn-muted">Daftar {data.lines.length} transaksi disembunyikan. Klik <strong>Tampilkan</strong>, atau klik nama jenis di Laporan Cash Flow untuk melihat transaksinya saja.</p> : <><div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Tanggal</th><th>Jenis</th><th>Uraian</th><th>Outlet</th><th>Kas</th><th className="fn-right">Masuk</th><th className="fn-right">Keluar</th><th>Sumber</th><th>Referensi</th>{canEdit && <th>Aksi</th>}</tr></thead><tbody>
        {data.lines.slice(0, 1000).map(l => <tr key={l.id}><td>{dateText(l.date)}</td><td>{CATEGORY_LABEL[l.category]}</td><td className="fn-wrap">{l.label}{l.notes && <span className="fn-formula"> · {l.notes}</span>}</td><td>{l.outletName ?? '—'}</td>
          <td>{CASH_ACCOUNTS[l.account]}{l.toAccount ? ` → ${CASH_ACCOUNTS[l.toAccount]}` : ''}</td>
          <td className="fn-money">{signed(l) === 'in' || l.category === 'TRANSFER' ? formatMoney(l.amount) : ''}</td><td className="fn-money">{signed(l) === 'out' || l.category === 'TRANSFER' ? formatMoney(l.amount) : ''}</td>
          <td><span className={`fn-source${l.manual ? '' : ' fn-source--hd'}`}>{l.source}</span></td><td>{l.reference}</td>
          {canEdit && <td>{l.manual ? <div className="fn-actions"><Button variant="ghost" aria-label={`Ubah ${l.label}`} onClick={() => { setFormError(''); edit(l); }}><Pencil size={13} /></Button><Button variant="ghost" aria-label={`Hapus ${l.label}`} onClick={() => askRemove(l)}><Trash2 size={13} /></Button><Button variant="ghost" aria-label={`Riwayat ${l.label}`} onClick={() => showHistory(l)}><History size={13} /></Button></div> : <span className="fn-muted">otomatis</span>}</td>}
        </tr>)}
        {!data.lines.length && <tr><td colSpan={canEdit ? 10 : 9}>Tidak ada transaksi pada filter ini.</td></tr>}
      </tbody></table></div>{data.lines.length > 1000 && <p className="fn-muted fn-section-note">Menampilkan 1000 dari {data.lines.length} transaksi; export CSV untuk semuanya.</p>}</>}</Panel></div>
    </div>}

    {draft && <Modal title={`${draft.id ? 'Ubah' : 'Tambah'} ${MODE_TITLE[modeOf(draft.category)].toLowerCase()}`} dirty={JSON.stringify(draft) !== JSON.stringify(untouched)} busy={busy} onClose={() => setDraft(null)}>
      <form className="fn-form" onSubmit={e => { e.preventDefault(); void save(); }}>
        <p className="fn-muted">{{ in: 'Sales Income dan Other Income tidak diinput di sini: sudah diambil otomatis. Profit Income dan Sharing Profit dicatat di sini saat uangnya benar-benar diterima.', out: 'Expense/DC dan Pembelian Warehouse tidak diinput di sini: sudah diambil otomatis dari datanya.', transfer: 'Memindahkan saldo antar kas; bukan penerimaan atau pengeluaran.' }[modeOf(draft.category)]}</p>
        <div className="fn-form-grid">
          <label>Tanggal<input className="hd-input" type="date" required value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value })} /></label>
          {modeOf(draft.category) !== 'transfer' && <label>Jenis {MODE_TITLE[modeOf(draft.category)].toLowerCase()}<select className="hd-input" value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value as ManualKind })}>{MODE_KINDS[modeOf(draft.category)].map(k => <option key={k} value={k}>{MANUAL_KINDS[k]}</option>)}</select></label>}
          <label>{draft.category === 'TRANSFER' ? 'Dari kas' : RECEIPT_KINDS.includes(draft.category) ? 'Masuk ke kas' : 'Sumber dana'}<select className="hd-input" value={draft.account} onChange={e => setDraft({ ...draft, account: e.target.value as CashAccount })}>{ACCOUNTS.map(a => <option key={a} value={a}>{CASH_ACCOUNTS[a]}</option>)}</select></label>
          {draft.category === 'TRANSFER'
            ? <label>Ke kas<select className="hd-input" value={draft.toAccount} onChange={e => setDraft({ ...draft, toAccount: e.target.value as CashAccount })}>{ACCOUNTS.map(a => <option key={a} value={a}>{CASH_ACCOUNTS[a]}</option>)}</select></label>
            : <label>Outlet (opsional)<select className="hd-input" value={draft.outletId} onChange={e => setDraft({ ...draft, outletId: e.target.value })}><option value="">— Perusahaan —</option>{outlets.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
          {['ASSET_SALE', 'PARTNERSHIP_SALE', 'ASSET_PURCHASE'].includes(draft.category) && <label>{draft.category === 'PARTNERSHIP_SALE' ? 'Nama paket' : 'Nama aset'}<input className="hd-input" required value={draft.itemName} onChange={e => setDraft({ ...draft, itemName: e.target.value })} /></label>}
          <label>Nominal (Rp)<input className="hd-input" inputMode="decimal" required value={draft.amount} onChange={e => setDraft({ ...draft, amount: e.target.value })} placeholder="contoh 2.500.000 atau 2500000,50" /></label>
          <label>Referensi bukti<input className="hd-input" value={draft.reference} onChange={e => setDraft({ ...draft, reference: e.target.value })} /></label>
        </div>
        <label>Keterangan<textarea className="hd-input" value={draft.notes} onChange={e => setDraft({ ...draft, notes: e.target.value })} /></label>
        {draft.id && <label>Alasan perubahan<input className="hd-input" value={draft.reason} onChange={e => setDraft({ ...draft, reason: e.target.value })} /></label>}
        {formError && <p role="alert" className="fn-error">{formError}</p>}
        <div className="fn-actions fn-actions--end"><Button type="button" disabled={busy} onClick={() => setDraft(null)}>Batal</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan'}</Button></div>
      </form>
    </Modal>}

    {remove && <Modal title="Hapus transaksi Cash Flow?" busy={busy} onClose={() => setRemove(null)}>
      <p>{dateText(remove.date)} · {remove.label} · {formatMoney(remove.amount)}. Transaksi tidak dihitung lagi; riwayatnya tetap tersimpan.</p>
      <label className="fn-form">Alasan<input className="hd-input" value={reason} onChange={e => setReason(e.target.value)} /></label>
      {removeError && <StateMessage kind="error">Transaksi belum terhapus. {removeError}</StateMessage>}
      <div className="fn-actions fn-actions--end"><Button disabled={busy} onClick={() => setRemove(null)}>Batal</Button><Button variant="primary" disabled={busy} onClick={() => void confirmRemove()}>{busy ? 'Menghapus…' : 'Hapus'}</Button></div>
    </Modal>}

    {trail && <Modal title={`Riwayat · ${trail.title}`} onClose={() => setTrail(null)}><HistoryTable rows={trail.rows} /></Modal>}
    {printing && data && <PrintableCashFlow data={data} start={filter.startDate} end={filter.endDate} onClose={() => setPrinting(false)} />}
  </>;
}

const ACTION_LABEL: Record<string, string> = { CREATE: 'Dibuat', UPDATE: 'Diubah', DELETE: 'Dihapus' };
function HistoryTable({ rows }: { rows: any[] }) {
  const describe = (v: any) => v ? [v.date, v.category ? CATEGORY_LABEL[v.category] : null, v.account ? CASH_ACCOUNTS[v.account as CashAccount] : null, v.amount != null ? formatMoney(v.amount) : null, v.itemName, v.notes].filter(Boolean).join(' · ') : '—';
  if (!rows.length) return <StateMessage>Belum ada riwayat.</StateMessage>;
  return <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Waktu</th><th>Aksi</th><th>Oleh</th><th>Sebelum</th><th>Sesudah</th><th>Alasan</th></tr></thead><tbody>
    {rows.map(r => <tr key={r.id}><td>{new Date(r.at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })}</td><td>{ACTION_LABEL[r.action] ?? r.action}</td><td>{r.actorName}</td><td className="fn-wrap">{describe(r.before)}</td><td className="fn-wrap">{r.action === 'DELETE' ? '—' : describe(r.after)}</td><td className="fn-wrap">{r.reason}</td></tr>)}
  </tbody></table></div>;
}

// A. Saldo awal · B. Penerimaan · C. Pengeluaran · D. Saldo akhir, by kind of cash.
export function CashFlowStatement({ data, onPick, onAdd }: { data: CashFlowData; onPick?: (category: string) => void; onAdd?: (mode: 'in' | 'out') => void }) {
  const head = (title: string, mode: 'in' | 'out') => <tr className="fn-sharing-row"><th scope="row" colSpan={5}><span className="cf-section-head">{title}{onAdd && <Button variant="ghost" onClick={() => onAdd(mode)}><Plus size={13} />Tambah {mode === 'in' ? 'penerimaan' : 'pengeluaran'}</Button>}</span></th></tr>;
  const cells = (b: Record<CashAccount, string>, total: string) => <>{ACCOUNTS.map(a => <td key={a} className="fn-money">{formatMoney(b[a])}</td>)}<td className="fn-money">{formatMoney(total)}</td></>;
  const row = (r: Row) => <tr key={r.category}><td className="fn-wrap">{onPick ? <button type="button" className="fn-link" onClick={() => onPick(r.category)}>{r.label}</button> : r.label}{AUTO_NOTE[r.category] && <span className="fn-formula"> · {AUTO_NOTE[r.category]}</span>}</td>{cells(r.byAccount, r.total)}</tr>;
  return <div className="fn-table-wrap"><table className="fn-table cf-statement"><thead><tr><th>Uraian</th>{ACCOUNTS.map(a => <th key={a} className="fn-right">{CASH_ACCOUNTS[a]}</th>)}<th className="fn-right">Total</th></tr></thead><tbody>
    <tr className="fn-total-row"><th scope="row">A. Saldo awal{data.openingSetOn ? <span className="fn-formula"> · diisi per {dateText(data.openingSetOn)}</span> : <span className="fn-formula"> · belum diisi</span>}</th>{cells(data.opening, data.opening.total)}</tr>
    {head('B. Penerimaan', 'in')}
    {data.receipts.map(row)}
    <tr className="fn-total-row"><th scope="row">Total penerimaan</th>{cells(data.totalReceipts.byAccount, data.totalReceipts.total)}</tr>
    {head('C. Pengeluaran', 'out')}
    {data.payments.map(r => <React.Fragment key={r.category}>{row(r)}{(r.groups ?? []).map(g => <tr key={g.group}><td className="cf-indent">{g.group}</td>{cells(g.byAccount, g.total)}</tr>)}</React.Fragment>)}
    <tr className="fn-total-row"><th scope="row">Total pengeluaran</th>{cells(data.totalPayments.byAccount, data.totalPayments.total)}</tr>
    {data.transfers.count > 0 && <tr><td>Transfer antar kas ({data.transfers.count}) — memindahkan saldo, bukan penerimaan/pengeluaran</td><td colSpan={4} className="fn-money">{formatMoney(data.transfers.total)}</td></tr>}
    <tr className="fn-total-row"><th scope="row">D. Saldo akhir = A + B − C</th>{cells(data.closing, data.closing.total)}</tr>
  </tbody></table></div>;
}

// Which period the numbers below belong to: always said, and said loudly when
// they are not (yet) the ones of the filter.
export function CashFlowStatus({ loading, error, wanted, shown, onRetry }: { loading: boolean; error: string; wanted: { startDate: string; endDate: string }; shown: { startDate: string; endDate: string } | null; onRetry?: () => void }) {
  const range = periodText;
  const other = shown && range(shown) !== range(wanted);
  if (error) return <div className="fn-api-state"><StateMessage kind="error">Cash Flow {range(wanted)} gagal dimuat. {error} {!shown ? 'Belum ada angka yang bisa ditampilkan.' : other ? <strong>Angka di bawah masih periode {range(shown)}.</strong> : 'Angka di bawah adalah hasil muat sebelumnya, belum diperbarui.'}</StateMessage><Button onClick={onRetry}><RefreshCw size={14} />Coba lagi</Button></div>;
  return <p className="cf-status" role="status">{loading ? <><RefreshCw size={13} className="cf-spin" aria-hidden="true" /><span>Memuat {range(wanted)}…{other && <> Angka di bawah masih periode {range(shown)}.</>}</span></> : shown && <span>Angka seluruh perusahaan, {range(shown)}</span>}</p>;
}

export type Opening = { date: string; CASH: string; BANK: string; PETTY: string; notes: string };
type OpeningForm = Opening;
// The opening that a period starting on `start` uses: the last one on or before it.
export const openingFor = (rows: Opening[], start: string) => rows.filter(r => r.date <= start).sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
// The form for a date: the stored values when that date already has them, never blanks over them.
export function openingForm(rows: Opening[], date: string): OpeningForm {
  const row = rows.find(r => r.date === date);
  return row ? { date, CASH: amountInput(row.CASH), BANK: amountInput(row.BANK), PETTY: amountInput(row.PETTY), notes: row.notes ?? '' } : { date, CASH: '', BANK: '', PETTY: '', notes: '' };
}
// Every kind of cash must be filled in: a blank one is an error, not Rp0.
export function openingValues(form: OpeningForm): { values: Record<CashAccount, string> } | { error: string } {
  const values = {} as Record<CashAccount, string>;
  for (const a of ACCOUNTS) {
    if (!form[a].trim()) return { error: `${CASH_ACCOUNTS[a]} belum diisi. Isi 0 kalau memang kosong.` };
    const v = parseAmount(form[a]);
    if (v === null) return { error: `${CASH_ACCOUNTS[a]} tidak valid. Contoh: 2500000, 2.500.000 atau 2500000,50.` };
    values[a] = v;
  }
  return { values };
}
const sameOpening = (row: Opening, values: Record<CashAccount, string>, notes: string) => ACCOUNTS.every(a => amountInput(row[a]) === amountInput(values[a])) && (row.notes ?? '') === notes.trim();

function OpeningBalances({ canEdit, onChanged, defaultDate, refresh = 0 }: { refresh?: number; canEdit: boolean; onChanged: () => void; defaultDate: string }) {
  const [rows, setRows] = useState<Opening[] | null>(null), [loadError, setLoadError] = useState(''), [revision, setRevision] = useState(0);
  const [form, setForm] = useState<OpeningForm>(() => openingForm([], defaultDate)), [dirty, setDirty] = useState(false);
  // null: closed when this period has an opening, open when it still needs one.
  const [choice, setChoice] = useState<boolean | null>(null);
  const [error, setError] = useState(''), [done, setDone] = useState(''), [busy, setBusy] = useState(false);
  const [replace, setReplace] = useState<{ before: Opening; values: Record<CashAccount, string> } | null>(null);
  const formRef = useRef<HTMLFormElement>(null), focusForm = useRef(false);
  useEffect(() => { let active = true; setLoadError(''); financeGet(`${API}/openings`).then(d => { if (active) setRows(d); }).catch(e => { if (active) setLoadError(e.message); }); return () => { active = false; }; }, [revision, refresh]);
  const applied = rows ? openingFor(rows, defaultDate) : null;
  const open = choice ?? (canEdit && !!rows && !applied);
  // Untouched and not opened by hand: the form follows the period.
  useEffect(() => { if (rows && !dirty && choice === null) setForm(openingForm(rows, applied?.date ?? defaultDate)); }, [rows, defaultDate, choice]);
  useEffect(() => { if (open && focusForm.current) { focusForm.current = false; formRef.current?.querySelector<HTMLInputElement>('input[inputmode]')?.focus(); } });
  const editing = rows?.find(r => r.date === form.date);
  const type = (change: Partial<OpeningForm>) => { setForm({ ...form, ...change }); setDirty(true); setError(''); setDone(''); };
  const pickDate = (date: string) => {
    setError(''); setDone('');
    // Typed amounts are kept; the confirmation then shows what they replace.
    if (dirty) setForm({ ...form, date, notes: form.notes || (rows?.find(r => r.date === date)?.notes ?? '') });
    else setForm(openingForm(rows ?? [], date));
  };
  const startEdit = (date: string) => { setForm(openingForm(rows ?? [], date)); setDirty(false); setError(''); setDone(''); focusForm.current = true; setChoice(true); };
  const toggle = () => { if (open) { setChoice(false); return; } setDone(''); if (!canEdit || dirty) setChoice(true); else startEdit(applied?.date ?? defaultDate); };
  const cancel = () => { setForm(openingForm(rows ?? [], applied?.date ?? defaultDate)); setDirty(false); setError(''); setChoice(applied ? null : false); };
  const write = async (values: Record<CashAccount, string>) => {
    await financeWrite(`${API}/openings/${form.date}`, 'PUT', { ...values, notes: form.notes });
    setDone(`Saldo awal ${dateText(form.date)} disimpan.`); setReplace(null); setDirty(false); setChoice(null); setRevision(v => v + 1); onChanged();
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Gagal menyimpan.'); } finally { setBusy(false); }
  };
  const save = () => {
    const checked = openingValues(form);
    if ('error' in checked) { setError(checked.error); return; }
    void run(async () => {
      // Read again first: someone else may have filled this date in meanwhile.
      const latest: Opening[] = await financeGet(`${API}/openings`); setRows(latest);
      const before = latest.find(r => r.date === form.date);
      if (!before) return write(checked.values);
      if (sameOpening(before, checked.values, form.notes)) { setDirty(false); setChoice(null); setDone('Tidak ada yang berubah.'); return; }
      setReplace({ before, values: checked.values });
    });
  };
  const drop = async (date: string) => {
    if (!window.confirm(`Hapus saldo awal ${dateText(date)}?`)) return;
    setError(''); setDone('');
    try { await financeWrite(`${API}/openings/${date}`, 'DELETE'); if (form.date === date) { setForm(openingForm([], date)); setDirty(false); } setDone(`Saldo awal ${dateText(date)} dihapus.`); setRevision(v => v + 1); onChanged(); } catch (e) { setError(e instanceof Error ? e.message : 'Gagal menghapus.'); }
  };
  return <section className="hd-surface fn-panel" aria-labelledby="cf-opening-title">
    <div className={`cf-opening-bar${open ? ' is-open' : ''}`}>
      <h2 id="cf-opening-title">Saldo awal{applied && <span className="fn-formula"> per {dateText(applied.date)}</span>}</h2>
      {applied ? <dl>{ACCOUNTS.map(a => <div key={a}><dt>{CASH_ACCOUNTS[a]}</dt><dd>{formatMoney(applied[a])}</dd></div>)}</dl>
        : <p className="fn-muted">{rows ? `Belum ada saldo awal untuk periode yang mulai ${dateText(defaultDate)}.` : loadError ? '' : 'Memuat…'}</p>}
      {rows && <Button aria-expanded={open} aria-controls="cf-opening-body" onClick={toggle}>{open ? 'Tutup' : !canEdit ? 'Lihat semua' : applied ? <><Pencil size={13} />Ubah</> : 'Isi saldo awal'}</Button>}
    </div>
    {loadError && <div className="fn-section-note cf-opening-error"><StateMessage kind="error">Saldo awal gagal dimuat. {loadError}</StateMessage><Button onClick={() => setRevision(v => v + 1)}>Coba lagi</Button></div>}
    {done && <p className="fn-section-note" role="status">{done}</p>}
    {error && !replace && <div className="fn-section-note"><StateMessage kind="error">{error}</StateMessage></div>}
    {open && rows && <div id="cf-opening-body">
      <p className="fn-section-note">Saldo kas pada awal sebuah tanggal. Saldo awal periode mana pun = saldo awal terakhir sebelum/pada tanggal mulai, ditambah arus kas sejak tanggal itu. Saldo awal pada periode yang sudah ditutup tidak dapat diubah atau dihapus.</p>
      {canEdit && <form ref={formRef} className="fn-account-form cf-opening-form" aria-describedby="cf-opening-mode" noValidate onSubmit={e => { e.preventDefault(); if (!form.date) { setError('Tanggal saldo awal belum diisi.'); return; } save(); }}>
        <p id="cf-opening-mode" className="cf-opening-mode">{editing ? <><strong>Mengubah saldo awal {dateText(form.date)}.</strong> {dirty ? 'Nilai lama ditampilkan sebelum diganti.' : 'Kolom berisi nilai yang tersimpan.'}</> : <><strong>Saldo awal baru.</strong> Isi ketiga kas; isi 0 kalau memang kosong.</>}</p>
        <label>Per tanggal<input className="hd-input" type="date" required value={form.date} onChange={e => pickDate(e.target.value)} /></label>
        {ACCOUNTS.map(a => <label key={a}>{CASH_ACCOUNTS[a]} (Rp)<input className="hd-input" inputMode="decimal" required value={form[a]} onChange={e => type({ [a]: e.target.value })} /></label>)}
        <label className="cf-opening-notes">Keterangan (opsional)<input className="hd-input" maxLength={500} value={form.notes} onChange={e => type({ notes: e.target.value })} /></label>
        <div className="fn-actions fn-actions--end">{(dirty || applied) && <Button onClick={cancel}>Batal</Button>}<Button type="submit" variant="primary" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan saldo awal'}</Button></div>
      </form>}
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Per tanggal</th>{ACCOUNTS.map(a => <th key={a} className="fn-right">{CASH_ACCOUNTS[a]}</th>)}<th>Keterangan</th>{canEdit && <th>Aksi</th>}</tr></thead><tbody>
        {rows.map(r => <tr key={r.date}><th scope="row">{dateText(r.date)}</th>{ACCOUNTS.map(a => <td key={a} className="fn-money">{formatMoney(r[a])}</td>)}<td>{r.notes}</td>{canEdit && <td><div className="fn-actions"><Button variant="ghost" aria-label={`Ubah saldo awal ${dateText(r.date)}`} onClick={() => startEdit(r.date)}><Pencil size={13} /></Button><Button variant="ghost" aria-label={`Hapus saldo awal ${dateText(r.date)}`} onClick={() => void drop(r.date)}><Trash2 size={13} /></Button></div></td>}</tr>)}
        {!rows.length && <tr><td colSpan={canEdit ? 6 : 5}>Belum ada saldo awal.</td></tr>}
      </tbody></table></div>
    </div>}
    {replace && <Modal title={`Ganti saldo awal ${dateText(form.date)}?`} busy={busy} onClose={() => { setReplace(null); setError(''); }}>
      <p>Tanggal ini sudah punya saldo awal. Mengganti nilainya mengubah saldo semua periode sejak tanggal ini.</p>
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Kas</th><th className="fn-right">Tersimpan</th><th className="fn-right">Menjadi</th></tr></thead><tbody>
        {ACCOUNTS.map(a => { const changed = amountInput(replace.before[a]) !== amountInput(replace.values[a]); return <tr key={a}><th scope="row">{CASH_ACCOUNTS[a]}</th><td className="fn-money">{formatMoney(replace.before[a])}</td><td className="fn-money">{changed ? formatMoney(replace.values[a]) : <span className="fn-formula">tetap</span>}</td></tr>; })}
        {(replace.before.notes ?? '') !== form.notes.trim() && <tr><th scope="row">Keterangan</th><td className="fn-wrap">{replace.before.notes || '—'}</td><td className="fn-wrap">{form.notes.trim() || '—'}</td></tr>}
      </tbody></table></div>
      {error && <StateMessage kind="error">Saldo awal belum diganti. {error}</StateMessage>}
      <div className="fn-actions fn-actions--end"><Button disabled={busy} onClick={() => { setReplace(null); setError(''); }}>Batal</Button><Button variant="primary" disabled={busy} onClick={() => void run(() => write(replace.values))}>{busy ? 'Menyimpan…' : 'Ganti saldo awal'}</Button></div>
    </Modal>}
  </section>;
}

// Sales Income detail: what the HD Outlet reports say came in, and what did not come in as money.
function SalesInfoPanel({ info }: { info: SalesInfo }) {
  const row = (label: string, value: string, note = '') => <tr><th scope="row">{label}{note && <span className="fn-formula"> · {note}</span>}</th><td className="fn-money">{formatMoney(value)}</td></tr>;
  return <Panel title="Sales Income HD Outlet · rincian">
    <p className="fn-section-note">{info.reports} laporan harian HD Outlet pada periode ini. Yang dihitung sebagai uang masuk hanya QR, transfer dan tunai (termasuk tunai yang dipakai untuk pengeluaran outlet). Promo dan kekurangan setor hanya informasi.</p>
    <div className="fn-table-wrap"><table className="fn-table"><tbody>
      {row('Total pemasukan laporan (Sales Income P&L)', info.income)}
      {row('Masuk ke Cash on Bank', info.bank, 'QR + transfer')}
      {row('Masuk ke Cash on Hand', info.cash, `tunai disetor ${formatMoney(info.tunai)} + pengeluaran outlet ${formatMoney(info.outletExpense)}`)}
      <tr className="fn-sharing-row"><th scope="row" colSpan={2}>Tidak dihitung sebagai uang masuk</th></tr>
      {row('Promo', info.promo)}
      {row('Kekurangan setor (selisih kas)', info.shortage, 'negatif = kelebihan setor')}
      {Number(info.unbookedExpense) !== 0 && row('Pengeluaran outlet yang belum/tidak dipetakan ke DC', info.unbookedExpense, 'sudah dipotong dari tunai; tidak dicatat sebagai pengeluaran Cash Flow')}
      {info.withoutPayments > 0 && row(`Laporan tanpa rincian pembayaran (${info.withoutPayments})`, info.withoutPaymentsAmount, 'tidak dihitung sampai rinciannya ada')}
    </tbody></table></div>
  </Panel>;
}

function VendorInfoPanel({ info }: { info: VendorInfo | null }) {
  if (!info) return <Panel title="Pembelian Warehouse (vendor)"><p className="fn-section-note">Data pembelian Warehouse tidak tersedia; pembelian vendor belum masuk Cash Flow.</p></Panel>;
  if (!info.tempo.count && !info.unknownMethod.count) return null;
  return <Panel title="Pembelian Warehouse · belum dihitung">
    {info.tempo.count > 0 && <>
      <p className="fn-section-note">{info.tempo.count} pembelian Tempo ({formatMoney(info.tempo.amount)}) tidak dihitung: data Warehouse belum mencatat tanggal dan kas pembayarannya. Pelunasannya belum bisa dicatat di Cash Flow karena jenis transaksinya belum tersedia, jadi saldo akhir belum dikurangi pembayaran ini.</p>
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Tanggal beli</th><th>Kode</th><th>Vendor</th><th className="fn-right">Nominal</th></tr></thead><tbody>
        {info.tempo.items.map(t => <tr key={t.code}><td>{dateText(t.date)}</td><td>{t.code}</td><td>{t.vendor}</td><td className="fn-money">{formatMoney(t.amount)}</td></tr>)}
      </tbody></table></div>
    </>}
    {info.unknownMethod.count > 0 && <p className="fn-section-note">{info.unknownMethod.count} pembelian dengan metode bayar lain ({formatMoney(info.unknownMethod.amount)}) tidak dihitung.</p>}
  </Panel>;
}

// Profit Income and Sharing Profit: figures from the P&L, not money received.
function ReferencePanel({ reference, canEdit, onChanged, defaultDate }: { reference: Reference; canEdit: boolean; onChanged: () => void; defaultDate: string }) {
  const [form, setForm] = useState({ from: defaultDate, sharing1: '30', sharing2: '30' }), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const save = async () => {
    const p1 = Number(form.sharing1.replace(',', '.')), p2 = Number(form.sharing2.replace(',', '.'));
    if (![p1, p2].every(v => Number.isFinite(v) && v >= 0 && v <= 100)) { setError('Persen harus 0–100.'); return; }
    setBusy(true); setError('');
    try { await financeWrite(`${API}/sharing-rates`, 'PUT', { from: form.from, sharing1: p1, sharing2: p2 }); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Gagal menyimpan.'); } finally { setBusy(false); }
  };
  const drop = async (from: string) => {
    if (!window.confirm(`Hapus persen yang berlaku mulai ${dateText(from)}?`)) return;
    try { await financeWrite(`${API}/sharing-rates/${from}`, 'DELETE'); onChanged(); } catch (e) { setError(e instanceof Error ? e.message : 'Gagal menghapus.'); }
  };
  return <Panel title="Angka acuan · Profit Income & Sharing Profit">
    <p className="fn-section-note">Angka ini hasil perhitungan, bukan uang yang sudah diterima, dan tidak masuk saldo. Saat uangnya diterima, catat lewat <strong>Transaksi manual</strong> (jenis Profit Income / Sharing Profit diterima).</p>
    <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Uraian</th><th className="fn-right">Acuan</th><th className="fn-right">Sudah dicatat diterima</th></tr></thead><tbody>
      <tr><th scope="row">Profit Income<span className="fn-formula"> · penjualan Warehouse ke outlet − HPP</span></th><td className="fn-money">{formatMoney(reference.profitIncome)}</td><td className="fn-money">{formatMoney(reference.profitIncomeReceived)}</td></tr>
      {reference.sharing.map(s => <tr key={s.start}><th scope="row">Sharing Profit {periodText({ startDate: s.start, endDate: s.end })}<span className="fn-formula"> · EBITDA {formatMoney(s.ebitda)} × {s.sharing1}% + EBIT {formatMoney(s.ebit)} × {s.sharing2}%</span></th><td className="fn-money">{formatMoney(s.total)}</td><td /></tr>)}
      <tr className="fn-total-row"><th scope="row">Sharing Profit</th><td className="fn-money">{formatMoney(reference.sharingTotal)}</td><td className="fn-money">{formatMoney(reference.sharingReceived)}</td></tr>
    </tbody></table></div>
    <h3 className="fn-section-note">Persen Sharing Profit per tanggal berlaku</h3>
    <p className="fn-section-note">Persen berlaku mulai tanggalnya sampai ada persen baru, jadi periode sebelumnya tidak ikut berubah. Sebelum ada pengaturan: 30% / 30%. Ini hanya untuk Cash Flow; persen di Dashboard tetap diatur di Dashboard.</p>
    {canEdit && <form className="fn-account-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label>Berlaku mulai<input className="hd-input" type="date" required value={form.from} onChange={e => setForm({ ...form, from: e.target.value })} /></label>
      <label>Sharing Profit 1 (EBITDA) %<input className="hd-input" inputMode="decimal" required value={form.sharing1} onChange={e => setForm({ ...form, sharing1: e.target.value })} /></label>
      <label>Sharing Profit 2 (EBIT) %<input className="hd-input" inputMode="decimal" required value={form.sharing2} onChange={e => setForm({ ...form, sharing2: e.target.value })} /></label>
      <div className="fn-actions fn-actions--end"><Button type="submit" variant="primary" disabled={busy}>Simpan persen</Button></div>
    </form>}
    {error && <p role="alert" className="fn-section-note fn-error">{error}</p>}
    <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Berlaku mulai</th><th className="fn-right">SP1 (EBITDA)</th><th className="fn-right">SP2 (EBIT)</th>{canEdit && <th>Aksi</th>}</tr></thead><tbody>
      {reference.rates.map(r => <tr key={r.from}><th scope="row">{dateText(r.from)}</th><td className="fn-money">{r.sharing1}%</td><td className="fn-money">{r.sharing2}%</td>{canEdit && <td><Button variant="ghost" aria-label={`Hapus persen ${dateText(r.from)}`} onClick={() => void drop(r.from)}><Trash2 size={13} /></Button></td>}</tr>)}
      {!reference.rates.length && <tr><td colSpan={canEdit ? 4 : 3}>Belum ada; dipakai 30% / 30%.</td></tr>}
    </tbody></table></div>
  </Panel>;
}

const PRINT_CSS = `
  @media print {
    @page { size: A4 portrait; margin: 0; }
    html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; height: auto !important; overflow: visible !important; }
    body > *:not(.hd-print-root) { display: none !important; }
    .hd-print-root .no-print { display: none !important; }
    .hd-print-root, .hd-print-root .hd-print-backdrop, .hd-print-root .hd-print-dialog, .hd-print-root .hd-print-scroll { position: static !important; display: block !important; width: auto !important; max-width: none !important; height: auto !important; max-height: none !important; margin: 0 !important; padding: 0 !important; overflow: visible !important; background: none !important; border: 0 !important; box-shadow: none !important; }
    #printable-cash-flow { width: 210mm !important; margin: 0 !important; padding: 12mm !important; box-shadow: none !important; }
    #printable-cash-flow tr { break-inside: avoid; }
  }
  #printable-cash-flow { width: 210mm; max-width: 100%; box-sizing: border-box; margin: 0 auto; padding: 12mm; background: #fff; color: #0f172a; font-family: Inter, Arial, sans-serif; font-size: 8.5pt; box-shadow: 0 1px 6px rgba(15,23,42,.15); }
  #printable-cash-flow h1 { font-size: 14pt; margin: 0 0 1mm; }
  #printable-cash-flow .pc-meta { color: #475569; margin: 0 0 4mm; }
  #printable-cash-flow table { width: 100%; border-collapse: collapse; }
  #printable-cash-flow th, #printable-cash-flow td { border: 1px solid #cbd5e1; padding: 1mm 1.5mm; text-align: left; }
  #printable-cash-flow .fn-money, #printable-cash-flow .fn-right { text-align: right; white-space: nowrap; }
  #printable-cash-flow .fn-total-row th, #printable-cash-flow .fn-total-row td { font-weight: 700; background: #f8fafc; }
  #printable-cash-flow .fn-formula { display: none; }
  #printable-cash-flow .cf-indent { padding-left: 5mm; color: #475569; }
  #printable-cash-flow .fn-link { all: unset; }
`;
function PrintableCashFlow({ data, start, end, onClose }: { data: CashFlowData; start: string; end: string; onClose: () => void }) {
  useEffect(() => {
    const original = document.title;
    const before = () => { document.title = `Cash-Flow-${start}-${end}`; }, after = () => { document.title = original; };
    window.addEventListener('beforeprint', before); window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); document.title = original; };
  }, [start, end]);
  return createPortal(<div className="hd-print-root"><style>{PRINT_CSS}</style>
    <div className="hd-modal-backdrop hd-print-backdrop fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 overflow-y-auto" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="hd-print-dialog bg-white w-full max-w-4xl rounded-xl overflow-hidden flex flex-col max-h-[96vh]" role="dialog" aria-modal="true" aria-label="Preview cetak Cash Flow">
        <div className="no-print flex items-center justify-between gap-2 px-4 py-3 border-b border-[#E2E8F0]"><span className="text-sm font-bold">Preview cetak · A4 portrait</span>
          <div className="flex items-center gap-2"><button className="hd-button hd-button--primary" onClick={() => window.print()}><Printer className="w-3.5 h-3.5" /><span>Cetak</span></button><button className="hd-button hd-button--ghost hd-icon-button" aria-label="Tutup" onClick={onClose}><X className="w-4 h-4" /></button></div></div>
        <div className="hd-print-scroll overflow-auto p-4 bg-[#E2E8F0]/50"><div id="printable-cash-flow">
          <h1>Laporan Cash Flow</h1>
          <p className="pc-meta">Periode {start} s.d. {end} · Dicetak {new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })}</p>
          <CashFlowStatement data={data} />
        </div></div>
      </div>
    </div>
  </div>, document.body);
}
