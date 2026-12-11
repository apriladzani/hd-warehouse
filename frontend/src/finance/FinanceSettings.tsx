import React, { useEffect, useState } from 'react';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button, StateMessage } from '../components/common/UI.tsx';
import { Modal, Panel, Status } from './components.tsx';

const COGS_GROUPS = ['CRW', 'CSM', 'CPM'];
// HD Outlet expenses may book to any active code, grouped like the P&L.
export function accountOptions(accounts: Accounts['accounts']) {
  const active = accounts.filter(a => a.isActive);
  const sections: [string, Accounts['accounts']][] = [
    ['Distribution Cost (DC)', active.filter(a => a.classCode === 'DC')],
    ['Depreciation & Amortization (DA)', active.filter(a => a.classCode === 'DA')],
    ['Income (SI / OI / SH)', active.filter(a => a.classCode === 'CI' && !COGS_GROUPS.includes(a.groupCode))],
    ['COGS', active.filter(a => COGS_GROUPS.includes(a.groupCode))],
  ];
  return sections.filter(([, list]) => list.length).map(([label, list]) => <optgroup key={label} label={label}>{list.map(a => <option key={a.code} value={a.code}>{a.code} – {a.name}</option>)}</optgroup>);
}
import { financeGet, financeWrite } from './api.ts';
import { formatMoney, type AccountGroup, type Accounts, type Filter, type OutletOption } from './model.ts';

// Shape of GET /api/finance/v2/manage/hdoutlet (backend hdOutletOverview).
export type HdOutletOverview = {
  config: { enabled: boolean; host: string | null; keyConfigured: boolean; syncHour: number; syncDays: number };
  outlets: { hdOutletId: number; hdOutletName: string; outletId: number | null; outletName: string | null; matchedBy: 'auto' | 'finance' | null; reportCount: number }[];
  expenses: { key: string; name: string; status: 'pending' | 'mapped' | 'ignored'; accountCode: string | null; reportCount: number; amount: string }[];
  unmappedReports: { name: string; count: number }[];
  runs: { id: number; triggerType: string; startDate: string | null; endDate: string | null; startedAt: string; finishedAt: string | null; status: string; reportsFetched: number; created: number; updated: number; voided: number; skippedClosed: number; message: string | null }[];
};
const MANAGE = '/api/finance/v2/manage';
const time = (iso: string | null) => iso ? new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '—';
const RUN_STATUS: Record<string, string> = { success: 'Available', partial: 'Partial', failed: 'Missing', running: 'Partial' };
const TRIGGER: Record<string, string> = { manual: 'Sinkron sekarang', schedule: 'Terjadwal', mapping: 'Ubah mapping' };

// HD Outlet integration: status, "Sinkron sekarang" for the active period, sync
// log, outlet mapping (HD Outlet ↔ Warehouse) and the expense queue
// "Belum dipetakan" where Finance picks a cost code.
export function HdOutletSettings({ filter, accounts, outlets, onChanged }: { filter: Filter; accounts: Accounts | null; outlets: OutletOption[]; onChanged: () => void }) {
  const [data, setData] = useState<HdOutletOverview | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(''), [message, setMessage] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => { let active = true; financeGet(`${MANAGE}/hdoutlet`).then(d => { if (active) { setData(d); setError(''); } }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [revision]);
  const act = async (label: string, action: () => Promise<any>, describe: (result: any) => string) => {
    setBusy(label); setMessage(''); setError('');
    try { const result = await action(); setMessage(describe(result)); setRevision(v => v + 1); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Gagal.'); }
    finally { setBusy(''); }
  };
  const codes = accounts?.accounts ?? [];
  const pending = data?.expenses.filter(e => e.status === 'pending') ?? [];
  const sync = () => act('sync', () => financeWrite(`${MANAGE}/hdoutlet/sync`, 'POST', { startDate: filter.startDate, endDate: filter.endDate }).catch(e => { throw e; }), r =>
    `Sinkron ${r.status === 'success' ? 'berhasil' : r.status === 'partial' ? 'selesai sebagian' : 'gagal'}: ${r.reportsFetched} laporan · ${r.created} entri baru · ${r.updated} diperbarui · ${r.voided} dihapus.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`);
  const applied = (r: any) => `Mapping disimpan. ${r.created} entri baru, ${r.updated} diperbarui, ${r.voided} dihapus dari laporan yang sudah tersinkron.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`;

  return <>
    <Panel title="Integrasi HD Outlet" action={<div className="fn-actions"><Button onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} />Muat ulang</Button><Button variant="primary" disabled={!!busy || !data?.config.enabled} onClick={sync}>{busy === 'sync' ? 'Menyinkron…' : `Sinkron sekarang (${filter.startDate} — ${filter.endDate})`}</Button></div>}>
      {error && <div className="fn-section-note"><StateMessage kind="error">{error}</StateMessage></div>}
      {message && <p className="fn-section-note" role="status">{message}</p>}
      {data && <div className="fn-section-note"><dl className="fn-definition">
        <dt>Status</dt><dd><Status value={data.config.enabled ? 'Available' : 'Missing'} /> {data.config.enabled ? 'Aktif' : 'Nonaktif (OUTLET_FINANCE_API_ENABLED bukan true di .env backend)'}</dd>
        <dt>Server</dt><dd>{data.config.host ?? '— (OUTLET_FINANCE_API_BASE_URL belum diisi)'}</dd>
        <dt>API key</dt><dd>{data.config.keyConfigured ? 'Tersimpan di .env backend' : 'Belum diisi (OUTLET_FINANCE_API_TOKEN)'}</dd>
        <dt>Jadwal</dt><dd>Otomatis tiap malam pukul {String(data.config.syncHour).padStart(2, '0')}:00 WIB untuk {data.config.syncDays} hari terakhir</dd>
        <dt>Sinkron terakhir</dt><dd>{data.runs.find(r => r.triggerType !== 'mapping') ? `${time(data.runs.find(r => r.triggerType !== 'mapping')!.finishedAt)} · ${data.runs.find(r => r.triggerType !== 'mapping')!.status}` : 'Belum pernah'}</dd>
      </dl><p className="fn-muted">Data dari HD Outlet tidak dapat diedit di sini. Koreksi dilakukan di HD Outlet, lalu sinkron ulang. Sinkron ulang memperbarui data yang sama, tidak membuat data dobel.</p></div>}
      {!data && !error && <p className="fn-section-note">Memuat…</p>}
    </Panel>

    {data && <Panel title={`Pengeluaran belum dipetakan (${pending.length})`}>
      <p className="fn-section-note">Pengeluaran laporan harian yang belum punya kode biaya belum dihitung ke Distribution Cost. Pilih kodenya; laporan yang sudah tersinkron langsung dihitung ulang.</p>
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Pengeluaran HD Outlet</th><th>Status</th><th className="fn-right">Nilai tersinkron</th><th>Kode biaya</th><th></th></tr></thead><tbody>
        {data.expenses.map(e => <ExpenseRow key={e.key} expense={e} codes={codes} busy={!!busy} onSave={(status, accountCode) => act(`exp:${e.key}`, () => financeWrite(`${MANAGE}/hdoutlet/expenses/${encodeURIComponent(e.key)}`, 'PUT', { status, accountCode }), applied)} />)}
      </tbody></table></div>
    </Panel>}

    {data && <Panel title="Mapping outlet HD Outlet ↔ Warehouse">
      <p className="fn-section-note">Laporan outlet HD Outlet hanya dihitung setelah dipasangkan dengan outlet Warehouse. Pasangan bertanda <em>otomatis</em> dibuat dari nama yang persis sama — mohon dicek. Beberapa outlet HD Outlet boleh dipetakan ke satu outlet Warehouse (misalnya CSK 1 dan CSK 2 ke Cisalak); angkanya dijumlahkan.</p>
      {data.unmappedReports.length > 0 && <p className="fn-section-note fn-error">Laporan yang belum dihitung karena outletnya belum dipetakan: {data.unmappedReports.map(r => `${r.name} (${r.count})`).join(', ')}.</p>}
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet HD Outlet</th><th className="fn-right">Laporan</th><th>Outlet Warehouse</th><th>Keterangan</th></tr></thead><tbody>
        {data.outlets.map(o => <tr key={o.hdOutletId}><td>{o.hdOutletName}</td><td className="fn-right">{o.reportCount}</td>
          <td><select className="hd-input" value={o.outletId ?? ''} disabled={!!busy} onChange={e => act(`out:${o.hdOutletId}`, () => financeWrite(`${MANAGE}/hdoutlet/outlets/${o.hdOutletId}`, 'PUT', { outletId: e.target.value ? Number(e.target.value) : null }), applied)}>
            <option value="">— Belum dipetakan —</option>{outlets.filter(x => x.isActive !== false || x.id === o.outletId).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></td>
          <td>{o.outletId == null ? <Status value="Missing" /> : o.matchedBy === 'auto' ? <span className="fn-muted">otomatis (nama sama) — cek</span> : <span className="fn-muted">dipilih Finance</span>}<MergedWith names={data.outlets.filter(x => x.outletId === o.outletId && x.hdOutletId !== o.hdOutletId).map(x => x.hdOutletName)} show={o.outletId != null} /></td></tr>)}
        {!data.outlets.length && <tr><td colSpan={4}>Belum ada outlet dari HD Outlet. Jalankan sinkron pertama.</td></tr>}
      </tbody></table></div>
    </Panel>}

    {data && <Panel title="Log sinkron">
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Waktu</th><th>Pemicu</th><th>Periode</th><th>Status</th><th className="fn-right">Laporan</th><th className="fn-right">Baru / ubah / hapus</th><th>Pesan</th></tr></thead><tbody>
        {data.runs.map(r => <tr key={r.id}><td>{time(r.startedAt)}</td><td>{TRIGGER[r.triggerType] ?? r.triggerType}</td><td>{r.startDate ? `${r.startDate} — ${r.endDate}` : '—'}</td><td><Status value={RUN_STATUS[r.status] ?? 'Missing'} /> {r.status}</td><td className="fn-right">{r.reportsFetched}</td><td className="fn-right">{r.created} / {r.updated} / {r.voided}</td><td className="fn-wrap">{r.message ?? ''}</td></tr>)}
        {!data.runs.length && <tr><td colSpan={7}>Belum ada sinkron.</td></tr>}
      </tbody></table></div>
    </Panel>}
  </>;
}

// Shape of GET /api/finance/v2/manage/hdattendance (backend hdAttendanceOverview).
// The mapping select's value as the API takes it: an outlet id, "WAREHOUSE" or null.
export const hdaTargetValue = (value: string): number | 'WAREHOUSE' | null => value === 'WAREHOUSE' ? 'WAREHOUSE' : value ? Number(value) : null;
export type HdAttendanceOverview = {
  config: { enabled: boolean; host: string | null; keyConfigured: boolean; syncHour: number; syncDays: number; account: string };
  outlets: { hdaOutletId: number; hdaOutletName: string; outletId: number | null; warehouse?: boolean; outletName: string | null; matchedBy: 'auto' | 'finance' | null; recordCount: number }[];
  runs: { id: number; triggerType: string; startDate: string | null; endDate: string | null; startedAt: string; finishedAt: string | null; status: string; recordsFetched: number; created: number; updated: number; voided: number; skippedClosed: number; message: string | null }[];
};

// HD Attendance integration: salary (LC01) per outlet per day = attendance
// "present" × daily wage of the employee's position. Status, "Sinkron
// sekarang", outlet mapping and sync log.
export function HdAttendanceSettings({ filter, outlets, onChanged }: { filter: Filter; outlets: OutletOption[]; onChanged: () => void }) {
  const [data, setData] = useState<HdAttendanceOverview | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(''), [message, setMessage] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => { let active = true; financeGet(`${MANAGE}/hdattendance`).then(d => { if (active) { setData(d); setError(''); } }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [revision]);
  const act = async (label: string, action: () => Promise<any>, describe: (result: any) => string) => {
    setBusy(label); setMessage(''); setError('');
    try { const result = await action(); setMessage(describe(result)); setRevision(v => v + 1); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Gagal.'); }
    finally { setBusy(''); }
  };
  const sync = () => act('sync', () => financeWrite(`${MANAGE}/hdattendance/sync`, 'POST', { startDate: filter.startDate, endDate: filter.endDate }), r =>
    `Sinkron ${r.status === 'success' ? 'berhasil' : r.status === 'partial' ? 'selesai sebagian' : 'gagal'}: ${r.recordsFetched} absensi · ${r.created} entri gaji baru · ${r.updated} diperbarui · ${r.voided} dihapus.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`);
  const applied = (r: any) => `Mapping disimpan. ${r.created} entri gaji baru, ${r.updated} diperbarui, ${r.voided} dihapus.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`;
  const last = data?.runs.find(r => r.triggerType !== 'mapping');

  return <>
    <Panel title="Integrasi HD Attendance (gaji)" action={<div className="fn-actions"><Button onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} />Muat ulang</Button><Button variant="primary" disabled={!!busy || !data?.config.enabled} onClick={sync}>{busy === 'sync' ? 'Menyinkron…' : `Sinkron sekarang (${filter.startDate} — ${filter.endDate})`}</Button></div>}>
      {error && <div className="fn-section-note"><StateMessage kind="error">{error}</StateMessage></div>}
      {message && <p className="fn-section-note" role="status">{message}</p>}
      {data && <div className="fn-section-note"><dl className="fn-definition">
        <dt>Status</dt><dd><Status value={data.config.enabled ? 'Available' : 'Missing'} /> {data.config.enabled ? 'Aktif' : 'Nonaktif (HDATTENDANCE_API_ENABLED bukan true di .env backend)'}</dd>
        <dt>Server</dt><dd>{data.config.host ?? '— (HDATTENDANCE_API_BASE_URL belum diisi)'}</dd>
        <dt>API key</dt><dd>{data.config.keyConfigured ? 'Tersimpan di .env backend' : 'Belum diisi (HDATTENDANCE_API_KEY)'}</dd>
        <dt>Perhitungan</dt><dd>{data.config.account} Salary per outlet per hari = jumlah absensi “present” × upah harian posisi karyawan (juga yang belum check-out)</dd>
        <dt>Jadwal</dt><dd>Otomatis tiap malam pukul {String(data.config.syncHour).padStart(2, '0')}:00 WIB untuk {data.config.syncDays} hari terakhir</dd>
        <dt>Sinkron terakhir</dt><dd>{last ? `${time(last.finishedAt)} · ${last.status}` : 'Belum pernah'}</dd>
      </dl><p className="fn-muted">Gaji dari HD Attendance tidak dapat diedit di sini. Koreksi absensi atau posisi/upah di HD Attendance, lalu sinkron ulang. Sinkron ulang memperbarui gaji hari yang sama, tidak membuat data dobel.</p></div>}
      {!data && !error && <p className="fn-section-note">Memuat…</p>}
    </Panel>

    {data && <Panel title="Mapping outlet HD Attendance ↔ Warehouse">
      <p className="fn-section-note">Gaji outlet HD Attendance hanya dihitung setelah dipasangkan dengan outlet — atau dengan <strong>Warehouse</strong>, yang diperlakukan seperti outlet (gajinya masuk LC Warehouse). Pasangan bertanda <em>otomatis</em> dibuat dari nama yang sama (atau dari mapping HD Outlet dengan nama yang sama) — mohon dicek.</p>
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet HD Attendance</th><th className="fn-right">Absensi</th><th>Outlet / Warehouse</th><th>Keterangan</th></tr></thead><tbody>
        {data.outlets.map(o => <tr key={o.hdaOutletId}><td>{o.hdaOutletName}</td><td className="fn-right">{o.recordCount}</td>
          <td><select className="hd-input" aria-label={`Unit ${o.hdaOutletName}`} value={o.warehouse ? 'WAREHOUSE' : o.outletId ?? ''} disabled={!!busy} onChange={e => act(`out:${o.hdaOutletId}`, () => financeWrite(`${MANAGE}/hdattendance/outlets/${o.hdaOutletId}`, 'PUT', { outletId: hdaTargetValue(e.target.value) }), applied)}>
            <option value="">— Belum dipetakan —</option><option value="WAREHOUSE">Warehouse</option>{outlets.filter(x => x.isActive !== false || x.id === o.outletId).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></td>
          <td>{o.warehouse ? <><span className="fn-muted">dipilih Finance · gaji masuk Warehouse</span><MergedWith names={data.outlets.filter(x => x.warehouse && x.hdaOutletId !== o.hdaOutletId).map(x => x.hdaOutletName)} show /></> : o.outletId == null ? <Status value="Missing" /> : o.matchedBy === 'auto' ? <span className="fn-muted">otomatis — cek</span> : <span className="fn-muted">dipilih Finance</span>}<MergedWith names={data.outlets.filter(x => x.outletId === o.outletId && x.hdaOutletId !== o.hdaOutletId).map(x => x.hdaOutletName)} show={o.outletId != null} /></td></tr>)}
        {!data.outlets.length && <tr><td colSpan={4}>Belum ada outlet dari HD Attendance. Jalankan sinkron pertama.</td></tr>}
      </tbody></table></div>
    </Panel>}

    {data && <Panel title="Log sinkron HD Attendance">
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Waktu</th><th>Pemicu</th><th>Periode</th><th>Status</th><th className="fn-right">Absensi</th><th className="fn-right">Baru / ubah / hapus</th><th>Pesan</th></tr></thead><tbody>
        {data.runs.map(r => <tr key={r.id}><td>{time(r.startedAt)}</td><td>{TRIGGER[r.triggerType] ?? r.triggerType}</td><td>{r.startDate ? `${r.startDate} — ${r.endDate}` : '—'}</td><td><Status value={RUN_STATUS[r.status] ?? 'Missing'} /> {r.status}</td><td className="fn-right">{r.recordsFetched}</td><td className="fn-right">{r.created} / {r.updated} / {r.voided}</td><td className="fn-wrap">{r.message ?? ''}</td></tr>)}
        {!data.runs.length && <tr><td colSpan={7}>Belum ada sinkron.</td></tr>}
      </tbody></table></div>
    </Panel>}
  </>;
}

function ExpenseRow({ expense, codes, busy, onSave }: { expense: HdOutletOverview['expenses'][number]; codes: Accounts['accounts']; busy: boolean; onSave: (status: 'mapped' | 'ignored' | 'pending', accountCode: string | null) => void }) {
  const [code, setCode] = useState(expense.accountCode ?? '');
  useEffect(() => setCode(expense.accountCode ?? ''), [expense.accountCode]);
  return <tr><td>{expense.name} <span className="fn-muted">({expense.key})</span></td>
    <td>{expense.status === 'mapped' ? <Status value="Available" /> : expense.status === 'ignored' ? <span className="fn-muted">diabaikan</span> : <Status value="Partial" />}</td>
    <td className="fn-money">{formatMoney(expense.amount)} <span className="fn-muted">· {expense.reportCount} laporan</span></td>
    <td><select className="hd-input" value={code} disabled={busy} onChange={e => setCode(e.target.value)}><option value="">Pilih kode</option>{accountOptions(codes)}</select></td>
    <td><div className="fn-actions"><Button disabled={busy || !code || (expense.status === 'mapped' && code === expense.accountCode)} onClick={() => onSave('mapped', code)}>Simpan</Button>{expense.status !== 'ignored' && <Button variant="ghost" disabled={busy} title="Bukan biaya (tidak dihitung)" onClick={() => onSave('ignored', null)}>Abaikan</Button>}</div></td></tr>;
}

// Chart of accounts (master kode biaya): add a code to a group, rename, (de)activate.
export function AccountSettings({ accounts, canEdit, onChanged }: { accounts: Accounts | null; canEdit: boolean; onChanged: () => void }) {
  const [form, setForm] = useState({ groupCode: '', code: '', name: '' }), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ code: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<Accounts['accounts'][number] | null>(null);
  if (!accounts) return <Panel title="Master kode biaya"><p className="fn-section-note">Memuat…</p></Panel>;
  const extensible = accounts.groups.filter(g => g.extensible);
  // Dropdown sections: costs, income, COGS, in the order of the P&L.
  const sections: [string, AccountGroup[]][] = [
    ['Distribution Cost', extensible.filter(g => g.classCode === 'DC')],
    ['Income (SI / OI)', extensible.filter(g => g.classCode === 'CI' && !COGS_GROUPS.includes(g.code))],
    ['COGS', extensible.filter(g => COGS_GROUPS.includes(g.code))],
    ['Lainnya', extensible.filter(g => g.classCode !== 'DC' && g.classCode !== 'CI')],
  ];
  const nextCode = (group: string) => {
    const numbers = accounts.accounts.filter(a => a.groupCode === group && /^\d+$/.test(a.code.slice(group.length))).map(a => Number(a.code.slice(group.length)));
    return `${group}${String((numbers.length ? Math.max(...numbers) : 0) + 1).padStart(2, '0')}`;
  };
  const save = async (action: () => Promise<any>, after?: () => void) => {
    setBusy(true); setError('');
    try { await action(); after?.(); onChanged(); } catch (e) { setError(e instanceof Error ? e.message : 'Gagal.'); } finally { setBusy(false); }
  };
  const path = (code: string) => `${MANAGE}/accounts/${encodeURIComponent(code)}`;
  return <Panel title="Master kode biaya">
    {canEdit && <form className="fn-account-form" onSubmit={e => { e.preventDefault(); save(() => financeWrite(`${MANAGE}/accounts`, 'POST', form), () => setForm({ groupCode: form.groupCode, code: '', name: '' })); }}>
      <label>Klasifikasi<select className="hd-input" value={form.groupCode} onChange={e => setForm({ ...form, groupCode: e.target.value })}><option value="">Pilih</option>{sections.filter(([, list]) => list.length).map(([label, list]) => <optgroup key={label} label={label}>{list.map(g => <option key={g.code} value={g.code}>{g.code} – {g.name}</option>)}</optgroup>)}</select></label>
      <label>Kode baru<input className="hd-input" placeholder={form.groupCode ? nextCode(form.groupCode) : 'LC07'} value={form.code} onChange={e => setForm({ ...form, code: e.target.value.toUpperCase() })} /></label>
      <label>Nama<input className="hd-input" maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
      <Button type="submit" disabled={busy || !form.groupCode || !form.code || !form.name.trim()}><Plus size={14} />Tambah kode</Button>
    </form>}
    {canEdit && <p className="fn-section-note">Kode baru di SI atau COGS (contoh SI01, CRW01) diisi manual oleh Finance di halaman Commercial Income dan ikut dijumlah ke SI/COGS. Kode SI, SH, CRW, CSM, CPM tetap dari HD Outlet / Warehouse. Kode yang sudah dipakai entri tidak bisa dihapus, cukup nonaktifkan.</p>}
    {error && <p className="fn-section-note fn-error" role="alert">{error}</p>}
    <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Kelas</th><th>Klasifikasi</th><th>Kode</th><th>Nama</th><th>Input</th><th>Status</th>{canEdit && <th>Aksi</th>}</tr></thead><tbody>
      {accounts.accounts.map(a => <tr key={a.code} className={a.isActive ? undefined : 'fn-row-void'}><td>{a.classCode}</td><td>{a.groupCode} – {a.groupName}</td><th scope="row">{a.code}</th>
        <td>{editing?.code === a.code
          ? <form className="fn-actions" onSubmit={e => { e.preventDefault(); save(() => financeWrite(path(a.code), 'PATCH', { name: editing.name }), () => setEditing(null)); }}><input className="hd-input" aria-label={`Nama ${a.code}`} maxLength={100} autoFocus value={editing.name} onChange={e => setEditing({ code: a.code, name: e.target.value })} /><Button type="submit" disabled={busy || !editing.name.trim() || editing.name.trim() === a.name}>Simpan</Button><Button type="button" variant="ghost" onClick={() => setEditing(null)}>Batal</Button></form>
          : a.name}</td>
        <td>{a.code === 'LC01' ? 'Finance manual + HD Attendance API' : a.manual ? 'Finance manual' : a.groupCode === 'SI' || a.groupCode === 'SH' ? 'HD Outlet API' : 'Warehouse'}</td>
        <td>{canEdit && a.manual ? <Button variant="ghost" disabled={busy} onClick={() => save(() => financeWrite(path(a.code), 'PATCH', { isActive: !a.isActive }))}>{a.isActive ? 'Aktif · nonaktifkan' : 'Nonaktif · aktifkan'}</Button> : a.isActive ? 'Aktif' : 'Nonaktif'}</td>
        {canEdit && <td><div className="fn-actions">
          <Button variant="ghost" aria-label={`Ubah nama ${a.code}`} title="Ubah nama" disabled={busy} onClick={() => { setError(''); setEditing({ code: a.code, name: a.name }); }}><Pencil size={14} /></Button>
          {!a.builtIn && <Button variant="ghost" aria-label={`Hapus ${a.code}`} title="Hapus kode" disabled={busy} onClick={() => { setError(''); setRemoving(a); }}><Trash2 size={14} /></Button>}
        </div></td>}</tr>)}
    </tbody></table></div>
    {removing && <Modal title={`Hapus kode ${removing.code}?`} onClose={() => setRemoving(null)}>
      <p>Kode <strong>{removing.code} – {removing.name}</strong> ({removing.groupCode} – {removing.groupName}) akan dihapus dari master kode. Kode yang sudah dipakai entri atau mapping tidak bisa dihapus; nonaktifkan saja.</p>
      {error && <p className="fn-error" role="alert">{error}</p>}
      <div className="fn-actions fn-actions--end"><Button variant="ghost" onClick={() => setRemoving(null)}>Batal</Button><Button disabled={busy} onClick={() => save(() => financeWrite(path(removing.code), 'DELETE'), () => setRemoving(null))}><Trash2 size={14} />Hapus kode</Button></div>
    </Modal>}
  </Panel>;
}

// Several source outlets may book into one Warehouse outlet (CSK 1 and CSK 2 into Cisalak).
function MergedWith({ names, show }: { names: string[]; show: boolean }) {
  if (!show || !names.length) return null;
  return <span className="fn-muted" style={{ display: 'block' }}>digabung dengan {names.join(', ')}</span>;
}

// Shape of GET /api/finance/v2/manage/outlets (backend outletDisplayOverview).
export type OutletDisplay = { id: number; name: string; isActive: boolean; mergedInto: number | null; hdOutlet: string[]; hdAttendance: string[]; requestCount: number };
// Warehouse outlets shown in Finance: which are mapped (shown), and old ones
// merged into another outlet (Cisalak Pagi, Cisalak Malam → Cisalak).
export function OutletDisplaySettings({ onChanged, initial }: { onChanged: () => void; initial?: OutletDisplay[] }) {
  const [list, setList] = useState<OutletDisplay[] | null>(initial ?? null), [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(0), [revision, setRevision] = useState(0);
  useEffect(() => { if (initial) return; let active = true; financeGet(`${MANAGE}/outlets`).then(d => { if (active) { setList(d.outlets); setError(''); } }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [revision]);
  const anyMapped = list?.some(o => o.hdOutlet.length || o.hdAttendance.length) ?? false;
  const nameOf = (id: number | null) => list?.find(o => o.id === id)?.name ?? `Outlet #${id}`;
  const merge = async (outlet: OutletDisplay, target: string) => {
    setBusy(outlet.id); setError(''); setMessage('');
    try {
      await financeWrite(`${MANAGE}/outlets/${outlet.id}/merge`, 'PUT', { targetOutletId: target ? Number(target) : null });
      setMessage(target ? `${outlet.name} sekarang dihitung sebagai ${nameOf(Number(target))} di laporan Finance.` : `${outlet.name} tidak lagi digabung.`);
      setRevision(v => v + 1); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : 'Gagal.'); } finally { setBusy(0); }
  };
  const shown = (o: OutletDisplay) => o.mergedInto != null ? `Digabung ke ${nameOf(o.mergedInto)}` : !o.isActive ? 'Hanya bila ada data' : !anyMapped || o.hdOutlet.length || o.hdAttendance.length ? 'Tampil' : 'Hanya bila ada data';
  return <Panel title="Outlet di laporan Finance" action={<Button onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} />Muat ulang</Button>}>
    <p className="fn-section-note">Kolom outlet di laporan Finance hanya berisi outlet yang di-mapping ke HD Outlet / HD Attendance. Outlet lain (belum di-mapping atau nonaktif) hanya muncul kalau punya data pada periode itu, supaya total tetap sama dengan jumlah kolomnya. Outlet lama bisa <strong>digabung</strong> ke outlet lain: angkanya dihitung di outlet tujuan. Data Warehouse (request, stok) tidak berubah.</p>
    {error && <p className="fn-section-note fn-error" role="alert">{error}</p>}
    {message && <p className="fn-section-note" role="status">{message}</p>}
    {!list ? <p className="fn-section-note">Memuat…</p> : <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet Warehouse</th><th>Status</th><th>HD Outlet</th><th>HD Attendance</th><th className="fn-right">Request</th><th>Di laporan</th><th>Gabung ke</th></tr></thead><tbody>
      {list.map(o => <tr key={o.id} className={o.mergedInto != null ? 'fn-row-void' : undefined}><th scope="row">{o.name}</th><td>{o.isActive ? 'Aktif' : 'Nonaktif'}</td><td>{o.hdOutlet.join(', ') || '—'}</td><td>{o.hdAttendance.join(', ') || '—'}</td><td className="fn-right">{o.requestCount}</td><td>{shown(o)}</td>
        <td><select className="hd-input" aria-label={`Gabung ${o.name} ke`} value={o.mergedInto ?? ''} disabled={busy === o.id || list.some(x => x.mergedInto === o.id)} title={list.some(x => x.mergedInto === o.id) ? 'Outlet lain digabung ke outlet ini' : undefined} onChange={e => merge(o, e.target.value)}>
          <option value="">Tidak digabung</option>{list.filter(t => t.id !== o.id && t.mergedInto == null).map(t => <option key={t.id} value={t.id}>{t.name}{t.isActive ? '' : ' (nonaktif)'}</option>)}
        </select></td></tr>)}
    </tbody></table></div>}
  </Panel>;
}
