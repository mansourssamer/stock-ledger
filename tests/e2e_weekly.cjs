// The weekly sales-by-model report: the page, its period chips and dates, the CSV and the PDF,
// against the report function and the data. It only reads.
//    node tests/e2e_weekly.cjs backup.zip outdir [--phone]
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
  const ctx = await browser.newContext(phone ? { acceptDownloads: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { acceptDownloads: true, viewport: { width: 1360, height: 900 } }); const _unused = (phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1360, height: 900 } });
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

  const before = await q(`SELECT COUNT(*) n FROM boxes`);
  const r = await ev(async () => { const R = await import('/js/reports.js'); const L = await import('/js/localdb.js');
    const first = L.val(`SELECT MIN(substr(fulfilled_at,1,10)) FROM orders WHERE status='fulfilled' AND fulfilled_at IS NOT NULL`);
    const last = L.val(`SELECT MAX(substr(fulfilled_at,1,10)) FROM orders WHERE status='fulfilled' AND fulfilled_at IS NOT NULL`);
    return R.weeklyModelReport(first, last); });
  log('WEEKS:', r.weeks.map(w => w.start).join(' '));
  log('TOTALS per week:', r.totals.weeks.map(w => w.boxes + (w.pairs ? '+' + w.pairs + 'p' : '')).join(' '), '| boxes', r.totals.boxes, 'pairs', r.totals.pairs, 'usd', Math.round(r.totals.revenue), 'stock', r.totals.left_boxes);
  log('TOP:', r.rows.slice(0, 5).map(x => `${x.label}=${x.boxes}`).join(', '));
  log('JSON', JSON.stringify({ weeks: r.weeks.map(w => w.start), rows: r.rows.map(x => [x.label, x.weeks.map(w => w.boxes), x.boxes, x.pairs, Math.round(x.revenue), x.left_boxes]) }));
  await visit('weekly/all', 'weekly-all');
  log('HEAD:', (await page.$$eval('.tbl thead th', ths => ths.map(t => t.textContent.trim()))).join(' | '));
  log('FOOT:', (await page.$$eval('.tbl tfoot td', tds => tds.map(t => t.textContent.trim().replace(/\s+/g, ' ')))).join(' | '));
  log('TILES:', (await page.$$eval('.tile', ts => ts.map(t => t.textContent.trim().replace(/\s+/g, ' ')))).join(' || '));
  log('NAV active:', await page.textContent('.subnav a[aria-current="page"]'));
  await visit('weekly/4', 'weekly-4'); log('4 weeks cols:', (await page.$$eval('.tbl thead th', ths => ths.length)) - 4);
  await visit('weekly');  log('default cols:', (await page.$$eval('.tbl thead th', ths => ths.length)) - 4);
  await page.fill('form.dates input[name=s]', '2026-11-02'); await page.fill('form.dates input[name=e]', '2026-11-15'); await page.click('form.dates button'); await page.waitForTimeout(500);
  log('custom url:', page.url().split('#')[1], 'cols:', (await page.$$eval('.tbl thead th', ths => ths.map(t => t.textContent.trim()))).slice(1, -3).join(','));
  await visit('weekly/all');
  const [csv] = await Promise.all([page.waitForEvent('download'), page.click('[data-act="weeklyCsv"]')]);
  const cp = path.join(outDir, csv.suggestedFilename()); await csv.saveAs(cp);
  const ct = fs.readFileSync(cp, 'utf8'); log('CSV:', csv.suggestedFilename(), ct.split('\n').length, 'lines; first:', ct.split('\n')[1].trim());
  const [pdf] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('[data-act="weeklyPdfSave"]')]);
  const pp = path.join(outDir, pdf.suggestedFilename()); await pdf.saveAs(pp);
  log('PDF:', pdf.suggestedFilename(), fs.statSync(pp).size, 'bytes, starts', fs.readFileSync(pp).slice(0, 5).toString());
  const after = await q(`SELECT COUNT(*) n FROM boxes`);
  log('DATA UNCHANGED:', JSON.stringify(before) === JSON.stringify(after));
  log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
  await browser.close(); srv.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
