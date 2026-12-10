// The styles-and-sizes report on a real backup, desktop and phone, French and English: the page
// shows, its menu tab is there, the CSV downloads, the period buttons work.
//    node tests/e2e_styles.cjs backup.zip outdir
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const { chromium } = require(require.resolve('playwright', { paths: [ROOT] }));
const [, , zip, outDir] = process.argv;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png' };
const srv = http.createServer((req, resp) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  if (p === '/js/fb.js') p = '/tests/fake-fb.js';
  if (p === '/config.js') { resp.writeHead(200, { 'content-type': 'text/javascript' }); resp.end('export const firebaseConfig = {projectId: "test"};'); return; }
  const f = path.join(ROOT, p); if (!fs.existsSync(f)) { resp.writeHead(404); resp.end(); return; }
  resp.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(resp);
}).listen(0, async () => {
  const base = `http://localhost:${srv.address().port}/`;
  const b = await chromium.launch(); const out = {};
  for (const phone of [false, true]) {
    const tag = phone ? 'phone' : 'desktop';
    const page = await (await b.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2, acceptDownloads: true } : { viewport: { width: 1360, height: 900 }, acceptDownloads: true })).newPage();
    const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED/.test(m.text())) errs.push(m.text()); });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await page.goto(base + '#/import'); await page.waitForSelector('#imp-file');
    await page.setInputFiles('#imp-file', zip); await page.waitForSelector('#imp-ok', { timeout: 60000 });
    await page.check('#imp-ok'); await page.click('[data-act="impGo"]'); await page.waitForSelector('.banner', { timeout: 180000 });
    const o = out[tag] = { errors: errs };
    await page.goto(base + '#/reports'); await page.waitForTimeout(400);
    o.tab = await page.$eval('nav.subnav a[href="#/styles"]', a => a.textContent).catch(() => 'MISSING');
    await page.click('nav.subnav a[href="#/styles"]'); await page.waitForTimeout(800);
    o.title = await page.$eval('main h1', h => h.textContent);
    o.panels = await page.$$eval('section.panel', ps => ps.map(p => (p.querySelector('h2,h3') || {}).textContent));
    o.tiles = await page.$$eval('.tile', ts => ts.map(x => x.innerText.replace(/\s+/g, ' ')));
    o.firstRows = await page.$$eval('section.panel:nth-of-type(1) tbody tr', rs => rs.slice(0, 3).map(r => r.innerText.replace(/\s+/g, ' ')));
    await page.screenshot({ path: path.join(outDir, `styles-${tag}.png`), fullPage: true });
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }).catch(() => null), page.click('[data-act="stylesCsv"]')]);
    if (dl) { const f = path.join(outDir, `${tag}-${dl.suggestedFilename()}`); await dl.saveAs(f); o.csv = [dl.suggestedFilename(), fs.readFileSync(f, 'utf8').split('\r\n').slice(0, 4)]; } else o.csv = 'NO DOWNLOAD';
    await page.waitForFunction(() => window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API.autoTable, null, { timeout: 15000 }).catch(() => {});
    for (const act of ['stylesPdfSave', 'stylesPdfSend']) {
      const [pd] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(() => null), page.click(`[data-act="${act}"]`)]);
      if (pd) { const f = path.join(outDir, `${tag}-${act}-${pd.suggestedFilename()}`); await pd.saveAs(f); o[act] = `${pd.suggestedFilename()} ${fs.statSync(f).size} bytes`; } else o[act] = 'NO DOWNLOAD';
    }
    await page.click('a.chip[href="#/styles/30"]'); await page.waitForTimeout(600);
    o.sub30 = await page.$eval('main .sub', s => s.textContent).catch(() => null);
    // English
    await page.evaluate(() => { localStorage.setItem('sl-lang', 'en'); });
    await page.goto(base + '#/styles/all'); await page.reload(); await page.waitForTimeout(1200);
    o.en = await page.$$eval('section.panel h2, section.panel h3', hs => hs.map(h => h.textContent)).catch(() => []);
    o.enMissing = await page.evaluate(() => globalThis.__frMissing ? [...globalThis.__frMissing] : null);
    await page.screenshot({ path: path.join(outDir, `styles-en-${tag}.png`) });
  }
  console.log(JSON.stringify(out, null, 1));
  await b.close(); srv.close();
});
