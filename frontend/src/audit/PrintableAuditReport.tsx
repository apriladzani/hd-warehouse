import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Printer, X } from 'lucide-react';
import { useBranding } from '../components/common/BrandingContext.tsx';
import { AUDIT_GRADES, AUDIT_RESULTS, AUDIT_SHIFTS, type AuditGrade } from '../../../backend/src/audit/checklist.ts';
import type { AuditReport } from './AuditWorkspace.tsx';

// A4 portrait. Only the sheet prints: the app (sidebar, navigation) and the
// dialog's own buttons are hidden, and @page has no margin so the browser adds
// no header/footer; the sheet carries its own 10 mm margin.
export const PRINT_CSS = `
  @media print {
    @page { size: A4 portrait; margin: 0; }
    html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; height: auto !important; overflow: visible !important; }
    body > *:not(.hd-print-root) { display: none !important; }
    .hd-print-root .no-print { display: none !important; }
    .hd-print-root, .hd-print-root .hd-print-backdrop, .hd-print-root .hd-print-dialog, .hd-print-root .hd-print-scroll {
      position: static !important; inset: auto !important; display: block !important; width: auto !important; max-width: none !important; height: auto !important; max-height: none !important;
      margin: 0 !important; padding: 0 !important; overflow: visible !important; background: none !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; backdrop-filter: none !important;
    }
    #printable-audit-report { width: 210mm !important; min-height: 0 !important; margin: 0 !important; padding: 10mm 11mm !important; box-shadow: none !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    #printable-audit-report tr, #printable-audit-report .pa-keep { break-inside: avoid; }
    #printable-audit-report thead { display: table-header-group; }
  }
  #printable-audit-report { width: 210mm; max-width: 100%; box-sizing: border-box; margin: 0 auto; padding: 10mm 11mm; background: #fff; color: #0f172a; font-family: Inter, Arial, sans-serif; font-size: 8.5pt; line-height: 1.25; box-shadow: 0 1px 6px rgba(15,23,42,.15); }
  #printable-audit-report * { box-sizing: border-box; }
  .pa-head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 3mm; margin-bottom: 3mm; }
  .pa-brand { font-size: 8pt; color: #475569; text-transform: uppercase; letter-spacing: .08em; }
  .pa-title { font-size: 15pt; font-weight: 800; margin: 1mm 0 0; letter-spacing: .02em; }
  .pa-sub { font-size: 9pt; color: #334155; margin: 0; }
  .pa-docno { text-align: right; font-size: 8pt; color: #475569; }
  .pa-identity { display: grid; grid-template-columns: 1fr 1fr; gap: 1.2mm 8mm; margin-bottom: 3mm; }
  .pa-field { display: flex; gap: 2mm; border-bottom: 1px dotted #94a3b8; padding-bottom: .8mm; }
  .pa-field > span:first-child { width: 24mm; color: #475569; flex-shrink: 0; }
  .pa-field strong { font-weight: 600; }
  .pa-box { display: inline-block; width: 3.2mm; height: 3.2mm; border: 1px solid #0f172a; margin-right: 1.2mm; vertical-align: -0.5mm; text-align: center; line-height: 2.8mm; font-size: 7.5pt; font-weight: 700; }
  .pa-choices { display: flex; gap: 4mm; flex-wrap: wrap; }
  .pa-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  .pa-table th, .pa-table td { border: 1px solid #94a3b8; padding: .45mm 1.4mm; vertical-align: top; }
  .pa-table thead th { background: #e2e8f0; font-size: 8pt; text-align: center; }
  .pa-section td { background: #f1f5f9; font-weight: 700; text-transform: uppercase; font-size: 8pt; }
  .pa-mark { text-align: center; font-weight: 700; }
  .pa-legend { font-size: 7.5pt; color: #475569; margin: 1.5mm 0 3mm; }
  .pa-summary { display: grid; grid-template-columns: 52mm 1fr; gap: 3mm; margin-bottom: 4mm; }
  .pa-score { border: 1.5px solid #0f172a; padding: 2mm 3mm; text-align: center; }
  .pa-score strong { display: block; font-size: 20pt; line-height: 1.1; }
  .pa-panel { border: 1px solid #94a3b8; padding: 2mm 3mm; }
  .pa-panel h4 { margin: 0 0 1.2mm; font-size: 8.5pt; text-transform: uppercase; }
  .pa-notes { min-height: 9mm; white-space: pre-wrap; }
  .pa-sign { display: grid; grid-template-columns: 1fr 1fr; gap: 20mm; margin-top: 4mm; text-align: center; }
  .pa-sign-space { height: 13mm; }
  .pa-sign-name { border-top: 1px solid #0f172a; padding-top: 1mm; font-weight: 600; }
  .pa-foot { margin-top: 4mm; font-size: 7pt; color: #64748b; display: flex; justify-content: space-between; }
`;

const GRADES: AuditGrade[] = ['A', 'B', 'C', 'D'];
const longDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const Box = ({ checked }: { checked: boolean }) => <span className="pa-box">{checked ? '✓' : ''}</span>;

// The Point Checking sheet of one report.
export function AuditReportSheet({ report, appName, printedAt = new Date() }: { report: AuditReport; appName: string; printedAt?: Date }) {
  const items = report.items ?? [];
  const sections: { code: string; title: string }[] = [];
  for (const item of items) if (!sections.some(s => s.code === item.section)) sections.push({ code: item.section, title: item.sectionTitle });
  return <div id="printable-audit-report">
    <div className="pa-head">
      <div><div className="pa-brand">{appName}</div><h1 className="pa-title">POINT CHECKING</h1><p className="pa-sub">Kebersihan &amp; Kelengkapan Peralatan Outlet{report.formatName ? ` · ${report.formatName}` : ''}</p></div>
      <div className="pa-docno">No. Laporan<br /><strong>AUD-{String(report.id).padStart(5, '0')}</strong></div>
    </div>
    <div className="pa-identity pa-keep">
      <div className="pa-field"><span>Outlet</span><strong>{report.outletName}</strong></div>
      <div className="pa-field"><span>Tanggal</span><strong>{longDate(report.auditDate)}</strong></div>
      <div className="pa-field"><span>Shift</span><span className="pa-choices">{Object.entries(AUDIT_SHIFTS).map(([key, label]) => <span key={key}><Box checked={report.shift === key} />{label}</span>)}</span></div>
      <div className="pa-field"><span>Nama petugas</span><strong>{report.officerName}</strong></div>
    </div>
    <table className="pa-table">
      <colgroup><col style={{ width: '9mm' }} /><col /><col style={{ width: '8mm' }} /><col style={{ width: '8mm' }} /><col style={{ width: '8mm' }} /><col style={{ width: '8mm' }} /><col style={{ width: '50mm' }} /></colgroup>
      <thead><tr><th>No</th><th>Poin Pemeriksaan</th>{GRADES.map(g => <th key={g}>{g}</th>)}<th>Catatan</th></tr></thead>
      <tbody>{sections.map(section => <React.Fragment key={section.code}>
        <tr className="pa-section"><td colSpan={7}>{section.code}. {section.title}</td></tr>
        {items.filter(item => item.section === section.code).map((item, index) => <tr key={item.code}><td className="pa-mark">{index + 1}</td><td>{item.label}</td>
          {GRADES.map(g => <td key={g} className="pa-mark">{item.grade === g ? '✓' : ''}</td>)}<td>{item.note}</td></tr>)}
      </React.Fragment>)}</tbody>
    </table>
    <p className="pa-legend">Nilai: {GRADES.map(g => `${g} = ${AUDIT_GRADES[g].label} (${AUDIT_GRADES[g].range})`).join(' · ')}. Nilai akhir = rata-rata seluruh poin.</p>
    <div className="pa-summary pa-keep">
      <div className="pa-score"><span>Nilai akhir</span><strong>{report.finalScore.toLocaleString('id-ID', { maximumFractionDigits: 2 })}</strong><span>Grade <b>{report.grade}</b> · {report.status}</span></div>
      <div className="pa-panel"><h4>Hasil</h4><div className="pa-choices">{Object.entries(AUDIT_RESULTS).map(([key, label]) => <span key={key}><Box checked={report.result === key} />{label}</span>)}</div>
        <h4 style={{ marginTop: '2mm' }}>Catatan / Peralatan Rusak</h4><div className="pa-notes">{report.resultNotes || '—'}</div></div>
    </div>
    <div className="pa-sign pa-keep">
      <div><div>Diperiksa Oleh</div><div className="pa-sign-space" /><div className="pa-sign-name">{report.checkedBy}</div></div>
      <div><div>Petugas</div><div className="pa-sign-space" /><div className="pa-sign-name">{report.staffName}</div></div>
    </div>
    <div className="pa-foot"><span>Auditor: {report.auditorName}</span><span>Dicetak {printedAt.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })}</span></div>
  </div>;
}

export function PrintableAuditReport({ report, onClose }: { report: AuditReport; onClose: () => void }) {
  const { branding } = useBranding();
  const name = `Point-Checking-${report.outletName}-${report.auditDate}-${report.shift}`.replace(/\s+/g, '-');
  useEffect(() => {
    const original = document.title;
    const before = () => { document.title = name; };
    const after = () => { document.title = original; };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('beforeprint', before); window.addEventListener('afterprint', after); document.addEventListener('keydown', escape);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); document.removeEventListener('keydown', escape); document.title = original; };
  }, [name, onClose]);
  return createPortal(<div className="hd-print-root">
    <style>{PRINT_CSS}</style>
    <div className="hd-modal-backdrop hd-print-backdrop fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 overflow-y-auto" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="hd-print-dialog bg-white w-full max-w-4xl rounded-xl overflow-hidden flex flex-col max-h-[96vh]" role="dialog" aria-modal="true" aria-label="Preview cetak laporan audit">
        <div className="no-print flex items-center justify-between gap-2 px-4 py-3 border-b border-[#E2E8F0]">
          <span className="flex items-center gap-2 text-sm font-bold"><FileText className="w-4 h-4 text-[#FFB800]" />Preview cetak · A4 portrait</span>
          <div className="flex items-center gap-2">
            <button id="btn-print-audit-report" className="hd-button hd-button--primary" onClick={() => window.print()}><Printer className="w-3.5 h-3.5" /><span>Cetak</span></button>
            <button className="hd-button hd-button--ghost hd-icon-button" aria-label="Tutup" onClick={onClose}><X className="w-4 h-4" /></button>
          </div>
        </div>
        <div className="hd-print-scroll overflow-auto p-4 bg-[#E2E8F0]/50"><AuditReportSheet report={report} appName={branding.appName} /></div>
      </div>
    </div>
  </div>, document.body);
}
