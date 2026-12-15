import React, { useEffect, useMemo, useState } from 'react';
import { Info, RefreshCw } from 'lucide-react';
import type { User } from '../types.ts';
import { Button, StateMessage } from '../components/common/UI.tsx';
import { ApiState, DataFlag, DetailView, EliminationNote, Filters, Issues, MetricTable, MissingInputs, Modal, Panel, UnitTable } from './components.tsx';
import { EntryManager } from './EntryManager.tsx';
import { CashFlowPage } from './CashFlow.tsx';
import { AccountSettings, HdAttendanceSettings, HdOutletSettings, OutletDisplaySettings } from './FinanceSettings.tsx';
import { createFinanceClient } from './api.ts';
import { PrintableFinanceReport, ReportMenu, type ReportLayout } from './PrintableFinanceReport.tsx';
import { useFinance } from './hooks.ts';
import { COMMERCIAL, DA, DC, LABELS, PAGES, PL, SUMMARY, financePage, initialFilter, modeLabel, reportCsv, unavailableValue, unitLabel, valueText, type Detail, type Metric, type OutletOption, type Report, type Unit } from './model.ts';

function HdOutletState({ report }: { report: Report }) {
  const hd = report.hdOutlet;
  if (!hd || report.filter.mode === 'WAREHOUSE') return null;
  const last = hd.lastSync;
  return <p className="fn-muted">HD Outlet: {hd.enabled ? 'aktif' : 'nonaktif'}{last ? ` · sinkron terakhir ${last.finishedAt ? new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(last.finishedAt)) : ''} (${last.status})` : ' · belum pernah sinkron'}</p>;
}

// Dashboard summary per unit and the Total keseluruhan cards of Profit & Loss,
// in the order Finance reads them.
const DASHBOARD_UNIT_KEYS: Metric[] = SUMMARY;
const PL_TOTAL_KEYS: Metric[] = SUMMARY;

export function FinanceWorkspace({ currentUser, pathname }: { currentUser: User; pathname: string }) {
  const page = financePage(pathname);
  const [filter, setFilter] = useState(initialFilter);
  const { report: remote, accounts, reload } = useFinance(currentUser, filter);
  const report = remote.data;
  const canEdit = currentUser.role === 'FINANCE';
  const client = useMemo(() => createFinanceClient(currentUser), [currentUser.email, currentUser.role]);
  const [outlets, setOutlets] = useState<OutletOption[]>([]);
  const [printLayout, setPrintLayout] = useState<ReportLayout | null>(null);
  // An outlet merged into another is chosen through that outlet.
  useEffect(() => { if (report?.outlets) setOutlets(report.outlets.filter(o => o.mergedInto == null).map(o => ({ id: o.id, name: o.name, isActive: o.isActive }))); }, [report]);

  // Drill-down of a component (optionally one unit): sub-codes and entries.
  const [selected, setSelected] = useState<{ key: Metric; unit: Unit | null } | null>(null);
  const [detail, setDetail] = useState<{ data: Detail | null; loading: boolean; error: string | null }>({ data: null, loading: false, error: null });
  useEffect(() => { setSelected(null); setPrintLayout(null); }, [pathname, filter]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setDetail({ data: null, loading: true, error: null });
    client.detail(filter, selected.key, selected.unit, controller.signal).then(data => setDetail({ data, loading: false, error: null }))
      .catch(error => { if (!controller.signal.aborted) setDetail({ data: null, loading: false, error: error instanceof Error ? error.message : 'Rincian gagal dimuat.' }); });
    return () => controller.abort();
  }, [selected, client]);
  const open = (key: Metric, unit: Unit | null = null) => setSelected({ key, unit });
  const selectedUnit = selected?.unit ? report?.byUnit.find(r => unitLabel(r.unit) === unitLabel(selected.unit!)) : undefined;
  const detailValue = selected ? (selectedUnit?.metrics[selected.key] ?? (selected.unit ? undefined : report?.metrics[selected.key]) ?? unavailableValue) : unavailableValue;
  const detailSources = selected ? (selectedUnit?.sources[selected.key] ?? report?.sources[selected.key] ?? []) : [];

  const exportCsv = () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([reportCsv(report)], { type: 'text/csv;charset=utf-8;' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `finance-${filter.mode.toLowerCase()}-${filter.startDate}-${filter.endDate}.csv`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const title = PAGES.find(([key]) => key === page)![1];
  const entries = (classes: ('DC' | 'DA' | 'CI')[]) => canEdit
    ? <EntryManager key={classes.join()} classes={classes} accounts={accounts.data} outlets={outlets} filter={filter} canEdit={canEdit} onChanged={reload} />
    : <p className="fn-section-note">Input dan daftar entri hanya untuk role Finance. Klik komponen di atas untuk melihat rincian per kode dan per entri.</p>;
  // Input panels for each page. Finance sees them right under the filter card;
  // other roles see the note at the bottom of the page.
  const INPUTS: Partial<Record<typeof page, [string, ('DC' | 'DA' | 'CI')[]]>> = {
    'commercial-income': ['Input Finance (OI / SI / COGS)', ['CI']],
    'distribution-cost': ['Entri biaya', ['DC']],
    'depreciation-amortization': ['Entri DA', ['DA']],
  };
  const input = INPUTS[page];
  const inputPanel = input && <Panel title={input[0]}>{entries(input[1])}</Panel>;

  return <div className="fn-workspace">
    <header className="fn-heading"><div><p className="fn-eyebrow">FINANCE · HD WAREHOUSE</p><h1>{title}</h1><p className="fn-muted">Sumber: input Finance, transaksi Warehouse, dan laporan harian HD Outlet. Dihitung di backend per outlet dan periode.</p>{report && <HdOutletState report={report} />}</div><Button onClick={reload} disabled={remote.loading}><RefreshCw size={14} />Muat ulang</Button></header>
    {page !== 'settings' && <Filters key={`${filter.startDate}|${filter.endDate}`} filter={filter} onChange={setFilter} outlets={outlets} hideMode={page === 'cash-flow'} />}
    {canEdit && inputPanel}
    {page !== 'settings' && <ApiState loading={remote.loading} error={remote.error} reload={reload} />}
    {accounts.error && <p role="alert">Master kode biaya: {accounts.error}</p>}
    {report?.sourceContext === 'test-fixture' && <p className="fn-notice" role="status">Sumber Finance saat ini adalah database fixture pengujian. Data ini bukan data operasional asli.</p>}
    {page !== 'settings' && page !== 'cash-flow' && !remote.loading && report && !report.complete && <div className="fn-notice" role="status"><Info size={16} /><span>Sebagian data belum masuk (<span className="fn-flag fn-flag--inline" aria-hidden="true" /> tanda kuning): yang belum ada dihitung Rp0, yang sudah ada tetap dijumlahkan. Klik angkanya untuk melihat data apa yang belum masuk.</span></div>}
    {page !== 'settings' && page !== 'cash-flow' && report && <Issues report={report} />}
    {page === 'cash-flow' && (canEdit ? <CashFlowPage filter={filter} onFilter={setFilter} outlets={outlets} canEdit={canEdit} /> : <StateMessage>Cash Flow hanya untuk role Finance.</StateMessage>)}

    {report && page === 'dashboard' && <>
      <MissingInputs report={report} keys={[...DC, ...DA]} />
      <Panel title="Ringkasan per unit"><UnitTable report={report} keys={DASHBOARD_UNIT_KEYS} onDetail={open} total sharing /><EliminationNote report={report} /></Panel>
    </>}
    {report && page === 'commercial-income' && <>
      <Panel title="Commercial Income"><MetricTable keys={COMMERCIAL} report={report} onDetail={key => open(key)} /><EliminationNote report={report} /><p className="fn-section-note">Outlet: SI dan SH dari laporan harian HD Outlet; COGS = barang yang di-approve Warehouse untuk outlet (qty disetujui × harga di request). Warehouse: SI = penjualan ke outlet (qty disetujui × harga); COGS = HPP saat approve. Request yang dibatalkan tidak dihitung. OI dari input Finance.</p></Panel>
      <Panel title="Per unit"><UnitTable report={report} keys={['SI', 'OI', 'SH', 'COGS', 'CI']} onDetail={open} /></Panel>
      {!canEdit && inputPanel}
    </>}
    {report && page === 'distribution-cost' && <>
      <Panel title="Distribution Cost"><MetricTable report={report} keys={[...DC, 'DC']} onDetail={key => open(key)} /></Panel>
      <MissingInputs report={report} keys={DC} />
      <Panel title="Per unit"><UnitTable report={report} keys={[...DC, 'DC']} onDetail={open} /></Panel>
      {!canEdit && inputPanel}
    </>}
    {report && page === 'depreciation-amortization' && <>
      <Panel title="Depreciation & Amortization"><MetricTable report={report} keys={[...DA, 'DA']} onDetail={key => open(key)} /><p className="fn-section-note">DA tidak termasuk Distribution Cost; DA mengurangi EBIT, tidak EBITDA.</p></Panel>
      <MissingInputs report={report} keys={DA} />
      {!canEdit && inputPanel}
    </>}
    {report && page === 'profit-loss' && <>
      <section className="fn-kpis fn-kpis--grid" aria-label="Total keseluruhan">{PL_TOTAL_KEYS.map(key => { const value = report.metrics[key]; return <button key={key} className="fn-flagged" onClick={() => open(key)}><span>{key} · {LABELS[key]}</span><strong>{valueText(value)}</strong><DataFlag value={value} /></button>; })}</section>
      <Panel title={`Profit & Loss · ${modeLabel(filter.mode)}`} action={<ReportMenu disabled={remote.loading} onPrint={setPrintLayout} onExport={exportCsv} />}><MetricTable keys={PL} report={report} onDetail={key => open(key)} /><EliminationNote report={report} /></Panel>
      <Panel title="Per unit · total keseluruhan"><UnitTable report={report} keys={PL} onDetail={open} total /></Panel>
      {printLayout && <PrintableFinanceReport report={report} keys={PL} layout={printLayout} onClose={() => setPrintLayout(null)} />}
    </>}
    {page === 'settings' && (canEdit
      ? <><HdOutletSettings filter={filter} accounts={accounts.data} outlets={outlets} onChanged={reload} /><HdAttendanceSettings filter={filter} outlets={outlets} onChanged={reload} /><OutletDisplaySettings onChanged={reload} /><AccountSettings accounts={accounts.data} canEdit={canEdit} onChanged={reload} /></>
      : <><StateMessage>Pengaturan integrasi dan master kode hanya untuk role Finance.</StateMessage><AccountSettings accounts={accounts.data} canEdit={false} onChanged={reload} /></>)}

    {report && selected && <Modal wide title={`Detail ${selected.key} · ${LABELS[selected.key]}`} onClose={() => setSelected(null)}>
      <DetailView metric={selected.key} value={detailValue} sources={detailSources} unit={selected.unit} detail={detail.data} loading={detail.loading} error={detail.error} outlets={outlets} />
    </Modal>}
  </div>;
}
