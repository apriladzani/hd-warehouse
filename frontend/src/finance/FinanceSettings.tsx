import React, { useEffect, useRef, useState } from 'react';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button, StateMessage } from '../components/common/UI.tsx';
import { Loading, Modal, Panel, Status } from './components.tsx';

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
import { formatMoney, periodText, runText, type AccountGroup, type Accounts, type Filter, type OutletOption } from './model.ts';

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
const RUN_STATUS: Record<string, string> = { success: 'Available', partial: 'Partial', failed: 'Error', running: 'Pending' };
const SAVING = 'Menyimpan dan menghitung ulang laporan yang sudah tersinkron…';
const TRIGGER: Record<string, string> = { manual: 'Sinkron sekarang', schedule: 'Terjadwal', mapping: 'Ubah mapping' };

// One settings panel's data. `refresh` is the page's Muat ulang (and every saved
// change); a failed reload keeps what was on screen and says so.
function useManaged<T>(path: string, refresh: number, initial: T | null = null) {
  const [data, setData] = useState<T | null>(initial), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => {
    if (initial) return;
    let active = true;
    financeGet(`${MANAGE}/${path}`).then(d => { if (active) { setData(d); setError(''); } }).catch(e => { if (active) setError(e instanceof Error ? e.message : 'Gagal dimuat.'); });
    return () => { active = false; };
  }, [path, refresh, revision]);
  return { data, error, retry: () => { setError(''); setRevision(v => v + 1); } };
}
function LoadState({ what, loaded, error, retry }: { what: string; loaded: boolean; error: string; retry: () => void }) {
  if (error) return <div className="fn-api-state fn-inset"><StateMessage kind="error">{what} gagal dimuat. {error}{loaded && ' Yang tampil di bawah adalah hasil muat sebelumnya.'}</StateMessage><Button onClick={retry}><RefreshCw size={14} />Coba lagi</Button></div>;
  return loaded ? null : <div className="fn-inset"><Loading label={`Memuat ${what}`} /></div>;
}

// Saving a change: the outcome is shown at the row it belongs to (`key`).
type Result = { key: string; kind: 'busy' | 'success' | 'partial' | 'error'; text: string };
function useAct(onChanged: () => void) {
  const [result, setResult] = useState<Result | null>(null);
  const act = async (key: string, wait: string, action: () => Promise<any>, describe: (result: any) => string) => {
    setResult({ key, kind: 'busy', text: wait });
    try {
      const r = await action();
      setResult({ key, kind: r?.status === 'failed' ? 'error' : r?.status === 'partial' ? 'partial' : 'success', text: describe(r) });
      onChanged();
    } catch (e) { setResult({ key, kind: 'error', text: e instanceof Error ? e.message : 'Gagal disimpan.' }); }
  };
  return { result, act, busy: result?.kind === 'busy' };
}
function ResultText({ result, at }: { result: Result | null; at: string }) {
  if (result?.key !== at) return null;
  return <p className={`fn-result fn-result--${result.kind}`} role={result.kind === 'error' ? 'alert' : 'status'}>{result.text}</p>;
}
const RowResult = ({ result, at, span }: { result: Result | null; at: string; span: number }) => result?.key === at ? <tr className="fn-row-result"><td colSpan={span}><ResultText result={result} at={at} /></td></tr> : null;

// A mapping select keeps the choice just made while it is being saved, instead of
// jumping back to the stored one.
function MapSelect({ value, disabled, label, onSave, children }: { value: string; disabled: boolean; label: string; onSave: (value: string) => Promise<void>; children: React.ReactNode }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return <select className="hd-input" aria-label={label} value={chosen ?? value} disabled={disabled} onChange={async e => { setChosen(e.target.value); await onSave(e.target.value); if (alive.current) setChosen(null); }}>{children}</select>;
}
const syncStatus = (status: string) => status === 'success' ? 'berhasil' : status === 'partial' ? 'selesai sebagian' : 'gagal';
const syncNote = (filter: Filter) => <p className="fn-muted">Tombol sinkron memakai periode filter Finance yang sedang aktif: <strong>{periodText(filter)}</strong>. Ganti periodenya lewat filter di halaman Finance lain.</p>;
type Run = { triggerType: string; finishedAt: string | null; startedAt: string; status: string };
const lastSync = (runs: Run[]) => { const run = runs.find(r => r.triggerType !== 'mapping'); return run ? <>{time(run.finishedAt ?? run.startedAt)} <Status value={RUN_STATUS[run.status] ?? 'Missing'} label={runText(run.status)} /></> : 'Belum pernah'; };
const configStatus = (enabled: boolean, name: string) => enabled ? <Status value="Available" label="Aktif" /> : <><Status value="Missing" label="Nonaktif" /> {name} bukan true di .env backend</>;

// HD Outlet integration: status, "Sinkron sekarang" for the active period, sync
// log, outlet mapping (HD Outlet ↔ Warehouse) and the expense queue
// "Belum dipetakan" where Finance picks a cost code.
export function HdOutletSettings({ filter, accounts, outlets, refresh = 0, onChanged }: { filter: Filter; accounts: Accounts | null; outlets: OutletOption[]; refresh?: number; onChanged: () => void }) {
  const { data, error, retry } = useManaged<HdOutletOverview>('hdoutlet', refresh);
  const { result, act, busy } = useAct(onChanged);
  const codes = accounts?.accounts ?? [];
  const pending = data?.expenses.filter(e => e.status === 'pending') ?? [];
  const sync = () => act('sync', `Menyinkron ${periodText(filter)}…`, () => financeWrite(`${MANAGE}/hdoutlet/sync`, 'POST', { startDate: filter.startDate, endDate: filter.endDate }), r =>
    `Sinkron ${syncStatus(r.status)}: ${r.reportsFetched} laporan · ${r.created} entri baru · ${r.updated} diperbarui · ${r.voided} dihapus.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`);
  const applied = (r: any) => `Mapping disimpan. ${r.created} entri baru, ${r.updated} diperbarui, ${r.voided} dihapus dari laporan yang sudah tersinkron.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`;

  return <>
    <Panel title="Integrasi HD Outlet" action={<Button variant="primary" disabled={busy || !data?.config.enabled} onClick={sync}>{busy && result?.key === 'sync' ? 'Menyinkron…' : `Sinkron sekarang (${periodText(filter)})`}</Button>}>
      <LoadState what="Integrasi HD Outlet" loaded={!!data} error={error} retry={retry} />
      <ResultText result={result} at="sync" />
      {data && <div className="fn-section-note"><dl className="fn-definition fn-definition--facts">
        <dt>Status</dt><dd>{configStatus(data.config.enabled, 'OUTLET_FINANCE_API_ENABLED')}</dd>
        <dt>Server</dt><dd>{data.config.host ?? '— (OUTLET_FINANCE_API_BASE_URL belum diisi)'}</dd>
        <dt>API key</dt><dd>{data.config.keyConfigured ? 'Tersimpan di .env backend' : 'Belum diisi (OUTLET_FINANCE_API_TOKEN)'}</dd>
        <dt>Jadwal</dt><dd>Otomatis tiap malam pukul {String(data.config.syncHour).padStart(2, '0')}:00 WIB untuk {data.config.syncDays} hari terakhir</dd>
        <dt>Sinkron terakhir</dt><dd>{lastSync(data.runs)}</dd>
      </dl>{syncNote(filter)}<p className="fn-muted">Data dari HD Outlet tidak dapat diedit di sini. Koreksi dilakukan di HD Outlet, lalu sinkron ulang. Sinkron ulang memperbarui data yang sama, tidak membuat data dobel.</p></div>}
    </Panel>

    {data && <Panel title={`Pengeluaran HD Outlet (${pending.length} belum dipetakan)`}>
      <p className="fn-section-note">Pengeluaran laporan harian yang belum punya kode biaya belum dihitung ke Distribution Cost. Pilih kodenya; laporan yang sudah tersinkron langsung dihitung ulang.</p>
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Pengeluaran HD Outlet</th><th>Status</th><th className="fn-right">Nilai tersinkron</th><th>Kode biaya</th><th>Aksi</th></tr></thead><tbody>
        {data.expenses.map(e => <ExpenseRow key={e.key} expense={e} codes={codes} busy={busy} result={result} onSave={(status, accountCode) => act(`exp:${e.key}`, SAVING, () => financeWrite(`${MANAGE}/hdoutlet/expenses/${encodeURIComponent(e.key)}`, 'PUT', { status, accountCode }), applied)} />)}
        {!data.expenses.length && <tr><td colSpan={5}>Belum ada pengeluaran dari HD Outlet.</td></tr>}
      </tbody></table></div>
    </Panel>}

    {data && <Panel title="Mapping outlet HD Outlet ↔ Warehouse">
      <p className="fn-section-note">Laporan outlet HD Outlet hanya dihitung setelah dipasangkan dengan outlet Warehouse. Pasangan bertanda <em>otomatis</em> dibuat dari nama yang persis sama — mohon dicek. Beberapa outlet HD Outlet boleh dipetakan ke satu outlet Warehouse (misalnya CSK 1 dan CSK 2 ke Cisalak); angkanya dijumlahkan.</p>
      {data.unmappedReports.length > 0 && <p className="fn-section-note fn-error">Laporan yang belum dihitung karena outletnya belum dipetakan: {data.unmappedReports.map(r => `${r.name} (${r.count})`).join(', ')}.</p>}
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet HD Outlet</th><th className="fn-right">Laporan</th><th>Outlet Warehouse</th><th>Keterangan</th></tr></thead><tbody>
        {data.outlets.map(o => <React.Fragment key={o.hdOutletId}><tr><td>{o.hdOutletName}</td><td className="fn-right">{o.reportCount}</td>
          <td><MapSelect label={`Outlet Warehouse untuk ${o.hdOutletName}`} value={String(o.outletId ?? '')} disabled={busy} onSave={value => act(`out:${o.hdOutletId}`, SAVING, () => financeWrite(`${MANAGE}/hdoutlet/outlets/${o.hdOutletId}`, 'PUT', { outletId: value ? Number(value) : null }), applied)}>
            <option value="">— Belum dipetakan —</option>{outlets.filter(x => x.isActive !== false || x.id === o.outletId).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</MapSelect></td>
          <td>{o.outletId == null ? <Status value="Missing" label="Belum dipetakan" /> : o.matchedBy === 'auto' ? <span className="fn-muted">otomatis (nama sama) — cek</span> : <span className="fn-muted">dipilih Finance</span>}<MergedWith names={data.outlets.filter(x => x.outletId === o.outletId && x.hdOutletId !== o.hdOutletId).map(x => x.hdOutletName)} show={o.outletId != null} /></td></tr><RowResult result={result} at={`out:${o.hdOutletId}`} span={4} /></React.Fragment>)}
        {!data.outlets.length && <tr><td colSpan={4}>Belum ada outlet dari HD Outlet. Jalankan sinkron pertama.</td></tr>}
      </tbody></table></div>
    </Panel>}

    {data && <Panel title="Log sinkron">
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Waktu</th><th>Pemicu</th><th>Periode</th><th>Status</th><th className="fn-right">Laporan</th><th className="fn-right">Baru / ubah / hapus</th><th>Pesan</th></tr></thead><tbody>
        {data.runs.map(r => <tr key={r.id}><td>{time(r.startedAt)}</td><td>{TRIGGER[r.triggerType] ?? r.triggerType}</td><td>{r.startDate ? periodText({ startDate: r.startDate, endDate: r.endDate ?? r.startDate }) : '—'}</td><td><Status value={RUN_STATUS[r.status] ?? 'Missing'} label={runText(r.status)} /></td><td className="fn-right">{r.reportsFetched}</td><td className="fn-right">{r.created} / {r.updated} / {r.voided}</td><td className="fn-wrap">{r.message ?? ''}</td></tr>)}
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
export function HdAttendanceSettings({ filter, outlets, refresh = 0, onChanged }: { filter: Filter; outlets: OutletOption[]; refresh?: number; onChanged: () => void }) {
  const { data, error, retry } = useManaged<HdAttendanceOverview>('hdattendance', refresh);
  const { result, act, busy } = useAct(onChanged);
  const sync = () => act('sync', `Menyinkron ${periodText(filter)}…`, () => financeWrite(`${MANAGE}/hdattendance/sync`, 'POST', { startDate: filter.startDate, endDate: filter.endDate }), r =>
    `Sinkron ${syncStatus(r.status)}: ${r.recordsFetched} absensi · ${r.created} entri gaji baru · ${r.updated} diperbarui · ${r.voided} dihapus.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`);
  const applied = (r: any) => `Mapping disimpan. ${r.created} entri gaji baru, ${r.updated} diperbarui, ${r.voided} dihapus.${r.messages?.length ? ' ' + r.messages.join(' ') : ''}`;

  return <>
    <Panel title="Integrasi HD Attendance (gaji)" action={<Button variant="primary" disabled={busy || !data?.config.enabled} onClick={sync}>{busy && result?.key === 'sync' ? 'Menyinkron…' : `Sinkron sekarang (${periodText(filter)})`}</Button>}>
      <LoadState what="Integrasi HD Attendance" loaded={!!data} error={error} retry={retry} />
      <ResultText result={result} at="sync" />
      {data && <div className="fn-section-note"><dl className="fn-definition fn-definition--facts">
        <dt>Status</dt><dd>{configStatus(data.config.enabled, 'HDATTENDANCE_API_ENABLED')}</dd>
        <dt>Server</dt><dd>{data.config.host ?? '— (HDATTENDANCE_API_BASE_URL belum diisi)'}</dd>
        <dt>API key</dt><dd>{data.config.keyConfigured ? 'Tersimpan di .env backend' : 'Belum diisi (HDATTENDANCE_API_KEY)'}</dd>
        <dt>Perhitungan</dt><dd>{data.config.account} Salary per outlet per hari = jumlah absensi “present” × upah harian posisi karyawan (juga yang belum check-out)</dd>
        <dt>Jadwal</dt><dd>Otomatis tiap malam pukul {String(data.config.syncHour).padStart(2, '0')}:00 WIB untuk {data.config.syncDays} hari terakhir</dd>
        <dt>Sinkron terakhir</dt><dd>{lastSync(data.runs)}</dd>
      </dl>{syncNote(filter)}<p className="fn-muted">Gaji dari HD Attendance tidak dapat diedit di sini. Koreksi absensi atau posisi/upah di HD Attendance, lalu sinkron ulang. Sinkron ulang memperbarui gaji hari yang sama, tidak membuat data dobel.</p></div>}
    </Panel>

    {data && <Panel title="Mapping outlet HD Attendance ↔ Warehouse">
      <p className="fn-section-note">Gaji outlet HD Attendance hanya dihitung setelah dipasangkan dengan outlet — atau dengan <strong>Warehouse</strong>, yang diperlakukan seperti outlet (gajinya masuk LC Warehouse). Pasangan bertanda <em>otomatis</em> dibuat dari nama yang sama (atau dari mapping HD Outlet dengan nama yang sama) — mohon dicek.</p>
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet HD Attendance</th><th className="fn-right">Absensi</th><th>Outlet / Warehouse</th><th>Keterangan</th></tr></thead><tbody>
        {data.outlets.map(o => <React.Fragment key={o.hdaOutletId}><tr><td>{o.hdaOutletName}</td><td className="fn-right">{o.recordCount}</td>
          <td><MapSelect label={`Unit ${o.hdaOutletName}`} value={o.warehouse ? 'WAREHOUSE' : String(o.outletId ?? '')} disabled={busy} onSave={value => act(`out:${o.hdaOutletId}`, SAVING, () => financeWrite(`${MANAGE}/hdattendance/outlets/${o.hdaOutletId}`, 'PUT', { outletId: hdaTargetValue(value) }), applied)}>
            <option value="">— Belum dipetakan —</option><option value="WAREHOUSE">Warehouse</option>{outlets.filter(x => x.isActive !== false || x.id === o.outletId).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</MapSelect></td>
          <td>{o.warehouse ? <><span className="fn-muted">dipilih Finance · gaji masuk Warehouse</span><MergedWith names={data.outlets.filter(x => x.warehouse && x.hdaOutletId !== o.hdaOutletId).map(x => x.hdaOutletName)} show /></> : o.outletId == null ? <Status value="Missing" label="Belum dipetakan" /> : o.matchedBy === 'auto' ? <span className="fn-muted">otomatis — cek</span> : <span className="fn-muted">dipilih Finance</span>}<MergedWith names={data.outlets.filter(x => x.outletId === o.outletId && x.hdaOutletId !== o.hdaOutletId).map(x => x.hdaOutletName)} show={o.outletId != null} /></td></tr><RowResult result={result} at={`out:${o.hdaOutletId}`} span={4} /></React.Fragment>)}
        {!data.outlets.length && <tr><td colSpan={4}>Belum ada outlet dari HD Attendance. Jalankan sinkron pertama.</td></tr>}
      </tbody></table></div>
    </Panel>}

    {data && <Panel title="Log sinkron HD Attendance">
      <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Waktu</th><th>Pemicu</th><th>Periode</th><th>Status</th><th className="fn-right">Absensi</th><th className="fn-right">Baru / ubah / hapus</th><th>Pesan</th></tr></thead><tbody>
        {data.runs.map(r => <tr key={r.id}><td>{time(r.startedAt)}</td><td>{TRIGGER[r.triggerType] ?? r.triggerType}</td><td>{r.startDate ? periodText({ startDate: r.startDate, endDate: r.endDate ?? r.startDate }) : '—'}</td><td><Status value={RUN_STATUS[r.status] ?? 'Missing'} label={runText(r.status)} /></td><td className="fn-right">{r.recordsFetched}</td><td className="fn-right">{r.created} / {r.updated} / {r.voided}</td><td className="fn-wrap">{r.message ?? ''}</td></tr>)}
        {!data.runs.length && <tr><td colSpan={7}>Belum ada sinkron.</td></tr>}
      </tbody></table></div>
    </Panel>}
  </>;
}

function ExpenseRow({ expense, codes, busy, result, onSave }: { expense: HdOutletOverview['expenses'][number]; codes: Accounts['accounts']; busy: boolean; result: Result | null; onSave: (status: 'mapped' | 'ignored' | 'pending', accountCode: string | null) => void }) {
  const [code, setCode] = useState(expense.accountCode ?? '');
  useEffect(() => setCode(expense.accountCode ?? ''), [expense.accountCode]);
  return <><tr><td>{expense.name} <span className="fn-muted">({expense.key})</span></td>
    <td>{expense.status === 'mapped' ? <Status value="Available" label="Dipetakan" /> : expense.status === 'ignored' ? <Status value="Ignored" label="Diabaikan" /> : <Status value="Missing" label="Belum dipetakan" />}</td>
    <td className="fn-money">{formatMoney(expense.amount)} <span className="fn-muted">· {expense.reportCount} laporan</span></td>
    <td><select className="hd-input" aria-label={`Kode biaya untuk ${expense.name}`} value={code} disabled={busy} onChange={e => setCode(e.target.value)}><option value="">Pilih kode</option>{accountOptions(codes)}</select></td>
    <td><div className="fn-actions"><Button disabled={busy || !code || (expense.status === 'mapped' && code === expense.accountCode)} onClick={() => onSave('mapped', code)}>Simpan</Button>{expense.status !== 'ignored' && <Button variant="ghost" disabled={busy} title="Bukan biaya (tidak dihitung)" onClick={() => onSave('ignored', null)}>Abaikan</Button>}</div></td></tr><RowResult result={result} at={`exp:${expense.key}`} span={5} /></>;
}

// Chart of accounts (master kode biaya): add a code to a group, rename, (de)activate.
export function AccountSettings({ accounts, loadError = null, onRetry, canEdit, onChanged }: { accounts: Accounts | null; loadError?: string | null; onRetry?: () => void; canEdit: boolean; onChanged: () => void }) {
  const [form, setForm] = useState({ groupCode: '', code: '', name: '' }), [error, setError] = useState<{ at: string; text: string } | null>(null), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ code: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<Accounts['accounts'][number] | null>(null);
  const loadState = <LoadState what="Master kode biaya" loaded={!!accounts} error={loadError ?? ''} retry={onRetry ?? onChanged} />;
  if (!accounts) return <Panel title="Master kode biaya">{loadState}</Panel>;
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
  // `at`: where the error belongs — the form, a code's row, or the delete window.
  const save = async (at: string, action: () => Promise<any>, after?: () => void) => {
    setBusy(true); setError(null);
    try { await action(); after?.(); onChanged(); } catch (e) { setError({ at, text: e instanceof Error ? e.message : 'Gagal disimpan.' }); } finally { setBusy(false); }
  };
  const errorAt = (at: string) => error?.at === at && <p className="fn-result fn-result--error" role="alert">{error.text}</p>;
  const path = (code: string) => `${MANAGE}/accounts/${encodeURIComponent(code)}`;
  return <Panel title="Master kode biaya">
    {loadState}
    {canEdit && <form className="fn-account-form" onSubmit={e => { e.preventDefault(); save('form', () => financeWrite(`${MANAGE}/accounts`, 'POST', form), () => setForm({ groupCode: form.groupCode, code: '', name: '' })); }}>
      <label>Klasifikasi<select className="hd-input" value={form.groupCode} onChange={e => setForm({ ...form, groupCode: e.target.value })}><option value="">Pilih</option>{sections.filter(([, list]) => list.length).map(([label, list]) => <optgroup key={label} label={label}>{list.map(g => <option key={g.code} value={g.code}>{g.code} – {g.name}</option>)}</optgroup>)}</select></label>
      <label>Kode baru<input className="hd-input" placeholder={form.groupCode ? nextCode(form.groupCode) : 'LC07'} value={form.code} onChange={e => setForm({ ...form, code: e.target.value.toUpperCase() })} /></label>
      <label>Nama<input className="hd-input" maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
      <Button type="submit" disabled={busy || !form.groupCode || !form.code || !form.name.trim()}><Plus size={14} />Tambah kode</Button>
      {errorAt('form')}
    </form>}
    {canEdit && <p className="fn-section-note">Kode baru di SI atau COGS (contoh SI01, CRW01) diisi manual oleh Finance di halaman Commercial Income dan ikut dijumlah ke SI/COGS. Kode SI, SH, CRW, CSM, CPM tetap dari HD Outlet / Warehouse. Kode yang sudah dipakai entri tidak bisa dihapus, cukup nonaktifkan.</p>}
    <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Kelas</th><th>Klasifikasi</th><th>Kode</th><th>Nama</th><th>Input</th><th>Status</th>{canEdit && <th>Aksi</th>}</tr></thead><tbody>
      {accounts.accounts.map(a => <tr key={a.code} className={a.isActive ? undefined : 'fn-row-void'}><td>{a.classCode}</td><td>{a.groupCode} – {a.groupName}</td><th scope="row">{a.code}</th>
        <td>{editing?.code === a.code
          ? <form className="fn-actions" onSubmit={e => { e.preventDefault(); save(a.code, () => financeWrite(path(a.code), 'PATCH', { name: editing.name }), () => setEditing(null)); }}><input className="hd-input" aria-label={`Nama ${a.code}`} maxLength={100} autoFocus value={editing.name} onChange={e => setEditing({ code: a.code, name: e.target.value })} /><Button type="submit" disabled={busy || !editing.name.trim() || editing.name.trim() === a.name}>Simpan</Button><Button type="button" variant="ghost" onClick={() => { setEditing(null); setError(null); }}>Batal</Button></form>
          : a.name}{errorAt(a.code)}</td>
        <td>{a.code === 'LC01' ? 'Finance manual + HD Attendance API' : a.manual ? 'Finance manual' : a.groupCode === 'SI' || a.groupCode === 'SH' ? 'HD Outlet API' : 'Warehouse'}</td>
        <td>{canEdit && a.manual ? <Button variant="ghost" disabled={busy} onClick={() => save(a.code, () => financeWrite(path(a.code), 'PATCH', { isActive: !a.isActive }))}>{a.isActive ? 'Aktif · nonaktifkan' : 'Nonaktif · aktifkan'}</Button> : a.isActive ? 'Aktif' : 'Nonaktif'}</td>
        {canEdit && <td><div className="fn-actions">
          <Button variant="ghost" aria-label={`Ubah nama ${a.code}`} title="Ubah nama" disabled={busy} onClick={() => { setError(null); setEditing({ code: a.code, name: a.name }); }}><Pencil size={14} /></Button>
          {!a.builtIn && <Button variant="ghost" aria-label={`Hapus ${a.code}`} title="Hapus kode" disabled={busy} onClick={() => { setError(null); setRemoving(a); }}><Trash2 size={14} /></Button>}
        </div></td>}</tr>)}
    </tbody></table></div>
    {removing && <Modal title={`Hapus kode ${removing.code}?`} busy={busy} onClose={() => setRemoving(null)}>
      <p>Kode <strong>{removing.code} – {removing.name}</strong> ({removing.groupCode} – {removing.groupName}) akan dihapus dari master kode. Kode yang sudah dipakai entri atau mapping tidak bisa dihapus; nonaktifkan saja.</p>
      {errorAt('remove')}
      <div className="fn-actions fn-actions--end"><Button disabled={busy} onClick={() => setRemoving(null)}>Batal</Button><Button variant="primary" disabled={busy} onClick={() => save('remove', () => financeWrite(path(removing.code), 'DELETE'), () => setRemoving(null))}><Trash2 size={14} />{busy ? 'Menghapus…' : 'Hapus kode'}</Button></div>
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
export function OutletDisplaySettings({ onChanged, refresh = 0, initial }: { onChanged: () => void; refresh?: number; initial?: OutletDisplay[] }) {
  const { data, error, retry } = useManaged<{ outlets: OutletDisplay[] }>('outlets', refresh, initial ? { outlets: initial } : null);
  const { result, act, busy } = useAct(onChanged);
  const list = data?.outlets ?? null;
  const anyMapped = list?.some(o => o.hdOutlet.length || o.hdAttendance.length) ?? false;
  const nameOf = (id: number | null) => list?.find(o => o.id === id)?.name ?? `Outlet #${id}`;
  const merge = (outlet: OutletDisplay, target: string) => act(`merge:${outlet.id}`, 'Menyimpan…',
    () => financeWrite(`${MANAGE}/outlets/${outlet.id}/merge`, 'PUT', { targetOutletId: target ? Number(target) : null }),
    () => target ? `${outlet.name} sekarang dihitung sebagai ${nameOf(Number(target))} di laporan Finance.` : `${outlet.name} tidak lagi digabung.`);
  const shown = (o: OutletDisplay) => o.mergedInto != null ? `Digabung ke ${nameOf(o.mergedInto)}` : !o.isActive ? 'Hanya bila ada data' : !anyMapped || o.hdOutlet.length || o.hdAttendance.length ? 'Tampil' : 'Hanya bila ada data';
  return <Panel title="Outlet di laporan Finance">
    <p className="fn-section-note">Kolom outlet di laporan Finance hanya berisi outlet yang di-mapping ke HD Outlet / HD Attendance. Outlet lain (belum di-mapping atau nonaktif) hanya muncul kalau punya data pada periode itu, supaya total tetap sama dengan jumlah kolomnya. Outlet lama bisa <strong>digabung</strong> ke outlet lain: angkanya dihitung di outlet tujuan. Data Warehouse (request, stok) tidak berubah.</p>
    <LoadState what="Daftar outlet" loaded={!!list} error={error} retry={retry} />
    {list && <div className="fn-table-wrap"><table className="fn-table"><thead><tr><th>Outlet Warehouse</th><th>Status</th><th>HD Outlet</th><th>HD Attendance</th><th className="fn-right">Request</th><th>Di laporan</th><th>Gabung ke</th></tr></thead><tbody>
      {list.map(o => <React.Fragment key={o.id}><tr className={o.mergedInto != null ? 'fn-row-void' : undefined}><th scope="row">{o.name}</th><td>{o.isActive ? 'Aktif' : 'Nonaktif'}</td><td>{o.hdOutlet.join(', ') || '—'}</td><td>{o.hdAttendance.join(', ') || '—'}</td><td className="fn-right">{o.requestCount}</td><td>{shown(o)}</td>
        <td><MapSelect label={`Gabung ${o.name} ke`} value={String(o.mergedInto ?? '')} disabled={busy || list.some(x => x.mergedInto === o.id)} onSave={value => merge(o, value)}>
          <option value="">Tidak digabung</option>{list.filter(t => t.id !== o.id && t.mergedInto == null).map(t => <option key={t.id} value={t.id}>{t.name}{t.isActive ? '' : ' (nonaktif)'}</option>)}
        </MapSelect>{list.some(x => x.mergedInto === o.id) && <span className="fn-muted fn-line">Outlet lain digabung ke outlet ini</span>}</td></tr><RowResult result={result} at={`merge:${o.id}`} span={7} /></React.Fragment>)}
    </tbody></table></div>}
  </Panel>;
}
