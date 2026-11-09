from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_approved_torrents_desktop_mock_is_functionally_implemented():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    view = (ROOT / "frontend/js/views/torrents.js").read_text()
    router = (ROOT / "backend/app/routers/torrents.py").read_text()
    jellyfin = (ROOT / "backend/app/services/media/jellyfin.py").read_text()

    assert 'class="torrentDesktopV3"' in html
    assert "Find the right title. PiMedia handles the rest." in html
    assert 'desktopTorrentSection===\'search\'' in html
    assert "torrentDesktopSubmitSearch('desktop-top')" in html
    assert 'class="torrentDesktopV3TopDropdown"' in html
    assert "torrentSeedSearchOwner==='desktop-top'" in html
    assert "torrentDesktopChooseSeedSuggestion(seed)" in html
    assert "torrentDesktopOpenMedia" in html
    assert "torrentMobilePrimaryAction()" in html
    assert "Let me choose the source" in html
    assert "manualTorrentCandidateRows()" in html
    assert "Every provider" in html
    assert "Find new</strong>" in html and "Downloads &amp; imports</small>" not in html
    assert "setTorrentDesktopSection('history')" not in html  # Watch History removed; Downloads keeps it
    assert "torrentDesktopVisitApp(app.id)" in html
    assert ".torrentDesktopV3{" in css
    assert ".torrentDesktopV3TopDropdown" in css
    assert ".torrentDesktopV3+.torrentCinemaShell{display:none!important}" in css
    assert "setTorrentDesktopSection(name)" in view
    assert "torrentDesktopHistoryItems(limit = 60, filterOverride = '')" in view
    assert "_personalized_torrent_sections" in router
    assert "jellyfin.played_items" in router
    assert "async def played_items(user_id: str" in jellyfin


def test_exact_episode_validation_uses_the_release_title_and_queue_has_current_shell():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    view = (ROOT / "frontend/js/views/torrents.js").read_text()

    assert "[item?.torrentTitle, item?.releaseTitle, item?.name, item?.title]" in view
    assert "explicitEpisodes.has(`${wantedSeason}:${wantedEpisode}`)" in view
    assert "coverage.start !== coverage.end" in view
    assert "item?.title || item?.torrentTitle" not in view[view.index("torrentEpisodeCandidateMatches"):view.index("torrentSeasonPlanReady")]
    assert "'queue-modern-shell-active':" in html
    assert 'class="utilityDesktopV2Side queueDesktopV3Side"' in html
    assert 'class="utilityDesktopV2Top queueDesktopV3Top"' in html
    assert "PIMEDIA / DOWNLOAD CENTER" in html
    assert "app.css?v=455" in html and "torrents.js?v=454" in html


def test_torrent_settings_opens_full_page_and_recommendations_blend_all_activity():
    html = (ROOT / "frontend/index.html").read_text()
    view = (ROOT / "frontend/js/views/torrents.js").read_text()
    router = (ROOT / "backend/app/routers/torrents.py").read_text()
    jellyfin = (ROOT / "backend/app/services/media/jellyfin.py").read_text()

    assert '@click="$store.app.openSettingsSection(\'health\')" aria-label="Open full settings"' in html
    assert "if (tab === 'settings') return Alpine.store('app')?.openSettingsSection?.('health')" in view
    assert "jellyfin.favorite_items" in router
    assert "Round-robin related titles from every user signal" in router
    assert "Blended from your Jellyfin watches and likes, PiMedia lists and download history" in router
    assert "async def favorite_items(user_id: str" in jellyfin


def test_music_has_separate_transfer_navigation_and_playback_queue_actions():
    html = (ROOT / "frontend/index.html").read_text()
    view = (ROOT / "frontend/js/views/music-cinema.js").read_text()
    player = (ROOT / "frontend/js/app.js").read_text()
    assert "<span>Transfers</span>" in html
    assert "Play next" in html and "Add to queue" in html and "Add to playlist" in html
    assert "@contextmenu.prevent=\"openSongMenu" in html
    assert "songMenuHoldStart" in view and "songMenuAddPlaylist" in view
    assert "enqueue(item, position = 'end')" in player
    assert "upcoming()" in player and "clearUpcoming()" in player


def test_reader_progress_is_per_user_per_book_and_restored_for_both_epub_engines():
    books = (ROOT / "frontend/js/views/books.js").read_text()
    assert "hl_book_reader_progress_v1:${user}:${identity}" in books
    assert "location?.start?.cfi" in books
    assert "display(this.loadBookReaderProgress()?.cfi" in books
    assert "scrollRatio: Number(saved?.scrollRatio || 0)" in books
    assert "this.saveBookReaderProgress();" in books


def test_workout_uses_fragment_sso_and_tailscale_compatible_listener():
    app = (ROOT / "frontend/js/app.js").read_text()
    workout_app = (ROOT / "ops/workout/workout-frontend/src/App.jsx").read_text()
    workout_api = (ROOT / "ops/workout/workout-backend/index.js").read_text()
    caddy = (ROOT / "ops/workout/lan/Caddyfile").read_text()
    assert "#pimedia_token=${encodeURIComponent(token)}" in app
    assert "window.history.replaceState" in workout_app
    assert "api.piMediaToken(piMediaToken)" in workout_app
    assert "Sign in with Jellyfin" in workout_app
    assert "Create account" not in workout_app
    assert "app.post('/auth/pimedia-token'" in workout_api
    assert "authenticatePiMediaToken" in workout_api
    assert "Invalid Jellyfin username or password" in workout_api
    assert "\n:8445 {" in caddy
