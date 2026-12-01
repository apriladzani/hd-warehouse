import test from 'node:test';
import assert from 'node:assert/strict';
import { closeOutletSummary, type ClosingPreview } from '../src/components/admin/AdminWorkspace.tsx';

const request = (id: number, status: string, returnsStock = false, locked: string | null = null) => ({ id, requestCode: `REQ-${id}`, requestDate: '2026-11-20', status, totalAmount: 100000, requesterName: 'Kasir', returnsStock, locked });
const preview = (requests: ClosingPreview['requests'], users: ClosingPreview['users'] = []): ClosingPreview => ({ outlet: { id: 5, name: 'Bantar Malam', isActive: false, archived: false }, users, requests });

test('closing with nothing ticked keeps every request and archives the outlet', () => {
  const summary = closeOutletSummary(preview([request(1, 'Approved', true), request(2, 'Pending')]), []);
  assert.equal(summary.archive, true);
  assert.equal(summary.confirm, 'Tutup & arsipkan outlet');
  assert.match(summary.lines.join(' '), /Tidak ada request yang dihapus/);
  assert.match(summary.lines.join(' '), /2 request tetap tersimpan dengan nama outlet Bantar Malam/);
});

test('ticked approved requests say their stock comes back first; some kept means archive', () => {
  const summary = closeOutletSummary(preview([request(1, 'Approved', true), request(2, 'Pending'), request(3, 'Rejected')]), [1, 2]);
  assert.match(summary.lines[0], /2 request dihapus permanen; 1 di antaranya sudah di-approve, stoknya dikembalikan/);
  assert.match(summary.lines[1], /1 request tetap tersimpan/);
  assert.equal(summary.archive, true);
});

test('every request ticked: the outlet has no history left and is deleted for good', () => {
  const summary = closeOutletSummary(preview([request(1, 'Cancelled'), request(2, 'Pending')], [{ id: 9, name: 'Kasir Bantar', email: 'k@x' }]), [1, 2]);
  assert.equal(summary.archive, false);
  assert.equal(summary.confirm, 'Hapus outlet');
  assert.match(summary.lines.join(' '), /dihapus permanen/);
  assert.match(summary.lines.join(' '), /1 akun dicabut dari outlet ini \(Kasir Bantar\)/);
});

test('an outlet without requests is deleted for good', () => {
  const summary = closeOutletSummary(preview([]), []);
  assert.equal(summary.archive, false);
  assert.match(summary.lines[1], /tidak punya riwayat lagi dan dihapus permanen/);
});
