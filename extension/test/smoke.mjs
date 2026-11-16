// End-to-end smoke test in a real (headless) Chrome against a mocked x.com timeline.
// Covers the keyword path: engine start, rule editor, blur, prefetch margin, node recycling,
// "Show anyway", live rule changes, stats. It does not cover Gemini Nano or Firebase cloud calls.
// Run (puppeteer is deliberately not a dependency):
//   npm run build && npm i --no-save puppeteer && node test/smoke.mjs "$PWD/dist"
import puppeteer from 'puppeteer';
const ext = process.argv[2];
const browser = await puppeteer.launch({
  headless: true, pipe: true, protocolTimeout: 15000, enableExtensions: [ext],
  args: ['--no-first-run'],
});
const log = (...a) => console.log(...a);
const swTarget = await browser.waitForTarget(t => t.type() === 'service_worker', { timeout: 15000 });
const id = new URL(swTarget.url()).host;
log('extension id', id);

// 1. rules page: add rule (compile fails w/o Firebase → saved uncompiled), then keywords
await new Promise(r => setTimeout(r, 1500));
for (const p of await browser.pages()) if (p.url().includes('onboarding')) { log('onboarding opened on install OK'); await p.close(); }
const rules = await browser.newPage();
rules.on('pageerror', e => log('RULES PAGEERROR', e.message));
rules.on('console', m => m.type() === 'error' && log('RULES CONSOLE', m.text()));
await rules.goto(`chrome-extension://${id}/rules/index.html`);
await rules.waitForFunction(() => !document.getElementById('status').textContent.includes('Loading'), { timeout: 15000 });
log('status:', await rules.$eval('#status', e => e.textContent));
rules.on('dialog', d => { log('DIALOG', d.message()); d.accept(); }); await rules.bringToFront(); await rules.type('#rule-text', 'hide crypto');
await rules.click('#add button');
await rules.waitForSelector('#rules .card', { timeout: 15000 });
log('message:', await rules.$eval('#message', e => e.textContent));
await rules.type('#rules .card input[placeholder^="keywords"]', 'crypto, bitcoin');
await rules.evaluate(() => [...document.querySelectorAll('#rules button')].find(b => b.textContent === 'Save keywords').click());
await rules.waitForFunction(() => document.querySelector('#rules .pill')?.textContent === 'v2', { timeout: 10000 });
log('rule saved v2');

// 2. mocked x.com timeline
const page = await browser.newPage();
page.on('pageerror', e => log('X PAGEERROR', e.message));
page.on('console', m => m.type() === 'error' && log('X CONSOLE', m.text()));
await page.setRequestInterception(true);
const tweet = (id, text) => `<article data-testid="tweet" style="height:300px;border:1px solid #ccc"><div data-testid="User-Name">User ${id}</div><a href="/u/status/${id}"><time>1h</time></a><div data-testid="tweetText">${text}</div></article>`;
const texts = ['Bitcoin to the moon', 'made sourdough today', 'cryptography homework', 'I love CRYPTO!', ...Array.from({length: 30}, (_, i) => `filler ${i}`), 'far away bitcoin post'];
page.on('request', r => r.url().startsWith('https://x.com/') ? r.respond({ contentType: 'text/html', body: `<!doctype html><body><div id="tl">${texts.map((t, i) => tweet(1000 + i, t)).join('')}</div></body>` }) : r.continue());
await page.goto('https://x.com/home');
await page.waitForSelector('.fb-hidden', { timeout: 15000 });
const snap = () => page.$$eval('article', as => as.map(a => [a.querySelector('[data-testid=tweetText]').textContent, a.className, a.dataset.fbLabel ?? '']).filter(x => x[1]));
log('covered:', JSON.stringify(await snap()));
// far post (beyond 2000px margin) is not yet decided; scroll to it
await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
await page.waitForFunction(() => document.querySelectorAll('.fb-hidden').length === 3, { timeout: 10000 });
log('after scroll hidden count 3 OK');
// recycle: change first article to a different post id/text
await page.evaluate(() => { const a = document.querySelector('article'); a.querySelector('a').setAttribute('href', '/u/status/999'); a.querySelector('[data-testid=tweetText]').textContent = 'nice weather'; a.append(document.createElement('span')); });
await page.waitForFunction(() => !document.querySelector('article').classList.contains('fb-hidden'), { timeout: 10000 });
log('recycled node uncovered OK');
// show anyway
await page.evaluate(() => scrollTo(0, 0));
await page.evaluate(() => document.querySelectorAll('article')[3].click());
await page.waitForFunction(() => !document.querySelectorAll('article')[3].classList.contains('fb-hidden'), { timeout: 5000 });
log('show anyway OK');
// rule change propagates live: disable rule
await rules.bringToFront();
await rules.click('#rules .card input[type=checkbox]');
await page.bringToFront();
await page.waitForFunction(() => document.querySelectorAll('.fb-hidden').length === 0, { timeout: 10000 });
log('disable rule → uncovered OK');
await new Promise(r => setTimeout(r, 2500));
await rules.bringToFront(); await rules.reload();
await rules.waitForSelector('#stats table, #stats p');
log('stats:', await rules.$eval('#stats', e => e.innerText.replace(/\s+/g, ' ')));
// eval + onboarding pages load without errors
for (const p of ['eval', 'onboarding']) {
  const pg = await browser.newPage();
  pg.on('pageerror', e => log(p, 'PAGEERROR', e.message));
  await pg.goto(`chrome-extension://${id}/${p}/index.html`);
  if (p === 'eval') { await pg.click('#run'); await pg.waitForSelector('#out table', { timeout: 20000 }); log('eval:', await pg.$eval('#out', e => e.innerText.replace(/\s+/g, ' ')), '|', await pg.$eval('#progress', e => e.textContent)); }
  else { await new Promise(r => setTimeout(r, 1500)); log('onboarding:', await pg.$eval('#model-status', e => e.textContent), '|', await pg.$eval('#account-status', e => e.textContent)); }
}
await browser.close();
