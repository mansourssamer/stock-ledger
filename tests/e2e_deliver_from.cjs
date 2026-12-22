// Delivering from a chosen place: a new location, boxes moved into it, then orders delivered
// from it (enough there; too few there; anywhere = oldest first, as before).
//    node tests/e2e_deliver_from.cjs backup.zip outdir
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const [, , zip, outDir = '/tmp/sl-money', ...flags] = process.argv;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
function serve() {
  return new Promise(res => {
    const srv = http.createServer((req, resp) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      if (p === '/js/fb.js') p = '/tests/fake-fb.js';
      if (p === '/config.js') { resp.writeHead(200, { 'content-type': 'text/javascript' }); resp.end('export const firebaseConfig = {projectId: "test"};'); return; }
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { resp.writeHead(404); resp.end(); return; }
      resp.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(resp);
    }).listen(0, () => res(srv));
  });
}
let n = 0;
(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const srv = await serve();
  const base = `http://localhost:${srv.address().port}/`;
  const browser = await chromium.launch();
  const phone = flags.includes('--phone');
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  const shot = async name => page.screenshot({ path: path.join(outDir, `${String(++n).padStart(2, '0')}-${name}.png`), fullPage: true });
  const toast = async () => { await page.waitForTimeout(250); return (await page.textContent('#toast').catch(() => '')) || ''; };
  const submit = async () => { await page.click('.modal-f button[type=submit]'); await page.waitForTimeout(400); const err = await page.$('.modal .errline'); if (err) throw new Error('Form refused: ' + await err.textContent()); };
  const log = (...a) => console.log(...a);

  await page.goto(base + '#/import');
  await page.waitForSelector('#imp-file');
  await page.setInputFiles('#imp-file', zip);
  await page.waitForSelector('#imp-ok', { timeout: 30000 });
  await page.check('#imp-ok');
  await page.click('[data-act="impGo"]');
  await page.waitForSelector('.banner', { timeout: 120000 });
  log('IMPORT:', (await page.textContent('.banner')).trim().replace(/\s+/g, ' ').slice(0, 60));



  const clickAct = async (act, extra = '') => { await page.click(`[data-act="${act}"]${extra}`); await page.waitForTimeout(200); };
  const visit = async (h, name) => { await page.goto(base + '#/' + h); await page.waitForTimeout(400); if (name) await shot(name); };


  const ev = (fn, arg) => page.evaluate(fn, arg);
  const q = (sql, p = []) => ev(async ([s, pp]) => { const L = await import('/js/localdb.js'); return L.all(s, pp); }, [sql, p]);
  const LABEL = 'Lacoste L';
  const before = await q(`SELECT location_id, COUNT(*) n FROM boxes WHERE source_label = ? AND status = 'in_stock' GROUP BY 1`, [LABEL]);
  log('BEFORE:', JSON.stringify(before));
  // 1) new location
  await visit('locations'); await clickAct('newLocation'); await page.fill('#f-name', 'Mezzanine test'); await submit(); log('loc:', await toast());
  const mz = (await q(`SELECT id FROM locations WHERE name = 'Mezzanine test'`))[0].id; log('mezz id', mz);
  // 2) move 3 boxes of LABEL from Main warehouse (id 1) into it
  await visit('location/1'); await page.click(`[data-act="moveBoxes"][data-l="${LABEL}"]`); await page.waitForTimeout(200);
  await page.selectOption('#f-to_location_id', String(mz)); await page.fill('#f-qty', '6'); await shot('move-form'); await submit(); log('move:', await toast());
  // move the 3 oldest back, so the mezzanine holds boxes that are NOT the oldest (the test then tells the rules apart)
  await visit('location/' + mz); await page.click(`[data-act="moveBoxes"][data-l="${LABEL}"]`); await page.waitForTimeout(200);
  await page.selectOption('#f-to_location_id', '1'); await page.fill('#f-qty', '3'); await submit(); log('move back:', await toast());
  log('oldest 3 overall:', JSON.stringify((await q(`SELECT id, location_id FROM boxes WHERE source_label = ? AND status = 'in_stock' ORDER BY received_at, id LIMIT 3`, [LABEL]))));
  const mzBoxes = (await q(`SELECT id FROM boxes WHERE location_id = ? AND status = 'in_stock' ORDER BY id`, [mz])).map(r => r.id); log('in mezz:', JSON.stringify(mzBoxes));
  const makeOrder = async (boxes) => {
    await visit('orders'); await clickAct('newOrder'); await page.selectOption('#f-currency_code', 'USD'); await submit();
    const oid = page.url().split('/').pop();
    await clickAct('addBoxes');
    const val = await page.$$eval('#f-mix option', (os, l) => (os.find(o => o.textContent.startsWith(l + ' (')) || {}).value, LABEL);
    await page.selectOption('#f-mix', val); await page.waitForTimeout(150);
    await page.fill('#f-qty', String(boxes)); await page.fill('#f-price_per_pair', '8'); await submit(); log('add:', await toast());
    return oid;
  };
  const deliver = async (from) => {
    await clickAct('deliver');
    const sel = await page.$('#f-from_location_id'); log('take-from field shown:', !!sel, sel ? JSON.stringify(await page.$$eval('#f-from_location_id option', os => os.map(o => o.textContent))) : '');
    if (from !== undefined && sel) await page.selectOption('#f-from_location_id', String(from));
    const over = await page.$('#f-credit_ok'); if (over) await page.check('#f-credit_ok');
    await shot('deliver-form'); await submit(); return toast();
  };
  const soldOf = async oid => q(`SELECT b.id, b.location_id FROM order_box_allocations a JOIN order_box_lines bl ON bl.id = a.order_box_line_id JOIN boxes b ON b.id = a.box_id WHERE bl.order_id = ? ORDER BY b.id`, [isNaN(+oid) ? oid : +oid]);
  // 3) 2 boxes from the mezzanine (it has 3)
  let o1 = await makeOrder(2); log('A toast:', await deliver(mz)); let s1 = await soldOf(o1); log('A sold:', JSON.stringify(s1), 'all from mezz:', s1.every(b => b.location_id === mz));
  // 4) 2 boxes from the mezzanine (it has 1 left) -> 1 from elsewhere
  let o2 = await makeOrder(2); log('B toast:', await deliver(mz)); let s2 = await soldOf(o2); log('B sold:', JSON.stringify(s2));
  // 5) anywhere: must equal the old rule (oldest received first)
  const expect = (await q(`SELECT id FROM boxes WHERE source_label = ? AND status = 'in_stock' ORDER BY received_at, id LIMIT 2`, [LABEL])).map(r => r.id);
  let o3 = await makeOrder(2); log('C toast:', await deliver(undefined)); let s3 = await soldOf(o3); log('C sold:', JSON.stringify(s3), 'same as old rule:', JSON.stringify(s3.map(b => b.id)) === JSON.stringify(expect));
  const after = await q(`SELECT location_id, COUNT(*) n FROM boxes WHERE source_label = ? AND status = 'in_stock' GROUP BY 1`, [LABEL]);
  log('AFTER:', JSON.stringify(after));
  await page.reload(); await page.waitForTimeout(1500);
  log('AFTER RELOAD:', JSON.stringify(await q(`SELECT location_id, COUNT(*) n FROM boxes WHERE source_label = ? AND status = 'in_stock' GROUP BY 1`, [LABEL])));
  log('BACKUP:', JSON.stringify(await ev(async () => { const B = await import('/js/backupdb.js'); const res = await B.buildBackupDb(); const L = await import('/js/localdb.js'); const db = L.openBytes(res.bytes);
    const r = db.exec(`SELECT name FROM locations`); return r.length ? r[0].values.flat() : []; })));
  log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
  await browser.close(); srv.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
