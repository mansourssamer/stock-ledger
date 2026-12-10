// An order invoiced and paid before it is delivered has no rate yet: the reports must value it at
// the rate of the order's day, never franc for dollar. On a real backup:
//    node tests/open_order_fx.mjs erp.db
import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const L = await import('../js/localdb.js'); const R = await import('../js/reports.js'); const Q = await import('../js/queries.js');
const SO = await import('../js/ops/sales.js'); const { TABLES } = await import('../js/schema.js');
await L.openLocal(require('sql.js'), require.resolve('sql.js/dist/sql-wasm.wasm'));
const src = L.openBytes(fs.readFileSync(process.argv[2]));
for (const [name, def] of Object.entries(TABLES)) {
  if (!L.withDb(src, () => L.all(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [name])).length) continue;
  const cols = new Set(L.withDb(src, () => L.all(`PRAGMA table_info("${name}")`)).map(r => r.name));
  for (const r of L.withDb(src, () => L.all(`SELECT * FROM "${name}"`))) { const row = {}; for (const [c] of def.cols) if (c !== def.key) row[c] = cols.has(c) ? r[c] : null; L.upsertRow(name, r[def.key], row); }
}
let failed = 0; const expect = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failed++; };
const day = new Date().toISOString().slice(0, 10);
const snap = () => { const [, s, e] = R.resolveRange('all'); const sr = R.salesReport(s, e); return { collected: sr.total.collected, daily: R.dailyReport(day).collected_usd, pos: R.financialPosition() }; };
const before = snap();
const toure = L.val(`SELECT id FROM customers WHERE trim(name) = 'Toure'`);
const mix = L.one(`SELECT source_po_id po, source_label label FROM boxes WHERE status = 'in_stock' LIMIT 1`);
const change = fn => { L.begin(); try { const r = fn(); L.commitLocal(); return r; } catch (e) { L.rollback(); throw e; } };
const oid = change(() => SO.orderNew({ customer_id: toure, currency_code: 'GNF', order_date: day }));
const orderId = typeof oid === 'object' ? oid.id : (L.val(`SELECT id FROM orders ORDER BY created_at DESC, rowid DESC LIMIT 1`));
change(() => SO.orderAttachBoxes(orderId, { po_id: mix.po, label: mix.label, qty: 1, price_per_box: 1440000 }));
change(() => SO.orderCreateInvoice(orderId));
const inv = Q.activeInvoice(orderId);
change(() => SO.invoicePay(inv.id, { amount: 1440000, paid_on: day }));
const o = L.one(`SELECT status, fx_rate_to_usd FROM orders WHERE id = ?`, [orderId]);
expect(o.status === 'open' && o.fx_rate_to_usd === null, 'the order is open, invoiced, paid, with no rate yet');
const rate = Q.rateOn('GNF', day), want = 1440000 * rate;
const after = snap();
expect(Math.abs(after.collected - before.collected - want) < 0.01, `"Collected" (sales report) grows by ${want.toFixed(2)} $, not 1 440 000 $ (${(after.collected - before.collected).toFixed(2)})`);
expect(Math.abs(after.daily - before.daily - want) < 0.01, `daily report "Collected" grows by ${want.toFixed(2)} $ (${(after.daily - before.daily).toFixed(2)})`);
const led = Q.customerLedger(toure); const tot = led.reduce((s, e) => s + (e.payment || 0) * (e.fx || 0), 0);
expect(led.every(e => !e.fx || e.fx < 0.01), 'statement lines: no rate of 1 for francs');
expect(Object.entries(after.pos).every(([k, v]) => typeof v !== 'number' || Math.abs(v) < 1e6), 'financial position: no amount near a million dollars');
change(() => SO.orderFulfill(orderId, { delivered_on: day, credit_ok: 1 }));
const fin = snap();
expect(Math.abs(fin.collected - after.collected) < 0.01, 'after delivery the same figure stays');
console.log(failed ? `${failed} FAILED` : 'all passed'); process.exit(failed ? 1 : 0);
