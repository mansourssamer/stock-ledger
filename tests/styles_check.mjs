// The styles-and-sizes report on a real backup: its totals tie with the overview, style by style,
// and its boxes, pairs and sizes add up to what the database holds.
//    node tests/styles_check.mjs erp.db
import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const L = await import('../js/localdb.js');
const R = await import('../js/reports.js');
const { TABLES } = await import('../js/schema.js');
await L.openLocal(require('sql.js'), require.resolve('sql.js/dist/sql-wasm.wasm'));
const src = L.openBytes(fs.readFileSync(process.argv[2]));
for (const [name, def] of Object.entries(TABLES)) {
  if (!L.withDb(src, () => L.all(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [name])).length) continue;
  const cols = new Set(L.withDb(src, () => L.all(`PRAGMA table_info("${name}")`)).map(r => r.name));
  for (const r of L.withDb(src, () => L.all(`SELECT * FROM "${name}"`))) { const row = {}; for (const [c] of def.cols) if (c !== def.key) row[c] = cols.has(c) ? r[c] : null; L.upsertRow(name, r[def.key], row); }
}
let failed = 0;
const expect = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failed++; };
const near = (a, b, e = 0.005) => Math.abs(a - b) < e;
const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
for (const [s, e] of [['2000-01-01', '2026-12-31'], ['2026-11-01', '2026-11-30'], ['2026-12-01', '2026-12-31'], ['2026-11-02', '2026-11-08']]) {
  const r = R.styleSizeReport(s, e), o = R.overview('custom', s, e);
  expect(near(r.revenue, o.total_revenue) && near(r.cost, o.total_cost), `${s}→${e}: sales ${r.revenue.toFixed(2)} and cost ${r.cost.toFixed(2)} tie with the overview`);
  const byName = new Map(o.profit_rows.map(x => [x.name, x]));
  expect(o.profit_rows.every(x => { const y = r.styles.find(z => z.name === x.name); return y && near(y.revenue, x.revenue) && near(y.cost, x.cost) && y.pairs_sold === x.qty; }), `${s}→${e}: every style ties with "Profit by style"`);
  expect(near(sum(r.styles, x => x.revenue), r.revenue) && near(sum(r.runs, x => x.revenue), r.revenue) && near(sum(r.runs, x => x.cost), r.cost), `${s}→${e}: styles and size runs add up to the total`);
  expect(sum(r.sizes, x => x.sold) === r.pairs_sold && sum(r.runs, x => x.sold_pairs) === r.pairs_sold, `${s}→${e}: ${r.pairs_sold} pairs = sum of sizes = sum of size runs`);
  expect(near(sum(r.styles, x => x.boxes_sold), r.boxes_sold) && sum(r.runs, x => x.sold_boxes) === r.boxes_sold, `${s}→${e}: ${r.boxes_sold} boxes = sum of styles = sum of size runs`);
  const sold = L.val(`SELECT COUNT(*) FROM order_box_allocations a JOIN order_box_lines l ON l.id = a.order_box_line_id JOIN orders o ON o.id = l.order_id WHERE o.status = 'fulfilled' AND o.fulfilled_at >= ? AND o.fulfilled_at <= ?`, [s, e + ' 23:59:59']);
  expect(sold === r.boxes_sold, `${s}→${e}: boxes sold = boxes handed out (${sold})`);
}
const r = R.styleSizeReport('2000-01-01', '2026-12-31');
{ const multi = r.styles.filter(x => x.mix_rows.length > 1), unknown = (r.runs.find(x => x.run === '—') || { sold_pairs: 0 }).sold_pairs;
  const gap = sum(multi, x => x.pairs_sold - sum(x.mix_rows, m => m.sold_pairs));
  expect(multi.every(x => sum(x.mix_rows, m => sum(m.sizes, ([, q]) => q)) === sum(x.mix_rows, m => m.sold_pairs)) && gap >= 0 && gap <= unknown,
    `styles in several size runs: rows and their sizes add up to the style (${gap} loose pair(s) from an unknown box counted in the total only)`); }
console.log('NB', JSON.stringify(r.styles.find(x => /New Balance/.test(x.name)).mix_rows.map(m => [m.run, m.sold_boxes, m.recv_boxes, Math.round(m.revenue), Math.round(m.profit), m.sizes])));
expect(sum(r.sizes, x => x.recv) === L.val(`SELECT SUM(qty) FROM box_items`), `pairs received by size = all pairs that came in (${sum(r.sizes, x => x.recv)})`);
expect(near(sum(r.styles, x => x.recv_boxes), L.val(`SELECT COUNT(*) FROM boxes`), 1e-6) && near(sum(r.styles, x => x.left_boxes), L.val(`SELECT COUNT(*) FROM boxes WHERE status='in_stock'`), 1e-6), 'boxes received and in stock add up');
fs.writeFileSync(process.argv[3] || '/dev/null', JSON.stringify(r, null, 1));
console.log('runs', r.runs.map(x => `${x.run}: ${x.sold_boxes}/${x.recv_boxes} (${x.pct?.toFixed(1)}%)`).join(' · '));
console.log('pairs', r.pairs.map(p => p.name + ' ' + p.rows.map(x => `${x.run} ${x.sold_boxes}/${x.recv_boxes}`).join(' vs ')).join(' | '));
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
