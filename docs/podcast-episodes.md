# Podcast episode pages

In Music → Podcasts, choose an episode title or artwork to open its detail page.
The separate play button still starts that episode directly from the list.
Phone, tablet and desktop pages show artwork, the show, publication date,
duration and show notes, with existing Play/Pause, Save, Favorite and Download
controls. The show name opens its episode list. Back returns to the list you
came from while audio continues; desktop browser Back/Forward also handles the
new detail page.

Episode notes load on demand through the authenticated
`GET /api/v1/music/podcasts/{show_id}/episodes/{episode_id}` route. List responses
remain small and omit descriptions. The existing bounded public-feed fetch and
cache are reused; audio enclosure URLs remain on the server. RSS content,
description or iTunes summary is converted to bounded plain text with paragraph
and list breaks. Publisher HTML, scripts, images and tracking pixels are never
inserted into the page. Missing notes and fetch failures have separate empty and
retry states; playback remains available.

New offline downloads retain notes when available. Existing downloads continue
to play and show their saved metadata, with a clear message if they predate show
notes. Save/favorite changes require a connection. Account changes clear the
open desktop detail and pending requests cannot overwrite a different episode.

Implementation: `frontend/js/views/podcasts.js` and the desktop podcast section
in `frontend/index.html`; phone route `podcastdetail` in `frontend/js/phone/pm3.js`.
Shared API, offline storage and existing audio queues are retained.

Checks: `backend/tests/test_podcasts.py` covers safe descriptions, bounded notes,
compact lists, missing episodes and private library behavior.
`tests/e2e/podcast-episode-detail.spec.js` uses the local demo and fictional feed
responses at 390, 900, 1100 and 1440 pixels, checking real audio playback,
save state, navigation, retry and offline persistence. Run with
`PIMEDIA_BASE_URL=http://127.0.0.1:8010 npx playwright test tests/e2e/podcast-episode-detail.spec.js`.
WebKit offline checks use a persistent profile because its temporary automation
profile cannot save Blobs to IndexedDB. No live publisher feed or physical
Android/tablet test is implied by these fixtures.
