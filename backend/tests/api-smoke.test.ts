// End-to-end smoke test of the operational API: every route is called over real
// HTTP against the real Express app, with a temporary database. It checks that
// each route is reachable, enforces its access rule and changes the state it
// claims to — not the finance arithmetic, which has its own tests.
// NODE_ENV=test keeps server.ts from listening on the real port.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import bcrypt from 'bcryptjs';
import { closePool, withTemporaryDatabase } from './helpers/temporaryDatabase.ts';

after(closePool);

const FINANCE_PASSWORD = 'finance-smoke-only';
const todayJakarta = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());

// One client per account: keeps that account's session cookies, like a browser.
function client(base: string) {
  const jar = new Map<string, string>();
  return {
    cookies: jar,
    async call(method: string, path: string, body?: unknown) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const header of response.headers.getSetCookie()) {
        const [pair] = header.split(';');
        const index = pair.indexOf('=');
        const [name, value] = [pair.slice(0, index).trim(), pair.slice(index + 1)];
        if (value) jar.set(name, value); else jar.delete(name);
      }
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    },
  };
}

async function seed(connection: any) {
  await connection.query("INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES (1, 'smoke-outlet', 'Smoke Outlet', 1)");
  await connection.query(`INSERT INTO users (id, name, username, email, password, role, outlet_id, is_active) VALUES
    (1, 'Outlet Smoke', 'smoke-outlet-user', 'outlet@smoke.test', 'outlet-pass', 'OUTLET', 1, 1),
    (2, 'Gudang Smoke', 'smoke-warehouse', 'warehouse@smoke.test', 'warehouse-pass', 'WAREHOUSE', NULL, 1)`);
  await connection.query(`INSERT INTO items (id, item_name, category, item_code, price, avg_purchase_price, current_stock) VALUES
    (1, 'Ayam Mentah (kg)', 'Raw Material', 'RM-801', 45000, 20000, 100),
    (2, 'Box Nasi (pack/10)', 'Packaging', 'PKG-801', 12000, 9000, 100)`);
  // getInventory() auto-seeds the HD catalog when it holds fewer than 10 items;
  // these filler rows keep that background seeding out of the smoke test.
  await connection.query(`INSERT INTO items (item_name, category, item_code, price, avg_purchase_price, current_stock)
    SELECT CONCAT('Filler ', n), 'Support Material', CONCAT('SM-80', n), 1000, 1000, 0 FROM (SELECT 1 n UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9) f`);
  // Approval records the cost of the moment, but only for an item that has been
  // bought before; without this history every HPP would be reported as unknown.
  await connection.query("INSERT INTO vendors (id, vendor_code, vendor_name) VALUES (1, 'VND-SEED', 'Vendor Seed')");
  await connection.query("INSERT INTO purchase_transactions (id, transaction_code, vendor_id, payment_method, transaction_date, total_amount) VALUES (1, 'IN-SEED', 1, 'Transfer', ?, 2000000)", [todayJakarta()]);
  await connection.query("INSERT INTO purchase_items (purchase_id, item_id, quantity, price, subtotal, avg_cost_after) VALUES (1, 1, 100, 20000, 2000000, 20000), (1, 2, 100, 9000, 900000, 9000)");
  await connection.query('INSERT INTO finance_security (id, password_hash, password_version) VALUES (1, ?, 1) ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), password_version = VALUES(password_version)', [await bcrypt.hash(FINANCE_PASSWORD, 10)]);
}

async function withApi(run: (api: { outlet: ReturnType<typeof client>; warehouse: ReturnType<typeof client>; anonymous: ReturnType<typeof client>; connection: any; base: string }) => Promise<void>) {
  process.env.NODE_ENV = 'test';
  await withTemporaryDatabase(async (connection) => {
    await seed(connection);
    const { app } = await import('../src/server.ts');
    const server: Server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    try {
      const outlet = client(base), warehouse = client(base), anonymous = client(base);
      assert.equal((await outlet.call('POST', '/api/auth/login', { email: 'outlet@smoke.test', password: 'outlet-pass' })).status, 200);
      assert.equal((await warehouse.call('POST', '/api/auth/login', { email: 'warehouse@smoke.test', password: 'warehouse-pass' })).status, 200);
      await run({ outlet, warehouse, anonymous, connection, base });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}

// An outlet request with two lines, ready for the warehouse to decide on.
const twoLineRequest = (outlet: ReturnType<typeof client>) => outlet.call('POST', '/api/requests', {
  paymentMethod: 'Transfer', requestDate: todayJakarta(),
  items: [{ itemId: 1, quantity: 5, price: 45000 }, { itemId: 2, quantity: 4, price: 12000 }],
});

test('login is required and the role decides who may create a request', async () => {
  await withApi(async ({ outlet, warehouse, anonymous }) => {
    assert.equal((await anonymous.call('POST', '/api/requests', { items: [{ itemId: 1, quantity: 1, price: 1 }] })).status, 401);
    assert.equal((await warehouse.call('POST', '/api/requests', { items: [{ itemId: 1, quantity: 1, price: 1 }] })).status, 403);
    assert.equal((await outlet.call('POST', '/api/requests', { items: [] })).status, 400);

    const created = await twoLineRequest(outlet);
    assert.equal(created.status, 200);
    assert.equal(created.body.request.outletId, 1); // the requester's outlet, recorded on the request
    assert.equal(created.body.request.status, 'Pending');
    assert.match(created.body.request.requestCode, /^REQ-/);

    const detail = await warehouse.call('GET', `/api/requests/${created.body.request.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.request.items.length, 2);
    assert.equal((await warehouse.call('GET', '/api/requests?status=Pending')).body.requests.length, 1);
    assert.equal((await warehouse.call('GET', '/api/requests/999999')).status, 404);
  });
});

// The scenario from the bug report: one outlet request, Barang A qty 3 and
// Barang B qty 3. Each test returns the two line ids and a reader for them.
async function requestAB(outlet: ReturnType<typeof client>, connection: any) {
  const request = (await outlet.call('POST', '/api/requests', {
    paymentMethod: 'Transfer', requestDate: todayJakarta(),
    items: [{ itemId: 1, quantity: 3, price: 45000 }, { itemId: 2, quantity: 3, price: 12000 }],
  })).body.request;
  const [lines]: any = await connection.query('SELECT id FROM request_items WHERE request_id = ? ORDER BY id', [request.id]);
  return { id: request.id as number, a: lines[0].id as number, b: lines[1].id as number };
}
const lineState = (detail: any, lineId: number) => {
  const line = detail.items.find((item: any) => item.id === lineId);
  return [line.status, Number(line.approvedQuantity || 0)];
};
const stockOf = async (connection: any) => {
  const [rows]: any = await connection.query('SELECT current_stock FROM items WHERE id IN (1, 2) ORDER BY id');
  return rows.map((row: any) => Number(row.current_stock));
};

test('Kasus 1: approving part of one line leaves the other line pending', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const r = await requestAB(outlet, connection);
    const detailOf = async () => (await warehouse.call('GET', `/api/requests/${r.id}`)).body.request;

    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/items/${r.a}/approve`, { staffName: 'Gudang', approvedQuantity: 2 })).status, 200);
    let detail = await detailOf();
    assert.deepEqual(lineState(detail, r.a), ['Approved', 2]);
    assert.deepEqual(lineState(detail, r.b), ['Pending', 0], 'Barang B is untouched');
    assert.equal(detail.status, 'Pending', 'a request with a pending line is still in progress');
    assert.deepEqual(await stockOf(connection), [98, 100], 'only the 2 approved units of A left the warehouse');

    // The cost of the sale is fixed at approval, from the purchase history.
    const [cost]: any = await connection.query('SELECT unit_cost, cogs_amount FROM inventory_cost_snapshots WHERE request_item_id = ?', [r.a]);
    assert.equal(Number(cost[0].unit_cost), 20000);
    assert.equal(Number(cost[0].cogs_amount), 40000);

    // A decided line cannot be decided again; the pending one still can.
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/items/${r.a}/approve`, {})).status, 400);
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/items/${r.a}/reject`, {})).status, 400);
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/items/${r.b}/approve`, { staffName: 'Gudang' })).status, 200);
    detail = await detailOf();
    assert.deepEqual(lineState(detail, r.b), ['Approved', 3]);
    assert.equal(detail.status, 'Partially Approved', 'A was only partly approved');
    assert.deepEqual(await stockOf(connection), [98, 97]);

    const outgoing = (await warehouse.call('GET', '/api/history/outgoing')).body.history;
    const soldLines = outgoing.flatMap((entry: any) => entry.items ?? []).filter((line: any) => line.status === 'Approved');
    assert.deepEqual(soldLines.map((line: any) => line.approvedQuantity).sort(), [2, 3]);
  });
});

test('Kasus 2: rejecting one line leaves the other line pending, and moves no stock', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const r = await requestAB(outlet, connection);
    const detailOf = async () => (await warehouse.call('GET', `/api/requests/${r.id}`)).body.request;

    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/items/${r.a}/reject`, { staffName: 'Gudang' })).status, 200);
    let detail = await detailOf();
    assert.deepEqual(lineState(detail, r.a), ['Rejected', 0]);
    assert.deepEqual(lineState(detail, r.b), ['Pending', 0], 'Barang B is neither approved nor rejected');
    assert.equal(detail.status, 'Pending');
    assert.deepEqual(await stockOf(connection), [100, 100]);
    const [booked]: any = await connection.query('SELECT COUNT(*) AS n FROM inventory_cost_snapshots WHERE request_item_id IN (?, ?)', [r.a, r.b]);
    assert.equal(Number(booked[0].n), 0, 'no sale is booked for either line');

    // Rejecting the other line too: every line rejected means the request is Rejected.
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/items/${r.b}/reject`, { staffName: 'Gudang' })).status, 200);
    detail = await detailOf();
    assert.equal(detail.status, 'Rejected');
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {})).status, 400, 'nothing left to approve');
  });
});

test('Kasus 3: Approve Semua approves every line in full', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const r = await requestAB(outlet, connection);
    // Quantities sent by an older client are ignored: Approve Semua is always the full request.
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, { staffName: 'Gudang', customQuantities: { [r.a]: 1, [r.b]: 0 } })).status, 200);
    const detail = (await warehouse.call('GET', `/api/requests/${r.id}`)).body.request;
    assert.deepEqual(lineState(detail, r.a), ['Approved', 3]);
    assert.deepEqual(lineState(detail, r.b), ['Approved', 3]);
    assert.equal(detail.status, 'Approved');
    assert.deepEqual(await stockOf(connection), [97, 97]);
    // HPP is captured at approval time by this route as well.
    const [cost]: any = await connection.query('SELECT request_item_id, unit_cost, approved_quantity FROM inventory_cost_snapshots WHERE request_item_id IN (?, ?) ORDER BY request_item_id', [r.a, r.b]);
    assert.deepEqual(cost.map((row: any) => [Number(row.unit_cost), Number(row.approved_quantity)]), [[20000, 3], [9000, 3]]);

    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {})).status, 400, 'a finished request cannot be approved again');
    assert.equal((await warehouse.call('POST', '/api/requests/999999/approve-all', {})).status, 400);
  });
});

test('Approve Semua after a per-line decision never overwrites that decision', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    // A approved for 2 of 3, then Approve Semua: A keeps 2, B gets its full 3.
    const partly = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${partly.id}/items/${partly.a}/approve`, { approvedQuantity: 2 });
    assert.equal((await warehouse.call('POST', `/api/requests/${partly.id}/approve-all`, {})).status, 200);
    let detail = (await warehouse.call('GET', `/api/requests/${partly.id}`)).body.request;
    assert.deepEqual([lineState(detail, partly.a), lineState(detail, partly.b)], [['Approved', 2], ['Approved', 3]]);
    assert.equal(detail.status, 'Partially Approved');
    const [aSales]: any = await connection.query('SELECT COUNT(*) AS n FROM inventory_cost_snapshots WHERE request_item_id = ?', [partly.a]);
    assert.equal(Number(aSales[0].n), 1, 'A is not sold a second time');

    // A rejected, then Approve Semua: A stays rejected, B is approved.
    const rejected = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${rejected.id}/items/${rejected.a}/reject`, {});
    assert.equal((await warehouse.call('POST', `/api/requests/${rejected.id}/approve-all`, {})).status, 200);
    detail = (await warehouse.call('GET', `/api/requests/${rejected.id}`)).body.request;
    assert.deepEqual([lineState(detail, rejected.a), lineState(detail, rejected.b)], [['Rejected', 0], ['Approved', 3]]);
    assert.equal(detail.status, 'Partially Approved');
    // Stock: 2 + 3 from the first request, 3 from the second.
    assert.deepEqual(await stockOf(connection), [98, 94]);
  });
});

test('incoming history and the operational dashboard report what was received', async () => {
  await withApi(async ({ warehouse, anonymous, outlet }) => {
    const received = await warehouse.call('POST', '/api/inventory/incoming', {
      vendorCode: 'VND-SMOKE', vendorName: 'Vendor Smoke', paymentMethod: 'Transfer', transactionDate: todayJakarta(),
      items: [{ itemId: 1, itemName: 'Ayam Mentah (kg)', quantity: 10, price: 25000 }],
    });
    assert.equal(received.status, 200);

    const incoming = (await warehouse.call('GET', '/api/history/incoming')).body.history;
    const entry = incoming.find((row: any) => row.transactionCode === received.body.transaction?.transactionCode || row.transactionCode !== 'IN-SEED');
    assert.equal(incoming.length, 2); // the seeded purchase plus this one
    assert.equal(entry.items[0].quantity, 10);
    assert.equal(entry.items[0].price, 25000);

    // The operational dashboard is Warehouse-only and needs a session.
    assert.equal((await anonymous.call('GET', '/api/dashboard/warehouse-ops-stats')).status, 401);
    assert.equal((await outlet.call('GET', '/api/dashboard/warehouse-ops-stats')).status, 403);
    const dashboard = await warehouse.call('GET', '/api/dashboard/warehouse-ops-stats');
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.body.items.find((item: any) => item.itemCode === 'RM-801').currentStock, 110);
    assert.equal(dashboard.body.purchases.length, 2);
  });
});

test('finance password gate: Warehouse only, wrong password refused, session opens the report', async () => {
  await withApi(async ({ warehouse, outlet, anonymous }) => {
    assert.equal((await anonymous.call('GET', '/api/finance/access/status')).status, 403);
    assert.equal((await outlet.call('POST', '/api/finance/access/verify', { password: FINANCE_PASSWORD })).status, 403);

    // A Warehouse session alone is not enough to read the finance report.
    assert.equal((await warehouse.call('GET', '/api/dashboard/finance-stats')).body.code, 'FINANCE_ACCESS_REQUIRED');
    const before = await warehouse.call('GET', '/api/finance/access/status');
    assert.deepEqual([before.body.configured, before.body.active], [true, false]);

    assert.equal((await warehouse.call('POST', '/api/finance/access/verify', { password: 'wrong' })).status, 401);
    assert.equal(warehouse.cookies.has('hd_finance_access'), false);

    const verified = await warehouse.call('POST', '/api/finance/access/verify', { password: FINANCE_PASSWORD });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.expiresIn, 900);
    assert.ok(warehouse.cookies.get('hd_finance_access'));
    assert.equal((await warehouse.call('GET', '/api/finance/access/status')).body.active, true);

    const report = await warehouse.call('GET', '/api/dashboard/finance-stats');
    assert.equal(report.status, 200);
    assert.ok(Array.isArray(report.body.itemProfitability));
    assert.equal(report.body.viewer.lockedOutletId, null);

    // Logging out of the gate closes the report again, without ending the login.
    assert.equal((await warehouse.call('POST', '/api/finance/access/logout')).status, 200);
    assert.equal((await warehouse.call('GET', '/api/dashboard/finance-stats')).body.code, 'FINANCE_ACCESS_REQUIRED');
    assert.equal((await warehouse.call('GET', '/api/requests')).status, 200);
  });
});

test('closing a period warns about the requests still waiting for approval', async () => {
  await withApi(async ({ outlet, warehouse }) => {
    assert.deepEqual((await warehouse.call('GET', '/api/inventory/stock-opname/pending-requests')).body, { count: 0, requests: [] });

    const undecided = (await twoLineRequest(outlet)).body.request;
    const decided = (await twoLineRequest(outlet)).body.request;
    const settled = await warehouse.call('POST', `/api/requests/${decided.id}/approve-all`, { staffName: 'Gudang' });
    assert.equal(settled.status, 200);

    // Half decided: one line approved, the other still waiting.
    const half = (await twoLineRequest(outlet)).body.request;
    const halfLines = (await warehouse.call('GET', `/api/requests/${half.id}`)).body.request.items;
    assert.equal((await warehouse.call('POST', `/api/requests/${half.id}/items/${halfLines[0].id}/approve`, {})).status, 200);

    const warning = (await warehouse.call('GET', '/api/inventory/stock-opname/pending-requests')).body;
    assert.equal(warning.count, 2); // the undecided request and the half-decided one, not the settled one
    const byCode = (code: string) => warning.requests.find((request: any) => request.requestCode === code);
    assert.equal(byCode(decided.requestCode), undefined);
    assert.equal(byCode(undecided.requestCode).outletName, 'Smoke Outlet');
    assert.deepEqual([byCode(undecided.requestCode).pendingItems, byCode(undecided.requestCode).pendingQuantity], [2, 9]);
    assert.deepEqual([byCode(half.requestCode).pendingItems, byCode(half.requestCode).pendingQuantity], [1, 4], 'only the line still waiting');

    // The same list comes back with the closing itself, read inside its transaction.
    const closed = await warehouse.call('POST', '/api/inventory/stock-opname', {
      examinationDate: todayJakarta(), createdBy: 'Gudang', createdByUserId: 2, submissionKey: 'smoke-closing',
      physicalStocks: [{ itemId: 1, physicalStock: 98 }, { itemId: 2, physicalStock: 96 }],
    });
    assert.equal(closed.status, 201);
    assert.deepEqual(closed.body.opname.pendingRequests, warning);

    // Still pending after the closing, so it falls into the period that just opened.
    assert.equal((await warehouse.call('GET', '/api/inventory/stock-opname/pending-requests')).body.count, 2);
    const periods = (await warehouse.call('GET', '/api/dashboard/finance-periods')).body;
    assert.equal(periods.status ?? 200, 200);
  });
});

test('Google sign-in: hidden until configured, state is enforced, and every outcome lands on /login', async () => {
  const saved = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET, redirect: process.env.GOOGLE_REDIRECT_URI };
  const raw = (base: string, path: string, cookie?: string) => fetch(`${base}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  try {
    await withApi(async ({ anonymous, warehouse, base }) => {
      delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; delete process.env.GOOGLE_REDIRECT_URI;
      assert.deepEqual((await anonymous.call('GET', '/api/auth/providers')).body, { google: false });
      const off = await raw(base, '/api/auth/google');
      assert.equal(off.status, 303);
      assert.equal(off.headers.get('location'), '/login?oauth_error=unconfigured');

      process.env.GOOGLE_CLIENT_ID = 'smoke-client';
      process.env.GOOGLE_CLIENT_SECRET = 'smoke-secret';
      process.env.GOOGLE_REDIRECT_URI = `${base}/api/auth/google/callback`;
      assert.deepEqual((await anonymous.call('GET', '/api/auth/providers')).body, { google: true });

      const start = await raw(base, '/api/auth/google');
      assert.equal(start.status, 302);
      const google = new URL(start.headers.get('location')!);
      assert.equal(google.origin, 'https://accounts.google.com');
      const stateCookie = start.headers.getSetCookie().find((header) => header.startsWith('hd_google_oauth='))!;
      assert.match(stateCookie, /HttpOnly/);
      assert.match(stateCookie, /SameSite=Lax/);
      assert.match(stateCookie, /Path=\/api\/auth\/google/);
      const cookie = stateCookie.split(';')[0];
      const state = google.searchParams.get('state');

      const landing = async (path: string, withCookie = true) => {
        const reply = await raw(base, path, withCookie ? cookie : undefined);
        assert.equal(reply.status, 303, path);
        assert.ok(!reply.headers.getSetCookie().some((header) => header.startsWith('hd_operational_session=') && !/Max-Age=0/.test(header)), `${path} must not open a session`);
        return reply.headers.get('location');
      };
      // A forged or replayed callback: the state does not match the cookie.
      assert.equal(await landing('/api/auth/google/callback?code=x&state=forged'), '/login?oauth_error=state');
      // No cookie at all, as when the callback is opened in another browser.
      assert.equal(await landing(`/api/auth/google/callback?code=x&state=${state}`, false), '/login?oauth_error=state');
      // The user pressed cancel on Google's screen.
      assert.equal(await landing('/api/auth/google/callback?error=access_denied'), '/login?oauth_error=cancelled');

      // The page asks who it is after a redirect; only a real session answers.
      assert.equal((await anonymous.call('GET', '/api/auth/session')).status, 401);
      const me = await warehouse.call('GET', '/api/auth/session');
      assert.equal(me.status, 200);
      assert.equal(me.body.user.email, 'warehouse@smoke.test');
      assert.equal(me.body.user.password, undefined);
    });
  } finally {
    for (const [key, value] of [['GOOGLE_CLIENT_ID', saved.id], ['GOOGLE_CLIENT_SECRET', saved.secret], ['GOOGLE_REDIRECT_URI', saved.redirect]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

// ---- Cancelling an approved request -------------------------------------
const cancel = (who: ReturnType<typeof client>, requestId: number, reason?: string) =>
  who.call('POST', `/api/requests/${requestId}/cancel`, reason === undefined ? {} : { reason });
const returnMovements = async (connection: any, requestCode: string) => {
  const [rows]: any = await connection.query("SELECT item_id, quantity, stock_before, stock_after, notes, created_by, created_by_user_id FROM stock_movements WHERE movement_type = 'CANCEL_RETURN' AND reference_id = ? ORDER BY item_id", [requestCode]);
  return rows;
};
// The ledger and the warehouse must move together. The smoke seed records a
// purchase with no matching IN movement, so the open period already ends 100
// above the real stock before any request; what matters is that approving and
// cancelling never change that gap, and that a cancelled sale is not sold.
const ledgerGap = async (connection: any) => {
  const { loadLedger, ledgerRows } = await import('../src/db/periodClosing.ts');
  const open = ledgerRows(await loadLedger(), null);
  const [stock]: any = await connection.query('SELECT id, current_stock FROM items WHERE id IN (1, 2) ORDER BY id');
  return stock.map((row: any) => ({ gap: Number(open.get(row.id)?.closingStock) - Number(row.current_stock), sold: open.get(row.id)?.soldQuantity }));
};

test('Batal 1: a fully approved request returns every approved unit and becomes Cancelled', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const before = await ledgerGap(connection);
    const r = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {});
    assert.deepEqual(await stockOf(connection), [97, 97]);
    assert.deepEqual((await ledgerGap(connection)).map((row: any) => row.sold), [3, 3]);
    const code = (await warehouse.call('GET', `/api/requests/${r.id}`)).body.request.requestCode;

    const result = await cancel(outlet, r.id, '  Tidak jadi dipakai  ');
    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'Cancelled');
    assert.deepEqual(await stockOf(connection), [100, 100]);

    const detail = (await outlet.call('GET', `/api/requests/${r.id}`)).body.request;
    assert.equal(detail.status, 'Cancelled');
    // Approved lines become Cancelled and keep the quantity that was returned.
    assert.deepEqual([lineState(detail, r.a), lineState(detail, r.b)], [['Cancelled', 3], ['Cancelled', 3]]);
    assert.equal(detail.cancellation.cancelledByName, 'Outlet Smoke');
    assert.equal(detail.cancellation.cancelledByRole, 'OUTLET');
    assert.equal(detail.cancellation.reason, 'Tidak jadi dipakai');
    assert.equal(detail.cancellation.returnedQuantity, 6);
    assert.ok(!Number.isNaN(Date.parse(detail.cancellation.cancelledAt)));

    const moves = await returnMovements(connection, code);
    assert.deepEqual(moves.map((m: any) => [m.item_id, m.quantity, m.stock_before, m.stock_after]), [[1, 3, 97, 100], [2, 3, 97, 100]]);
    assert.equal(moves[0].created_by, 'Outlet Smoke');
    assert.equal(moves[0].created_by_user_id, 1);
    assert.match(moves[0].notes, /Tidak jadi dipakai/);

    // Not a sale any more: nothing sold, and the ledger moved with the stock.
    assert.deepEqual(await ledgerGap(connection), before);
  });
});

test('Batal 2: a partly approved request returns only what was approved; the rejected line returns nothing', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const before = await ledgerGap(connection);
    const r = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${r.id}/items/${r.a}/approve`, { approvedQuantity: 2 });
    await warehouse.call('POST', `/api/requests/${r.id}/items/${r.b}/reject`, {});
    assert.equal((await warehouse.call('GET', `/api/requests/${r.id}`)).body.request.status, 'Partially Approved');
    assert.deepEqual(await stockOf(connection), [98, 100]);

    // The warehouse may cancel on the outlet's behalf.
    const result = await cancel(warehouse, r.id);
    assert.equal(result.status, 200);
    assert.deepEqual(await stockOf(connection), [100, 100], 'A gets its 2 back (not the 3 requested); B was never cut');
    const detail = (await warehouse.call('GET', `/api/requests/${r.id}`)).body.request;
    assert.equal(detail.status, 'Cancelled');
    assert.deepEqual([lineState(detail, r.a), lineState(detail, r.b)], [['Cancelled', 2], ['Rejected', 0]]);
    assert.equal(detail.cancellation.cancelledByRole, 'WAREHOUSE');
    assert.equal(detail.cancellation.reason, null);
    const moves = await returnMovements(connection, detail.requestCode);
    assert.deepEqual(moves.map((m: any) => [m.item_id, m.quantity]), [[1, 2]]);
    assert.deepEqual(await ledgerGap(connection), before);
  });
});

test('Batal 3: a request cannot be cancelled twice, so stock never comes back twice', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const r = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {});
    assert.equal((await cancel(outlet, r.id)).status, 200);
    const again = await cancel(outlet, r.id);
    assert.equal(again.status, 409);
    assert.match(again.body.error, /sudah dibatalkan/);
    assert.equal((await cancel(warehouse, r.id)).status, 409);
    assert.deepEqual(await stockOf(connection), [100, 100]);
    assert.equal((await returnMovements(connection, (await outlet.call('GET', `/api/requests/${r.id}`)).body.request.requestCode)).length, 2);
    // Simultaneous cancellations are serialised by the FOR UPDATE lock on the
    // request row. This harness runs every query on one connection, so it
    // cannot reproduce true concurrency; the sequential repeat above is the
    // same check the second transaction makes once the first commits.
    // A cancelled request cannot be decided again either.
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {})).status, 400);
  });
});

test('Batal 4: rejected and pending requests cannot be cancelled', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const rejected = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${rejected.id}/items/${rejected.a}/reject`, {});
    await warehouse.call('POST', `/api/requests/${rejected.id}/items/${rejected.b}/reject`, {});
    const refused = await cancel(outlet, rejected.id);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /ditolak/);

    const pending = await requestAB(outlet, connection);
    const notYet = await cancel(outlet, pending.id);
    assert.equal(notYet.status, 409);
    assert.match(notYet.body.error, /menunggu persetujuan/);
    assert.equal((await outlet.call('GET', `/api/requests/${pending.id}`)).body.request.status, 'Pending');
    assert.deepEqual(await stockOf(connection), [100, 100]);
  });
});

// Production had an older request_cancellations table (id, request_id,
// cancelled_by, reason, cancelled_at): every cancellation failed on the
// missing columns and was rolled back. The missing columns are added.
test('Batal: Warehouse cancels on a server with the old request_cancellations table, for every status that allows it', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const { addMissingRequestCancellationColumns } = await import('../src/db/repository.ts');
    await connection.query('DROP TEMPORARY TABLE request_cancellations');
    await connection.query(`CREATE TEMPORARY TABLE request_cancellations (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, request_id INT NOT NULL, cancelled_by INT NULL,
      reason TEXT NULL, cancelled_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP, KEY request_id (request_id), KEY cancelled_by (cancelled_by)) ENGINE=InnoDB`);
    const full = await requestAB(outlet, connection);
    assert.equal((await warehouse.call('POST', `/api/requests/${full.id}/approve-all`, { staffName: 'Gudang' })).status, 200);
    const before = await stockOf(connection);

    // The bug: the old table refuses the cancellation and nothing changes.
    const broken = await warehouse.call('POST', `/api/requests/${full.id}/cancel`, { reason: 'Salah kirim' });
    assert.equal(broken.status, 500);
    assert.deepEqual(await stockOf(connection), before, 'rolled back: no stock moved');

    await addMissingRequestCancellationColumns(connection);
    await addMissingRequestCancellationColumns(connection); // a second run changes nothing
    const [columns]: any = await connection.query('SHOW COLUMNS FROM request_cancellations');
    assert.deepEqual(columns.map((c: any) => c.Field), ['id', 'request_id', 'cancelled_by', 'reason', 'cancelled_at', 'cancelled_by_user_id', 'cancelled_by_name', 'cancelled_by_role', 'returned_quantity'], 'only added, nothing removed');

    // Approved: every approved unit comes back, the request and its lines are Cancelled.
    const done = await warehouse.call('POST', `/api/requests/${full.id}/cancel`, { reason: 'Salah kirim' });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual(await stockOf(connection), [before[0] + 3, before[1] + 3]);
    const detail = (await warehouse.call('GET', `/api/requests/${full.id}`)).body.request;
    assert.equal(detail.status, 'Cancelled');
    assert.ok(detail.items.every((line: any) => line.status === 'Cancelled'));
    const [[logged]]: any = await connection.query('SELECT cancelled_by_name, cancelled_by_role, reason, returned_quantity FROM request_cancellations WHERE request_id = ?', [full.id]);
    assert.deepEqual([logged.cancelled_by_role, logged.reason, Number(logged.returned_quantity)], ['WAREHOUSE', 'Salah kirim', 6]);
    assert.equal((await warehouse.call('POST', `/api/requests/${full.id}/cancel`, {})).status, 409, 'already cancelled: protected');

    // Partly approved: only the approved line comes back.
    const part = await requestAB(outlet, connection);
    assert.equal((await warehouse.call('POST', `/api/requests/${part.id}/items/${part.a}/approve`, { staffName: 'Gudang', approvedQuantity: 2 })).status, 200);
    assert.equal((await warehouse.call('POST', `/api/requests/${part.id}/items/${part.b}/reject`, { staffName: 'Gudang' })).status, 200);
    const mid = await stockOf(connection);
    assert.equal((await warehouse.call('POST', `/api/requests/${part.id}/cancel`, {})).status, 200);
    assert.deepEqual(await stockOf(connection), [mid[0] + 2, mid[1]]);

    // Pending and rejected stay protected.
    const pending = await requestAB(outlet, connection);
    assert.equal((await warehouse.call('POST', `/api/requests/${pending.id}/cancel`, {})).status, 409);
    const rejected = await requestAB(outlet, connection);
    for (const line of [rejected.a, rejected.b]) assert.equal((await warehouse.call('POST', `/api/requests/${rejected.id}/items/${line}/reject`, { staffName: 'Gudang' })).status, 200);
    assert.equal((await warehouse.call('POST', `/api/requests/${rejected.id}/cancel`, {})).status, 409);
  });
});

test('Batal: only the owning outlet or the warehouse may cancel', async () => {
  await withApi(async ({ outlet, warehouse, anonymous, connection, base }) => {
    await connection.query("INSERT INTO users (id, name, username, email, password, role, outlet_id, is_active) VALUES (3, 'Outlet Lain', 'other-outlet', 'other@smoke.test', 'other-pass', 'OUTLET', 1, 1)");
    const other = client(base);
    assert.equal((await other.call('POST', '/api/auth/login', { email: 'other@smoke.test', password: 'other-pass' })).status, 200);
    const r = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {});

    assert.equal((await cancel(anonymous, r.id)).status, 401);
    assert.equal((await cancel(other, r.id)).status, 403, 'another outlet');
    assert.equal((await cancel(outlet, 999999)).status, 404);
    assert.deepEqual(await stockOf(connection), [97, 97], 'refusals change nothing');
    assert.equal((await cancel(outlet, r.id)).status, 200);
  });
});

test('Batal: a sale inside a closed period is not undone', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const r = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {});
    const closed = await warehouse.call('POST', '/api/inventory/stock-opname', {
      examinationDate: todayJakarta(), createdBy: 'Gudang', createdByUserId: 2, submissionKey: 'cancel-closing',
      physicalStocks: [{ itemId: 1, physicalStock: 97 }, { itemId: 2, physicalStock: 97 }],
    });
    assert.equal(closed.status, 201);
    const refused = await cancel(outlet, r.id);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /sudah ditutup\. Gunakan form koreksi\./);
    assert.equal((await outlet.call('GET', `/api/requests/${r.id}`)).body.request.status, 'Approved');
    assert.deepEqual(await stockOf(connection), [97, 97], 'the whole cancellation rolled back');
    const [rows]: any = await connection.query('SELECT COUNT(*) AS n FROM request_cancellations');
    assert.equal(Number(rows[0].n), 0);
  });
});

// ---- Stock value on the current-stock page -------------------------------
test('Nilai stok: a second purchase moves the average; approving and cancelling move only the stock', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    const row = async (itemId: number) => (await warehouse.call('GET', '/api/dashboard/warehouse-ops-stats')).body.items.find((item: any) => item.id === itemId);
    // The shared seed records its purchase without the IN movement a real
    // receipt writes, so the ledger would count those 100 pcs twice when a new
    // receipt reprices the period. Give it the movement a real receipt has.
    await connection.query("INSERT INTO stock_movements (item_id, movement_type, quantity, reference_id, created_by) VALUES (1, 'IN', 100, 'IN-SEED', 'seed')");

    // Seeded: 100 pcs bought at Rp20.000.
    let a = await row(1);
    assert.deepEqual([a.currentStock, a.avgCost, a.stockValue], [100, 20000, 2000000]);

    // Second purchase: 50 at Rp30.000 → (100 × 20.000 + 50 × 30.000) ÷ 150.
    const bought = await warehouse.call('POST', '/api/inventory/incoming', {
      vendorCode: 'VND-SMOKE', vendorName: 'Vendor Smoke', paymentMethod: 'Transfer', transactionDate: todayJakarta(),
      items: [{ itemId: 1, itemName: 'Ayam Mentah (kg)', quantity: 50, price: 30000 }],
    });
    assert.equal(bought.status, 200);
    a = await row(1);
    assert.deepEqual([a.currentStock, a.avgCost, a.stockValue], [150, 23333.333333, 3500000]);

    // Approving 3 takes stock out at the average; the average itself stays.
    const r = await requestAB(outlet, connection);
    await warehouse.call('POST', `/api/requests/${r.id}/items/${r.a}/approve`, {});
    a = await row(1);
    assert.deepEqual([a.currentStock, a.avgCost, a.stockValue], [147, 23333.333333, 3430000]);

    // Cancelling brings the 3 back: value returns, average unchanged.
    await warehouse.call('POST', `/api/requests/${r.id}/items/${r.b}/reject`, {});
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/cancel`, {})).status, 200);
    a = await row(1);
    assert.deepEqual([a.currentStock, a.avgCost, a.stockValue], [150, 23333.333333, 3500000]);
  });
});

test('Nilai stok: an item never bought has no price, and an empty one is worth Rp0', async () => {
  await withApi(async ({ warehouse, connection }) => {
    const items = (await warehouse.call('GET', '/api/dashboard/warehouse-ops-stats')).body.items;
    // The filler items in the seed have no purchase at all.
    const unbought = items.filter((item: any) => item.id > 2);
    assert.ok(unbought.length > 0);
    for (const item of unbought) assert.deepEqual([item.avgCost, item.stockValue], [null, null], item.itemCode);

    // An item that was bought but is now empty: Rp0, with its average still there.
    await connection.query('UPDATE items SET current_stock = 0 WHERE id = 2');
    const empty = (await warehouse.call('GET', '/api/dashboard/warehouse-ops-stats')).body.items.find((item: any) => item.id === 2);
    assert.deepEqual([empty.currentStock, empty.avgCost, empty.stockValue], [0, 9000, 0]);
  });
});

test('Total Nilai Stok: the date range never changes stock values, only the purchase list', async () => {
  await withApi(async ({ warehouse }) => {
    const all = (await warehouse.call('GET', '/api/dashboard/warehouse-ops-stats')).body;
    const ranged = (await warehouse.call('GET', '/api/dashboard/warehouse-ops-stats?startDate=2020-01-01&endDate=2020-01-31')).body;
    const values = (body: any) => body.items.map((item: any) => [item.id, item.currentStock, item.avgCost, item.stockValue]);
    assert.deepEqual(values(ranged), values(all), 'stock position is the same whatever period is picked');
    assert.equal(ranged.purchases.length, 0, 'while the purchases in that empty period do follow the dates');
    assert.ok(all.purchases.length > 0);
  });
});

// ---- Deleting an outlet (Outlet Management) ------------------------------
async function adminClient(connection: any, base: string) {
  await connection.query("INSERT INTO users (id, name, username, email, password, role, outlet_id, is_active) VALUES (9, 'Admin Smoke', 'smoke-admin', 'admin@smoke.test', 'admin-pass', 'ADMIN', NULL, 1)");
  const admin = client(base);
  assert.equal((await admin.call('POST', '/api/auth/login', { email: 'admin@smoke.test', password: 'admin-pass' })).status, 200);
  return admin;
}
const outletRow = async (connection: any, id: number) => (await connection.query('SELECT id, is_active FROM outlets WHERE id = ?', [id]))[0][0];

test('Outlet management: the outlet code keeps the upper and lower case the admin typed', async () => {
  await withApi(async ({ connection, base }) => {
    const admin = await adminClient(connection, base);
    const created = await admin.call('POST', '/api/admin/outlets', { code: ' Tsm-01 ', name: 'Tamansari Baru' });
    assert.equal(created.status, 201);
    assert.equal(created.body.outlet.code, 'Tsm-01');
    const id = created.body.outlet.id;
    const updated = await admin.call('PATCH', `/api/admin/outlets/${id}`, { code: 'tsm-Baru', name: 'Tamansari Baru', isActive: true });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.outlet.code, 'tsm-Baru');
    const [rows]: any = await connection.query('SELECT outlet_code FROM outlets WHERE id = ?', [id]);
    assert.equal(rows[0].outlet_code, 'tsm-Baru');
  });
});

test('Hapus outlet: an unused outlet is deleted for good, and the deletion is logged', async () => {
  await withApi(async ({ connection, base }) => {
    const admin = await adminClient(connection, base);
    const created = await admin.call('POST', '/api/admin/outlets', { code: 'otl-kosong', name: 'Outlet Kosong' });
    assert.equal(created.status, 201);
    const id = created.body.outlet.id;

    const removed = await admin.call('DELETE', `/api/admin/outlets/${id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.mode, 'deleted');
    assert.equal(await outletRow(connection, id), undefined);
    const [log]: any = await connection.query("SELECT action FROM activity_logs WHERE target_type = 'outlet' AND target_id = ?", [String(id)]);
    assert.equal(log[0]?.action, 'OUTLET_DELETED');
    assert.equal((await admin.call('DELETE', `/api/admin/outlets/${id}`)).status, 404);
  });
});

test('Tutup outlet: requests the admin keeps stay with the outlet name; the outlet is archived and can be restored', async () => {
  await withApi(async ({ outlet, connection, base }) => {
    const admin = await adminClient(connection, base);
    const request = (await twoLineRequest(outlet)).body.request;
    const preview = await admin.call('GET', '/api/admin/outlets/1/close-preview');
    assert.deepEqual([preview.status, preview.body.requests.map((r: any) => r.id), preview.body.users.length], [200, [request.id], 1]);

    const result = await admin.call('DELETE', '/api/admin/outlets/1', { deleteRequestIds: [] });
    assert.deepEqual([result.status, result.body.mode, result.body.keptRequests, result.body.revokedUsers], [200, 'archived', 1, ['Outlet Smoke']]);
    const [row]: any = await connection.query('SELECT is_active, archived_at FROM outlets WHERE id = 1');
    assert.deepEqual([Number(row[0].is_active), row[0].archived_at !== null], [0, true], 'the row stays, archived');
    const [kept]: any = await connection.query('SELECT outlet_id FROM requests WHERE id = ?', [request.id]);
    assert.equal(kept[0].outlet_id, 1, 'the request still points at its outlet');
    assert.equal((await admin.call('GET', `/api/requests/${request.id}`)).body.request.outletName, 'Smoke Outlet');
    const list = (await admin.call('GET', '/api/admin/outlets')).body;
    assert.ok(!list.outlets.some((o: any) => o.id === 1), 'hidden from Outlet Management');
    assert.deepEqual(list.archived.map((o: any) => [o.id, o.requestCount]), [[1, 1]]);
    const [log]: any = await connection.query("SELECT action FROM activity_logs WHERE target_type = 'outlet' AND target_id = '1' ORDER BY id DESC LIMIT 1");
    assert.equal(log[0].action, 'OUTLET_ARCHIVED');
    assert.equal((await admin.call('DELETE', '/api/admin/outlets/1', {})).status, 409, 'already archived');
    assert.notEqual((await twoLineRequest(outlet)).status, 201, 'no new requests for a closed outlet');

    assert.equal((await admin.call('POST', '/api/admin/outlets/1/restore')).status, 200);
    assert.ok((await admin.call('GET', '/api/admin/outlets')).body.outlets.some((o: any) => o.id === 1 && !o.isActive), 'back in the list, still switched off');
  });
});

test('Tutup outlet: chosen requests are deleted, an approved one gives its stock back first; nothing left means deleted for good', async () => {
  await withApi(async ({ outlet, warehouse, connection, base }) => {
    const admin = await adminClient(connection, base);
    const before = await stockOf(connection);
    const approved = (await twoLineRequest(outlet)).body.request;
    assert.equal((await warehouse.call('POST', `/api/requests/${approved.id}/approve-all`, { staffName: 'Gudang' })).status, 200);
    const pending = (await twoLineRequest(outlet)).body.request;
    assert.deepEqual(await stockOf(connection), [before[0] - 5, before[1] - 4], 'approval took the stock');

    const preview = (await admin.call('GET', '/api/admin/outlets/1/close-preview')).body;
    const byId = (id: number) => preview.requests.find((r: any) => r.id === id);
    assert.deepEqual([byId(approved.id).returnsStock, byId(approved.id).locked, byId(pending.id).returnsStock], [true, null, false]);
    assert.equal((await admin.call('DELETE', '/api/admin/outlets/1', { deleteRequestIds: [999] })).status, 400, 'only requests of this outlet');

    const result = await admin.call('DELETE', '/api/admin/outlets/1', { deleteRequestIds: [approved.id, pending.id] });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual([result.body.mode, result.body.deletedRequests.length, result.body.stockReturned], ['deleted', 2, [approved.requestCode]]);
    assert.deepEqual(await stockOf(connection), before, 'the approved request gave its stock back');
    const [[left]]: any = await connection.query('SELECT COUNT(*) AS n FROM requests WHERE id IN (?, ?)', [approved.id, pending.id]);
    assert.equal(Number(left.n), 0);
    const [[lines]]: any = await connection.query('SELECT COUNT(*) AS n FROM request_items WHERE request_id IN (?, ?)', [approved.id, pending.id]);
    assert.equal(Number(lines.n), 0);
    assert.equal(await outletRow(connection, 1), undefined, 'no history left: deleted for good');
    const [moves]: any = await connection.query('SELECT movement_type FROM stock_movements WHERE reference_id = ? ORDER BY id', [approved.requestCode]);
    assert.ok(moves.length >= 2, 'the stock card keeps the issue and its return');
  });
});

test('Hapus outlet: an unused outlet with accounts placed in it takes the accounts out and is deleted', async () => {
  await withApi(async ({ connection, base }) => {
    const admin = await adminClient(connection, base);
    const id = (await admin.call('POST', '/api/admin/outlets', { code: 'otl-baru', name: 'Outlet Baru' })).body.outlet.id;
    await connection.query("INSERT INTO users (id, name, username, email, password, role, outlet_id, is_active) VALUES (10, 'Kasir Baru', 'kasir-baru', 'kasir@smoke.test', 'x', 'OUTLET', ?, 1)", [id]);
    const removed = await admin.call('DELETE', `/api/admin/outlets/${id}`, {});
    assert.deepEqual([removed.status, removed.body.mode, removed.body.revokedUsers], [200, 'deleted', ['Kasir Baru']]);
    const [user]: any = await connection.query('SELECT outlet_id FROM users WHERE id = 10');
    assert.equal(user[0].outlet_id, null, 'the account no longer holds it');
  });
});

test('Hapus outlet: only an admin may delete', async () => {
  await withApi(async ({ warehouse, outlet, anonymous, connection }) => {
    for (const who of [warehouse, outlet]) assert.equal((await who.call('DELETE', '/api/admin/outlets/1')).status, 403);
    assert.equal((await anonymous.call('DELETE', '/api/admin/outlets/1')).status, 401);
    assert.equal(Number((await outletRow(connection, 1)).is_active), 1);
  });
});

// --- Pengaturan Cetak: Surat Jalan / Delivery Order -------------------------
const PRINT = '/api/admin/print-templates/delivery-order';
const printLogs = async (connection: any) => (await connection.query("SELECT action, details FROM activity_logs WHERE target_id = 'print_template_delivery_order' ORDER BY id"))[0] as any[];

test('Pengaturan cetak: never saved, everyone who prints gets the default wording', async () => {
  await withApi(async ({ warehouse, outlet, connection, base }) => {
    const admin = await adminClient(connection, base);
    const { DEFAULT_DELIVERY_ORDER_TEMPLATE } = await import('../src/printTemplate.ts');
    for (const who of [warehouse, outlet]) {
      const read = await who.call('GET', '/api/print-templates/delivery-order');
      assert.equal(read.status, 200);
      assert.equal(read.body.isDefault, true);
      assert.deepEqual(read.body.template, DEFAULT_DELIVERY_ORDER_TEMPLATE);
    }
    assert.deepEqual((await admin.call('GET', PRINT)).body.template, DEFAULT_DELIVERY_ORDER_TEMPLATE);
  });
});

test('Pengaturan cetak: an admin change is stored as JSON, read by the warehouse and logged field by field', async () => {
  await withApi(async ({ warehouse, connection, base }) => {
    const admin = await adminClient(connection, base);
    const template = (await admin.call('GET', PRINT)).body.template;
    template.header.address = 'Jl. Raya Bogor KM 21, Jakarta Timur';
    template.table.showPrices = false;
    template.notes.push('Barang beku wajib langsung masuk chiller.');
    template.signatures[2] = { label: 'Disetujui Oleh (Area Manager)', name: 'Budi Santoso', useOutletName: false };

    const saved = await admin.call('PUT', PRINT, template);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.isDefault, false);
    assert.equal(saved.body.template.table.showTerbilang, false, 'Terbilang goes with the prices');

    const [rows]: any = await connection.query("SELECT setting_value FROM system_settings WHERE setting_key = 'print_template_delivery_order'");
    assert.equal(JSON.parse(rows[0].setting_value).header.address, 'Jl. Raya Bogor KM 21, Jakarta Timur');

    const printed = (await warehouse.call('GET', '/api/print-templates/delivery-order')).body.template;
    assert.equal(printed.header.address, 'Jl. Raya Bogor KM 21, Jakarta Timur');
    assert.equal(printed.table.showPrices, false);
    assert.equal(printed.notes.length, 3);
    assert.equal(printed.signatures[2].label, 'Disetujui Oleh (Area Manager)');

    const [log] = await printLogs(connection);
    assert.equal(log.action, 'PRINT_TEMPLATE_CHANGED');
    const fields = JSON.parse(log.details).changes.map((change: any) => change.field);
    for (const field of ['header.address', 'table.showPrices', 'table.showTerbilang', 'notes', 'signatures']) assert.ok(fields.includes(field), field);
    assert.ok(!fields.includes('header.brandName'), 'unchanged fields are not logged');
  });
});

test('Pengaturan cetak: reset removes the saved row, restores the defaults and is logged', async () => {
  await withApi(async ({ connection, base }) => {
    const admin = await adminClient(connection, base);
    const { DEFAULT_DELIVERY_ORDER_TEMPLATE } = await import('../src/printTemplate.ts');
    const template = (await admin.call('GET', PRINT)).body.template;
    template.title.title = 'SURAT JALAN';
    assert.equal((await admin.call('PUT', PRINT, template)).status, 200);

    const reset = await admin.call('DELETE', PRINT);
    assert.equal(reset.status, 200);
    assert.equal(reset.body.isDefault, true);
    assert.deepEqual(reset.body.template, DEFAULT_DELIVERY_ORDER_TEMPLATE);
    const [rows]: any = await connection.query("SELECT 1 FROM system_settings WHERE setting_key = 'print_template_delivery_order'");
    assert.equal(rows.length, 0);
    assert.deepEqual((await printLogs(connection)).map((log) => log.action), ['PRINT_TEMPLATE_CHANGED', 'PRINT_TEMPLATE_RESET']);
  });
});

test('Pengaturan cetak: only an admin may open, save, reset or upload a logo', async () => {
  await withApi(async ({ warehouse, outlet, anonymous, connection }) => {
    const { DEFAULT_DELIVERY_ORDER_TEMPLATE } = await import('../src/printTemplate.ts');
    for (const who of [warehouse, outlet]) {
      assert.equal((await who.call('GET', PRINT)).status, 403);
      assert.equal((await who.call('PUT', PRINT, DEFAULT_DELIVERY_ORDER_TEMPLATE)).status, 403);
      assert.equal((await who.call('DELETE', PRINT)).status, 403);
    }
    for (const method of ['GET', 'PUT', 'DELETE']) assert.equal((await anonymous.call(method, PRINT, method === 'PUT' ? DEFAULT_DELIVERY_ORDER_TEMPLATE : undefined)).status, 401);
    assert.equal((await anonymous.call('GET', '/api/print-templates/delivery-order')).status, 401);
    const [rows]: any = await connection.query("SELECT 1 FROM system_settings WHERE setting_key = 'print_template_delivery_order'");
    assert.equal(rows.length, 0, 'nothing was saved');
    assert.equal((await printLogs(connection)).length, 0, 'nothing was logged');
  });
});

test('Pengaturan cetak: invalid input is refused with a reason and nothing is saved', async () => {
  await withApi(async ({ connection, base }) => {
    const admin = await adminClient(connection, base);
    const valid = (await admin.call('GET', PRINT)).body.template;
    const broken = (change: (t: any) => void) => { const t = structuredClone(valid); change(t); return t; };
    const cases: Array<[string, any, RegExp]> = [
      ['empty brand', broken((t) => { t.header.brandName = '  '; }), /Nama brand wajib diisi/],
      ['five signatures', broken((t) => { t.signatures = Array(5).fill({ label: 'A', name: 'B', useOutletName: false }); }), /1 sampai 4/],
      ['no signatures', broken((t) => { t.signatures = []; }), /1 sampai 4/],
      ['foreign logo', broken((t) => { t.header.logoUrl = 'https://example.com/logo.png'; }), /logo tidak valid/],
      ['too long address', broken((t) => { t.header.address = 'x'.repeat(201); }), /Alamat maksimal 200/],
      ['flag as text', broken((t) => { t.table.showPrices = 'yes'; }), /harga/],
      ['receipt paper 70 mm', broken((t) => { t.receipt.paperWidth = 70; }), /58 mm atau 80 mm/],
      ['receipt footer too long', broken((t) => { t.receipt.footer = 'x'.repeat(201); }), /penutup struk maksimal 200/],
    ];
    for (const [name, body, message] of cases) {
      const result = await admin.call('PUT', PRINT, body);
      assert.equal(result.status, 400, name);
      assert.match(result.body.error, message, name);
    }
    const [rows]: any = await connection.query("SELECT 1 FROM system_settings WHERE setting_key = 'print_template_delivery_order'");
    assert.equal(rows.length, 0);
  });
});

test('Pengaturan cetak: the struk settings are saved, and a template stored before them reads with the default struk', async () => {
  await withApi(async ({ warehouse, connection, base }) => {
    const admin = await adminClient(connection, base);
    const { DEFAULT_DELIVERY_ORDER_TEMPLATE } = await import('../src/printTemplate.ts');
    const old: any = structuredClone(DEFAULT_DELIVERY_ORDER_TEMPLATE); delete old.receipt; old.header.address = 'Alamat lama';
    await connection.query("INSERT INTO system_settings (setting_key, setting_value) VALUES ('print_template_delivery_order', ?)", [JSON.stringify(old)]);
    const read = (await warehouse.call('GET', '/api/print-templates/delivery-order')).body.template;
    assert.equal(read.header.address, 'Alamat lama');
    assert.deepEqual(read.receipt, DEFAULT_DELIVERY_ORDER_TEMPLATE.receipt);

    const saved = await admin.call('PUT', PRINT, { ...read, receipt: { paperWidth: 80, showPrices: false, showApprovedBy: true, footer: 'Cek barang sebelum tanda tangan.' } });
    assert.equal(saved.status, 200);
    assert.deepEqual((await warehouse.call('GET', '/api/print-templates/delivery-order')).body.template.receipt, { paperWidth: 80, showPrices: false, showApprovedBy: true, footer: 'Cek barang sebelum tanda tangan.' });
  });
});

test('Pengaturan cetak: the logo accepts PNG and JPG up to 1 MB only', async () => {
  await withApi(async ({ warehouse, connection, base }) => {
    const admin = await adminClient(connection, base);
    const cookie = (who: ReturnType<typeof client>) => [...who.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const send = (who: ReturnType<typeof client>, type: string, body: Buffer) => fetch(`${base}/api/admin/print-templates/logo`, { method: 'POST', headers: { 'content-type': type, cookie: cookie(who) }, body });
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64)]);

    assert.equal((await send(warehouse, 'image/png', png)).status, 403);
    assert.equal((await send(admin, 'image/png', Buffer.concat([png, Buffer.alloc(1024 * 1024)]))).status, 400, 'over 1 MB');
    assert.equal((await send(admin, 'image/png', Buffer.from('not a png'))).status, 400, 'wrong content');

    const uploaded = await send(admin, 'image/png', png);
    assert.equal(uploaded.status, 201);
    const { url } = await uploaded.json();
    assert.match(url, /^\/api\/uploads\/branding\/print-logo-[\w-]+\.png$/);
    const template = (await admin.call('GET', PRINT)).body.template;
    template.header.logoUrl = url;
    assert.equal((await admin.call('PUT', PRINT, template)).status, 200);
    // Kept in the database, so a deploy that replaces the release folder keeps it.
    const image = await fetch(`${base}${url}`);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    assert.equal((await fetch(`${base}/api/uploads/branding/missing.png`)).status, 404);
  });
});

test('Branding: an uploaded logo is saved, listed in the config and served publicly', async () => {
  await withApi(async ({ connection, base }) => {
    const admin = await adminClient(connection, base);
    const cookie = [...admin.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1500 * 1024, 7)]);
    const uploaded = await fetch(`${base}/api/admin/branding/assets`, { method: 'POST', headers: { 'content-type': 'image/jpeg', cookie }, body: jpg });
    assert.equal(uploaded.status, 201);
    const { url } = await uploaded.json();
    // A reference saved before the move to /api stays valid when only one logo changes.
    const old = '/uploads/branding/662d2377-f51b-41f7-a376-478b01715da6.jpg';
    const saved = await admin.call('PUT', '/api/admin/branding', { appName: 'HD', subtitle: 'Ops', mainLogo: url, sidebarLogo: old, favicon: '' });
    assert.equal(saved.status, 200);
    const { branding } = await (await fetch(`${base}/api/config`)).json();
    assert.equal(branding.mainLogo, url);
    assert.equal(branding.sidebarLogo, `/api${old}`, 'an old address is read as the new one');
    assert.equal(branding.favicon, '');
    const template = (await admin.call('GET', PRINT)).body.template;
    template.header.logoUrl = '/uploads/branding/print-logo-abc.jpg';
    await connection.query("REPLACE INTO system_settings (setting_key, setting_value) VALUES ('print_template_delivery_order', ?)", [JSON.stringify(template)]);
    assert.equal((await admin.call('GET', '/api/print-templates/delivery-order')).body.template.header.logoUrl, '/api/uploads/branding/print-logo-abc.jpg');
    const image = await fetch(`${base}${url}`);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), jpg);
  });
});

// --- Batalkan pembelian (Barang Masuk) ---------------------------------------
// Item 1 is seeded with 100 pcs bought at Rp20.000 (IN-SEED). The seed has no IN
// movement, which every real receipt writes; add it so the ledger sees the same
// history a real database has.
const withSeedMovement = (connection: any) =>
  connection.query("INSERT INTO stock_movements (item_id, movement_type, quantity, reference_id, created_by) VALUES (1, 'IN', 100, 'IN-SEED', 'seed')");
const buy = async (warehouse: ReturnType<typeof client>, quantity: number, price: number, itemId = 1) => {
  const result = await warehouse.call('POST', '/api/inventory/incoming', {
    vendorCode: 'VND-SMOKE', vendorName: 'Vendor Smoke', paymentMethod: 'Transfer', transactionDate: todayJakarta(),
    items: [{ itemId, itemName: itemId === 1 ? 'Ayam Mentah (kg)' : 'Box Nasi (pack/10)', quantity, price }],
  });
  assert.equal(result.status, 200);
  return result.body.purchase as { id: number; transactionCode: string };
};
const cancelPurchase = (who: ReturnType<typeof client>, purchaseId: number, reason: unknown = 'Salah input qty') =>
  who.call('POST', `/api/purchases/${purchaseId}/cancel`, { reason });
const itemRow = async (connection: any, id = 1) => {
  const [rows]: any = await connection.query('SELECT current_stock AS stock, avg_purchase_price AS average FROM items WHERE id = ?', [id]);
  return { stock: Number(rows[0].stock), average: Number(rows[0].average) };
};
const cancellationCount = async (connection: any) => Number((await connection.query('SELECT COUNT(*) AS n FROM purchase_cancellations'))[0][0].n);
const activeIncoming = (history: any[]) => history.filter((tx) => tx.status !== 'cancelled');
const incomingTotals = (history: any[]) => ({
  count: activeIncoming(history).length,
  amount: activeIncoming(history).reduce((sum, tx) => sum + Number(tx.totalAmount), 0),
});

test('Batal beli 1: cancelling the last purchase takes its stock out, restores the average and leaves it out of every total', async () => {
  await withApi(async ({ warehouse, connection }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000); // like IN-009: Ayam Mentah +50, Rp1.250.000
    const before = await itemRow(connection);
    assert.deepEqual([before.stock, before.average], [150, 21666.666667]);
    const historyBefore = (await warehouse.call('GET', '/api/history/incoming')).body.history;

    const result = await cancelPurchase(warehouse, purchase.id, 'Salah input, barang tidak pernah datang');
    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'cancelled');

    // Stock −50; the average is the reverse moving average of the user's formula.
    const after = await itemRow(connection);
    assert.equal(after.stock, 100);
    const formula = (150 * before.average - 50 * 25000) / (150 - 50);
    assert.ok(Math.abs(after.average - formula) < 0.00001, `${after.average} ≈ ${formula}`);
    assert.equal(after.average, 20000);

    // The purchase stays, marked cancelled; totals drop by exactly its amount and one transaction.
    const historyAfter = (await warehouse.call('GET', '/api/history/incoming')).body.history;
    assert.equal(historyAfter.length, historyBefore.length, 'the cancelled purchase is still listed');
    const listed = historyAfter.find((tx: any) => tx.id === purchase.id);
    assert.deepEqual([listed.status, listed.cancelReason, listed.cancelledByName], ['cancelled', 'Salah input, barang tidak pernah datang', 'Gudang Smoke']);
    assert.deepEqual(incomingTotals(historyAfter), { count: incomingTotals(historyBefore).count - 1, amount: incomingTotals(historyBefore).amount - 1250000 });

    // One PURCHASE_CANCEL movement with the full trail.
    const [moves]: any = await connection.query("SELECT quantity, stock_before, stock_after, unit_cost, reference_id, notes, created_by, created_by_user_id FROM stock_movements WHERE movement_type = 'PURCHASE_CANCEL'");
    assert.equal(moves.length, 1);
    assert.deepEqual([moves[0].quantity, moves[0].stock_before, moves[0].stock_after, Number(moves[0].unit_cost), moves[0].reference_id, moves[0].created_by, moves[0].created_by_user_id],
      [50, 150, 100, 25000, purchase.transactionCode, 'Gudang Smoke', 2]);
    assert.equal(moves[0].notes, 'Batal pembelian: Salah input, barang tidak pernah datang');

    // Logged: who, which transaction, why.
    const [logs]: any = await connection.query("SELECT actor_name, target_id, details FROM activity_logs WHERE action = 'PURCHASE_CANCELLED'");
    assert.equal(logs.length, 1);
    assert.deepEqual([logs[0].actor_name, logs[0].target_id, JSON.parse(logs[0].details).reason], ['Gudang Smoke', purchase.transactionCode, 'Salah input, barang tidak pernah datang']);

    // Finance: the open period no longer has the 50 pcs coming in.
    const { loadLedger } = await import('../src/db/periodClosing.ts');
    const open = (await loadLedger()).open.get(1)!;
    assert.deepEqual([open.inQuantity, open.closingStock], [100, 100]);
  });
});

test('Batal beli 2: cancelling a purchase that is not the last replays the period: later receipt, later sale HPP and average', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    await withSeedMovement(connection);
    const first = await buy(warehouse, 50, 30000);  // 100@20.000 + 50@30.000 → 23.333,33
    const r = await requestAB(outlet, connection);    // sells 3 at that average
    assert.equal((await warehouse.call('POST', `/api/requests/${r.id}/approve-all`, {})).status, 200);
    const second = await buy(warehouse, 40, 40000); // 147 @ 23.333,33 + 40@40.000
    assert.equal((await itemRow(connection)).stock, 187);

    assert.equal((await cancelPurchase(warehouse, first.id)).status, 200);

    // Without the first purchase: 100@20.000, −3 → 97@20.000, +40@40.000 → 137 pcs.
    const expected = (97 * 20000 + 40 * 40000) / 137;
    const after = await itemRow(connection);
    assert.equal(after.stock, 137);
    assert.ok(Math.abs(after.average - expected) < 0.00001, `${after.average} ≈ ${expected}`);
    const [[later]]: any = await connection.query('SELECT avg_cost_after FROM purchase_items WHERE purchase_id = ?', [second.id]);
    assert.ok(Math.abs(Number(later.avg_cost_after) - expected) < 0.00001, 'the later receipt keeps the corrected average after it');
    const [[sale]]: any = await connection.query('SELECT unit_cost_snapshot FROM request_items WHERE id = ?', [r.a]);
    assert.equal(Number(sale.unit_cost_snapshot), 20000, 'the sale in between now costs the average without the cancelled purchase');
  });
});

test('Batal beli 3: Total Nilai Stok on the dashboard equals stock × the new average after a cancellation', async () => {
  await withApi(async ({ warehouse, connection }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000);
    assert.equal((await cancelPurchase(warehouse, purchase.id)).status, 200);
    const items = (await warehouse.call('GET', '/api/dashboard/warehouse-ops-stats')).body.items;
    const ayam = items.find((item: any) => item.id === 1);
    assert.deepEqual([ayam.currentStock, ayam.avgCost, ayam.stockValue], [100, 20000, 2000000]);
    const [rows]: any = await connection.query('SELECT current_stock, avg_purchase_price FROM items WHERE id IN (1, 2)');
    const tableTotal = rows.reduce((sum: number, row: any) => sum + Number(row.current_stock) * Number(row.avg_purchase_price), 0);
    const dashboardTotal = items.filter((item: any) => item.stockValue != null).reduce((sum: number, item: any) => sum + item.stockValue, 0);
    assert.equal(dashboardTotal, tableTotal);
  });
});

test('Batal beli: a purchase cannot be cancelled twice, so stock never goes out twice', async () => {
  await withApi(async ({ warehouse, connection }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000);
    assert.equal((await cancelPurchase(warehouse, purchase.id)).status, 200);
    const again = await cancelPurchase(warehouse, purchase.id);
    assert.equal(again.status, 409);
    assert.match(again.body.error, /sudah dibatalkan/);
    assert.equal((await itemRow(connection)).stock, 100);
    assert.equal(await cancellationCount(connection), 1);
  });
});

test('Batal beli: refused when the goods have already been issued and stock is short; stock never goes negative', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000); // 150 pcs
    const request = (await outlet.call('POST', '/api/requests', { paymentMethod: 'Transfer', requestDate: todayJakarta(), items: [{ itemId: 1, quantity: 120, price: 45000 }] })).body.request;
    assert.equal((await warehouse.call('POST', `/api/requests/${request.id}/approve-all`, {})).status, 200); // 30 left
    const refused = await cancelPurchase(warehouse, purchase.id);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'Tidak bisa dibatalkan: stok Ayam Mentah (kg) tinggal 30, sedangkan pembelian ini 50. Sebagian barang sudah dikeluarkan.');
    assert.equal((await itemRow(connection)).stock, 30);
    assert.equal(await cancellationCount(connection), 0);
  });
});

test('Batal beli: refused when its goods were issued before a later purchase refilled the stock', async () => {
  await withApi(async ({ outlet, warehouse, connection }) => {
    await withSeedMovement(connection);
    const first = await buy(warehouse, 50, 25000); // 150
    const request = (await outlet.call('POST', '/api/requests', { paymentMethod: 'Transfer', requestDate: todayJakarta(), items: [{ itemId: 1, quantity: 120, price: 45000 }] })).body.request;
    await warehouse.call('POST', `/api/requests/${request.id}/approve-all`, {}); // 30
    await buy(warehouse, 60, 25000); // 90: enough on paper, but the 120 issued needed the first purchase
    const refused = await cancelPurchase(warehouse, first.id);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /sudah sempat dikeluarkan.*stok akan minus 20/);
    assert.equal((await itemRow(connection)).stock, 90);
  });
});

test('Batal beli: a reason is required', async () => {
  await withApi(async ({ warehouse, connection }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000);
    for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: 42 }]) {
      const refused = await warehouse.call('POST', `/api/purchases/${purchase.id}/cancel`, body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.equal(refused.body.error, 'Alasan pembatalan wajib diisi.');
    }
    assert.equal((await itemRow(connection)).stock, 150);
    assert.equal(await cancellationCount(connection), 0);
  });
});

test('Batal beli: only Warehouse and Admin may cancel; an outlet is refused', async () => {
  await withApi(async ({ outlet, anonymous, warehouse, connection, base }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000);
    assert.equal((await cancelPurchase(outlet, purchase.id)).status, 403);
    assert.equal((await cancelPurchase(anonymous, purchase.id)).status, 401);
    assert.equal((await itemRow(connection)).stock, 150);
    assert.equal(await cancellationCount(connection), 0);
    const admin = await adminClient(connection, base);
    assert.equal((await cancelPurchase(admin, purchase.id)).status, 200);
    assert.equal((await cancelPurchase(warehouse, 999999)).status, 404);
  });
});

test('Batal beli: a purchase inside a closed period is refused and the closed period stays as it was', async () => {
  await withApi(async ({ warehouse, connection }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000);
    const closed = await warehouse.call('POST', '/api/inventory/stock-opname', {
      examinationDate: todayJakarta(), createdBy: 'Gudang', createdByUserId: 2, submissionKey: 'purchase-cancel-closing',
      physicalStocks: [{ itemId: 1, physicalStock: 150 }, { itemId: 2, physicalStock: 100 }],
    });
    assert.equal(closed.status, 201);
    const refused = await cancelPurchase(warehouse, purchase.id);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /^Periode sudah ditutup: /);
    assert.deepEqual(await itemRow(connection), { stock: 150, average: 21666.666667 });
    assert.equal(await cancellationCount(connection), 0);
  });
});

test('Batal beli: an error halfway rolls everything back', async () => {
  await withApi(async ({ warehouse, connection }) => {
    await withSeedMovement(connection);
    const purchase = await buy(warehouse, 50, 25000);
    // The stock update runs before the movement insert; make that insert fail.
    await connection.query("ALTER TABLE stock_movements ADD CONSTRAINT no_cancel_movement CHECK (movement_type <> 'PURCHASE_CANCEL')");
    const failed = await cancelPurchase(warehouse, purchase.id);
    assert.equal(failed.status, 500);
    assert.equal(failed.body.error, 'Pembelian gagal dibatalkan. Tidak ada stok yang berubah.');
    assert.deepEqual(await itemRow(connection), { stock: 150, average: 21666.666667 });
    assert.equal(await cancellationCount(connection), 0);
    const [logs]: any = await connection.query("SELECT 1 FROM activity_logs WHERE action = 'PURCHASE_CANCELLED'");
    assert.equal(logs.length, 0);
    const history = (await warehouse.call('GET', '/api/history/incoming')).body.history;
    assert.equal(history.find((tx: any) => tx.id === purchase.id).status, 'active');
  });
});

// --- Multi-outlet: one account, several outlets (user_outlets) ---------------
// Seed: outlet 1 "Smoke Outlet"; account 1 (Outlet Smoke) placed there through
// the old users.outlet_id column. These add two more active outlets and one inactive.
const withMoreOutlets = (connection: any) => connection.query(`INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES
  (2, 'cibubur', 'Cibubur', 1), (3, 'bantar-malam', 'Bantar Malam', 1), (4, 'tutup', 'Outlet Tutup', 0)`);
const OUTLET_USER = '/api/admin/users/1';
const setOutlets = (admin: ReturnType<typeof client>, outletIds: number[], defaultOutletId?: number) =>
  admin.call('PATCH', OUTLET_USER, { name: 'Outlet Smoke', username: 'smoke-outlet-user', email: 'outlet@smoke.test', role: 'OUTLET', isActive: true, outletIds, defaultOutletId });
const placeRequest = (outlet: ReturnType<typeof client>, outletId?: number) => outlet.call('POST', '/api/requests', {
  paymentMethod: 'Transfer', requestDate: todayJakarta(), ...(outletId === undefined ? {} : { outletId }),
  items: [{ itemId: 1, quantity: 2, price: 45000 }],
});
const requestOutlet = async (connection: any, id: number) => (await connection.query('SELECT outlet_id, requester_name FROM requests WHERE id = ?', [id]))[0][0];
const heldRows = async (connection: any) => (await connection.query('SELECT outlet_id AS outletId, is_default AS isDefault FROM user_outlets WHERE user_id = 1 ORDER BY outlet_id'))[0]
  .map((row: any) => [Number(row.outletId), Number(row.isDefault)]);

test('Multi-outlet: the old single placement is moved to user_outlets as the default, and the old column is kept', async () => {
  await withApi(async ({ outlet, connection }) => {
    const profile = (await outlet.call('GET', '/api/outlet/profile')).body;
    assert.deepEqual(await heldRows(connection), [[1, 1]]);
    const [[user]]: any = await connection.query('SELECT outlet_id FROM users WHERE id = 1');
    assert.equal(user.outlet_id, 1, 'users.outlet_id is not removed');
    assert.equal(profile.status, 'ok');
    assert.deepEqual(profile.outlets, [{ id: 1, name: 'Smoke Outlet', isDefault: true }]);
  });
});

test('Multi-outlet 1: one outlet shows as text and the request is saved for it, with or without an outlet id sent', async () => {
  await withApi(async ({ outlet, connection }) => {
    assert.equal((await outlet.call('GET', '/api/outlet/profile')).body.outlets.length, 1);
    const plain = await placeRequest(outlet);
    assert.equal(plain.status, 200);
    assert.equal((await requestOutlet(connection, plain.body.request.id)).outlet_id, 1);
    const explicit = await placeRequest(outlet, 1);
    assert.equal((await requestOutlet(connection, explicit.body.request.id)).outlet_id, 1);
  });
});

test('Multi-outlet 2: three outlets give a choice with the default first; the request is saved for the chosen one', async () => {
  await withApi(async ({ outlet, connection, base }) => {
    await withMoreOutlets(connection);
    const admin = await adminClient(connection, base);
    assert.equal((await setOutlets(admin, [1, 2, 3], 3)).status, 200);
    const profile = (await outlet.call('GET', '/api/outlet/profile')).body;
    assert.deepEqual(profile.outlets.map((o: any) => [o.id, o.isDefault]), [[3, true], [2, false], [1, false]]);
    assert.equal(profile.defaultOutletId, 3);

    const chosen = await placeRequest(outlet, 2);
    assert.equal(chosen.status, 200);
    const stored = await requestOutlet(connection, chosen.body.request.id);
    assert.equal(stored.outlet_id, 2);
    assert.equal(stored.requester_name, 'Cibubur (Outlet Smoke)');
    const listed = (await outlet.call('GET', '/api/requests?userId=1')).body.requests.find((r: any) => r.id === chosen.body.request.id);
    assert.equal(listed.outletName, 'Cibubur', 'the history shows the outlet of the request');

    const unchosen = await placeRequest(outlet);
    assert.equal(unchosen.status, 400, 'with a choice to make, no outlet id is no request');
    assert.match(unchosen.body.error, /Pilih outlet/);
  });
});

test('Multi-outlet 3: an outlet the admin adds is offered at the next load, and the change is logged', async () => {
  await withApi(async ({ outlet, connection, base }) => {
    await withMoreOutlets(connection);
    const admin = await adminClient(connection, base);
    assert.equal((await outlet.call('GET', '/api/outlet/profile')).body.outlets.length, 1);
    assert.equal((await setOutlets(admin, [1, 2])).status, 200);
    assert.deepEqual((await outlet.call('GET', '/api/outlet/profile')).body.outlets.map((o: any) => o.id), [1, 2]);
    assert.deepEqual(await heldRows(connection), [[1, 1], [2, 0]], 'the default stays where it was');

    assert.equal((await setOutlets(admin, [2, 3], 3)).status, 200);
    const [logs]: any = await connection.query("SELECT details FROM activity_logs WHERE action = 'OUTLET_ASSIGNMENT_CHANGED' AND target_id = '1' ORDER BY id");
    assert.equal(logs.length, 2);
    assert.deepEqual(JSON.parse(logs[0].details).added, ['Cibubur']);
    const second = JSON.parse(logs[1].details);
    assert.deepEqual([second.added, second.removed, second.defaultFrom, second.defaultTo], [['Bantar Malam'], ['Smoke Outlet'], 'Smoke Outlet', 'Bantar Malam']);
    const [[user]]: any = await connection.query('SELECT outlet_id FROM users WHERE id = 1');
    assert.equal(user.outlet_id, 3, 'the old column follows the default');

    const users = (await admin.call('GET', '/api/admin/users')).body.users;
    assert.deepEqual(users.find((u: any) => u.id === 1).outlets.map((o: any) => o.name), ['Bantar Malam', 'Cibubur']);
  });
});

test('Multi-outlet: an account without outlets cannot order', async () => {
  await withApi(async ({ outlet, connection, base }) => {
    const admin = await adminClient(connection, base);
    assert.equal((await setOutlets(admin, [])).status, 200);
    const profile = (await outlet.call('GET', '/api/outlet/profile')).body;
    assert.deepEqual([profile.status, profile.message, profile.outlets.length], ['none', 'Akun belum ditempatkan di outlet. Hubungi Admin.', 0]);
    const refused = await placeRequest(outlet, 1);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'Akun belum ditempatkan di outlet. Hubungi Admin.');
    const [[user]]: any = await connection.query('SELECT outlet_id FROM users WHERE id = 1');
    assert.equal(user.outlet_id, null, 'the old column is cleared too, so the old placement never comes back');
    assert.equal((await outlet.call('GET', '/api/outlet/profile')).body.status, 'none');
  });
});

test('Multi-outlet: an outlet id of another outlet sent through the API is refused with 403', async () => {
  await withApi(async ({ outlet, connection }) => {
    await withMoreOutlets(connection);
    for (const outletId of [2, 999, 'abc']) {
      const refused = await placeRequest(outlet, outletId as any);
      assert.equal(refused.status, 403, String(outletId));
    }
    const [rows]: any = await connection.query('SELECT COUNT(*) AS n FROM requests');
    assert.equal(Number(rows[0].n), 0);
  });
});

test('Multi-outlet: a deactivated outlet is not offered and cannot be used; all inactive says so', async () => {
  await withApi(async ({ outlet, connection, base }) => {
    await withMoreOutlets(connection);
    const admin = await adminClient(connection, base);
    assert.equal((await setOutlets(admin, [1, 2], 2)).status, 200);
    assert.equal((await admin.call('PATCH', '/api/admin/outlets/2', { code: 'CIBUBUR', name: 'Cibubur', isActive: false })).status, 200);
    const profile = (await outlet.call('GET', '/api/outlet/profile')).body;
    assert.deepEqual(profile.outlets.map((o: any) => [o.id, o.isDefault]), [[1, true]], 'the inactive default gives way to the active outlet');
    assert.equal((await placeRequest(outlet, 2)).status, 403);
    assert.equal((await placeRequest(outlet)).status, 200, 'one active outlet left: used without asking');

    assert.equal((await admin.call('PATCH', '/api/admin/outlets/1', { code: 'SMOKE-OUTLET', name: 'Smoke Outlet', isActive: false })).status, 200);
    const none = (await outlet.call('GET', '/api/outlet/profile')).body;
    assert.deepEqual([none.status, none.message], ['inactive', 'Outlet penempatan sedang nonaktif. Hubungi Admin.']);
    assert.equal((await placeRequest(outlet, 1)).status, 409);
    assert.equal((await setOutlets(admin, [1, 4])).status, 400, 'an inactive outlet cannot be added');
  });
});

test('Multi-outlet: only an admin may change the outlets of an account', async () => {
  await withApi(async ({ outlet, warehouse, anonymous, connection }) => {
    await withMoreOutlets(connection);
    for (const who of [outlet, warehouse]) assert.equal((await setOutlets(who, [1, 2, 3])).status, 403);
    assert.equal((await setOutlets(anonymous, [1, 2, 3])).status, 401);
    await outlet.call('GET', '/api/outlet/profile');
    assert.deepEqual(await heldRows(connection), [[1, 1]]);
  });
});

test('Multi-outlet: only role Outlet holds outlets; a status-only edit leaves them alone', async () => {
  await withApi(async ({ connection, base }) => {
    await withMoreOutlets(connection);
    const admin = await adminClient(connection, base);
    const warehouseWithOutlet = await admin.call('PATCH', '/api/admin/users/2', { role: 'WAREHOUSE', isActive: true, outletIds: [1] });
    assert.equal(warehouseWithOutlet.status, 400);
    assert.equal((await setOutlets(admin, [1, 2])).status, 200);
    assert.equal((await admin.call('PATCH', OUTLET_USER, { role: 'OUTLET', isActive: true })).status, 200);
    assert.deepEqual(await heldRows(connection), [[1, 1], [2, 0]], 'no outlet fields sent: outlets unchanged');
  });
});

test('Multi-outlet: a revoked outlet keeps its old requests; the outlet account can no longer cancel them', async () => {
  await withApi(async ({ outlet, warehouse, connection, base }) => {
    await withMoreOutlets(connection);
    const admin = await adminClient(connection, base);
    assert.equal((await setOutlets(admin, [1, 2], 1)).status, 200);
    const old = (await placeRequest(outlet, 2)).body.request;
    assert.equal((await warehouse.call('POST', `/api/requests/${old.id}/approve-all`, {})).status, 200);
    assert.equal((await setOutlets(admin, [1])).status, 200);

    const kept = await requestOutlet(connection, old.id);
    assert.deepEqual([kept.outlet_id, kept.requester_name], [2, 'Cibubur (Outlet Smoke)']);
    const listed = (await outlet.call('GET', '/api/requests?userId=1')).body.requests.find((r: any) => r.id === old.id);
    assert.equal(listed.outletName, 'Cibubur');
    const detail = (await warehouse.call('GET', `/api/requests/${old.id}`)).body.request;
    assert.equal(detail.outletName, 'Cibubur', 'the Surat Jalan reads the outlet of the request');

    const refused = await outlet.call('POST', `/api/requests/${old.id}/cancel`, {});
    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /tidak lagi terdaftar/);
    assert.equal((await warehouse.call('POST', `/api/requests/${old.id}/cancel`, {})).status, 200, 'the warehouse still can');
  });
});

test('Multi-outlet: the outlet report covers every outlet the account holds, still without cost data', async () => {
  await withApi(async ({ outlet, connection, base }) => {
    await withMoreOutlets(connection);
    const admin = await adminClient(connection, base);
    assert.equal((await setOutlets(admin, [1, 2])).status, 200);
    const report = await outlet.call('GET', '/api/dashboard/finance-stats');
    assert.equal(report.status, 200);
    assert.deepEqual([report.body.viewer.outletOnly, report.body.viewer.lockedOutletId, report.body.viewer.allowedOutletIds], [true, null, [1, 2]]);
    for (const hidden of ['totalCogsAmount', 'totalProfit', 'categoryPurchaseTotals', 'manualEntries']) assert.ok(!(hidden in report.body), hidden);
    assert.equal((await outlet.call('GET', '/api/dashboard/finance-stats?outletIds=3')).status, 403);
  });
});

// Finance ledger input: Labor Cost, Rent... per Warehouse or outlet.
async function financeClient(connection: any, base: string) {
  await connection.query("INSERT INTO users (id, name, username, email, password, role, is_active) VALUES (9, 'Finance Smoke', 'smoke-finance', 'finance@smoke.test', 'finance-pass', 'FINANCE', 1)");
  const finance = client(base);
  assert.equal((await finance.call('POST', '/api/auth/login', { email: 'finance@smoke.test', password: 'finance-pass' })).status, 200);
  return finance;
}
// Writes need the page's Origin, like a browser sends it.
const ledgerPost = (who: ReturnType<typeof client>, base: string, path: string, body: unknown, origin = base) => fetch(`${base}/api/finance/v2/transactions${path}`, {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', origin, cookie: [...who.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
}).then(async (r) => ({ status: r.status, body: await r.json() }));
const salary = (key: string, extra: Record<string, unknown> = {}) => ({
  date: todayJakarta(), unit: { type: 'OUTLET', outletId: 1 }, accountCode: 'LC01', amount: '3500000', notes: 'Gaji November',
  reference: 'SLIP-11', status: 'draft', nature: 'EXTERNAL', idempotencyKey: key, ...extra,
});
const period = () => `mode=OUTLET&startDate=${todayJakarta().slice(0, 8)}01&endDate=${todayJakarta()}`;

test('Finance ledger: a Labor Cost is saved as draft, posted, voided, each change versioned and audited', async () => {
  await withApi(async ({ connection, base }) => {
    const finance = await financeClient(connection, base);
    const created = await ledgerPost(finance, base, '', salary('smoke-salary-key-0001'));
    assert.equal(created.status, 201);
    const row = created.body.transaction;
    assert.deepEqual([row.status, row.version, row.amount, row.unit], ['draft', 1, '3500000.000000', { type: 'OUTLET', outletId: 1 }]);

    const listed = await finance.call('GET', `/api/finance/v2/transactions?${period()}`);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.transactions.map((t: any) => [t.id, t.status]), [[row.id, 'draft']], 'read back from the database');

    assert.equal((await ledgerPost(finance, base, `/${row.id}/post`, { version: 1, reason: 'Disetujui' })).status, 200);
    assert.equal((await ledgerPost(finance, base, `/${row.id}/post`, { version: 1, reason: 'lagi' })).status, 409, 'stale version');
    assert.equal((await ledgerPost(finance, base, `/${row.id}/void`, { version: 2, reason: '' })).status, 409, 'void needs a reason');
    assert.equal((await ledgerPost(finance, base, `/${row.id}/void`, { version: 2, reason: 'Salah outlet' })).status, 200);

    const [[stored]] = await connection.query('SELECT status, version, amount FROM finance_transactions WHERE id = ?', [row.id]);
    assert.deepEqual([stored.status, stored.version, String(stored.amount)], ['void', 3, '3500000.000000']);
    const [audits] = await connection.query('SELECT action, actor_id, reason FROM finance_transaction_audits WHERE transaction_id = ? ORDER BY id', [row.id]);
    assert.deepEqual(audits.map((a: any) => [a.action, a.actor_id, a.reason]), [['CREATE', 9, 'Create expense draft'], ['POST', 9, 'Disetujui'], ['VOID', 9, 'Salah outlet']]);
  });
});

test('Finance ledger: only Finance writes, same origin only, valid outlet, no duplicate submit', async () => {
  await withApi(async ({ warehouse, outlet, anonymous, connection, base }) => {
    const finance = await financeClient(connection, base);
    assert.equal((await ledgerPost(anonymous, base, '', salary('smoke-salary-key-0002'))).status, 401);
    for (const other of [warehouse, outlet]) assert.equal((await ledgerPost(other, base, '', salary('smoke-salary-key-0002'))).status, 403);
    assert.equal((await ledgerPost(finance, base, '', salary('smoke-salary-key-0002'), 'https://evil.example')).status, 403);
    assert.equal((await ledgerPost(finance, base, '', salary('smoke-salary-key-0002', { unit: { type: 'OUTLET', outletId: 99 } }))).status, 400, 'unknown outlet');
    await connection.query("INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES (5, 'closed', 'Tutup', 0)");
    assert.equal((await ledgerPost(finance, base, '', salary('smoke-salary-key-0002', { unit: { type: 'OUTLET', outletId: 5 } }))).status, 400, 'inactive outlet');
    assert.equal((await ledgerPost(finance, base, '', salary('smoke-salary-key-0002', { amount: '-5' }))).status, 400);
    assert.equal((await ledgerPost(finance, base, '', salary('smoke-salary-key-0002'))).status, 201);
    assert.equal((await ledgerPost(finance, base, '', salary('smoke-salary-key-0002'))).status, 409, 'a double click is not a second salary');
    const warehouseRent = await ledgerPost(finance, base, '', salary('smoke-rent-key-000001', { unit: { type: 'WAREHOUSE' }, accountCode: 'LP01' }));
    assert.equal(warehouseRent.status, 201);
    const [[count]] = await connection.query('SELECT COUNT(*) AS n FROM finance_transactions');
    assert.equal(Number(count.n), 2);
    assert.equal((await finance.call('GET', '/api/finance/v2/accounts')).body.persistenceEnabled, true);
  });
});

const manageCall = (who: ReturnType<typeof client>, base: string, method: string, path: string, body?: unknown) => fetch(`${base}/api/finance/v2/manage${path}`, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'content-type': 'application/json', origin: base, cookie: [...who.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
}).then(async (r) => ({ status: r.status, body: await r.json() }));

test('master kode: Finance adds SI01 and CRW01, types entries on them, and they roll into SI and COGS; SI and CRW stay with their sync', async () => {
  await withApi(async ({ connection, base }) => {
    const finance = await financeClient(connection, base);
    assert.equal((await manageCall(finance, base, 'POST', '/accounts', { groupCode: 'SI', code: 'SI01', name: 'Penjualan B2B' })).status, 201);
    assert.equal((await manageCall(finance, base, 'POST', '/accounts', { groupCode: 'CRW', code: 'CRW01', name: 'Bahan baku beli langsung' })).status, 201);
    for (const [groupCode, code] of [['SI', 'SIX'], ['SI', 'SI'], ['SH', 'SH01'], ['DA', 'DA03']]) {
      assert.equal((await manageCall(finance, base, 'POST', '/accounts', { groupCode, code, name: 'x' })).status, 400, `${groupCode} ${code}`);
    }
    const { accounts } = (await finance.call('GET', '/api/finance/v2/accounts')).body;
    const byCode = (code: string) => accounts.find((a: any) => a.code === code);
    assert.deepEqual([byCode('SI01').manual, byCode('SI01').metric, byCode('CRW01').manual, byCode('CRW01').metric], [true, 'SI', true, 'CRW']);
    assert.deepEqual([byCode('SI').manual, byCode('CRW').manual], [false, false], 'the synced codes are not typed in');

    const rows = [{ date: CISALAK_DAY, unit: { type: 'WAREHOUSE' }, accountCode: 'SI01', amount: '200000', notes: 'B2B' }, { date: CISALAK_DAY, unit: { type: 'WAREHOUSE' }, accountCode: 'CRW01', amount: '50000', notes: 'Beli langsung' }];
    assert.equal((await ledgerPost(finance, base, '/batch', { batchKey: 'si01-crw01-batch-0001', rows })).status, 201);
    assert.equal((await ledgerPost(finance, base, '/batch', { batchKey: 'si-synced-batch-00001', rows: [{ ...rows[0], accountCode: 'SI' }] })).status, 400, 'SI itself comes from HD Outlet');
    const report = (await finance.call('GET', `/api/finance/v2/report?mode=WAREHOUSE&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}`)).body;
    assert.deepEqual([report.metrics.SI.amount, report.metrics.CRW.amount, report.metrics.COGS.amount, report.metrics.CI.amount], ['200000.000000', '50000.000000', '50000.000000', '150000.000000']);
    assert.equal((await manageCall(finance, base, 'PATCH', '/accounts/SI01', { isActive: false })).status, 200, 'a Finance code can be switched off');
    assert.equal((await manageCall(finance, base, 'PATCH', '/accounts/SI', { isActive: false })).status, 400);
  });
});

// Brief scenario: HD Outlet daily report of Outlet Cisalak, 17 Nov 2026.
const CISALAK_DAY = '2026-11-17';
const cisalakReport = (extra: Record<string, unknown> = {}) => ({
  id: 501, reportDate: CISALAK_DAY, outletName: 'Cisalak', totalIncome: '891500.00', totalLoss: '0.00', totalExpense: '23000.00',
  expenses: { gas: '0.00', meal: '13000.00', bonus: '10000.00' }, payload: { id: 501, payments: { tunai: 500000, qr: 391500, tf: 0 } }, ...extra,
});
const fakeHdOutlet = (reports: () => any[], fail = false) => ({
  outlets: async () => { if (fail) throw Object.assign(new Error('HD Outlet tidak dapat dihubungi.'), { code: 'NETWORK' }); return [{ id: 77, name: 'Cisalak', active: true }]; },
  expenseCategories: async () => [{ key: 'meal', name: 'Meal' }, { key: 'bonus', name: 'Bonus' }, { key: 'gas', name: 'Gas' }],
  reports: async () => ({ reports: reports(), errors: [] }),
}) as any;
async function withCisalak(connection: any) {
  await connection.query("INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES (3, 'CSL', 'Cisalak', 1)");
  // Warehouse approved for Cisalak that day: 10 kg chicken (Raw Material) and 5 boxes (Packaging) at the request price.
  await connection.query(`INSERT INTO requests (id, request_code, user_id, requester_name, outlet_id, request_date, status, payment_method, total_amount)
    VALUES (90, 'REQ-CSL-1', 1, 'Cisalak', 3, ?, 'Approved', 'Transfer', 510000), (91, 'REQ-CSL-2', 1, 'Cisalak', 3, ?, 'Cancelled', 'Transfer', 450000)`, [CISALAK_DAY, CISALAK_DAY]);
  // HPP at approval: chicken 20.000/kg, box 9.000.
  await connection.query(`INSERT INTO request_items (request_id, item_id, requested_quantity, approved_quantity, price, status, approved_at, unit_cost_snapshot) VALUES
    (90, 1, 10, 10, 45000, 'Approved', ?, 20000), (90, 2, 5, 5, 12000, 'Approved', ?, 9000), (91, 1, 10, 10, 45000, 'Cancelled', ?, 20000)`, [`${CISALAK_DAY} 09:00:00`, `${CISALAK_DAY} 09:00:00`, `${CISALAK_DAY} 10:00:00`]);
}
const cisalakReport_ = (finance: ReturnType<typeof client>) => finance.call('GET', `/api/finance/v2/report?mode=OUTLET&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}&outletIds=3`);
const amountOf = (report: any, metric: string) => report.metrics[metric].amount;

test('master kode CRUD: rename any code, delete only an unused Finance code; HD Outlet expense maps to OI or SI', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdOutlet } = await import('../src/finance/hdOutletSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    assert.equal((await manageCall(finance, base, 'POST', '/accounts', { groupCode: 'OI', code: 'OI01', name: 'Sewa titip' })).status, 201);
    assert.equal((await manageCall(finance, base, 'POST', '/accounts', { groupCode: 'UC', code: 'UC09', name: 'Salah ketik' })).status, 201);
    const renamed = await manageCall(finance, base, 'PATCH', '/accounts/OI01', { name: 'Pendapatan titip jual' });
    assert.deepEqual([renamed.status, renamed.body.account.name], [200, 'Pendapatan titip jual']);
    assert.equal((await manageCall(finance, base, 'PATCH', '/accounts/LC01', { name: 'Gaji pokok' })).status, 200, 'a built-in code can be renamed');
    const accounts = (await finance.call('GET', '/api/finance/v2/accounts')).body.accounts;
    assert.deepEqual([accounts.find((a: any) => a.code === 'OI01').builtIn, accounts.find((a: any) => a.code === 'LC01').builtIn], [false, true]);

    const builtIn = await manageCall(finance, base, 'DELETE', '/accounts/UC01');
    assert.equal(builtIn.status, 400); assert.match(builtIn.body.error, /bawaan/);
    assert.equal((await manageCall(finance, base, 'DELETE', '/accounts/UC09')).status, 200, 'unused code is deleted');
    assert.equal((await manageCall(finance, base, 'DELETE', '/accounts/UC09')).status, 400, 'already gone');
    const [[gone]] = await connection.query("SELECT COUNT(*) AS n FROM finance_accounts WHERE code = 'UC09'");
    assert.equal(Number(gone.n), 0);

    // An HD Outlet expense booked to OI01 is income, and OI01 can then no longer be deleted.
    const day = await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport({ expenses: { gas: '7000.00', meal: '13000.00', bonus: '10000.00' } })]) });
    assert.equal(day.status, 'success', day.messages.join(' | '));
    const mapped = await manageCall(finance, base, 'PUT', '/hdoutlet/expenses/gas', { status: 'mapped', accountCode: 'OI01' });
    assert.equal(mapped.status, 200, JSON.stringify(mapped.body));
    let report = (await cisalakReport_(finance)).body;
    assert.equal(amountOf(report, 'OI'), '7000.000000');
    const inUse = await manageCall(finance, base, 'DELETE', '/accounts/OI01');
    assert.equal(inUse.status, 400); assert.match(inUse.body.error, /entri|mapping/);
    assert.equal((await manageCall(finance, base, 'PUT', '/hdoutlet/expenses/gas', { status: 'mapped', accountCode: 'SI' })).status, 200, 'SI is offered too');
    report = (await cisalakReport_(finance)).body;
    assert.deepEqual([amountOf(report, 'OI'), amountOf(report, 'SI')], ['0.000000', '898500.000000']);
    assert.equal((await manageCall(finance, base, 'PUT', '/hdoutlet/expenses/gas', { status: 'mapped', accountCode: 'XX01' })).status, 400);
  });
});

test('outlet di laporan Finance: Cisalak Pagi digabung ke Cisalak, outlet tanpa mapping dan tanpa data tidak muncul', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdOutlet } = await import('../src/finance/hdOutletSync.ts');
    await withCisalak(connection);
    await connection.query("INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES (4, 'CSP', 'Cisalak Pagi', 0), (6, 'IDH', 'Indihiang', 1)");
    // Cisalak Pagi (old outlet) got 2 kg chicken from Warehouse the same day.
    await connection.query(`INSERT INTO requests (id, request_code, user_id, requester_name, outlet_id, request_date, status, payment_method, total_amount) VALUES (95, 'REQ-CSP-1', 1, 'Cisalak Pagi', 4, ?, 'Approved', 'Transfer', 90000)`, [CISALAK_DAY]);
    await connection.query(`INSERT INTO request_items (request_id, item_id, requested_quantity, approved_quantity, price, status, approved_at, unit_cost_snapshot) VALUES (95, 1, 2, 2, 45000, 'Approved', ?, 20000)`, [`${CISALAK_DAY} 08:00:00`]);
    const finance = await financeClient(connection, base);
    assert.equal((await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport()]) })).status, 'success');
    const outletReport = () => finance.call('GET', `/api/finance/v2/report?mode=OUTLET&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}`).then(r => r.body);
    const units = (report: any) => report.byUnit.map((u: any) => u.unit.outletId).sort();

    let report = await outletReport();
    assert.deepEqual(units(report), [3, 4], 'Cisalak is mapped; Cisalak Pagi has data; Indihiang and outlet 1 (no mapping, no data) are left out');
    const before = report.metrics.CRW.amount;

    const overview = await manageCall(finance, base, 'GET', '/outlets');
    const pagi = overview.body.outlets.find((o: any) => o.id === 4);
    assert.deepEqual([pagi.isActive, pagi.mergedInto, pagi.requestCount, overview.body.outlets.find((o: any) => o.id === 3).hdOutlet], [false, null, 1, ['Cisalak']]);
    assert.equal((await manageCall(finance, base, 'PUT', '/outlets/4/merge', { targetOutletId: 3 })).status, 200);

    report = await outletReport();
    assert.deepEqual(units(report), [3], 'Cisalak Pagi now counts as Cisalak');
    assert.equal(report.metrics.CRW.amount, before, 'the total does not change');
    assert.equal(report.byUnit[0].metrics.CRW.amount, '540000.000000', '10 kg Cisalak + 2 kg Cisalak Pagi at 45.000');
    assert.equal(report.outlets.find((o: any) => o.id === 4).mergedInto, 3);
    const only = (await finance.call('GET', `/api/finance/v2/report?mode=OUTLET&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}&outletIds=3`)).body;
    assert.equal(only.byUnit[0].metrics.CRW.amount, '540000.000000', 'filtering Cisalak includes what was merged into it');
    const [[request]] = await connection.query('SELECT outlet_id FROM requests WHERE id = 95');
    assert.equal(request.outlet_id, 4, 'Warehouse data is not touched');

    for (const [outletId, target] of [[4, 4], [3, 4], [6, 4], [4, 999]]) assert.equal((await manageCall(finance, base, 'PUT', `/outlets/${outletId}/merge`, { targetOutletId: target })).status, 400, `${outletId} → ${target}`);
    assert.equal((await manageCall(finance, base, 'PUT', '/outlets/4/merge', { targetOutletId: null })).status, 200);
    assert.deepEqual(units(await outletReport()), [3, 4], 'unmerged: back on its own');
  });
});

test('Cisalak 17 Nov: HD Outlet + manual Listrik + Warehouse COGS give CI, DC, EBITDA, EBIT; re-sync does not double', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdOutlet } = await import('../src/finance/hdOutletSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    const first = await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport()]) });
    assert.equal(first.status, 'success', first.messages.join(' | '));
    assert.equal(first.created, 3, 'SI, Meal, Bonus (SH and gas are zero)');
    const [[mapping]] = await connection.query('SELECT outlet_id, matched_by FROM hdoutlet_outlet_mappings WHERE hd_outlet_id = 77');
    assert.deepEqual([mapping.outlet_id, mapping.matched_by], [3, 'auto'], 'same name, paired automatically for Finance to check');

    const again = await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport()]) });
    assert.deepEqual([again.created, again.updated, again.voided], [0, 0, 0]);
    const [[count]] = await connection.query("SELECT COUNT(*) AS n FROM finance_transactions WHERE source = 'hdoutlet'");
    assert.equal(Number(count.n), 3, 'syncing the same report twice does not double it');

    let report = (await cisalakReport_(finance)).body;
    assert.deepEqual([amountOf(report, 'SI'), amountOf(report, 'SH'), amountOf(report, 'LC')], ['891500.000000', '0.000000', '23000.000000']);
    assert.equal(report.metrics.SI.status, 'Available');
    assert.deepEqual(report.sources.SI, ['HD Outlet API']);

    const listrik = await ledgerPost(finance, base, '/batch', { batchKey: 'cisalak-listrik-000001', rows: [{ date: CISALAK_DAY, unit: { type: 'OUTLET', outletId: 3 }, accountCode: 'UC01', amount: '300000', notes: 'Listrik' }] });
    assert.equal(listrik.status, 201);
    report = (await cisalakReport_(finance)).body;
    // COGS: 10 × 45.000 (CRW) + 5 × 12.000 (CPM); the cancelled request is not COGS.
    const cogs = 10 * 45000 + 5 * 12000, ci = 891500 - 0 - cogs, dc = 323000;
    for (const [metric, expected] of [['UC', 300000], ['DC', dc], ['CRW', 450000], ['CPM', 60000], ['COGS', cogs], ['CM', 891500], ['CI', ci], ['EBITDA', ci - dc], ['DA', 0], ['EBIT', ci - dc]] as const) {
      assert.equal(amountOf(report, metric), `${expected}.000000`, metric);
    }
    assert.deepEqual(report.sources.DC, ['Finance manual', 'HD Outlet API']);
    assert.deepEqual(report.sources.COGS, ['Warehouse']);

    const detail = (await finance.call('GET', `/api/finance/v2/report/detail?mode=OUTLET&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}&outletIds=3&metric=LC`)).body;
    assert.deepEqual(detail.accounts.map((a: any) => [a.code, a.amount]), [['LC03', '10000.000000'], ['LC04', '13000.000000']]);
  });
});

test('HD Outlet: a corrected report updates in place, an unknown expense waits for a code, the API down keeps old data', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdOutlet } = await import('../src/finance/hdOutletSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport()]) });
    const corrected = await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual',
      client: fakeHdOutlet(() => [cisalakReport({ totalIncome: '900000.00', expenses: { meal: '13000.00', bonus: '10000.00', galon: '8000.00' } })]) });
    assert.deepEqual([corrected.created, corrected.updated], [0, 1]);
    let report = (await cisalakReport_(finance)).body;
    assert.equal(amountOf(report, 'SI'), '900000.000000');
    assert.equal(report.metrics.DC.status, 'Partial', 'Galon has no code yet');
    assert.ok(report.metrics.DC.reasons.some((r: string) => /belum dipetakan/.test(r)));

    const down = await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [], true) });
    assert.equal(down.status, 'failed');
    report = (await cisalakReport_(finance)).body;
    assert.equal(amountOf(report, 'SI'), '900000.000000', 'data synced before stays');
    const [[run]] = await connection.query('SELECT status, message FROM hdoutlet_sync_runs ORDER BY id DESC LIMIT 1');
    assert.equal(run.status, 'failed'); assert.match(run.message, /tidak dapat dihubungi/);
  });
});

test('Finance entries: closed period refused; synced rows cannot be edited by hand', async () => {
  await withApi(async ({ connection, base, warehouse }) => {
    const { syncHdOutlet } = await import('../src/finance/hdOutletSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    const day = todayJakarta();
    await syncHdOutlet({ startDate: day, endDate: day, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport({ reportDate: day })]) });
    const [[synced]] = await connection.query("SELECT id, version FROM finance_transactions WHERE source = 'hdoutlet' LIMIT 1");
    const edit = await fetch(`${base}/api/finance/v2/transactions/${synced.id}`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: base, cookie: [...finance.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
      body: JSON.stringify({ date: day, unit: { type: 'OUTLET', outletId: 3 }, accountCode: 'LC04', amount: '1', notes: 'x', version: synced.version }) });
    assert.equal(edit.status, 400); assert.match((await edit.json()).error, /HD Outlet/);

    const closed = await warehouse.call('POST', '/api/inventory/stock-opname', { examinationDate: day, createdBy: 'Gudang', createdByUserId: 2, submissionKey: 'finance-closing',
      physicalStocks: [{ itemId: 1, physicalStock: 100 }, { itemId: 2, physicalStock: 100 }] });
    assert.equal(closed.status, 201);
    // Closing today closes everything up to the closing moment: yesterday is inside it.
    const yesterday = new Date(Date.parse(`${day}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const refused = await ledgerPost(finance, base, '/batch', { batchKey: 'closed-period-key-0001', rows: [{ date: yesterday, unit: { type: 'WAREHOUSE' }, accountCode: 'UC01', amount: '1000', notes: 'Listrik' }] });
    assert.equal(refused.status, 409); assert.match(refused.body.error, /sudah ditutup/);

    // A daily report HD Outlet delivers late is still added inside the closed
    // period (closing freezes Warehouse stock/HPP, not outlet sales) …
    const late = await syncHdOutlet({ startDate: yesterday, endDate: yesterday, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport({ id: 502, reportDate: yesterday })]) });
    assert.equal(late.created, 3, late.messages.join(' | '));
    // … but what is already in the ledger there is not changed any more.
    const changed = await syncHdOutlet({ startDate: yesterday, endDate: yesterday, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport({ id: 502, reportDate: yesterday, totalIncome: '1.00' })]) });
    assert.deepEqual([changed.updated, changed.skippedClosed], [0, 1]);
  });
});

test('Warehouse sells to outlets: its Sales Income and HPP; Keseluruhan removes the internal sale, CI unchanged', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdOutlet } = await import('../src/finance/hdOutletSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [cisalakReport()]) });
    await ledgerPost(finance, base, '/batch', { batchKey: 'cisalak-listrik-000002', rows: [{ date: CISALAK_DAY, unit: { type: 'OUTLET', outletId: 3 }, accountCode: 'UC01', amount: '300000', notes: 'Listrik' }] });
    const view = async (mode: string) => (await finance.call('GET', `/api/finance/v2/report?mode=${mode}&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}&outletIds=3`)).body;

    // Warehouse: 10 × 45.000 + 5 × 12.000 sold to Cisalak (the cancelled request is not a sale); HPP 10 × 20.000 + 5 × 9.000.
    const warehouse = await view('WAREHOUSE');
    for (const [metric, expected] of [['SI', 510000], ['CRW', 200000], ['CPM', 45000], ['COGS', 245000], ['CI', 265000]] as const) assert.equal(amountOf(warehouse, metric), `${expected}.000000`, `Warehouse ${metric}`);
    assert.deepEqual(warehouse.sources.SI, ['Warehouse']);
    assert.equal(warehouse.metrics.SI.status, 'Available');

    // Keseluruhan: the 510.000 Warehouse → Cisalak is internal.
    const all = await view('ALL');
    assert.equal(all.elimination.amount, '510000.000000');
    for (const [metric, expected] of [['SI', 891500], ['COGS', 245000], ['CI', 646500], ['DC', 323000], ['EBITDA', 323500], ['EBIT', 323500]] as const) assert.equal(amountOf(all, metric), `${expected}.000000`, `Keseluruhan ${metric}`);
    const unitCi = all.byUnit.map((u: any) => Number(u.metrics.CI.amount)).reduce((a: number, b: number) => a + b, 0);
    assert.equal(unitCi, 646500, 'CI of the whole = Cisalak CI + Warehouse CI');
  });
});

// HD Attendance salary: present attendance × daily wage of the position, one
// LC01 entry per outlet per day.
const fakeHdAttendance = (attendance: () => any[]) => ({
  outlets: async () => [{ id: 1, name: 'Cisalak' }, { id: 10, name: 'CSK 2 Cisalak' }],
  positions: async () => [{ id: 1, name: 'Staff/1', dailyWage: '50000.00' }, { id: 3, name: 'Leader/3', dailyWage: '80000.00' }],
  employees: async () => [{ id: 42, positionId: 1 }, { id: 43, positionId: 3 }, { id: 44, positionId: null }, { id: 46, positionId: 1 }],
  attendance: async () => ({ rows: attendance(), errors: [] }),
}) as any;
const present = (id: number, employeeId: number, outletId = 1, extra: Record<string, unknown> = {}) => ({ id, employeeId, outletId, outletName: outletId === 1 ? 'Cisalak' : 'CSK 2 Cisalak', date: CISALAK_DAY, status: 'present', ...extra });

test('HD Attendance: Cisalak 17 Nov salary = present days × daily wage into LC01; re-sync does not double; not editable by hand', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdAttendance } = await import('../src/finance/hdAttendanceSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    const day = () => [present(1, 42), present(2, 43), present(3, 44), present(4, 46, 1, { status: 'sick' }), present(5, 42, 10)];
    const first = await syncHdAttendance({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdAttendance(day) });
    assert.equal(first.status, 'partial', 'one present employee has no daily wage');
    assert.equal(first.created, 1, 'only Cisalak is mapped (same name); CSK 2 Cisalak waits for Finance');
    assert.match(first.messages.join(' '), /1 absensi hadir tanpa upah harian/);
    assert.match(first.messages.join(' '), /"sick" \(1\)/);
    const [[entry]] = await connection.query("SELECT t.outlet_id, DATE_FORMAT(t.transaction_date, '%Y-%m-%d') AS date, CAST(t.amount AS CHAR) AS amount, a.code, t.notes FROM finance_transactions t JOIN finance_accounts a ON a.id = t.account_id WHERE t.source = 'hdattendance'");
    assert.deepEqual([entry.outlet_id, entry.date, entry.amount, entry.code], [3, CISALAK_DAY, '130000.000000', 'LC01'], 'Staff 50.000 + Leader 80.000');
    assert.match(entry.notes, /2 karyawan hadir/);

    const again = await syncHdAttendance({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdAttendance(day) });
    assert.deepEqual([again.created, again.updated, again.voided], [0, 0, 0]);

    let report = (await finance.call('GET', `/api/finance/v2/report?mode=OUTLET&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}`)).body;
    assert.equal(report.byUnit.find((u: any) => u.unit.outletId === 3).metrics.LC.amount, '130000.000000');
    assert.ok(report.sources.LC.includes('HD Attendance API'));
    assert.ok(report.issues.some((i: any) => /CSK 2 Cisalak/.test(i.reason)), 'unmapped attendance is flagged');

    // The Leader is removed in HD Attendance: the day is recalculated, not added twice.
    const corrected = await syncHdAttendance({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdAttendance(() => day().filter(r => r.id !== 2)) });
    assert.deepEqual([corrected.created, corrected.updated], [0, 1]);
    const [[after]] = await connection.query("SELECT CAST(amount AS CHAR) AS amount, id, version FROM finance_transactions WHERE source = 'hdattendance'");
    assert.equal(after.amount, '50000.000000');

    const edit = await fetch(`${base}/api/finance/v2/transactions/${after.id}`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: base, cookie: [...finance.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
      body: JSON.stringify({ date: CISALAK_DAY, unit: { type: 'OUTLET', outletId: 3 }, accountCode: 'LC01', amount: '1', notes: 'x', version: after.version, reason: 'coba' }) });
    assert.equal(edit.status, 400); assert.match((await edit.json()).error, /HD Attendance/);

    // Finance maps CSK 2 Cisalak: its stored attendance counts at once, without a new sync.
    await connection.query("INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES (4, 'CSK2', 'Cisalak Pagi', 1)");
    const { setHdaOutletMapping } = await import('../src/finance/hdAttendanceSync.ts');
    const mapped = await setHdaOutletMapping(10, 4, { id: 1, name: 'Finance' });
    assert.equal(mapped.created, 1);
    report = (await finance.call('GET', `/api/finance/v2/report?mode=OUTLET&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}`)).body;
    assert.equal(report.byUnit.find((u: any) => u.unit.outletId === 4).metrics.LC.amount, '50000.000000');
    assert.ok(!report.issues.some((i: any) => /CSK 2 Cisalak/.test(i.reason)));
  });
});

test('HD Attendance: an outlet mapped to Warehouse books its salary on Warehouse, like an outlet; mapping back moves it', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdAttendance, setHdaOutletMapping } = await import('../src/finance/hdAttendanceSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    const day = () => [present(1, 42), present(5, 43, 10)];
    await syncHdAttendance({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdAttendance(day) });
    const put = async (outletId: unknown) => {
      const response = await fetch(`${base}/api/finance/v2/manage/hdattendance/outlets/10`, { method: 'PUT', body: JSON.stringify({ outletId }),
        headers: { 'content-type': 'application/json', origin: base, cookie: [...finance.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await put('GUDANG')).status, 400);
    const mapped = await put('WAREHOUSE');
    assert.equal(mapped.status, 200); assert.equal(mapped.body.created, 1);
    const [[entry]] = await connection.query("SELECT unit_type, outlet_id, CAST(amount AS CHAR) AS amount FROM finance_transactions WHERE source_ref = ?", [`hda:10:${CISALAK_DAY}:LC01`]);
    assert.deepEqual([entry.unit_type, entry.outlet_id, entry.amount], ['WAREHOUSE', null, '80000.000000']);
    let report = (await finance.call('GET', `/api/finance/v2/report?mode=WAREHOUSE&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}`)).body;
    assert.equal(report.byUnit.find((u: any) => u.unit.type === 'WAREHOUSE').metrics.LC.amount, '80000.000000');
    report = (await finance.call('GET', `/api/finance/v2/report?mode=ALL&startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}`)).body;
    assert.ok(!report.issues.some((i: any) => /CSK 2 Cisalak/.test(i.reason)), 'mapped to Warehouse is mapped');
    const overview = (await finance.call('GET', '/api/finance/v2/manage/hdattendance')).body;
    assert.equal(overview.outlets.find((o: any) => o.hdaOutletId === 10).warehouse, true);
    // A later sync keeps it on Warehouse (the auto-match leaves a Finance choice alone).
    const again = await syncHdAttendance({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdAttendance(day) });
    assert.deepEqual([again.created, again.updated, again.voided], [0, 0, 0]);
    // Back to an outlet: the same entry moves, no duplicate.
    const back = await setHdaOutletMapping(10, 3, { id: 1, name: 'Finance' });
    assert.equal(back.updated, 1);
    const [moved] = await connection.query("SELECT unit_type, outlet_id FROM finance_transactions WHERE source_ref = ? AND status = 'posted'", [`hda:10:${CISALAK_DAY}:LC01`]);
    assert.deepEqual((moved as any[]).map(r => [r.unit_type, r.outlet_id]), [['OUTLET', 3]]);
  });
});

const cashCall = (who: ReturnType<typeof client>, base: string, method: string, path: string, body?: unknown) => fetch(`${base}/api/finance/v2/cashflow${path}`, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'content-type': 'application/json', origin: base, cookie: [...who.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
}).then(async (r) => ({ status: r.status, body: await r.json() }));

test('Cash Flow: only money that moved — HD Outlet QR/transfer to Bank, tunai + outlet expenses to Cash, promo and short deposit apart; vendor purchases; Profit Income / Sharing Profit as reference', async () => {
  await withApi(async ({ connection, base, warehouse }) => {
    const { syncHdOutlet } = await import('../src/finance/hdOutletSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    // 891.500 income = 391.500 QR + 456.500 tunai + 23.000 expenses (meal 13.000, bonus 10.000) + 20.000 promo + 500 short.
    const report = cisalakReport({ payload: { id: 501, payments: { tunai: 456500, qr: 391500, tf: 0, total_payment: 848000 }, promo: 20000, balance_difference: -500, is_balanced: false } });
    assert.equal((await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdOutlet(() => [report]) })).status, 'success');
    // Warehouse buys that day: Transfer, Tunai, Tempo (no payment date), and a cancelled one.
    await connection.query(`INSERT INTO purchase_transactions (id, transaction_code, vendor_id, payment_method, transaction_date, total_amount) VALUES
      (10, 'IN-TF', 1, 'Transfer', ?, 700000), (11, 'IN-CASH', 1, 'Tunai', ?, 150000), (12, 'IN-TEMPO', 1, 'Tempo', ?, 400000), (13, 'IN-BATAL', 1, 'Tunai', ?, 99000)`, [CISALAK_DAY, CISALAK_DAY, CISALAK_DAY, CISALAK_DAY]);
    await connection.query("INSERT INTO purchase_cancellations (purchase_id, transaction_code, cancelled_by_name, cancelled_by_role, reason) VALUES (13, 'IN-BATAL', 'Gudang', 'WAREHOUSE', 'salah input')");
    const period = `?startDate=${CISALAK_DAY}&endDate=${CISALAK_DAY}`;
    assert.equal((await cashCall(warehouse, base, 'GET', `/${period}`)).status, 403, 'Finance only');

    let cf = (await cashCall(finance, base, 'GET', `/${period}`)).body;
    const receipt = (c: string) => cf.receipts.find((r: any) => r.category === c), payment = (c: string) => cf.payments.find((r: any) => r.category === c);
    assert.deepEqual([receipt('SALES_INCOME').byAccount.BANK, receipt('SALES_INCOME').byAccount.CASH], ['391500.000000', '479500.000000'], 'QR → Bank; tunai 456.500 + expenses 23.000 → Cash');
    assert.equal(payment('EXPENSE').byAccount.CASH, '23000.000000', 'outlet expenses go out of Cash again');
    const m = (v: string) => BigInt(v.replace('.', ''));
    assert.equal(m(receipt('SALES_INCOME').byAccount.CASH) - m(payment('EXPENSE').byAccount.CASH), m('456500.000000'), 'cash nets to what was deposited: no double counting');
    assert.deepEqual([cf.salesInfo.income, cf.salesInfo.promo, cf.salesInfo.shortage], ['891500.000000', '20000.000000', '500.000000'], 'promo and short deposit shown apart');
    assert.equal(m(receipt('SALES_INCOME').total) + m(cf.salesInfo.promo) + m(cf.salesInfo.shortage), m(cf.salesInfo.income), 'income = money in + promo + short');
    assert.deepEqual([payment('VENDOR_PURCHASE').byAccount.BANK, payment('VENDOR_PURCHASE').byAccount.CASH], ['700000.000000', '150000.000000'], 'Transfer → Bank, Tunai → Cash; cancelled left out');
    assert.deepEqual([cf.vendor.tempo.count, cf.vendor.tempo.amount], [1, '400000.000000'], 'Tempo listed, not counted');
    assert.equal(receipt('PROFIT_INCOME').total, '0.000000', 'Profit Income is not cash until recorded');
    assert.equal(receipt('SHARING_PROFIT').total, '0.000000', 'Sharing Profit is not cash until recorded');
    assert.equal(cf.reference.profitIncome, '265000.000000', 'reference: Warehouse 510.000 sold − 245.000 HPP');
    assert.deepEqual(cf.reference.sharing.map((s: any) => [s.sharing1, s.sharing2]), [[30, 30]], '30% / 30% before any rate is set');
    assert.ok(cf.lines.some((l: any) => l.category === 'SALES_INCOME' && l.reference === 'hdo:501:SI'), 'keeps the source reference');
    assert.equal(cf.opening.total, '0.000000'); assert.equal(cf.openingSetOn, null);

    // Saldo awal set on 1 Nov; nothing moved from then until 16 Nov.
    assert.equal((await cashCall(finance, base, 'PUT', '/openings/2026-11-01', { CASH: '0', BANK: '1000000', PETTY: '50000.50' })).status, 200);
    // Manual: the automatic kinds cannot be typed in; Profit Income / Sharing Profit are, when received.
    assert.equal((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'SALES_INCOME', account: 'BANK', amount: '1' })).status, 400);
    assert.equal((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'VENDOR_PURCHASE', account: 'BANK', amount: '1' })).status, 400);
    assert.equal((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'DIVIDEND', amount: '1' })).status, 400, 'fund source required');
    assert.match((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'ASSET_PURCHASE', account: 'BANK', amount: '1' })).body.error, /Nama aset/);
    assert.equal((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'SHARING_PROFIT', account: 'BANK', amount: '120000' })).status, 201);
    assert.equal((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'LOAN_IN', account: 'BANK', amount: '2500000.50', notes: 'Pinjaman bank' })).status, 201);
    const dividend = (await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'DIVIDEND', account: 'BANK', amount: '300000' })).body;
    assert.equal((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'TRANSFER', account: 'BANK', toAccount: 'BANK', amount: '1' })).status, 400);
    assert.equal((await cashCall(finance, base, 'POST', '/transactions', { date: CISALAK_DAY, category: 'TRANSFER', account: 'BANK', toAccount: 'PETTY', amount: '100000' })).status, 201);

    cf = (await cashCall(finance, base, 'GET', `/${period}`)).body;
    assert.deepEqual([cf.opening.BANK, cf.opening.PETTY, cf.openingSetOn], ['1000000.000000', '50000.500000', '2026-11-01']);
    assert.equal(cf.receipts.find((r: any) => r.category === 'LOAN_IN').total, '2500000.500000', 'decimal kept');
    assert.equal(cf.receipts.find((r: any) => r.category === 'SHARING_PROFIT').total, '120000.000000');
    assert.equal(cf.reference.sharingReceived, '120000.000000');
    assert.equal(m(cf.closing.total), m(cf.opening.total) + m(cf.totalReceipts.total) - m(cf.totalPayments.total), 'Saldo akhir = awal + masuk − keluar; the transfer adds nothing');
    for (const a of ['CASH', 'BANK', 'PETTY']) assert.equal(m(cf.closing[a]), m(cf.opening[a]) + m(cf.totalReceipts.byAccount[a]) - m(cf.totalPayments.byAccount[a]) + m(cf.transfers.byAccount[a]), `per kas ${a}`);
    assert.equal(m(cf.closing.PETTY), m('150000.500000'), 'Petty Cash 50.000,50 + transfer 100.000');
    // A filter narrows the list, never the company balance.
    const filtered = (await cashCall(finance, base, 'GET', `/${period}&outletIds=3&category=EXPENSE`)).body;
    assert.deepEqual([filtered.closing, filtered.transfers.byAccount], [cf.closing, cf.transfers.byAccount]);
    assert.ok(filtered.lines.every((l: any) => l.category === 'EXPENSE' && l.outletId === 3));

    // Edit with the version, then a stale edit is refused; delete keeps the history.
    const edited = await cashCall(finance, base, 'PUT', `/transactions/${dividend.id}`, { date: CISALAK_DAY, category: 'DIVIDEND', account: 'CASH', amount: '250000.75', version: 1, reason: 'salah kas' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.amount, '250000.750000');
    assert.equal((await cashCall(finance, base, 'PUT', `/transactions/${dividend.id}`, { date: CISALAK_DAY, category: 'DIVIDEND', account: 'CASH', amount: '1', version: 1 })).status, 409);
    assert.equal((await cashCall(finance, base, 'DELETE', `/transactions/${dividend.id}`, { version: 2, reason: 'batal' })).status, 200);
    const trail = (await cashCall(finance, base, 'GET', `/transactions/${dividend.id}/history`)).body;
    assert.deepEqual(trail.map((h: any) => h.action), ['DELETE', 'UPDATE', 'CREATE']);
    assert.equal(trail[1].before.amount, '300000.000000');
    cf = (await cashCall(finance, base, 'GET', `/${period}&category=DIVIDEND`)).body;
    assert.equal(cf.lines.length, 0, 'the deleted dividend no longer counts');

    // Sharing Profit percent by date it applies from: earlier periods keep theirs.
    assert.equal((await cashCall(finance, base, 'PUT', '/sharing-rates', { from: CISALAK_DAY, sharing1: 150, sharing2: 1 })).status, 400);
    assert.equal((await cashCall(finance, base, 'PUT', '/sharing-rates', { from: CISALAK_DAY, sharing1: 25, sharing2: 10 })).status, 200);
    const before = (await cashCall(finance, base, 'GET', '/?startDate=2026-11-16&endDate=2026-11-16')).body.reference.sharing;
    assert.deepEqual(before.map((s: any) => [s.sharing1, s.sharing2]), [[30, 30]], 'the day before keeps 30% / 30%');
    const split = (await cashCall(finance, base, 'GET', '/?startDate=2026-11-16&endDate=2026-11-17')).body.reference.sharing;
    assert.deepEqual(split.map((s: any) => [s.start, s.end, s.sharing1, s.sharing2]), [['2026-11-16', '2026-11-16', 30, 30], ['2026-11-17', '2026-11-17', 25, 10]]);
    assert.equal((await cashCall(finance, base, 'GET', '/sharing-rates')).body.length, 1);

    // Nothing of the Finance ledger was written by Cash Flow.
    const [[ledger]] = await connection.query("SELECT COUNT(*) AS n FROM finance_transactions WHERE source = 'manual'");
    assert.equal(Number(ledger.n), 0);
  });
});

test('Cash Flow: saldo awal and Sharing Profit percent are locked in a closed period', async () => {
  await withApi(async ({ connection, base, warehouse }) => {
    const finance = await financeClient(connection, base);
    const now = todayJakarta();
    // Yesterday falls inside the period the closing below ends (today after it stays open).
    const today = new Date(Date.parse(`${now}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    assert.equal((await cashCall(finance, base, 'PUT', `/openings/${today}`, { CASH: '1000' })).status, 200);
    assert.equal((await cashCall(finance, base, 'PUT', '/sharing-rates', { from: today, sharing1: 20, sharing2: 20 })).status, 200);
    const closed = await warehouse.call('POST', '/api/inventory/stock-opname', {
      examinationDate: now, createdBy: 'Gudang', createdByUserId: 2, submissionKey: 'cashflow-closing',
      physicalStocks: [{ itemId: 1, physicalStock: 200 }, { itemId: 2, physicalStock: 200 }],
    });
    assert.equal(closed.status, 201);
    for (const [method, path, body] of [['PUT', `/openings/${today}`, { CASH: '2000' }], ['DELETE', `/openings/${today}`, undefined], ['PUT', '/sharing-rates', { from: today, sharing1: 50, sharing2: 50 }], ['DELETE', `/sharing-rates/${today}`, undefined], ['POST', '/transactions', { date: today, category: 'LOAN_IN', account: 'BANK', amount: '1' }]] as const) {
      const res = await cashCall(finance, base, method, path, body);
      assert.equal(res.status, 400, `${method} ${path}`);
      assert.match(res.body.error, /sudah ditutup/);
    }
    assert.equal((await cashCall(finance, base, 'GET', '/openings')).body[0].CASH, '1000.000000', 'unchanged');
  });
});

test('HD Attendance: a renamed position in a closed period is not a change; a new wage there is still skipped and reported', async () => {
  await withApi(async ({ connection, warehouse }) => {
    const { syncHdAttendance } = await import('../src/finance/hdAttendanceSync.ts');
    await withCisalak(connection);
    const day = () => [present(1, 42), present(2, 43)];
    const sync = (positions: any[]) => syncHdAttendance({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: { ...fakeHdAttendance(day), positions: async () => positions } });
    assert.equal((await sync([{ id: 1, name: 'Staff/1', dailyWage: '50000.00' }, { id: 3, name: 'Leader/3', dailyWage: '80000.00' }])).created, 1);
    const closed = await warehouse.call('POST', '/api/inventory/stock-opname', { examinationDate: todayJakarta(), createdBy: 'Gudang', createdByUserId: 2, submissionKey: 'hda-closing',
      physicalStocks: [{ itemId: 1, physicalStock: 100 }, { itemId: 2, physicalStock: 100 }] });
    assert.equal(closed.status, 201);

    // HD Attendance renames the positions; the wages stay.
    const renamed = await sync([{ id: 1, name: 'LV1/Staff', dailyWage: '50000.00' }, { id: 3, name: 'LV3/Leader', dailyWage: '80000.00' }]);
    assert.deepEqual([renamed.status, renamed.skippedClosed, renamed.updated], ['success', 0, 0], renamed.messages.join(' | '));
    const [[entry]] = await connection.query("SELECT CAST(amount AS CHAR) AS amount, notes, version FROM finance_transactions WHERE source = 'hdattendance'");
    assert.deepEqual([entry.amount, entry.version], ['130000.000000', 1], 'the closed entry is left as it was booked');
    assert.match(entry.notes, /Staff\/1/);

    // A real change of wage inside the closed period is still refused and reported.
    const raised = await sync([{ id: 1, name: 'LV1/Staff', dailyWage: '55000.00' }, { id: 3, name: 'LV3/Leader', dailyWage: '80000.00' }]);
    assert.deepEqual([raised.status, raised.skippedClosed], ['partial', 1]);
  });
});

test('Outlet management: revoking an account from one outlet keeps its requests and its other outlets, and is logged', async () => {
  await withApi(async ({ outlet, warehouse, anonymous, connection, base }) => {
    await withMoreOutlets(connection);
    const admin = await adminClient(connection, base);
    assert.equal((await setOutlets(admin, [1, 2], 2)).status, 200);
    const made = await placeRequest(outlet, 2);
    assert.equal(made.status, 200);
    const before = await requestOutlet(connection, made.body.request.id);

    for (const who of [warehouse, outlet]) assert.equal((await who.call('DELETE', '/api/admin/outlets/2/users/1')).status, 403);
    assert.equal((await anonymous.call('DELETE', '/api/admin/outlets/2/users/1')).status, 401);

    const revoked = await admin.call('DELETE', '/api/admin/outlets/2/users/1');
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.remainingOutlets, 1);
    assert.deepEqual(await heldRows(connection), [[1, 1]], 'outlet 1 stays and becomes the default');
    const [[user]]: any = await connection.query('SELECT outlet_id, is_active FROM users WHERE id = 1');
    assert.equal(user.outlet_id, 1);
    assert.equal(Number(user.is_active), 1, 'the account itself is untouched');

    assert.deepEqual(await requestOutlet(connection, made.body.request.id), before, 'the request keeps its outlet and requester');
    assert.equal((await placeRequest(outlet, 2)).status, 403, 'no new request for the revoked outlet');
    const listed = (await admin.call('GET', '/api/admin/outlets')).body.outlets.find((o: any) => o.id === 2);
    assert.equal(listed.assignedUsers, 0);
    assert.equal(listed.requestCount, 1, 'the request still counts for the outlet');

    assert.equal((await admin.call('DELETE', '/api/admin/outlets/2/users/1')).status, 404, 'already gone');
    const [logs]: any = await connection.query("SELECT details FROM activity_logs WHERE action = 'OUTLET_ASSIGNMENT_CHANGED' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(JSON.parse(logs[0].details).removed, ['Cibubur']);
  });
});

test('Outlet management: revoking a deactivated account from its last outlet leaves it with no outlet', async () => {
  await withApi(async ({ connection, base }) => {
    const admin = await adminClient(connection, base);
    await connection.query('UPDATE users SET is_active = 0 WHERE id = 1');
    assert.equal((await admin.call('DELETE', '/api/admin/outlets/1/users/1')).status, 200);
    assert.deepEqual(await heldRows(connection), []);
    const [[user]]: any = await connection.query('SELECT outlet_id FROM users WHERE id = 1');
    assert.equal(user.outlet_id, null);
    assert.equal((await admin.call('GET', '/api/admin/outlets')).body.outlets.find((o: any) => o.id === 1).assignedUsers, 0);
  });
});

test('Mapping gabungan: CSK 1 and CSK 2 Cisalak of HD Outlet and HD Attendance both book into Warehouse Cisalak', async () => {
  await withApi(async ({ connection, base }) => {
    const { syncHdOutlet, setOutletMapping } = await import('../src/finance/hdOutletSync.ts');
    const { syncHdAttendance, setHdaOutletMapping } = await import('../src/finance/hdAttendanceSync.ts');
    await withCisalak(connection);
    const finance = await financeClient(connection, base);
    const twoOutlets = (reports: any[]) => ({ ...fakeHdOutlet(() => reports), outlets: async () => [{ id: 77, name: 'Cisalak', active: true }, { id: 78, name: 'CSK 2 Cisalak', active: true }] }) as any;
    const csk2 = cisalakReport({ id: 601, outletName: 'CSK 2 Cisalak', totalIncome: '400000.00', expenses: { meal: '5000.00' } });

    await syncHdOutlet({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: twoOutlets([cisalakReport(), csk2]) });
    const [[before]] = await connection.query('SELECT outlet_id FROM hdoutlet_outlet_mappings WHERE hd_outlet_id = 78');
    assert.equal(before.outlet_id, null, 'a second outlet is never merged automatically');

    // Finance merges CSK 2 into Cisalak (outlet 3), which Cisalak already holds.
    await setOutletMapping(78, 3, { id: 1, name: 'Finance' });
    const [rows] = await connection.query('SELECT hd_outlet_id FROM hdoutlet_outlet_mappings WHERE outlet_id = 3 ORDER BY hd_outlet_id');
    assert.deepEqual((rows as any[]).map((r) => r.hd_outlet_id), [77, 78]);
    let report = (await cisalakReport_(finance)).body;
    assert.equal(amountOf(report, 'SI'), '1291500.000000', '891.500 + 400.000');
    assert.equal(amountOf(report, 'LC'), '28000.000000', 'meal 13.000 + bonus 10.000 + CSK 2 meal 5.000');
    assert.ok(!report.coverage?.some?.((c: any) => /HD Outlet/.test(c.reason)) && !JSON.stringify(report).includes('belum dipetakan ke outlet HD Outlet'));

    // A day only CSK 1 reported: Partial, naming the source that is missing.
    const day2 = '2026-11-16';
    await syncHdOutlet({ startDate: day2, endDate: day2, trigger: 'manual', client: twoOutlets([cisalakReport({ id: 502, reportDate: day2 })]) });
    const partial = (await finance.call('GET', `/api/finance/v2/report?mode=OUTLET&startDate=${day2}&endDate=${day2}&outletIds=3`)).body;
    assert.equal(partial.metrics.SI.status, 'Partial');
    assert.equal(amountOf(partial, 'SI'), '891500.000000');
    assert.match(JSON.stringify(partial), /Cisalak \(HD Outlet \\"CSK 2 Cisalak\\"\): laporan harian HD Outlet belum masuk/);

    // HD Attendance: CSK 2 Cisalak salaries go to Cisalak too, as their own entries.
    // CSK 2 Cisalak follows its HD Outlet pairing (merged into Cisalak) without competing with Cisalak itself.
    await syncHdAttendance({ startDate: CISALAK_DAY, endDate: CISALAK_DAY, trigger: 'manual', client: fakeHdAttendance(() => [present(1, 42), present(5, 43, 10)]) });
    const [hda] = await connection.query('SELECT hda_outlet_id AS id, outlet_id AS outletId, matched_by AS by_ FROM hdattendance_outlet_mappings ORDER BY hda_outlet_id');
    assert.deepEqual((hda as any[]).map((r) => [r.id, r.outletId, r.by_]), [[1, 3, 'auto'], [10, 3, 'auto']]);
    await setHdaOutletMapping(10, 3, { id: 1, name: 'Finance' }); // Finance confirms: allowed although Cisalak already holds HD Attendance "Cisalak" 
    const [salaries] = await connection.query("SELECT source_ref, CAST(amount AS CHAR) AS amount FROM finance_transactions WHERE source = 'hdattendance' AND outlet_id = 3 AND status = 'posted' ORDER BY amount");
    assert.deepEqual((salaries as any[]).map((r) => [r.source_ref, r.amount]), [[`hda:1:${CISALAK_DAY}:LC01`, '50000.000000'], [`hda:10:${CISALAK_DAY}:LC01`, '80000.000000']]);
    report = (await cisalakReport_(finance)).body;
    assert.equal(amountOf(report, 'LC'), '158000.000000', '28.000 from HD Outlet + 50.000 + 80.000 salaries');
  });
});

// Daily outlet audit, AUDITOR role only.
const fullAudit = (extra: Record<string, unknown> = {}, grade = (code: string) => (code.startsWith('A') ? 'A' : code.startsWith('D') ? 'C' : 'B')) => ({
  outletId: 3, auditDate: '2026-11-20', shift: 'PAGI', officerName: 'Rina', result: 'SIAP_BUKA', resultNotes: '', checkedBy: 'Auditor Smoke', staffName: 'Rina',
  items: ['A1','A2','A3','A4','B1','B2','B3','B4','C1','C2','C3','C4','D1','D2','D3','D4','D5','E1','E2','E3','F1','F2','F3','F4'].map(code => ({ code, grade: grade(code), note: code === 'D1' ? 'Lantai licin dekat fryer' : '' })),
  ...extra,
});
test('auditor: only the Auditor role reaches the audit, a full checklist is scored and saved, history and ranking follow', async () => {
  await withApi(async ({ connection, base, outlet, warehouse, anonymous }) => {
    await connection.query("INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES (3, 'CSL', 'Cisalak', 1), (4, 'ABH', 'Aboh', 1)");
    await connection.query("INSERT INTO users (id, name, username, email, password, role, is_active) VALUES (12, 'Auditor Smoke', 'smoke-auditor', 'auditor@smoke.test', 'auditor-pass', 'AUDITOR', 1)");
    const auditor = client(base);
    const login = await auditor.call('POST', '/api/auth/login', { email: 'auditor@smoke.test', password: 'auditor-pass' });
    assert.deepEqual([login.status, login.body.user.role], [200, 'AUDITOR']);

    assert.equal((await anonymous.call('GET', '/api/audit/meta')).status, 401);
    for (const other of [outlet, warehouse]) assert.equal((await other.call('GET', '/api/audit/dashboard')).status, 403, 'other roles stay out of the audit');
    assert.equal((await auditor.call('GET', '/api/admin/users')).status, 403, 'auditor is not admin');
    assert.equal((await auditor.call('GET', '/api/finance/v2/accounts')).status, 403, 'auditor is not finance');

    const meta = (await auditor.call('GET', '/api/audit/meta')).body;
    assert.deepEqual([meta.format.sections.length, meta.format.sections.flatMap((s: any) => s.items).length, meta.outlets.map((o: any) => o.name)], [6, 24, ['Aboh', 'Cisalak', 'Smoke Outlet']]);

    // 4 A (95) + 8 B (85) + 5 C (70) + 7 B ... A1-A4 = A, D1-D5 = C, the rest B: (4×95 + 15×85 + 5×70) / 24 = 83.54
    const saved = await auditor.call('POST', '/api/audit/reports', fullAudit());
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.report.finalScore, saved.body.report.grade, saved.body.report.status, saved.body.report.items.length, saved.body.report.auditorName],
      [83.54, 'B', 'Lulus', 24, 'Auditor Smoke']);
    assert.equal(saved.body.report.items.find((i: any) => i.code === 'D1').note, 'Lantai licin dekat fryer');
    assert.equal((await auditor.call('POST', '/api/audit/reports', fullAudit())).status, 409, 'one audit per outlet, day and shift');

    const missing = fullAudit(); missing.items = missing.items.slice(1);
    assert.equal((await auditor.call('POST', '/api/audit/reports', { ...missing, shift: 'SIANG' })).status, 400, 'every point must be graded');
    assert.equal((await auditor.call('POST', '/api/audit/reports', fullAudit({ shift: 'SORE' }))).status, 400);
    assert.equal((await auditor.call('POST', '/api/audit/reports', fullAudit({ shift: 'SIANG', result: 'PERALATAN_RUSAK' }))).status, 400, 'broken equipment needs a note');
    const aboh = await auditor.call('POST', '/api/audit/reports', fullAudit({ outletId: 4, shift: 'MALAM', auditDate: '2026-11-21' }, () => 'D'));
    assert.deepEqual([aboh.status, aboh.body.report.finalScore, aboh.body.report.grade, aboh.body.report.status], [201, 30, 'D', 'Tidak Lulus']);

    const history = (await auditor.call('GET', '/api/audit/reports?outletId=3')).body.reports;
    assert.deepEqual(history.map((r: any) => r.outletName), ['Cisalak'], 'each outlet has its own history');
    assert.equal((await auditor.call('GET', '/api/audit/reports?shift=MALAM')).body.reports.length, 1);
    assert.equal((await auditor.call('GET', '/api/audit/reports?startDate=2026-11-21&endDate=2026-11-21')).body.reports[0].outletName, 'Aboh');
    const detail = (await auditor.call('GET', `/api/audit/reports/${history[0].id}`)).body.report;
    assert.deepEqual([detail.items[0].code, detail.items[0].label, detail.items[0].grade, detail.items[0].score], ['A1', 'Wajan / Deep Fryer bersih, tidak berkerak', 'A', 95]);
    assert.equal((await auditor.call('GET', '/api/audit/reports/999')).status, 404);

    const dashboard = (await auditor.call('GET', '/api/audit/dashboard')).body;
    assert.deepEqual([dashboard.audits, dashboard.average, dashboard.best.outletName, dashboard.worst.outletName, dashboard.ranking.map((r: any) => r.rank), dashboard.trend.length], [2, 56.77, 'Cisalak', 'Aboh', [1, 2], 2]);
    const period = (await auditor.call('GET', '/api/audit/ranking?startDate=2026-11-21&endDate=2026-11-30')).body.ranking;
    assert.deepEqual(period.map((r: any) => [r.rank, r.outletName]), [[1, 'Aboh']], 'ranking by period');
    const [[outletRow]] = await connection.query('SELECT COUNT(*) AS n FROM outlets');
    assert.equal(Number(outletRow.n), 3, 'existing data untouched');
  });
});

test('auditor CRUD: formats are managed without touching old reports; reports are edited, re-scored, logged and deleted', async () => {
  await withApi(async ({ connection, base, warehouse }) => {
    await connection.query("INSERT INTO outlets (id, outlet_code, outlet_name, is_active) VALUES (3, 'CSL', 'Cisalak', 1)");
    await connection.query("INSERT INTO users (id, name, username, email, password, role, is_active) VALUES (12, 'Auditor Smoke', 'smoke-auditor', 'auditor@smoke.test', 'auditor-pass', 'AUDITOR', 1)");
    const auditor = client(base);
    assert.equal((await auditor.call('POST', '/api/auth/login', { email: 'auditor@smoke.test', password: 'auditor-pass' })).status, 200);
    const send = (method: string, path: string, body?: unknown) => fetch(`${base}/api/audit${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'content-type': 'application/json', cookie: [...auditor.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } }).then(async r => ({ status: r.status, body: await r.json() }));

    // The Point Checking list is there as the active format.
    let formats = (await send('GET', '/formats')).body.formats;
    assert.deepEqual(formats.map((f: any) => [f.name, f.isActive, f.itemCount]), [['Point Checking Harian Outlet', true, 24]]);
    const pointChecking = formats[0];
    assert.equal((await warehouse.call('GET', '/api/audit/formats')).status, 403, 'other roles cannot manage formats');

    const saved = await send('POST', '/reports', fullAudit());
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const id = saved.body.report.id;
    assert.deepEqual([saved.body.report.formatName, saved.body.report.items[0].sectionTitle, saved.body.report.changes.map((c: any) => c.action)], ['Point Checking Harian Outlet', 'Peralatan Goreng', ['CREATE']]);

    // Create, validate, update, reorder and activate a format.
    assert.equal((await send('POST', '/formats', { name: '', sections: [] })).status, 400);
    assert.equal((await send('POST', '/formats', { name: 'Kosong', sections: [{ title: 'Dapur', items: [] }] })).status, 400, 'a category needs points');
    const created = await send('POST', '/formats', { name: 'Audit Singkat', sections: [{ title: 'Dapur', items: ['Kompor bersih', 'Lantai kering'] }, { title: 'Kasir', items: ['Uang kembalian cukup'] }] });
    assert.deepEqual([created.status, created.body.format.isActive, created.body.format.sections.map((s: any) => s.code)], [201, false, ['A', 'B']]);
    const short = created.body.format.id;
    const reordered = await send('PUT', `/formats/${short}`, { name: 'Audit Singkat v2', sections: [{ title: 'Kasir', items: ['Uang kembalian cukup'] }, { title: 'Dapur', items: ['Lantai kering', 'Kompor bersih', 'Exhaust bersih'] }] });
    assert.deepEqual([reordered.status, reordered.body.format.name, reordered.body.format.sections.map((s: any) => `${s.code}:${s.title}:${s.items.length}`)], [200, 'Audit Singkat v2', ['A:Kasir:1', 'B:Dapur:3']]);
    assert.equal((await send('POST', `/formats/${short}/activate`)).status, 200);
    formats = (await send('GET', '/formats')).body.formats;
    assert.deepEqual(formats.filter((f: any) => f.isActive).map((f: any) => f.id), [short], 'one active format');
    assert.equal((await send('GET', '/meta')).body.format.name, 'Audit Singkat v2', 'the form fills the active format');

    // The old report keeps the points it was filled with.
    let report = (await send('GET', `/reports/${id}`)).body.report;
    assert.deepEqual([report.items.length, report.items[0].label, report.formatName], [24, 'Wajan / Deep Fryer bersih, tidak berkerak', 'Point Checking Harian Outlet']);
    // A new report follows the active format.
    const shortReport = await send('POST', '/reports', { ...fullAudit({ shift: 'MALAM' }), items: [{ code: 'A1', grade: 'A' }, { code: 'B1', grade: 'B' }, { code: 'B2', grade: 'C' }, { code: 'B3', grade: 'A' }] });
    assert.deepEqual([shortReport.status, shortReport.body.report.items.length, shortReport.body.report.finalScore], [201, 4, 86.25]);

    // Formats in use or active cannot be deleted; an unused one can.
    assert.equal((await send('DELETE', `/formats/${pointChecking.id}`)).status, 409, 'used by reports');
    assert.equal((await send('DELETE', `/formats/${short}`)).status, 409, 'active and used');
    const spare = (await send('POST', '/formats', { name: 'Cadangan', sections: [{ title: 'X', items: ['Y'] }] })).body.format.id;
    assert.equal((await send('DELETE', `/formats/${spare}`)).status, 200);
    assert.equal((await send('GET', `/formats/${spare}`)).status, 404);

    // Edit a report: grades, notes, result and info; score and grade follow; the change is logged.
    const edited = fullAudit({ officerName: 'Rina S', result: 'PERLU_DIBERSIHKAN', resultNotes: 'Lantai perlu dipel' }, () => 'A');
    edited.items[0].note = 'Sudah bersih';
    const updated = await send('PUT', `/reports/${id}`, edited);
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.deepEqual([updated.body.report.finalScore, updated.body.report.grade, updated.body.report.status, updated.body.report.officerName, updated.body.report.result, updated.body.report.updatedByName],
      [95, 'A', 'Lulus', 'Rina S', 'PERLU_DIBERSIHKAN', 'Auditor Smoke']);
    assert.equal(updated.body.report.items[0].note, 'Sudah bersih');
    const change = updated.body.report.changes[0];
    assert.deepEqual([change.action, change.actorName], ['UPDATE', 'Auditor Smoke']);
    assert.match(change.summary, /Nama petugas.*Hasil.*poin checklist.*83\.54 \(B\) → 95 \(A\)/);
    assert.equal((await send('PUT', `/reports/${id}`, fullAudit({ shift: 'MALAM' }))).status, 409, 'cannot move onto another report\'s outlet, day and shift');
    const [[stored]] = await connection.query('SELECT r.final_score, i.grade FROM audit_report_items i JOIN audit_reports r ON r.id = i.report_id WHERE r.id = ? AND i.item_code = ?', [id, 'D1']);
    assert.deepEqual([Number(stored.final_score), stored.grade], [95, 'A'], 'saved in the database');

    // Delete with its points; the log keeps who did it.
    assert.equal((await send('DELETE', `/reports/${id}`)).status, 200);
    assert.equal((await send('GET', `/reports/${id}`)).status, 404);
    const [[left]] = await connection.query('SELECT COUNT(*) AS n FROM audit_report_items WHERE report_id = ?', [id]);
    assert.equal(Number(left.n), 0);
    const [log] = await connection.query('SELECT action, actor_name FROM audit_report_changes WHERE report_id = ? ORDER BY id', [id]);
    assert.deepEqual((log as any[]).map(r => r.action), ['CREATE', 'UPDATE', 'DELETE']);
    assert.equal((await send('DELETE', `/reports/${id}`)).status, 404);
    assert.equal((await warehouse.call('GET', `/api/audit/reports/${shortReport.body.report.id}`)).status, 403);
  });
});
