const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const frontend = path.resolve(__dirname, '../../frontend');
const read = name => fs.readFileSync(path.join(frontend, name), 'utf8');

for (const device of ['desktop', 'phone']) test(`Downloads restores late anime artwork on ${device}`, async ({ page }) => {
  const row = { id: 'anime', title: 'Marriage Toxin', category: 'anime', status: 'downloading', ui_state: 'active', progress: 42 };
  const requested = [];
  await page.route('http://atrium.test/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/downloads/cover') {
      const attempt = url.searchParams.get('attempt');
      requested.push(attempt);
      if (attempt !== '2') return route.fulfill({ status: 404, headers: { 'Cache-Control': 'no-store' } });
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><rect width="80" height="120" fill="navy"/></svg>' });
    }
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="downloads"></div>' });
  });
  await page.goto('http://atrium.test/');
  await page.addScriptTag({ content: read('js/api.js') });
  await page.evaluate(value => { window.coverRow = value; }, row);

  if (device === 'desktop') {
    const cell = read('index.html').split('\n').find(line => line.includes('class="lkCov"'));
    await page.addScriptTag({ content: read('js/views/queue.js') });
    await page.evaluate(markup => {
      Object.assign(window, { statusPillClass: () => 'info', fmtBytes: String, fmtDate: String });
      const host = document.querySelector('#downloads');
      window.downloadsFixture = () => {
        const view = queueView();
        view.init = () => {};
        view.row = { type: 'torrent', phase: 'active', item: coverRow };
        return view;
      };
      host.setAttribute('x-data', 'downloadsFixture()');
      host.innerHTML = markup;
    }, cell);
    await page.addScriptTag({ content: read('vendor/alpine-3.14.1.min.js') });
  } else {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addScriptTag({ content: read('js/phone/pm3-icons.js') });
    const source = read('js/phone/pm3.js');
    const end = source.lastIndexOf('})();');
    await page.addScriptTag({ content: source.slice(0, end) + `
      const root = document.querySelector('#downloads');
      root.innerHTML = torrentRow(coverRow);
      window.refreshDownloads = () => {
        const fresh = root.cloneNode();
        fresh.innerHTML = torrentRow({ ...coverRow, progress: 61 });
        morph(root, fresh);
      };
    ` + source.slice(end) });
  }

  const art = page.locator('#downloads img');
  await expect(art).toHaveAttribute('src', /kind=torrent/);
  await expect.poll(() => [...requested]).toContain('1');
  if (device === 'phone') {
    expect(await page.evaluate(() => {
      const art = document.querySelector('#downloads img');
      refreshDownloads();
      return document.querySelector('#downloads img') === art;
    })).toBe(true);
  }
  await expect.poll(() => art.evaluate(img => img.naturalWidth)).toBe(80);
  await expect(art).toBeVisible();
  expect(requested).toEqual([null, '1', '2']);
});
