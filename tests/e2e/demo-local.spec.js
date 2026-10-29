const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ request, baseURL }) => {
  const response = await request.get(`${baseURL}/health`);
  const health = response.ok() ? await response.json() : {};
  test.skip(health.mode !== 'local-demo', 'This spec only exercises demo/server.py');
});

test('local demo loads every primary PiMedia workspace', async ({ page, baseURL }) => {
  const pageErrors = [];
  const failedApi = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', response => {
    if (response.url().includes('/api/') && response.status() >= 400) {
      failedApi.push(`${response.status()} ${response.url()}`);
    }
  });

  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('LOCAL · READ-ONLY DEMO')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening), demo\./ })).toBeVisible();

  const workspaces = [
    ['torrent_cinema', '.torrentCinemaPage'],
    ['music_cinema', '.musicCinemaPage'],
    ['books', '[x-data="booksView()"]'],
    ['manga_cinema', '.mangaCinemaPage'],
    ['queue', '[x-data="queueView()"]'],
    ['files', '[x-data="filesView()"]'],
    ['settings', '[x-data="servicesView()"]'],
  ];

  for (const [tab, selector] of workspaces) {
    await page.evaluate(next => Alpine.store('app').showTab(next), tab);
    await expect(page.locator(selector).first()).toBeVisible();
    await page.waitForTimeout(tab === 'music_cinema' ? 1200 : 250);
  }

  expect(failedApi).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('local demo search and queue mutation are safe and visible', async ({ page, baseURL }) => {
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => Alpine.store('app').showTab('torrent_cinema'));
  const result = await page.evaluate(async () => {
    const search = await API.torrentSearch('Arrival', 'all', 'movies', 1);
    const added = await API.torrentDownload(search.results[0].magnet, search.results[0].title, 'movies');
    const queue = await API.torrentQueue();
    return { added, queue: queue.queue };
  });
  expect(result.added.success).toBe(true);
  expect(result.queue.some(item => item.title.includes('Arrival'))).toBe(true);
});
