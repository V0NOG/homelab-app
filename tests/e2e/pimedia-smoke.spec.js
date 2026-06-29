const { test, expect } = require('@playwright/test');

async function mockApi(page) {
  await page.route('**/api/v1/auth/login', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ access_token: 'smoke-token', token_type: 'bearer' }),
  }));
  await page.route('**/api/v1/auth/me', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ username: 'tester', role: 'admin', services: {} }),
  }));
  await page.route('**/api/v1/activity/dashboard', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      summary: { alerts: 1, needs_review: 1, active_downloads: 0, recent_downloads: 1 },
      alerts: [{ id: 'storage-low', severity: 'warn', title: 'Storage needs review', message: '88% used', target: 'storage' }],
      needs_review: [{ id: 'torrent:1', source: 'torrent', title: 'Example Movie', message: 'Ready to review', action: 'review_torrent', item: { id: '1' } }],
      recent_downloads: [{ id: 'evt-1', kind: 'torrent', title: 'Finished Movie', ts: Math.floor(Date.now() / 1000), meta: { status: 'moved' } }],
      lists: [{ kind: 'torrents', title: 'Watch lists', count: 1, item_count: 2 }],
      recommendation_shortcuts: [{ id: 'torrents', title: 'Movies for your watchlists', message: 'Based on saved titles', target: 'torrents' }],
      setup_checklist: [],
      recommendation_preferences: { mode: 'popular_missing', hide_seen: true, genre_mood: '' },
      notification_preferences: {},
      home_preferences: { services: true, requests: true },
    }),
  }));
  await page.route('**/api/v1/activity/needs-review', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ items: [{ id: 'torrent:1', source: 'torrent', title: 'Example Movie', message: 'Ready to review', action: 'review_torrent', item: { id: '1' } }] }),
  }));
  await page.route('**/api/v1/activity/notifications?*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [] }) }));
  await page.route('**/api/v1/activity/cleanup-suggestions', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [] }) }));
  await page.route('**/api/v1/activity/service-cards', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ items: [
      { id: 'jellyfin', name: 'Jellyfin', purpose: 'Movies and auth', ok: true, message: 'Online', target: 'health' },
      { id: 'navidrome', name: 'Navidrome', purpose: 'Music', ok: true, message: 'Online', target: 'navidrome' },
    ] }),
  }));
  await page.route('**/api/v1/activity/requests?*', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ items: [{ id: 'req-1', kind: 'books', title: 'Dune', artist: 'Frank Herbert', status: 'requested' }] }),
  }));
  await page.route('**/api/v1/activity/audit?*', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ items: [{ id: 'evt-1', kind: 'settings', title: 'Home layout updated', owner: 'tester', severity: 'ok', ts: Math.floor(Date.now() / 1000) }] }),
  }));
  await page.route('**/api/v1/activity/recommendation-preferences', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ mode: 'popular_missing', hide_seen: true, genre_mood: '' }) }));
  await page.route('**/api/v1/activity/notification-preferences', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({}) }));
  await page.route('**/api/v1/activity/schedules', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, storage_scan_hours: 24, duplicate_scan_hours: 24, recommendation_refresh_hours: 6, navidrome_scan_hours: 24, last_runs: {} }) }));
  await page.route('**/api/services/health', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, services: {} }) }));
  await page.route('**/api/services/storage', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({}) }));
  await page.route('**/api/services/setup-info', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ services: [], tailscale: {} }) }));
  await page.route('**/api/v1/torrents/sources', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ piratebay: { categories: [] } }) }));
  await page.route('**/api/v1/jellyfin/recently-added', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [] }) }));
  await page.route('**/api/v1/torrents/search?*', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ results: [{ title: 'Dune 2021', source: 'piratebay', size_bytes: 1000, seeders: 12, leechers: 1, magnet: 'magnet:?xt=urn:btih:abc', category: 'movies' }], sources: ['piratebay'] }),
  }));
  await page.route('**/api/v1/torrents/queue', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [] }) }));
  await page.route('**/api/v1/music/queue', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ queue: [], history: [] }) }));
  await page.route('**/api/v1/youtube/queue', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify([]) }));
  await page.route('**/api/v1/jellyfin/now-playing', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sessions: [] }) }));
  await page.route('**/api/v1/navidrome/now-playing', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [] }) }));
}

test('smoke: login, activity, queue, search, and admin panels', async ({ page, baseURL }) => {
  await mockApi(page);
  await page.goto(baseURL);
  await page.getByLabel('Username').fill('tester');
  await page.getByLabel('Password').fill('password');
  await page.getByRole('button', { name: /sign in/i }).click();

  await expect(page.getByRole('heading', { name: 'Activity', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Action Queue' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Service Health' })).toBeVisible();

  const nav = page.locator('.sidebar-nav');
  await nav.getByRole('button', { name: 'Queue' }).click();
  await expect(page.getByRole('heading', { name: 'Queue', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.locator('.unifiedQueuePanel').getByText('Nothing needs attention')).toBeVisible();

  await page.evaluate(() => Alpine.store('app').showTab('torrents'));
  await page.locator('[data-main-search]').first().fill('Dune');
  await page.getByRole('button', { name: 'Search Torrents' }).click();
  await expect(page.getByText('Dune 2021')).toBeVisible();

  await page.evaluate(() => Alpine.store('app').showTab('settings'));
  await page.getByRole('button', { name: 'Admin' }).click();
  await expect(page.getByText('Admin Controls')).toBeVisible();
  await expect(page.getByText('Audit Log')).toBeVisible();
});
