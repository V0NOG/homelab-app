const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const frontend = path.resolve(__dirname, '../../frontend');
const index = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8');
const start = index.indexOf('<div class="musicDesktopV2Playlists"');
const playlist = index.slice(start, index.indexOf('</main></div>', start) + '</main></div>'.length);
const styles = index.match(/<link rel="stylesheet" href="\/css\/[^"]+" \/>/g).join('\n');
const origin = 'http://playlist.test';

async function mount(page, width) {
  await page.setViewportSize({ width, height: 900 });
  await page.route(origin + '/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith('/css/')) {
      return route.fulfill({ path: path.join(frontend, pathname), contentType: 'text/css' });
    }
    if (pathname.startsWith('/art/')) {
      const color = pathname.endsWith('/1') ? '#656a97' : '#925c45';
      return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path fill="${color}" d="M0 0h40v40H0z"/><circle fill="#dcc7aa" cx="20" cy="20" r="13"/><circle fill="#292638" cx="20" cy="20" r="6"/></svg>` });
    }
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html class="gs-glass" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head>
        <body><div x-data="musicCinemaView()" x-init="playlistItems=[fixturePlaylist]; playlistSelected=fixturePlaylist; playlistRecommendations=fixtureRecommendations; playlistRecommendationStatus='2 theme-matched songs · Alternative'; window.playlistView=$data">${playlist}</div></body></html>`,
    });
  });
  await page.goto(origin);
  await page.addScriptTag({ path: path.join(frontend, 'js/api.js') });
  await page.addScriptTag({ path: path.join(frontend, 'js/views/music-cinema.js') });
  await page.evaluate(() => {
    window.played = [];
    window.playlistUpdates = [];
    window.fmtDuration = () => '3:30';
    window.fixturePlaylist = {
      id: 'evening', name: 'Evening drive', is_owner: true, can_edit: true, tracksLoaded: true,
      coverUrls: ['/art/1'],
      tracks: [{ id: 'opening', title: 'Opening track', artist: 'The First Artist', album: 'An album', duration: 210 }],
    };
    window.fixtureRecommendations = [
      { id: 'owned', type: 'track', source: 'navidrome', track: { id: 'owned-track', name: 'Distant headlights' },
        artist: { name: 'Harbour Lights' }, artworkUrl: '/art/1', libraryStatus: 'in_library', reason: 'Similar to songs in this playlist' },
      { id: 'external', type: 'track', source: 'catalogue', track: { name: 'Somewhere between the light and the open road' },
        artist: { name: 'An artist with a long name that needs to fit' }, artworkUrl: '/art/2', libraryStatus: 'missing',
        reason: 'Matches the artists and genres you listen to in this playlist' },
    ];
    API.naviTrackStreamUrl = id => '/stream/' + id;
    API.naviPlaylistUpdate = async (id, body) => { playlistUpdates.push({ id, body }); return {}; };
    API.musicRecommendationsFromPlaylist = async () => ({ sections: [], playlist: {} });
    document.addEventListener('alpine:init', () => {
      Alpine.store('app', { offlineMode: false, user: { username: 'fixture' }, toast() {} });
      Alpine.store('jam', {});
      Alpine.store('previewPlayer', { play(song) { played.push(song.id); } });
    });
  });
  await page.addScriptTag({ path: path.join(frontend, 'vendor/alpine-3.14.1.min.js') });
}

for (const width of [900, 1100, 1440]) {
  test(`playlist recommendations fit and retain their actions at ${width}px`, async ({ page }, info) => {
    await mount(page, width);
    const recommendations = page.getByRole('region', { name: 'Recommended songs' });
    const rows = recommendations.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(recommendations.locator('.musicPlaylistRecommendationCover > span:first-child').first()).toHaveCSS('background-image', /\/art\/1/);
    await recommendations.scrollIntoViewIfNeeded();
    const fits = await recommendations.evaluate(section => {
      const outer = section.getBoundingClientRect();
      return [...section.querySelectorAll('button')].filter(button => button.getClientRects().length)
        .every(button => {
          const rect = button.getBoundingClientRect();
          return rect.left >= outer.left && rect.right <= Math.min(outer.right, innerWidth);
        });
    });
    expect(fits).toBe(true);
    expect(await recommendations.evaluate(section => section.previousElementSibling.classList.contains('musicDesktopV2Tracks'))).toBe(true);

    await recommendations.getByRole('button', { name: 'Preview Distant headlights' }).click();
    expect(await page.evaluate(() => played)).toEqual(['owned-track']);
    const select = recommendations.getByRole('button', { name: 'Select Distant headlights' });
    await select.click();
    await expect(select).toHaveAttribute('aria-pressed', 'true');
    await expect(select).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(recommendations.getByRole('button', { name: /^Find Somewhere/ })).toBeVisible();
    await recommendations.screenshot({ path: info.outputPath(`playlist-recommendations-${width}.png`) });
    await recommendations.getByRole('button', { name: 'Add selected songs' }).click();
    await expect.poll(() => page.evaluate(() => playlistUpdates)).toEqual([{ id: 'evening', body: { add_track_ids: ['owned-track'] } }]);

    await page.evaluate(() => {
      playlistView.playlistRecommendations = fixtureRecommendations;
      playlistView.playlistSelected = { ...fixturePlaylist, is_owner: false, can_edit: false };
    });
    await expect(recommendations.getByRole('button', { name: /^Select / })).toHaveCount(0);
    await expect(recommendations.getByRole('button', { name: 'Preview Distant headlights' })).toBeVisible();
  });
}
