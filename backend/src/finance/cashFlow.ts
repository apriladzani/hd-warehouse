import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import { pool } from '../db/index.ts';
import { closedPeriodChecker } from '../db/repository.ts';
import { DC_GROUPS, COGS_METRICS, type Fact, type Filter } from './domain.ts';
import { decimal, money, sumMoney } from './decimal.ts';
import { buildReport } from './FinanceReportService.ts';
import { loadReportInput } from './reportData.ts';
import { financeWriteGuard, type Actor } from './transactionApi.ts';
import type { SelectExecutor } from './selectExecutor.ts';
import { FinanceReadUnavailable, logFinanceFailure } from './readOnlyConnection.ts';

// Cash Flow: where money came in and went out, by kind of cash.
//   Saldo awal (per Cash on Hand / Cash on Bank / Petty Cash, set by Finance at a date)
//   + Penerimaan − Pengeluaran = Saldo akhir; a transfer between kinds of cash
//   moves a balance and is neither.
// Money that really moved, read from where it is already recorded (never
// booked again; each line keeps its source reference):
//   · Sales Income, from the HD Outlet daily report: QR + transfer → Bank;
//     tunai + the outlet expenses paid from that cash (the ones booked as DC)
//     → Cash on Hand. Promo and a short deposit never came in as money: they
//     are shown apart, not counted. Other outlet SI (typed in Finance) → Bank.
//   · Other Income: OI typed in Finance → Bank.
//   · Expense/DC: LC, UC, MC, TC, AC, LP, TX. HD Outlet expenses → Cash on Hand
//     (paid from the outlet cash, so cash nets to what was deposited); every
//     other cost → Bank.
//   · Pembelian Warehouse (vendor): purchases paid Transfer → Bank, Tunai →
//     Cash on Hand, on the purchase date; Tempo has no payment date in the
//     Warehouse data, so it is only listed, not counted. Cancelled ones are left out.
// Profit Income and Sharing Profit are figures from the P&L, not money: they
// are shown as reference; Finance records them (manual) when the money comes in.
// Tables are new and only added to (CREATE TABLE IF NOT EXISTS); nothing that
// existed is changed.

export const CASH_ACCOUNTS = { CASH: 'Cash on Hand', BANK: 'Cash on Bank', PETTY: 'Petty Cash' } as const;
export type CashAccount = keyof typeof CASH_ACCOUNTS;
const ACCOUNT_KEYS = Object.keys(CASH_ACCOUNTS) as CashAccount[];

export const RECEIPTS = { SALES_INCOME: 'Sales Income', OTHER_INCOME: 'Other Income', PROFIT_INCOME: 'Profit Income', SHARING_PROFIT: 'Sharing Profit', ASSET_SALE: 'Penjualan Aset', PARTNERSHIP_SALE: 'Penjualan Paket Kemitraan', LOAN_IN: 'Pinjaman' } as const;
export const PAYMENTS = { EXPENSE: 'Expense / DC', VENDOR_PURCHASE: 'Pembelian Warehouse (vendor)', ASSET_PURCHASE: 'Pembelian Aset', LOAN_PAYMENT: 'Pembayaran Pinjaman', DIVIDEND: 'Pembayaran Dividen', OWNER_WITHDRAWAL: 'Owner Withdrawal' } as const;
export type Category = keyof typeof RECEIPTS | keyof typeof PAYMENTS | 'TRANSFER';
// Typed in here: only what no other module holds as money. Other Income is
// typed in Commercial Income (OI) and read from there; Profit Income and
// Sharing Profit are typed in here when they are received.
export const MANUAL_CATEGORIES = ['PROFIT_INCOME', 'SHARING_PROFIT', 'ASSET_SALE', 'PARTNERSHIP_SALE', 'LOAN_IN', 'ASSET_PURCHASE', 'LOAN_PAYMENT', 'DIVIDEND', 'OWNER_WITHDRAWAL', 'TRANSFER'] as const;
export type ManualCategory = typeof MANUAL_CATEGORIES[number];
const CATEGORY_LABEL: Record<Category, string> = { ...RECEIPTS, ...PAYMENTS, TRANSFER: 'Transfer antar kas' };
export const isReceipt = (c: Category) => Object.hasOwn(RECEIPTS, c);
export const isPayment = (c: Category) => Object.hasOwn(PAYMENTS, c);
const NAMED: readonly Category[] = ['ASSET_SALE', 'PARTNERSHIP_SALE', 'ASSET_PURCHASE']; // need the asset / package name

export const CASHFLOW_TRANSACTION_COLUMNS = `
  id CHAR(36) NOT NULL PRIMARY KEY,
  transaction_date DATE NOT NULL,
  category VARCHAR(20) NOT NULL,
  account VARCHAR(10) NOT NULL,
  to_account VARCHAR(10) NULL,
  outlet_id INT NULL,
  item_name VARCHAR(255) NULL,
  amount DECIMAL(24,6) NOT NULL,
  notes VARCHAR(500) NOT NULL DEFAULT '',
  reference VARCHAR(255) NOT NULL DEFAULT '',
  status VARCHAR(10) NOT NULL DEFAULT 'posted',
  version INT NOT NULL DEFAULT 1,
  created_by INT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_cashflow_tx_date (transaction_date)`;
export const CASHFLOW_OPENING_COLUMNS = `
  period_start DATE NOT NULL PRIMARY KEY,
  cash_on_hand DECIMAL(24,6) NOT NULL DEFAULT 0,
  cash_on_bank DECIMAL(24,6) NOT NULL DEFAULT 0,
  petty_cash DECIMAL(24,6) NOT NULL DEFAULT 0,
  notes VARCHAR(500) NOT NULL DEFAULT '',
  updated_by INT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`;
export const CASHFLOW_SETTING_COLUMNS = `
  setting_key VARCHAR(40) NOT NULL PRIMARY KEY,
  setting_value VARCHAR(255) NOT NULL,
  updated_by INT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`;
export const CASHFLOW_AUDIT_COLUMNS = `
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  entity VARCHAR(12) NOT NULL,
  entity_id VARCHAR(40) NOT NULL,
  action VARCHAR(10) NOT NULL,
  actor_id INT NOT NULL,
  actor_name VARCHAR(255) NOT NULL DEFAULT '',
  occurred_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  reason VARCHAR(500) NOT NULL DEFAULT '',
  before_json LONGTEXT NULL,
  after_json LONGTEXT NULL,
  INDEX idx_cashflow_audit_entity (entity, entity_id)`;
export const CASHFLOW_TABLES = [['cashflow_transactions', CASHFLOW_TRANSACTION_COLUMNS], ['cashflow_opening_balances', CASHFLOW_OPENING_COLUMNS],
  ['cashflow_settings', CASHFLOW_SETTING_COLUMNS], ['cashflow_audits', CASHFLOW_AUDIT_COLUMNS]] as const;

type Query = { query: (sql: string, values?: unknown[]) => Promise<any> };
let schemaReady: Promise<void> | null = null;
export function ensureCashFlowSchema() {
  if (!schemaReady) schemaReady = (async () => {
    for (const [table, columns] of CASHFLOW_TABLES) {
      try { await pool.query(`SELECT 1 FROM \`${table}\` LIMIT 0`); continue; } catch { /* not there yet */ }
      await pool.query(`CREATE TABLE IF NOT EXISTS ${table} (${columns}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    }
  })().catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

// ---- Sharing Profit percent for the reference figure, by date it applies
// from (cashflow_settings key sharing:<YYYY-MM-DD>). A new percent applies
// from its date on, so earlier periods keep theirs. 30% / 30% before any.
// The Dashboard keeps its own percent (this browser only) and is not touched.
export const DEFAULT_SHARING = { sharing1: 30, sharing2: 30 };
export type Sharing = typeof DEFAULT_SHARING;
export type SharingRate = Sharing & { from: string };
export async function readSharingRates(executor: Query = pool): Promise<SharingRate[]> {
  const [rows] = await executor.query("SELECT setting_key AS k, setting_value AS v FROM cashflow_settings WHERE setting_key LIKE 'sharing:%' ORDER BY setting_key");
  const out: SharingRate[] = [];
  for (const r of rows as any[]) {
    try { const v = JSON.parse(r.v); out.push({ from: String(r.k).slice(8), sharing1: Number(v.sharing1), sharing2: Number(v.sharing2) }); } catch { /* skipped */ }
  }
  return out;
}
// The periods of [start, end] with the percent each one uses.
export function sharingSegments(rates: SharingRate[], start: string, end: string) {
  const sorted = [...rates].sort((x, y) => x.from.localeCompare(y.from));
  const at = (day: string) => [...sorted].reverse().find(r => r.from <= day) ?? { from: '', ...DEFAULT_SHARING };
  const cuts = [start, ...sorted.map(r => r.from).filter(d => d > start && d <= end)];
  return cuts.map((from, i) => ({ start: from, end: i + 1 < cuts.length ? dayBefore(cuts[i + 1]) : end, sharing1: at(from).sharing1, sharing2: at(from).sharing2 }));
}
const percentOf = (amount: string, percent: number) => money(decimal(amount) * BigInt(Math.round(percent * 10000)) / 1000000n);

// ---- Lines
export type Line = {
  id: string; date: string; category: Category; label: string; account: CashAccount; toAccount?: CashAccount | null;
  amount: string; outletId: number | null; outletName: string | null; group?: string | null;
  source: string; reference: string; notes: string; manual: boolean; version?: number; itemName?: string | null;
};
// What an HD Outlet daily report says about the money (payload_json).
export type HdReportCash = { id: number; date: string; income: string; expense: string; tunai: string; qr: string; tf: string; promo: string; found: boolean };
export type SalesInfo = { reports: number; income: string; bank: string; cash: string; tunai: string; outletExpense: string; promo: string; shortage: string; unbookedExpense: string; withoutPayments: number; withoutPaymentsAmount: string };
const HD_SI = /^hdo:(\d+):SI$/, HD_EXPENSE = /^hdo:(\d+):exp:/;

// Lines from the money already recorded elsewhere, for one period.
export function automaticLines(facts: Fact[], reports: Map<number, HdReportCash>, outletName: (id: number) => string) {
  const lines: Line[] = [];
  const isDc = (f: Fact) => (DC_GROUPS as readonly string[]).includes(f.metric);
  const base = (f: Fact) => ({ date: f.date, outletId: f.unit.type === 'OUTLET' ? f.unit.outletId : null, outletName: f.unit.type === 'OUTLET' ? outletName(f.unit.outletId) : 'Warehouse', source: f.source, reference: f.sourceRef || f.reference || '', notes: f.notes, manual: false });
  // Expenses of each HD Outlet report that are booked as DC (paid from its cash).
  const dcOfReport = new Map<number, bigint>();
  for (const f of facts) { const m = HD_EXPENSE.exec(f.sourceRef ?? ''); if (m && isDc(f)) dcOfReport.set(Number(m[1]), (dcOfReport.get(Number(m[1])) ?? 0n) + decimal(f.amount)); }
  const info = { reports: 0, income: 0n, bank: 0n, cash: 0n, tunai: 0n, outletExpense: 0n, promo: 0n, shortage: 0n, unbookedExpense: 0n, withoutPayments: 0, withoutPaymentsAmount: 0n };
  for (const f of facts) {
    const fromReport = HD_SI.exec(f.sourceRef ?? ''), expenseRow = HD_EXPENSE.exec(f.sourceRef ?? '');
    if (fromReport && f.metric === 'SI') {
      const report = reports.get(Number(fromReport[1]));
      if (!report?.found) { info.withoutPayments++; info.withoutPaymentsAmount += decimal(f.amount); continue; } // no payment detail: not guessed
      const bank = decimal(report.qr) + decimal(report.tf), dc = dcOfReport.get(report.id) ?? 0n, cash = decimal(report.tunai) + dc;
      // What the report's income did not bring in as money: promo, then a short (or over) deposit.
      const missing = decimal(f.amount) - bank - decimal(report.tunai) - decimal(report.expense);
      info.reports++; info.income += decimal(f.amount); info.bank += bank; info.cash += cash; info.tunai += decimal(report.tunai); info.outletExpense += dc;
      info.promo += decimal(report.promo); info.shortage += missing - decimal(report.promo); info.unbookedExpense += decimal(report.expense) - dc;
      if (bank > 0n) lines.push({ ...base(f), id: `${f.id}:BANK`, category: 'SALES_INCOME', label: 'Sales Income · QR/transfer', account: 'BANK', amount: money(bank) });
      if (cash > 0n) lines.push({ ...base(f), id: `${f.id}:CASH`, category: 'SALES_INCOME', label: 'Sales Income · tunai (termasuk yang dipakai untuk pengeluaran outlet)', account: 'CASH', amount: money(cash) });
    } else if (expenseRow && !isDc(f)) {
      // An HD Outlet expense booked outside DC (e.g. as OI): its money is in the report's tunai already; not booked again.
    } else if (f.metric === 'SI' && f.unit.type === 'OUTLET') {
      lines.push({ ...base(f), id: f.id, category: 'SALES_INCOME', label: `Sales Income · ${f.accountName}`, account: 'BANK', amount: f.amount });
    } else if (f.metric === 'OI') {
      lines.push({ ...base(f), id: f.id, category: 'OTHER_INCOME', label: `Other Income · ${f.accountName}`, account: 'BANK', amount: f.amount });
    } else if (isDc(f)) {
      lines.push({ ...base(f), id: f.id, category: 'EXPENSE', label: `${f.metric} · ${f.accountName}`, group: f.metric, account: expenseRow ? 'CASH' : 'BANK', amount: f.amount });
    }
  }
  const salesInfo: SalesInfo = Object.fromEntries(Object.entries(info).map(([k, v]) => [k, typeof v === 'bigint' ? money(v) : v])) as SalesInfo;
  return { lines, salesInfo };
}

// Reference figures (not cash): Profit Income = Warehouse sales to outlets − HPP.
export function profitIncome(facts: Fact[]) {
  let total = 0n;
  for (const f of facts) {
    if (f.unit.type !== 'WAREHOUSE') continue;
    if (f.metric === 'SI') total += decimal(f.amount);
    else if ((COGS_METRICS as readonly string[]).includes(f.metric)) total -= decimal(f.amount);
  }
  return money(total);
}

// Warehouse purchases from vendors (purchase_transactions), cancelled ones left out.
export type VendorPurchase = { id: number; code: string; date: string; method: string; amount: string; vendor: string };
export function vendorLines(purchases: VendorPurchase[]) {
  const lines: Line[] = [];
  const tempo = { count: 0, amount: 0n, items: [] as { code: string; date: string; amount: string; vendor: string }[] }, other = { count: 0, amount: 0n };
  for (const p of purchases) {
    const method = p.method.trim().toLowerCase();
    const account: CashAccount | null = method === 'transfer' ? 'BANK' : method === 'tunai' || method === 'cash' ? 'CASH' : null;
    if (!account) {
      if (method === 'tempo') { tempo.count++; tempo.amount += decimal(p.amount); tempo.items.push({ code: p.code, date: p.date, amount: p.amount, vendor: p.vendor }); }
      else { other.count++; other.amount += decimal(p.amount); }
      continue;
    }
    lines.push({ id: `V:${p.id}`, date: p.date, category: 'VENDOR_PURCHASE', label: `Pembelian ${p.code} · ${p.vendor}`, account, amount: p.amount, outletId: null, outletName: 'Warehouse', source: 'Warehouse', reference: p.code, notes: `Dibayar ${p.method} pada tanggal pembelian`, manual: false });
  }
  return { lines, tempo: { count: tempo.count, amount: money(tempo.amount), items: tempo.items }, unknownMethod: { count: other.count, amount: money(other.amount) } };
}

type Balances = Record<CashAccount, string>;
const zero = (): Balances => ({ CASH: '0.000000', BANK: '0.000000', PETTY: '0.000000' });
// What lines do to each kind of cash.
export function applyLines(start: Balances, lines: Line[]): Balances {
  const out = Object.fromEntries(ACCOUNT_KEYS.map(k => [k, decimal(start[k])])) as Record<CashAccount, bigint>;
  for (const l of lines) {
    const amount = decimal(l.amount);
    if (l.category === 'TRANSFER') { out[l.account] -= amount; if (l.toAccount) out[l.toAccount] += amount; }
    else if (isReceipt(l.category)) out[l.account] += amount;
    else out[l.account] -= amount;
  }
  return Object.fromEntries(ACCOUNT_KEYS.map(k => [k, money(out[k])])) as Balances;
}
const total = (b: Balances) => sumMoney(ACCOUNT_KEYS.map(k => b[k]));
// Transfers per kind of cash: out of `account`, into `toAccount`; they sum to 0.
export function transferNet(lines: Line[]): Balances {
  const net = { CASH: 0n, BANK: 0n, PETTY: 0n } as Record<CashAccount, bigint>;
  for (const l of lines) if (l.category === 'TRANSFER') { net[l.account] -= decimal(l.amount); if (l.toAccount) net[l.toAccount] += decimal(l.amount); }
  return Object.fromEntries(ACCOUNT_KEYS.map(k => [k, money(net[k])])) as Balances;
}

// The statement of one period from its lines and its opening balance.
export function cashFlowStatement(lines: Line[], opening: Balances) {
  const sum = (rows: Line[]) => ({ total: sumMoney(rows.map(r => r.amount)), byAccount: Object.fromEntries(ACCOUNT_KEYS.map(k => [k, sumMoney(rows.filter(r => r.account === k).map(r => r.amount))])) as Balances });
  const receipts = (Object.keys(RECEIPTS) as (keyof typeof RECEIPTS)[]).map(c => ({ category: c, label: RECEIPTS[c], ...sum(lines.filter(l => l.category === c)) }));
  const payments = (Object.keys(PAYMENTS) as (keyof typeof PAYMENTS)[]).map(c => ({ category: c, label: PAYMENTS[c], ...sum(lines.filter(l => l.category === c)),
    ...(c === 'EXPENSE' ? { groups: DC_GROUPS.map(g => ({ group: g, ...sum(lines.filter(l => l.category === c && l.group === g)) })) } : {}) }));
  const transfers = lines.filter(l => l.category === 'TRANSFER');
  const closing = applyLines(opening, lines);
  return {
    opening: { ...opening, total: total(opening) },
    receipts, totalReceipts: sum(lines.filter(l => isReceipt(l.category))),
    payments, totalPayments: sum(lines.filter(l => isPayment(l.category))),
    transfers: { total: sumMoney(transfers.map(t => t.amount)), count: transfers.length, byAccount: transferNet(lines) },
    closing: { ...closing, total: total(closing) },
  };
}

// Receipts and payments per outlet (Warehouse and company-wide lines apart).
export function byOutlet(lines: Line[]) {
  const map = new Map<string, { outletId: number | null; name: string; receipts: bigint; payments: bigint }>();
  for (const l of lines) {
    if (l.category === 'TRANSFER') continue;
    const key = l.outletId == null ? (l.outletName ?? 'Perusahaan') : `O${l.outletId}`;
    const row = map.get(key) ?? { outletId: l.outletId, name: l.outletName ?? 'Perusahaan', receipts: 0n, payments: 0n };
    if (isReceipt(l.category)) row.receipts += decimal(l.amount); else row.payments += decimal(l.amount);
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => (a.outletId == null ? 1 : 0) - (b.outletId == null ? 1 : 0) || a.name.localeCompare(b.name))
    .map(r => ({ outletId: r.outletId, name: r.name, receipts: money(r.receipts), payments: money(r.payments), net: money(r.receipts - r.payments) }));
}

// ---- Loading
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
type ManualRow = { id: string; date: string; category: ManualCategory; account: CashAccount; toAccount: CashAccount | null; outletId: number | null; itemName: string | null; amount: string; notes: string; reference: string; version: number };
async function manualRows(executor: Query, start: string, end: string): Promise<ManualRow[]> {
  const [rows] = await executor.query(`SELECT id, DATE_FORMAT(transaction_date, '%Y-%m-%d') AS date, category, account, to_account AS toAccount, outlet_id AS outletId, item_name AS itemName,
    CAST(amount AS CHAR) AS amount, notes, reference, version FROM cashflow_transactions WHERE status = 'posted' AND transaction_date >= ? AND transaction_date <= ? ORDER BY transaction_date, created_at`, [start, end]);
  return (rows as any[]).map(r => ({ ...r, outletId: r.outletId == null ? null : Number(r.outletId), amount: money(decimal(String(r.amount))), version: Number(r.version) }));
}
function manualLine(r: ManualRow, outletName: (id: number) => string): Line {
  const label = r.category === 'TRANSFER' ? `Transfer ${CASH_ACCOUNTS[r.account]} → ${CASH_ACCOUNTS[r.toAccount ?? 'BANK']}` : `${CATEGORY_LABEL[r.category]}${r.itemName ? ` · ${r.itemName}` : ''}`;
  return { id: `M:${r.id}`, date: r.date, category: r.category, label, account: r.account, toAccount: r.toAccount, amount: r.amount, outletId: r.outletId, outletName: r.outletId == null ? null : outletName(r.outletId),
    source: 'Input Cash Flow', reference: r.reference, notes: r.notes, manual: true, version: r.version, itemName: r.itemName };
}
const cashAmount = (value: unknown) => { try { const text = String(value ?? '0').replace(/"/g, '').trim(); return text && text !== 'null' ? money(decimal(text)) : '0.000000'; } catch { return '0.000000'; } };
async function hdReports(db: SelectExecutor, ids: number[]) {
  const out = new Map<number, HdReportCash>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = await db.select(`SELECT report_id AS id, DATE_FORMAT(report_date, '%Y-%m-%d') AS date, CAST(total_income AS CHAR) AS income, CAST(total_expense AS CHAR) AS expense,
      JSON_EXTRACT(payload_json, '$.payments') IS NOT NULL AS found,
      CAST(JSON_EXTRACT(payload_json, '$.payments.tunai') AS CHAR) AS tunai, CAST(JSON_EXTRACT(payload_json, '$.payments.qr') AS CHAR) AS qr,
      CAST(JSON_EXTRACT(payload_json, '$.payments.tf') AS CHAR) AS tf, CAST(JSON_EXTRACT(payload_json, '$.promo') AS CHAR) AS promo
      FROM hdoutlet_reports WHERE report_id IN (${chunk.map(() => '?').join(',')})`, chunk);
    for (const r of rows) out.set(Number(r.id), { id: Number(r.id), date: String(r.date), income: cashAmount(r.income), expense: cashAmount(r.expense), tunai: cashAmount(r.tunai), qr: cashAmount(r.qr), tf: cashAmount(r.tf), promo: cashAmount(r.promo), found: Number(r.found) === 1 });
  }
  return out;
}
async function vendorPurchases(db: SelectExecutor, start: string, end: string): Promise<VendorPurchase[] | null> {
  const probe = async (sql: string) => { try { await db.select(sql, []); return true; } catch { return false; } };
  if (!await probe('SELECT id, transaction_code, payment_method, transaction_date, total_amount, vendor_id FROM purchase_transactions LIMIT 0')) return null;
  const cancelled = await probe('SELECT purchase_id FROM purchase_cancellations LIMIT 0');
  const vendors = await probe('SELECT id, vendor_name FROM vendors LIMIT 0');
  const rows = await db.select(`SELECT p.id, p.transaction_code AS code, LEFT(p.transaction_date, 10) AS date, p.payment_method AS method, CAST(p.total_amount AS CHAR) AS amount, ${vendors ? 'v.vendor_name' : "''"} AS vendor
    FROM purchase_transactions p ${vendors ? 'LEFT JOIN vendors v ON v.id = p.vendor_id' : ''}
    WHERE LEFT(p.transaction_date, 10) >= ? AND LEFT(p.transaction_date, 10) <= ?${cancelled ? ' AND NOT EXISTS (SELECT 1 FROM purchase_cancellations c WHERE c.purchase_id = p.id)' : ''} ORDER BY p.transaction_date, p.id`, [start, end]);
  return rows.map(r => ({ id: Number(r.id), code: String(r.code), date: String(r.date), method: String(r.method ?? ''), amount: cashAmount(r.amount), vendor: String(r.vendor ?? '') })).filter(p => decimal(p.amount) > 0n);
}

async function periodData(db: SelectExecutor, start: string, end: string, today: string, hdOutletEnabled: boolean) {
  const filter: Filter = { mode: 'ALL', startDate: start, endDate: end, outletIds: null, timezone: 'Asia/Jakarta' };
  const input = await loadReportInput(db, filter, { hdOutletEnabled, today });
  const outletName = (id: number) => input.outlets.find(o => o.id === id)?.name ?? `Outlet #${id}`;
  const facts = input.facts.filter(f => f.date >= start && f.date <= end);
  const reports = await hdReports(db, [...new Set(facts.map(f => HD_SI.exec(f.sourceRef ?? '')?.[1]).filter(Boolean).map(Number))]);
  const auto = automaticLines(facts, reports, outletName);
  const purchases = await vendorPurchases(db, start, end);
  const vendor = purchases ? vendorLines(purchases) : null;
  const manual = (await manualRows(pool, start, end)).map(r => manualLine(r, outletName));
  const lines = [...auto.lines, ...(vendor?.lines ?? []), ...manual].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return { lines, input, facts, salesInfo: auto.salesInfo, vendor, filter };
}

// Opening of `start`: the last balance Finance set on or before it, plus what
// moved from that date up to the day before.
async function openingFor(db: SelectExecutor, start: string, today: string, hdOutletEnabled: boolean) {
  const [rows] = await pool.query(`SELECT DATE_FORMAT(period_start, '%Y-%m-%d') AS date, CAST(cash_on_hand AS CHAR) AS cash, CAST(cash_on_bank AS CHAR) AS bank, CAST(petty_cash AS CHAR) AS petty
    FROM cashflow_opening_balances WHERE period_start <= ? ORDER BY period_start DESC LIMIT 1`, [start]);
  const base = (rows as any[])[0];
  if (!base) return { balances: zero(), setOn: null as string | null };
  const set: Balances = { CASH: money(decimal(base.cash)), BANK: money(decimal(base.bank)), PETTY: money(decimal(base.petty)) };
  if (base.date >= start) return { balances: set, setOn: base.date as string };
  const before = await periodData(db, base.date, dayBefore(start), today, hdOutletEnabled);
  return { balances: applyLines(set, before.lines), setOn: base.date as string };
}

export async function loadCashFlow(db: SelectExecutor, query: { startDate: string; endDate: string; outletIds: number[] | null; category: Category | null }, options: { today: string; hdOutletEnabled: boolean }) {
  await ensureCashFlowSchema();
  const period = await periodData(db, query.startDate, query.endDate, options.today, options.hdOutletEnabled);
  const opening = await openingFor(db, query.startDate, options.today, options.hdOutletEnabled);
  // Reference (not cash): Profit Income, and Sharing Profit with the percent of each part of the period.
  const rates = await readSharingRates();
  const sharing = [];
  for (const seg of sharingSegments(rates, query.startDate, query.endDate)) {
    const f: Filter = { ...period.filter, startDate: seg.start, endDate: seg.end };
    const report = buildReport(f, seg.start === query.startDate && seg.end === query.endDate ? period.input : await loadReportInput(db, f, { hdOutletEnabled: options.hdOutletEnabled, today: options.today }));
    const sp1 = percentOf(report.metrics.EBITDA.amount, seg.sharing1), sp2 = percentOf(report.metrics.EBIT.amount, seg.sharing2);
    sharing.push({ ...seg, ebitda: report.metrics.EBITDA.amount, ebit: report.metrics.EBIT.amount, sp1, sp2, total: money(decimal(sp1) + decimal(sp2)) });
  }
  const report = buildReport(period.filter, period.input);
  const received = (c: Category) => sumMoney(period.lines.filter(l => l.category === c).map(l => l.amount));
  // Balances are the company's: an outlet or type filter narrows what is listed.
  const statement = cashFlowStatement(period.lines, opening.balances);
  const scoped = period.lines.filter(l => (!query.outletIds || (l.outletId != null && query.outletIds.includes(l.outletId))) && (!query.category || l.category === query.category));
  return {
    filter: query, accounts: CASH_ACCOUNTS, openingSetOn: opening.setOn, ...statement,
    filtered: query.outletIds || query.category ? cashFlowStatement(scoped, zero()) : null,
    byOutlet: byOutlet(scoped), lines: scoped,
    salesInfo: period.salesInfo,
    vendor: period.vendor ? { tempo: period.vendor.tempo, unknownMethod: period.vendor.unknownMethod } : null,
    reference: {
      profitIncome: profitIncome(period.facts), profitIncomeReceived: received('PROFIT_INCOME'),
      sharing, sharingTotal: sumMoney(sharing.map(s => s.total)), sharingReceived: received('SHARING_PROFIT'), rates,
    },
    outlets: period.input.outlets.filter(o => o.mergedInto == null).map(o => ({ id: o.id, name: o.name, isActive: o.isActive })),
    complete: report.complete, issues: report.issues,
  };
}

// ---- Manual entries
export class CashFlowInputError extends Error {}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function manualInput(body: any) {
  if (!body || typeof body !== 'object') throw new CashFlowInputError('Data transaksi tidak valid.');
  if (typeof body.date !== 'string' || !DATE.test(body.date) || Number.isNaN(Date.parse(`${body.date}T00:00:00Z`))) throw new CashFlowInputError('Tanggal wajib diisi.');
  if (!(MANUAL_CATEGORIES as readonly string[]).includes(body.category)) throw new CashFlowInputError('Pilih jenis transaksi. Sales Income, Other Income, Expense/DC dan Pembelian Warehouse diambil otomatis dari data yang sudah ada.');
  const category = body.category as ManualCategory;
  if (!Object.hasOwn(CASH_ACCOUNTS, body.account)) throw new CashFlowInputError(category === 'TRANSFER' ? 'Pilih kas asal.' : isReceipt(category) ? 'Pilih kas tujuan dana (Cash, Bank atau Petty Cash).' : 'Pilih sumber dana (Cash, Bank atau Petty Cash).');
  let toAccount: CashAccount | null = null;
  if (category === 'TRANSFER') {
    if (!Object.hasOwn(CASH_ACCOUNTS, body.toAccount)) throw new CashFlowInputError('Pilih kas tujuan transfer.');
    if (body.toAccount === body.account) throw new CashFlowInputError('Kas asal dan tujuan transfer harus berbeda.');
    toAccount = body.toAccount;
  }
  let amount: bigint;
  try { amount = decimal(String(body.amount ?? '')); } catch { throw new CashFlowInputError('Nominal wajib diisi dengan angka Rupiah yang valid.'); }
  if (amount <= 0n) throw new CashFlowInputError('Nominal harus lebih dari Rp0.');
  const itemName = typeof body.itemName === 'string' ? body.itemName.trim() : '';
  if (NAMED.includes(category) && !itemName) throw new CashFlowInputError(category === 'PARTNERSHIP_SALE' ? 'Nama paket kemitraan wajib diisi.' : 'Nama aset wajib diisi.');
  if (itemName.length > 255) throw new CashFlowInputError('Nama maksimal 255 karakter.');
  const outletId = body.outletId == null || body.outletId === '' ? null : Number(body.outletId);
  if (outletId !== null && (!Number.isSafeInteger(outletId) || outletId <= 0)) throw new CashFlowInputError('Outlet tidak valid.');
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (notes.length > 500) throw new CashFlowInputError('Keterangan maksimal 500 karakter.');
  const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
  if (reference.length > 255) throw new CashFlowInputError('Referensi maksimal 255 karakter.');
  return { date: body.date as string, category, account: body.account as CashAccount, toAccount, outletId: category === 'TRANSFER' ? null : outletId, itemName: itemName || null, amount: money(amount), notes, reference };
}
type ManualInput = ReturnType<typeof manualInput>;

async function audit(executor: Query, entity: string, entityId: string, action: string, actor: Actor, reason: string, before: unknown, after: unknown) {
  await executor.query('INSERT INTO cashflow_audits (entity, entity_id, action, actor_id, actor_name, reason, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [entity, entityId, action, actor.id, (actor.name ?? `user#${actor.id}`).slice(0, 255), reason.slice(0, 500), before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after)]);
}
async function closedCheck(...args: string[]) {
  const what = args.length > 1 && !DATE.test(args[args.length - 1]) ? args.pop()! : 'Transaksi';
  const closed = await closedPeriodChecker();
  for (const day of args) { const label = closed(day); if (label) throw new CashFlowInputError(`Tanggal ${day} ada di periode yang sudah ditutup (${label}); ${what.toLowerCase()} tidak dapat dibuat, diubah, atau dihapus.`); }
}
async function checkOutlet(outletId: number | null) {
  if (outletId == null) return;
  const [rows] = await pool.query('SELECT id FROM outlets WHERE id = ?', [outletId]);
  if (!(rows as any[]).length) throw new CashFlowInputError('Outlet tidak ditemukan.');
}
const recordOf = (r: any) => r && ({ date: r.date, category: r.category, account: r.account, toAccount: r.toAccount ?? null, outletId: r.outletId == null ? null : Number(r.outletId), itemName: r.itemName ?? null, amount: money(decimal(String(r.amount))), notes: r.notes, reference: r.reference, status: r.status, version: Number(r.version) });
async function lockRow(conn: Query, id: string) {
  const [rows] = await conn.query(`SELECT id, DATE_FORMAT(transaction_date, '%Y-%m-%d') AS date, category, account, to_account AS toAccount, outlet_id AS outletId, item_name AS itemName,
    CAST(amount AS CHAR) AS amount, notes, reference, status, version FROM cashflow_transactions WHERE id = ? FOR UPDATE`, [id]);
  return (rows as any[])[0];
}
async function inTransaction<T>(work: (conn: Query) => Promise<T>) {
  const conn = await pool.getConnection();
  try { await conn.beginTransaction(); const result = await work(conn); await conn.commit(); return result; }
  catch (error) { await conn.rollback().catch(() => {}); throw error; }
  finally { conn.release(); }
}

export async function createManual(input: ManualInput, actor: Actor) {
  await ensureCashFlowSchema();
  await closedCheck(input.date); await checkOutlet(input.outletId);
  const id = randomUUID();
  return inTransaction(async conn => {
    await conn.query(`INSERT INTO cashflow_transactions (id, transaction_date, category, account, to_account, outlet_id, item_name, amount, notes, reference, status, version, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', 1, ?)`, [id, input.date, input.category, input.account, input.toAccount, input.outletId, input.itemName, input.amount, input.notes, input.reference, actor.id]);
    const after = { ...input, status: 'posted', version: 1 };
    await audit(conn, 'transaction', id, 'CREATE', actor, 'Transaksi baru', null, after);
    return { id, ...after };
  });
}
export class CashFlowConflict extends Error {}
export async function updateManual(id: string, input: ManualInput, version: number, reason: string, actor: Actor) {
  await ensureCashFlowSchema();
  await checkOutlet(input.outletId);
  return inTransaction(async conn => {
    const before = recordOf(await lockRow(conn, id));
    if (!before || before.status !== 'posted') throw new CashFlowInputError('Transaksi tidak ditemukan atau sudah dihapus.');
    if (before.version !== version) throw new CashFlowConflict('Transaksi ini sudah diubah orang lain. Muat ulang lalu coba lagi.');
    await closedCheck(before.date, input.date);
    await conn.query(`UPDATE cashflow_transactions SET transaction_date = ?, category = ?, account = ?, to_account = ?, outlet_id = ?, item_name = ?, amount = ?, notes = ?, reference = ?, version = version + 1 WHERE id = ?`,
      [input.date, input.category, input.account, input.toAccount, input.outletId, input.itemName, input.amount, input.notes, input.reference, id]);
    const after = { ...input, status: 'posted', version: version + 1 };
    await audit(conn, 'transaction', id, 'UPDATE', actor, reason || 'Diubah', before, after);
    return { id, ...after };
  });
}
// A deleted transaction is kept (status void) so its history stays readable.
export async function deleteManual(id: string, version: number, reason: string, actor: Actor) {
  await ensureCashFlowSchema();
  return inTransaction(async conn => {
    const before = recordOf(await lockRow(conn, id));
    if (!before || before.status !== 'posted') throw new CashFlowInputError('Transaksi tidak ditemukan atau sudah dihapus.');
    if (before.version !== version) throw new CashFlowConflict('Transaksi ini sudah diubah orang lain. Muat ulang lalu coba lagi.');
    await closedCheck(before.date);
    await conn.query("UPDATE cashflow_transactions SET status = 'void', version = version + 1 WHERE id = ?", [id]);
    await audit(conn, 'transaction', id, 'DELETE', actor, reason || 'Dihapus', before, { ...before, status: 'void', version: version + 1 });
    return { id, deleted: true };
  });
}
export async function history(entity: 'transaction' | 'opening' | 'setting', entityId: string | null) {
  await ensureCashFlowSchema();
  const [rows] = await pool.query(`SELECT id, entity, entity_id AS entityId, action, actor_name AS actorName, CAST(ROUND(UNIX_TIMESTAMP(occurred_at) * 1000) AS CHAR) AS at, reason, before_json AS beforeJson, after_json AS afterJson
    FROM cashflow_audits WHERE entity = ?${entityId ? ' AND entity_id = ?' : ''} ORDER BY id DESC LIMIT 200`, entityId ? [entity, entityId] : [entity]);
  return (rows as any[]).map(r => ({ id: Number(r.id), entity: r.entity, entityId: r.entityId, action: r.action, actorName: r.actorName, at: new Date(Number(r.at)).toISOString(), reason: r.reason,
    before: r.beforeJson ? JSON.parse(r.beforeJson) : null, after: r.afterJson ? JSON.parse(r.afterJson) : null }));
}

// ---- Opening balances (saldo awal at a date)
export async function listOpenings() {
  await ensureCashFlowSchema();
  const [rows] = await pool.query(`SELECT DATE_FORMAT(period_start, '%Y-%m-%d') AS date, CAST(cash_on_hand AS CHAR) AS cash, CAST(cash_on_bank AS CHAR) AS bank, CAST(petty_cash AS CHAR) AS petty, notes
    FROM cashflow_opening_balances ORDER BY period_start DESC`);
  return (rows as any[]).map(r => ({ date: r.date, CASH: money(decimal(r.cash)), BANK: money(decimal(r.bank)), PETTY: money(decimal(r.petty)), notes: r.notes }));
}
export function openingInput(body: any) {
  const value = (key: CashAccount, label: string) => {
    try { const v = decimal(String(body?.[key] ?? '0') || '0'); return money(v); } catch { throw new CashFlowInputError(`${label} harus angka Rupiah yang valid.`); }
  };
  const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';
  if (notes.length > 500) throw new CashFlowInputError('Keterangan maksimal 500 karakter.');
  return { CASH: value('CASH', 'Cash on Hand'), BANK: value('BANK', 'Cash on Bank'), PETTY: value('PETTY', 'Petty Cash'), notes };
}
export async function saveOpening(date: string, input: ReturnType<typeof openingInput>, actor: Actor) {
  await ensureCashFlowSchema();
  await closedCheck(date, 'Saldo awal');
  return inTransaction(async conn => {
    const [rows] = await conn.query(`SELECT CAST(cash_on_hand AS CHAR) AS CASH, CAST(cash_on_bank AS CHAR) AS BANK, CAST(petty_cash AS CHAR) AS PETTY, notes FROM cashflow_opening_balances WHERE period_start = ? FOR UPDATE`, [date]);
    const before = (rows as any[])[0] ?? null;
    await conn.query(`INSERT INTO cashflow_opening_balances (period_start, cash_on_hand, cash_on_bank, petty_cash, notes, updated_by) VALUES (?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE cash_on_hand = VALUES(cash_on_hand), cash_on_bank = VALUES(cash_on_bank), petty_cash = VALUES(petty_cash), notes = VALUES(notes), updated_by = VALUES(updated_by)`,
      [date, input.CASH, input.BANK, input.PETTY, input.notes, actor.id]);
    await audit(conn, 'opening', date, before ? 'UPDATE' : 'CREATE', actor, `Saldo awal ${date}`, before, input);
    return { date, ...input };
  });
}
export async function deleteOpening(date: string, actor: Actor) {
  await ensureCashFlowSchema();
  await closedCheck(date, 'Saldo awal');
  return inTransaction(async conn => {
    const [rows] = await conn.query(`SELECT CAST(cash_on_hand AS CHAR) AS CASH, CAST(cash_on_bank AS CHAR) AS BANK, CAST(petty_cash AS CHAR) AS PETTY, notes FROM cashflow_opening_balances WHERE period_start = ? FOR UPDATE`, [date]);
    const before = (rows as any[])[0];
    if (!before) throw new CashFlowInputError('Saldo awal tanggal itu tidak ada.');
    await conn.query('DELETE FROM cashflow_opening_balances WHERE period_start = ?', [date]);
    await audit(conn, 'opening', date, 'DELETE', actor, `Saldo awal ${date} dihapus`, before, null);
    return { date, deleted: true };
  });
}
// A percent applies from its date on; a date in a closed period cannot be set
// or removed, so a closed period keeps the percent it had.
export async function saveSharingRate(body: any, actor: Actor) {
  await ensureCashFlowSchema();
  const from = String(body?.from ?? '');
  if (!DATE.test(from) || Number.isNaN(Date.parse(`${from}T00:00:00Z`))) throw new CashFlowInputError('Tanggal berlaku wajib diisi.');
  const rate = { sharing1: Number(body?.sharing1), sharing2: Number(body?.sharing2) };
  for (const v of Object.values(rate)) if (!Number.isFinite(v) || v < 0 || v > 100) throw new CashFlowInputError('Persen Sharing Profit harus 0–100.');
  rate.sharing1 = Math.round(rate.sharing1 * 100) / 100; rate.sharing2 = Math.round(rate.sharing2 * 100) / 100;
  await closedCheck(from, 'Persen Sharing Profit');
  return inTransaction(async conn => {
    const [rows] = await conn.query('SELECT setting_value AS v FROM cashflow_settings WHERE setting_key = ? FOR UPDATE', [`sharing:${from}`]);
    const before = (rows as any[])[0] ? JSON.parse((rows as any[])[0].v) : null;
    await conn.query('INSERT INTO cashflow_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)', [`sharing:${from}`, JSON.stringify(rate), actor.id]);
    await audit(conn, 'setting', `sharing:${from}`, before ? 'UPDATE' : 'CREATE', actor, `Persen Sharing Profit berlaku ${from}`, before, rate);
    return { from, ...rate };
  });
}
export async function deleteSharingRate(from: string, actor: Actor) {
  await ensureCashFlowSchema();
  await closedCheck(from, 'Persen Sharing Profit');
  return inTransaction(async conn => {
    const [rows] = await conn.query('SELECT setting_value AS v FROM cashflow_settings WHERE setting_key = ? FOR UPDATE', [`sharing:${from}`]);
    if (!(rows as any[])[0]) throw new CashFlowInputError('Persen dengan tanggal berlaku itu tidak ada.');
    await conn.query('DELETE FROM cashflow_settings WHERE setting_key = ?', [`sharing:${from}`]);
    await audit(conn, 'setting', `sharing:${from}`, 'DELETE', actor, `Persen Sharing Profit berlaku ${from} dihapus`, JSON.parse((rows as any[])[0].v), null);
    return { from, deleted: true };
  });
}

// ---- API (/api/finance/v2/cashflow), FINANCE role; writes same-origin only.
export function createCashFlowRouter(db: SelectExecutor, authenticate: (req: Request) => Promise<Actor | null>, trustedOrigins: string[], options: { today: () => string; hdOutletEnabled: () => boolean }) {
  const router = Router();
  router.use(financeWriteGuard(authenticate, trustedOrigins));
  const actorOf = (res: any) => res.locals.actor as Actor;
  const fail = (res: any, error: unknown, fallback: string) => {
    if (error instanceof CashFlowInputError) { res.status(400).json({ error: error.message }); return; }
    if (error instanceof CashFlowConflict) { res.status(409).json({ error: error.message }); return; }
    if (error instanceof FinanceReadUnavailable) { logFinanceFailure(error); res.status(503).json({ error: 'Sumber data Finance tidak tersedia.' }); return; }
    console.error('[finance-cashflow]', error instanceof Error ? error.message : error);
    res.status(500).json({ error: fallback });
  };
  router.get('/', async (req, res) => {
    const q = req.query;
    const valid = (d: unknown) => typeof d === 'string' && DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
    if (!valid(q.startDate) || !valid(q.endDate) || String(q.endDate) < String(q.startDate)) { res.status(400).json({ error: 'Periode tidak valid.' }); return; }
    if ((Date.parse(`${q.endDate}T00:00:00Z`) - Date.parse(`${q.startDate}T00:00:00Z`)) / 86400000 > 400) { res.status(400).json({ error: 'Periode maksimal satu tahun.' }); return; }
    let outletIds: number[] | null = null;
    if (q.outletIds !== undefined && q.outletIds !== '') {
      if (typeof q.outletIds !== 'string' || !/^\d+(,\d+)*$/.test(q.outletIds)) { res.status(400).json({ error: 'Outlet tidak valid.' }); return; }
      outletIds = [...new Set(q.outletIds.split(',').map(Number))];
    }
    const all: Category[] = [...Object.keys(RECEIPTS), ...Object.keys(PAYMENTS), 'TRANSFER'] as Category[];
    const category = typeof q.category === 'string' && q.category ? q.category as Category : null;
    if (category && !all.includes(category)) { res.status(400).json({ error: 'Jenis transaksi tidak valid.' }); return; }
    try { res.json(await loadCashFlow(db, { startDate: String(q.startDate), endDate: String(q.endDate), outletIds, category }, { today: options.today(), hdOutletEnabled: options.hdOutletEnabled() })); }
    catch (error) { fail(res, error, 'Cash Flow gagal dimuat.'); }
  });
  router.post('/transactions', async (req, res) => {
    try { res.status(201).json(await createManual(manualInput(req.body), actorOf(res))); } catch (error) { fail(res, error, 'Transaksi gagal disimpan.'); }
  });
  const idOk = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
  router.put('/transactions/:id', async (req, res) => {
    if (!idOk(req.params.id) || !Number.isSafeInteger(req.body?.version)) { res.status(400).json({ error: 'Transaksi tidak valid.' }); return; }
    try { res.json(await updateManual(req.params.id, manualInput(req.body), req.body.version, String(req.body.reason ?? '').trim(), actorOf(res))); } catch (error) { fail(res, error, 'Transaksi gagal diubah.'); }
  });
  router.delete('/transactions/:id', async (req, res) => {
    if (!idOk(req.params.id) || !Number.isSafeInteger(req.body?.version)) { res.status(400).json({ error: 'Transaksi tidak valid.' }); return; }
    try { res.json(await deleteManual(req.params.id, req.body.version, String(req.body.reason ?? '').trim(), actorOf(res))); } catch (error) { fail(res, error, 'Transaksi gagal dihapus.'); }
  });
  router.get('/transactions/:id/history', async (req, res) => {
    if (!idOk(req.params.id)) { res.status(400).json({ error: 'Transaksi tidak valid.' }); return; }
    try { res.json(await history('transaction', req.params.id)); } catch (error) { fail(res, error, 'Riwayat gagal dimuat.'); }
  });
  router.get('/history', async (req, res) => {
    const entity = req.query.entity === 'opening' ? 'opening' : req.query.entity === 'setting' ? 'setting' : 'transaction';
    try { res.json(await history(entity, null)); } catch (error) { fail(res, error, 'Riwayat gagal dimuat.'); }
  });
  router.get('/openings', async (_req, res) => { try { res.json(await listOpenings()); } catch (error) { fail(res, error, 'Saldo awal gagal dimuat.'); } });
  router.put('/openings/:date', async (req, res) => {
    if (!DATE.test(req.params.date) || Number.isNaN(Date.parse(`${req.params.date}T00:00:00Z`))) { res.status(400).json({ error: 'Tanggal tidak valid.' }); return; }
    try { res.json(await saveOpening(req.params.date, openingInput(req.body), actorOf(res))); } catch (error) { fail(res, error, 'Saldo awal gagal disimpan.'); }
  });
  router.delete('/openings/:date', async (req, res) => {
    if (!DATE.test(req.params.date)) { res.status(400).json({ error: 'Tanggal tidak valid.' }); return; }
    try { res.json(await deleteOpening(req.params.date, actorOf(res))); } catch (error) { fail(res, error, 'Saldo awal gagal dihapus.'); }
  });
  router.get('/sharing-rates', async (_req, res) => { try { await ensureCashFlowSchema(); res.json(await readSharingRates()); } catch (error) { fail(res, error, 'Persen Sharing Profit gagal dimuat.'); } });
  router.put('/sharing-rates', async (req, res) => { try { res.json(await saveSharingRate(req.body ?? {}, actorOf(res))); } catch (error) { fail(res, error, 'Persen Sharing Profit gagal disimpan.'); } });
  router.delete('/sharing-rates/:from', async (req, res) => {
    if (!DATE.test(req.params.from)) { res.status(400).json({ error: 'Tanggal tidak valid.' }); return; }
    try { res.json(await deleteSharingRate(req.params.from, actorOf(res))); } catch (error) { fail(res, error, 'Persen Sharing Profit gagal dihapus.'); }
  });
  return router;
}
