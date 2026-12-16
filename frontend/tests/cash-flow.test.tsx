import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashFlowStatement, amountInput, cashFlowCsv, parseAmount, periodRange, transferNet, type CashFlowData, type Line } from '../src/finance/CashFlow.tsx';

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
  for (const text of ['A. Saldo awal', 'B. Penerimaan', 'C. Pengeluaran', 'D. Saldo akhir = A + B − C', 'Cash on Hand', 'Cash on Bank', 'Petty Cash', 'Rp3.618.500', 'Rp391.500', 'Transfer antar kas (1)', 'diisi per 2026-12-01']) assert.ok(html.includes(text), text);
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
