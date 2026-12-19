// Clicks through money and reports in the browser with a fake Firebase: accounts, transfers,
// expenses, partners, currencies and rates, and every report page.
//    node tests/e2e_money.cjs backup.zip outdir [--phone]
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

  const ev = fn => page.evaluate(fn);
  // 1) an unpaid expense, then Pay on another day
  await visit('expenses'); await clickAct('newExpense'); await page.fill('#f-category', 'Loyer test'); await page.fill('#f-amount', '1 000 000'); await page.selectOption('#f-currency_code', 'GNF');
  await page.fill('#f-expense_date', '2026-12-01'); await submit(); log('new unpaid:', await toast());
  await visit('balance', 'balance-unpaid'); log('balance liab has to pay:', (await page.textContent('main')).includes('Dépenses à payer') || (await page.textContent('main')).includes('Expenses to pay'));
  await visit('expenses/x'); await visit('expenses');
  await clickAct('expShow', '[data-v="topay"]'); await shot('topay');
  await page.click('tr:has-text("Loyer test") [data-act="payExpense"]'); await page.waitForTimeout(250);
  await page.fill('#f-paid_on', '2026-12-10'); await shot('pay-form'); await submit(); log('pay:', await toast());
  // edit the paid expense's amount: payment must keep 10 Dec
  await clickAct('expShow', '[data-v=""]');
  await page.click('tr:has-text("Loyer test") [data-act="editExpense"]'); await page.waitForTimeout(250); await page.fill('#f-amount', '1 200 000'); await submit(); log('edit:', await toast());
  // 2) recurring, started in the past
  await clickAct('newRecurring'); await page.fill('#f-category', 'Salaires test'); await page.fill('#f-amount', '3 000 000'); await page.selectOption('#f-currency_code', 'GNF');
  await page.fill('#f-day', '5'); await page.fill('#f-start', '2026-10-05'); await shot('rec-form'); await submit(); log('recurring:', await toast());
  await page.reload(); await page.waitForTimeout(1500); await visit('expenses', 'expenses-final');
  log('PAGE:', (await page.textContent('main')).replace(/\s+/g, ' ').slice(0, 900));
  log('DB:', JSON.stringify(await page.evaluate(async () => { const L = await import('/js/localdb.js');
    return { pay: L.all(`SELECT occurred_on, amount FROM cash_transactions WHERE ref_type='expense' AND ref_id IN (SELECT id FROM expenses WHERE category='Loyer test')`),
      rec: L.all(`SELECT id, expense_date FROM expenses WHERE category='Salaires test' ORDER BY id`), tpl: L.all(`SELECT key, value FROM app_settings WHERE key LIKE 'recurring_expense:%'`) }; })));
  log('BACKUP:', JSON.stringify(await page.evaluate(async () => { const B = await import('/js/backupdb.js'); const res = await B.buildBackupDb(); const L = await import('/js/localdb.js'); const db = L.openBytes(res.bytes);
    const q = sql => { const r = db.exec(sql); return r.length ? r[0].values : []; };
    return { exp: q(`SELECT id, category, expense_date FROM expenses WHERE category LIKE '%test%'`), tpl: q(`SELECT count(*) FROM app_settings WHERE key LIKE 'recurring_expense:%'`) }; })));
  await visit('balance', 'balance-final');
  log('ERRORS:', errors.length ? errors : 'none');
  await browser.close(); srv.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
