const { test, expect } = require('@playwright/test');

const pageErrors = new WeakMap();
test.beforeEach(async ({ page }) => {
  const errors = [];
  pageErrors.set(page, errors);
  page.on('pageerror', error => errors.push(error.message));
});
test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
});

async function open(page) {
  await page.goto('/');
  await expect(page.locator('#pm2')).toBeVisible();
  await page.waitForFunction(() => window.Alpine?.store('mobile')?._loaded);
}
async function tab(page, name) {
  await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name, exact: true }).click();
}
async function account(page) {
  await page.locator('#pm2 button[aria-label="Account"]:visible').click();
}

test('tabs, Watch title and Back preserve the root navigation', async ({ page }) => {
  await open(page);
  for (const name of ['Watch', 'Music', 'Read', 'Search', 'Home']) {
    await tab(page, name);
    await expect(page.locator('.pm2-content > h1')).toHaveText(name);
  }
  await tab(page, 'Watch');
  await page.locator('#pm2 .pm2-grid:visible .pm2-poster').first().click();
  await expect(page.locator('.pm2-title-detail')).toBeVisible();
  await page.locator('.pm2-title-detail').getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('.pm2-content > h1')).toHaveText('Watch');
  expect(await page.evaluate(() => Alpine.store('app').goBackOrHome())).toBe(true);
  await expect(page.locator('.pm2-content > h1')).toHaveText('Home');
  expect(await page.evaluate(() => Alpine.store('app').goBackOrHome())).toBe(false);
});

test('search scope chips and result metadata', async ({ page }) => {
  await open(page);
  await tab(page, 'Search');
  await page.locator('#pm2-search').fill('Dune');
  await page.locator('#pm2-search').press('Enter');
  await page.waitForFunction(() => !Alpine.store('mobile').searching);
  await page.locator('.pm2-search-scope').getByRole('button', { name: 'Music', exact: true }).click();
  await expect(page.locator('.pm2-search-scope').getByRole('button', { name: 'Music', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForFunction(() => !Alpine.store('mobile').searching);
  await expect(page.locator('#pm2')).not.toContainText('/media/');
});

test('Downloads and Account sheets retain controls and role-gated settings', async ({ page }) => {
  await open(page);
  await page.locator('#pm2 button[aria-label="Downloads"]:visible, #pm2 .pm2-fab:visible').first().click();
  await expect(page.locator('.pm2-sheet')).toBeVisible();
  await page.getByRole('button', { name: 'On This Phone', exact: true }).click();
  await page.getByRole('button', { name: 'Manage device downloads', exact: true }).click();
  await expect(page.locator('.offlinePage .offlineDownloadsPanel')).toBeVisible();
  await tab(page, 'Home');
  await account(page);
  await expect(page.locator('.pm2-sheet')).toContainText('Environment');
  await page.locator('.pm2-sheet [data-close]').click();
  await expect(page.locator('.pm2-sheet')).toBeHidden();
});

test('Android top bar or once-only iOS install card never covers the toolbar', async ({ page }, testInfo) => {
  await open(page);
  if (testInfo.project.name === 'android') {
    await expect(page.locator('.pm2-toolbar')).toBeHidden();
    await expect(page.locator('.pm2-android-search button[aria-label="Account"]')).toBeVisible();
    await tab(page, 'Search');
    await expect(page.locator('.pm2-android-search')).toBeHidden();
    await expect(page.locator('#pm2-search')).toBeVisible();
  } else {
    const hint = page.locator('.gsInstallHint');
    await expect(hint).toBeVisible();
    const card = await hint.boundingBox();
    const toolbar = await page.locator('.pm2-toolbar').boundingBox();
    expect(card.y).toBeGreaterThan(toolbar.y + toolbar.height);
    await page.reload();
    await expect(hint).toBeHidden();
  }
});

test('empty and failed library states remain navigable', async ({ page }) => {
  await page.route('**/api/v1/jellyfin/library?*', route => route.fulfill({ json: { items: [], total: 0 } }));
  await open(page);
  await tab(page, 'Watch');
  await expect(page.getByText('No titles in this library yet. Find something with Search.')).toBeVisible();
  await page.unroute('**/api/v1/jellyfin/library?*');
  await page.route('**/api/v1/jellyfin/library?*', route => route.fulfill({ status: 503, json: { detail: 'Test server unavailable' } }));
  await page.getByRole('button', { name: 'TV Shows', exact: true }).click();
  await expect(page.locator('div.pm2-notice')).toBeVisible();
  await expect(page.locator('div.pm2-notice').getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
});

test('non-admin Account omits server administration', async ({ page }) => {
  await page.route('**/api/v1/auth/me', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.role = 'user';
    data.is_admin = false;
    if (data.user) data.user.role = 'user';
    await route.fulfill({ json: data });
  });
  await open(page);
  await account(page);
  await expect(page.locator('.pm2-sheet').getByText('Environment', { exact: true })).toBeHidden();
  await expect(page.locator('.pm2-sheet').getByText('Files', { exact: true })).toBeVisible();
});

test('reader floating bars, settings, paged mode and bookmarks', async ({ page }) => {
  await open(page);
  await page.locator('#pm2 .pm2-list.plain:visible button').first().click();
  await expect(page.locator('.pm2-reader-top')).toBeVisible();
  await expect(page.locator('.pm2-reader-bottom')).toBeVisible();
  await page.getByRole('button', { name: 'Reader settings and tools' }).click();
  const settings = page.getByRole('dialog', { name: 'Reader settings', exact: true });
  await expect(settings).toBeVisible();
  await settings.getByRole('button', { name: 'Bookmark page', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Bookmark page', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await settings.getByRole('button', { name: 'Single', exact: true }).click();
  await settings.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Paged manga reader' })).toBeVisible();
  await page.locator('.pm2-reader-top').getByRole('button', { name: 'Leave reader' }).click();
  await expect(page.locator('.pm2-reader-top')).toBeHidden();
});

test('music expanded-player event routes to v2 and controls stay actionable', async ({ page }) => {
  await open(page);
  await tab(page, 'Music');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('pimedia:music-player-open')));
  const player = page.getByRole('dialog', { name: 'Now playing', exact: true });
  await expect(player).toBeVisible();
  expect(await page.evaluate(() => Alpine.store('mobile').view('music_cinema').mobilePlayerOpen)).toBe(false);
  await player.getByRole('button', { name: 'Shuffle', exact: true }).click();
  await expect(player.getByRole('button', { name: 'Shuffle', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await player.getByRole('button', { name: 'Lyrics', exact: true }).click();
  await expect(player).toContainText('No lyrics supplied for this track.');
  await player.getByRole('button', { name: 'Up Next', exact: true }).click();
  await expect(player.getByRole('heading', { name: 'Up Next' })).toBeVisible();
  await player.getByRole('button', { name: 'Close now playing' }).click();
  await expect(player).toBeHidden();
});
