import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { User } from '../types.ts';
import { Button, StateMessage } from '../components/common/UI.tsx';
import { ApiState, DataFlag, DataNotice, DetailView, EliminationNote, Filters, MetricTable, Modal, Panel, UnitTable } from './components.tsx';
import { EntryManager } from './EntryManager.tsx';
import { CashFlowPage } from './CashFlow.tsx';
import { AccountSettings, HdAttendanceSettings, HdOutletSettings, OutletDisplaySettings } from './FinanceSettings.tsx';
import { createFinanceClient } from './api.ts';
import { PrintableFinanceReport, ReportMenu, type ReportLayout } from './PrintableFinanceReport.tsx';
import { useFinance } from './hooks.ts';
import { COMMERCIAL, DA, DC, LABELS, PAGES, PL, SUMMARY, financePage, initialFilter, modeLabel, periodText, reportCsv, runText, unavailableValue, unitLabel, valueText, type Detail, type Filter, type FinancePage, type Metric, type OutletOption, type Report, type Unit } from './model.ts';

function HdOutletState({ report }: { report: Report }) {
  const hd = report.hdOutlet;
  if (!hd || report.filter.mode === 'WAREHOUSE') return null;
  const last = hd.lastSync;
  return <p className="fn-muted">HD Outlet: {hd.enabled ? 'aktif' : 'nonaktif'}{last ? ` · sinkron terakhir ${last.finishedAt ? new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(last.finishedAt)) : ''} (${runText(last.status).toLowerCase()})` : ' · belum pernah sinkron'}</p>;
}

const describe = (filter: Filter, outlets: OutletOption[]) => `${modeLabel(filter.mode)}, ${periodText(filter)}, ${filter.outletIds?.map(id => unitLabel({ type: 'OUTLET', outletId: id }, outlets)).join(' + ') ?? 'semua outlet'}`;

// Dashboard summary per unit and the Total keseluruhan cards of Profit & Loss,
// in the order Finance reads them.
const DASHBOARD_UNIT_KEYS: Metric[] = SUMMARY;
const PL_TOTAL_KEYS: Metric[] = SUMMARY;

// Costs whose missing input is listed on each page.
const NOTICE_KEYS: Partial<Record<FinancePage, Metric[]>> = { dashboard: [...DC, ...DA], 'distribution-cost': DC, 'depreciation-amortization': DA };

const ProblemBar = ({ text, onRetry }: { text: string; onRetry: () => void }) => <div className="fn-api-state"><StateMessage kind="error">{text}</StateMessage><Button onClick={onRetry}><RefreshCw size={14} />Coba lagi</Button></div>;

export function FinanceWorkspace({ currentUser, pathname }: { currentUser: User; pathname: string }) {
  const page = financePage(pathname);
  const [filter, setFilter] = useState(initialFilter);
  const { report: remote, accounts, reload: reloadReport } = useFinance(currentUser, filter);
  // Muat ulang and every saved change also refetch what the page itself loads
  // (entry list, settings panels, Cash Flow).
  const [refresh, setRefresh] = useState(0);
  const reload = () => { reloadReport(); setRefresh(v => v + 1); };
  const report = remote.data;
  // The figures on screen are of the previous load while a new one is on its way.
  const stale = remote.loading && !!report;
  const canEdit = currentUser.role === 'FINANCE';
  const client = useMemo(() => createFinanceClient(currentUser), [currentUser.email, currentUser.role]);
  const [outlets, setOutlets] = useState<OutletOption[]>([]);
  const [printLayout, setPrintLayout] = useState<ReportLayout | null>(null);
  // An outlet merged into another is chosen through that outlet.
  useEffect(() => { if (report?.outlets) setOutlets(report.outlets.filter(o => o.mergedInto == null).map(o => ({ id: o.id, name: o.name, isActive: o.isActive }))); }, [report]);

  // Drill-down of a component (optionally one unit): sub-codes and entries.
  const [selected, setSelected] = useState<{ key: Metric; unit: Unit | null } | null>(null);
  const [detail, setDetail] = useState<{ data: Detail | null; loading: boolean; error: string | null }>({ data: null, loading: false, error: null });
  const [detailTry, setDetailTry] = useState(0);
  useEffect(() => { setSelected(null); setPrintLayout(null); }, [pathname, filter]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setDetail({ data: null, loading: true, error: null });
    client.detail(filter, selected.key, selected.unit, controller.signal).then(data => { if (!controller.signal.aborted) setDetail({ data, loading: false, error: null }); })
      .catch(error => { if (!controller.signal.aborted) setDetail({ data: null, loading: false, error: error instanceof Error ? error.message : 'Rincian gagal dimuat.' }); });
    return () => controller.abort();
  }, [selected, client, detailTry]);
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
    ? <EntryManager key={classes.join()} classes={classes} accounts={accounts.data} outlets={outlets} filter={filter} canEdit={canEdit} refresh={refresh} onChanged={reload} />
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

  const showsReport = page !== 'settings' && page !== 'cash-flow';
  const wantedFilter = describe(filter, outlets), shownFilter = report && describe(report.filter, outlets);

  return <div className="fn-workspace">
    <header className="fn-heading fn-heading--page"><h1 className="sr-only">{title}</h1><div><p className="fn-muted">Sumber: input Finance, transaksi Warehouse, dan laporan harian HD Outlet. Dihitung di backend per outlet dan periode.</p>{report && page !== 'settings' && <HdOutletState report={report} />}</div><Button onClick={reload} disabled={remote.loading}><RefreshCw size={14} />Muat ulang</Button></header>
    {page !== 'settings' && <Filters key={`${filter.startDate}|${filter.endDate}`} filter={filter} onChange={setFilter} outlets={outlets} hideMode={page === 'cash-flow'} />}
    {canEdit && inputPanel}
    {showsReport && <ApiState loading={remote.loading && !report} error={remote.error} reload={reload} />}
    {stale && showsReport && <p className="cf-status" role="status"><RefreshCw size={13} className="cf-spin" aria-hidden="true" /><span>{shownFilter === wantedFilter ? 'Memuat ulang…' : `Memuat ${wantedFilter}… Angka di bawah masih ${shownFilter}.`}</span></p>}
    {page === 'cash-flow' && canEdit && remote.error && <ProblemBar text={`Daftar outlet gagal dimuat. ${remote.error}`} onRetry={reload} />}
    {accounts.error && page !== 'settings' && inputPanel && canEdit && <ProblemBar text={`Master kode biaya gagal dimuat. ${accounts.error}`} onRetry={reload} />}
    {report?.sourceContext === 'test-fixture' && <p className="fn-notice" role="status">Sumber Finance saat ini adalah database fixture pengujian. Data ini bukan data operasional asli.</p>}
    {page === 'cash-flow' && (canEdit ? <CashFlowPage refresh={refresh} filter={filter} onFilter={setFilter} outlets={outlets} canEdit={canEdit} /> : <StateMessage>Cash Flow hanya untuk role Finance.</StateMessage>)}

    {report && showsReport && <div className={`fn-workspace fn-report${stale ? ' is-stale' : ''}`} inert={stale} aria-busy={stale}>
    <DataNotice report={report} keys={NOTICE_KEYS[page]} />
    {page === 'dashboard' && <>
      <Panel title="Ringkasan per unit"><UnitTable report={report} keys={DASHBOARD_UNIT_KEYS} onDetail={open} total sharing /><EliminationNote report={report} /></Panel>
    </>}
    {page === 'commercial-income' && <>
      <Panel title="Rincian per komponen"><MetricTable keys={COMMERCIAL} report={report} onDetail={key => open(key)} /><EliminationNote report={report} /><p className="fn-section-note">Outlet: SI dan SH dari laporan harian HD Outlet; COGS = barang yang di-approve Warehouse untuk outlet (qty disetujui × harga di request). Warehouse: SI = penjualan ke outlet (qty disetujui × harga); COGS = HPP saat approve. Request yang dibatalkan tidak dihitung. OI dari input Finance.</p></Panel>
      <Panel title="Per unit"><UnitTable report={report} keys={['SI', 'OI', 'SH', 'COGS', 'CI']} onDetail={open} /></Panel>
      {!canEdit && inputPanel}
    </>}
    {page === 'distribution-cost' && <>
      <Panel title="Rincian per komponen"><MetricTable report={report} keys={[...DC, 'DC']} onDetail={key => open(key)} /></Panel>
      <Panel title="Per unit"><UnitTable report={report} keys={[...DC, 'DC']} onDetail={open} /></Panel>
      {!canEdit && inputPanel}
    </>}
    {page === 'depreciation-amortization' && <>
      <Panel title="Rincian per komponen"><MetricTable report={report} keys={[...DA, 'DA']} onDetail={key => open(key)} /><p className="fn-section-note">DA tidak termasuk Distribution Cost; DA mengurangi EBIT, tidak EBITDA.</p></Panel>
      {!canEdit && inputPanel}
    </>}
    {page === 'profit-loss' && <>
      <section className="fn-kpis fn-kpis--grid" aria-label="Total keseluruhan">{PL_TOTAL_KEYS.map(key => { const value = report.metrics[key]; return <button key={key} className="fn-flagged" onClick={() => open(key)}><span>{LABELS[key] === key ? key : `${key} · ${LABELS[key]}`}</span><strong>{valueText(value)}</strong><DataFlag value={value} /></button>; })}</section>
      <Panel title={`Rincian per komponen · ${modeLabel(report.filter.mode)}`} action={<ReportMenu disabled={remote.loading} onPrint={setPrintLayout} onExport={exportCsv} />}><MetricTable keys={PL} report={report} onDetail={key => open(key)} /><EliminationNote report={report} /></Panel>
      <Panel title="Per unit · total keseluruhan"><UnitTable report={report} keys={PL} onDetail={open} total /></Panel>
      {printLayout && <PrintableFinanceReport report={report} keys={PL} layout={printLayout} onClose={() => setPrintLayout(null)} />}
    </>}
    </div>}
    {page === 'settings' && (canEdit
      ? <><HdOutletSettings filter={filter} accounts={accounts.data} outlets={outlets} refresh={refresh} onChanged={reload} /><HdAttendanceSettings filter={filter} outlets={outlets} refresh={refresh} onChanged={reload} /><OutletDisplaySettings refresh={refresh} onChanged={reload} /><AccountSettings accounts={accounts.data} loadError={accounts.error} onRetry={reload} canEdit={canEdit} onChanged={reload} /></>
      : <><StateMessage>Pengaturan integrasi dan master kode hanya untuk role Finance.</StateMessage><AccountSettings accounts={accounts.data} loadError={accounts.error} onRetry={reload} canEdit={false} onChanged={reload} /></>)}

    {report && selected && <Modal wide title={`Detail ${selected.key} · ${LABELS[selected.key]}`} onClose={() => setSelected(null)}>
      <DetailView metric={selected.key} value={detailValue} sources={detailSources} unit={selected.unit} detail={detail.data} loading={detail.loading} error={detail.error} onRetry={() => setDetailTry(v => v + 1)} outlets={outlets} />
    </Modal>}
  </div>;
}
