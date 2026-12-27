import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashFlowStatement, CashFlowStatus, openingFor, openingForm, openingValues, amountInput, cashFlowCsv, parseAmount, periodRange, transferNet, type CashFlowData, type Line } from '../src/finance/CashFlow.tsx';

const by = (CASH: string, BANK: string, PETTY = '0.000000') => ({ CASH, BANK, PETTY });
const sum = (total: string, b = by('0.000000', total)) => ({ total, byAccount: b });
const line = (extra: Partial<Line>): Line => ({ id: 'x', date: '2026-12-01', category: 'SALES_INCOME', label: 'Sales Income', account: 'BANK', amount: '1000.000000', outletId: 3, outletName: 'Cisalak', source: 'HD Outlet API', reference: 'hdo:1:SI', notes: '', manual: false, ...extra });
const data: CashFlowData = {
  opening: { ...by('0.000000', '1000000.000000', '50000.000000'), total: '1050000.000000' }, openingSetOn: '2026-12-01',
  receipts: [{ category: 'SALES_INCOME', label: 'Sales Income', ...sum('891500.000000', by('500000.000000', '391500.000000')) }, { category: 'LOAN_IN', label: 'Pinjaman', ...sum('2000000.000000') }],
  payments: [{ category: 'EXPENSE', label: 'Expense / DC', ...sum('23000.000000', by('23000.000000', '0.000000')), groups: [{ group: 'LC', ...sum('23000.000000', by('23000.000000', '0.000000')) }] }, { category: 'DIVIDEND', label: 'Pembayaran Dividen', ...sum('300000.000000') }],
  totalReceipts: sum('2891500.000000', by('500000.000000', '2391500.000000')), totalPayments: sum('323000.000000', by('23000.000000', '300000.000000')),
  transfers: { total: '100000.000000', count: 1 },
  closing: { ...by('477000.000000', '2991500.000000', '150000.000000'), total: '3618500.000000' },
  byOutlet: [], lines: [line({}), line({ id: 'M:1', category: 'TRANSFER', label: 'Transfer', account: 'BANK', toAccount: 'PETTY', amount: '100000.000000', outletId: null, outletName: null, manual: true, source: 'Input Cash Flow' })],
  filtered: null, complete: true, issues: [],
};

test('Cash Flow periods: Harian, Mingguan (Senin–Minggu), Bulanan, Tahunan', () => {
  assert.deepEqual(periodRange('day', '2026-12-15'), ['2026-12-15', '2026-12-15']);
  assert.deepEqual(periodRange('week', '2026-12-15'), ['2026-12-14', '2026-12-20'], '15 Des 2026 is a Tuesday');
  assert.deepEqual(periodRange('week', '2026-12-20'), ['2026-12-14', '2026-12-20'], 'Sunday ends its week');
  assert.deepEqual(periodRange('month', '2026-02-10'), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(periodRange('year', '2026-12-15'), ['2026-01-01', '2026-12-31']);
});

test('Cash Flow statement: A saldo awal, B penerimaan, C pengeluaran with DC groups, D saldo akhir, per kind of cash', () => {
  const html = renderToStaticMarkup(<CashFlowStatement data={data} />);
  for (const text of ['A. Saldo awal', 'B. Penerimaan', 'C. Pengeluaran', 'D. Saldo akhir = A + B − C', 'Cash on Hand', 'Cash on Bank', 'Petty Cash', 'Rp3.618.500', 'Rp391.500', 'Transfer antar kas (1)', 'diisi per 1 Des 2026']) assert.ok(html.includes(text), text);
  assert.match(html, /cf-indent">LC</);
});

test('Cash Flow statement: separate add buttons under Penerimaan and Pengeluaran, only for editors', () => {
  const withAdd = renderToStaticMarkup(<CashFlowStatement data={data} onAdd={() => {}} />);
  assert.ok(withAdd.includes('Tambah penerimaan') && withAdd.includes('Tambah pengeluaran'));
  assert.ok(withAdd.indexOf('Tambah penerimaan') < withAdd.indexOf('C. Pengeluaran'));
  const readOnly = renderToStaticMarkup(<CashFlowStatement data={data} />);
  assert.ok(!readOnly.includes('Tambah penerimaan') && !readOnly.includes('Tambah pengeluaran'));
});

test('a transfer moves a balance between kinds of cash and adds nothing to the total', () => {
  const net = transferNet(data.lines);
  assert.deepEqual([net.BANK, net.PETTY, net.CASH, net.BANK + net.PETTY + net.CASH], [-100000000000n, 100000000000n, 0n, 0n]);
});

test('Cash Flow CSV holds the four sections and every line with its source reference', () => {
  const csv = cashFlowCsv(data, '2026-12-01', '2026-12-31');
  for (const text of ['"A. Saldo awal"', '"Total penerimaan"', '"Total pengeluaran"', '"D. Saldo akhir"', '"hdo:1:SI"', '"Transfer antar kas"', '"Cash on Bank"']) assert.ok(csv.includes(text), text);
});

test('Rupiah input: decimals are kept, thousands dots are not read as decimals', () => {
  assert.equal(parseAmount('2500000.50'), '2500000.50', 'not 250000050');
  assert.equal(parseAmount('2500000,50'), '2500000.50');
  assert.equal(parseAmount('2.500.000,50'), '2500000.50');
  assert.equal(parseAmount('2.500.000'), '2500000');
  assert.equal(parseAmount('2.500'), '2500');
  assert.equal(parseAmount('Rp 2500000'), '2500000');
  assert.equal(parseAmount('2500000'), '2500000');
  for (const bad of ['', 'abc', '1,2,3', '-5', '2.5.0,0,1']) assert.equal(parseAmount(bad), null, bad);
});

test('editing an amount shows it so that saving again keeps the same value', () => {
  for (const [stored, shown, back] of [['2500000.500000', '2500000,5', '2500000.5'], ['250000.750000', '250000,75', '250000.75'], ['1.125000', '1,125', '1.125'], ['3000.000000', '3000', '3000'], ['0.000000', '0', '0']]) {
    assert.equal(amountInput(stored), shown, stored);
    assert.equal(parseAmount(amountInput(stored)), back, `${stored} round trip`);
  }
});

const openings = [{ date: '2026-12-01', CASH: '18500000.000000', BANK: '642000000.000000', PETTY: '5000000.000000', notes: 'Rekening koran' }, { date: '2026-06-01', CASH: '1.000000', BANK: '2.000000', PETTY: '3.000000', notes: '' }];

test('saldo awal: a date that has one opens with its stored values and note', () => {
  assert.deepEqual(openingForm(openings, '2026-12-01'), { date: '2026-12-01', CASH: '18500000', BANK: '642000000', PETTY: '5000000', notes: 'Rekening koran' });
  assert.deepEqual(openingForm(openings, '2026-12-02'), { date: '2026-12-02', CASH: '', BANK: '', PETTY: '', notes: '' });
});

test('saldo awal: a blank kind of cash is refused, never saved as Rp0', () => {
  const form = { date: '2026-12-01', CASH: '', BANK: '700.000.000', PETTY: '0', notes: '' };
  assert.match((openingValues(form) as { error: string }).error, /Cash on Hand belum diisi/);
  assert.match((openingValues({ ...form, CASH: 'abc' }) as { error: string }).error, /Cash on Hand tidak valid/);
  assert.deepEqual(openingValues({ ...form, CASH: '0' }), { values: { CASH: '0', BANK: '700000000', PETTY: '0' } });
});

test('saldo awal: a period uses the last one on or before its start', () => {
  assert.equal(openingFor(openings, '2026-12-01')?.date, '2026-12-01');
  assert.equal(openingFor(openings, '2026-11-30')?.date, '2026-06-01');
  assert.equal(openingFor(openings, '2026-05-31'), null);
});

test('numbers of another period are named as such while loading and after a failure', () => {
  const wanted = { startDate: '2026-01-01', endDate: '2026-12-31' }, shown = { startDate: '2026-12-01', endDate: '2026-12-31' };
  const loading = renderToStaticMarkup(<CashFlowStatus loading error="" wanted={wanted} shown={shown} />);
  assert.ok(loading.includes('Memuat 1 Jan 2026 – 31 Des 2026') && loading.includes('masih periode 1 Des 2026 – 31 Des 2026'));
  const failed = renderToStaticMarkup(<CashFlowStatus loading={false} error="Layanan bermasalah." wanted={wanted} shown={shown} />);
  assert.ok(failed.includes('role="alert"') && failed.includes('masih periode 1 Des 2026 – 31 Des 2026') && failed.includes('Coba lagi'));
  const ready = renderToStaticMarkup(<CashFlowStatus loading={false} error="" wanted={shown} shown={shown} />);
  assert.ok(!ready.includes('masih periode'));
});
