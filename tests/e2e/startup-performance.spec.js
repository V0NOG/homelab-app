const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ request, baseURL }) => {
  const health = await (await request.get(`${baseURL}/health`)).json();
  test.skip(health.mode !== 'local-demo', 'Uses fictional media from demo/server.py');
});

for (const width of [1440, 1100, 900, 390]) {
  test(`startup ${width}: deferred pages retain navigation, view models and state`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: 950 });
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => requests.push(new URL(request.url()).pathname));
    // Fictional covers only; don't call external media catalogues from a test.
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin
      ? route.continue() : route.abort());
    await page.goto(baseURL);
    await expect(page.locator('html')).not.toHaveAttribute('data-restoring-session');
    await expect(page.locator('.homePageWrap > .homeStack')).toBeAttached();
    await expect(page.locator('.booksCinemaPage > .torrentCinemaFrame')).toHaveCount(0);
    await expect(page.locator('.musicCinemaPage > .torrentCinemaFrame')).toHaveCount(0);
    expect(await page.locator('body *').count()).toBeLessThan(4000);
    expect(await page.evaluate(() => typeof Alpine.$data(document.querySelector('.booksCinemaPage')).openSelectedReader)).toBe('function');
    await page.waitForTimeout(4500);
    // A Home visit must not speculatively enumerate the entire music library.
    expect(requests).not.toContain('/api/v1/navidrome/songs');
    expect(requests).not.toContain('/api/v1/navidrome/playlists');
    expect(requests).not.toContain('/api/v1/watch-together');
    if (width > 700) {
      const feature = page.locator('.gsHomeFeature');
      if (await feature.isVisible()) expect((await feature.boundingBox()).width).toBeGreaterThan(250);
      await page.evaluate(() => Alpine.$data(document.querySelector('.homePageWrap')).focusHomeSearch());
      await expect(page.locator('.homeDesktopV2Search input')).toBeFocused();
      await page.locator('.homeDesktopV2Search input').blur();
    }
    await page.screenshot({ path: info.outputPath(`home-${width}.png`) });
    if (width === 390) {
      await expect(page.locator('#pm3')).toBeVisible();
      for (const tab of ['watch', 'music', 'read', 'home']) {
        await page.evaluate(tab => PiMediaPhone.tab(tab), tab);
        await page.waitForTimeout(200);
      }
      // Shared reader handoff must mount the original reader on demand.
      await page.evaluate(() => PiMediaPhone.classic('books', null, 'Books'));
    }
    for (const [tab, selector] of [
      ['torrent_cinema', '.torrentCinemaPage:not(.musicCinemaPage):not(.booksCinemaPage):not(.mangaCinemaPage)'],
      ['music_cinema', '.musicCinemaPage'], ['books', '.booksCinemaPage'],
      ['manga_cinema', '.mangaCinemaPage'], ['queue', '.queueV2'],
      ['files', '.filesPage'], ['settings', '.settingsPageOverlay'], ['offline', '.offlinePage'],
    ]) {
      // Direct changes are used by history/offline recovery as well as showTab.
      await page.evaluate(tab => {
        Alpine.store('app').activeTab = tab;
        window.dispatchEvent(new CustomEvent('app-tab-change', { detail: tab }));
      }, tab);
      const panel = page.locator(selector).first();
      await expect.poll(() => panel.evaluate(el => Alpine.$data(el)._panelMounted)).toBe(true);
      await expect.poll(() => panel.evaluate(el => [...el.children].some(child => child.tagName !== 'TEMPLATE'))).toBe(true);
      await page.waitForTimeout(200);
    }
    await page.evaluate(() => { Alpine.$data(document.querySelector('.booksCinemaPage')).query = 'Preserve my search'; });
    await page.evaluate(() => { Alpine.store('app').activeTab = 'activity'; });
    await page.evaluate(() => { Alpine.store('app').activeTab = 'books'; });
    expect(await page.evaluate(() => Alpine.$data(document.querySelector('.booksCinemaPage')).query)).toBe('Preserve my search');
    expect(errors).toEqual([]);
  });
}
