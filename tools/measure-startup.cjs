#!/usr/bin/env node
// Read-only demo benchmark. Timing is comparative, not a Raspberry Pi emulator.
const { chromium } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const origin = process.env.PIMEDIA_BASE_URL || 'http://127.0.0.1:8010';
const runs = Number(process.env.STARTUP_RUNS || 3);
const baseline = process.env.STARTUP_BASELINE_DIR;
const snapshots = {
  '/': 'index.html', '/index.html': 'index.html', '/js/app.js': 'app.js',
  '/js/phone/pm3.js': 'pm3.js', '/js/views/activity.js': 'activity.js',
  '/css/app.css': 'app.css', '/css/glass-pages.css': 'glass-pages.css',
  '/css/glass-sweep.css': 'glass-sweep.css', '/js/shader.js': 'shader.js',
};
(async () => {
  const browser = await chromium.launch();
  const results = [];
  try {
    for (const width of [1440, 390]) for (let run = 1; run <= runs; run++) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
      const health = await (await page.request.get(`${origin}/health`)).json();
      if (health.mode !== 'local-demo') throw new Error('Use demo/server.py, not a live media server');
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const errors = [], requests = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) requests.push(u.pathname); });
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(origin).origin) return route.abort();
        const snapshot = baseline && snapshots[url.pathname] && path.join(baseline, snapshots[url.pathname]);
        if (snapshot && fs.existsSync(snapshot)) return route.fulfill({
          body: fs.readFileSync(snapshot),
          contentType: url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.js') ? 'application/javascript' : 'text/html',
        });
        return route.continue();
      });
      await page.addInitScript(() => {
        window.PIMEDIA_DEMO = true;
        window.EventSource = undefined;
        const payload = btoa(JSON.stringify({ sub: 'demo', exp: 4102444800 })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        localStorage.setItem('hl_token', `e30.${payload}.local-demo`);
        window.bootMetrics = { long: [] };
        new PerformanceObserver(list => bootMetrics.long.push(...list.getEntries().map(e => e.duration)))
          .observe({ type: 'longtask', buffered: true });
        document.addEventListener('alpine:initialized', () => { bootMetrics.alpine = performance.now(); });
      });
      await page.goto(origin);
      await page.waitForTimeout(10000);
      const measured = await page.evaluate(() => ({
        alpineMs: Math.round(bootMetrics.alpine),
        longTaskMs: Math.round(bootMetrics.long.reduce((sum, ms) => sum + ms, 0)),
        longestTaskMs: Math.round(Math.max(0, ...bootMetrics.long)),
        nodes: document.querySelectorAll('*').length,
        bindings: document.querySelectorAll('[x-text],[x-show],[x-effect],[x-for]').length,
      }));
      results.push({ width, run, ...measured, apiRequests: requests.length, errors });
      process.stderr.write(`${baseline ? 'baseline' : 'current'} ${width} run ${run}: Alpine ${measured.alpineMs}ms, ${measured.nodes} nodes\n`);
      await page.close();
    }
    console.log(JSON.stringify({ scenario: 'read-only demo; Chromium; 4x CPU; fresh contexts; 10s observation; service workers blocked', results }, null, 2));
    if (results.some(result => result.errors.length)) process.exitCode = 1;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
