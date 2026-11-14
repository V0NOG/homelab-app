from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_book_reader_is_immersive_responsive_and_device_local():
    html = (ROOT / "frontend/index.html").read_text()
    js = (ROOT / "frontend/js/views/books.js").read_text()
    offline = (ROOT / "frontend/js/offline.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert "booksImmersiveReader" in html
    assert "bookReaderFontScale" in js
    assert "hl_book_reader_font_scale" in js
    assert "toggleBookReaderFullscreen" in js
    assert "handleBookReaderKeydown" in js
    assert "bookReaderProgressLabel" in js
    assert "Download to this device" in html
    assert "BOOK_STORE" in offline
    assert "saveBook" in offline and "bookArrayBuffer" in offline
    assert ".booksImmersiveReader.is-open" in css
    assert "@media (max-width: 700px)" in css


def test_offline_reader_stays_inside_an_installed_pwa():
    books = (ROOT / "frontend/js/views/books.js").read_text()
    offline = (ROOT / "frontend/js/offline.js").read_text()

    assert "async function bookReaderUrl(record)" in offline
    assert "return { item, url, type:" in offline
    assert "window.PiMediaOffline.bookReaderUrl(record)" in books
    epub_branch = books[books.index("if (ext === 'epub')"):books.index("this.destroyBookReader(false)")]
    assert "bookArrayBuffer(record)" in epub_branch
    assert "bookObjectUrl" not in epub_branch
    assert "startsWith('blob:')" in books


def test_book_delivery_ui_only_exposes_current_users_linked_targets():
    html = (ROOT / "frontend/index.html").read_text()
    js = (ROOT / "frontend/js/views/books.js").read_text()

    assert 'x-show="hasKindle()"' in html
    assert 'x-show="hasKobo()"' in html
    assert 'x-show="hasKobo() && _koboStatus?.public_enabled"' in html
    assert "Only targets linked to your account appear here." in html
    assert "Local reading only" in html
    assert "Automatic when verified" in html
    assert "Only uncertain releases pause for you." in html
    assert "Ready to import" in html
    assert "Import selected book" in html
    assert "this.bookTransferTarget = 'library'" in js


def test_book_and_audiobook_transfers_auto_import_only_when_confident():
    html = (ROOT / "frontend/index.html").read_text()
    js = (ROOT / "frontend/js/views/books.js").read_text()

    server = (ROOT / "backend/app/routers/torrents.py").read_text()
    assert "_auto_book_move_plan" in server
    assert "runBookAutoImport" not in js
    assert "scheduleBookAutoImport" not in js
    assert "bindBookQueueAutomation" in js
    assert "pimedia:auth-ready" in js
    assert "Manual check required" in js
    assert "Cancel request" in html


def test_offline_library_book_chapters_and_reader_launch_are_integrated():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    offline_page = (ROOT / "frontend/js/views/offline-page.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert "Device Library" in html
    assert "Search downloaded items" in html
    assert "Delete from device" in html
    assert "managerRows()" in offline_page
    assert "managerDeleteRow" in offline_page
    assert "booksReaderChapterDrawer" in html
    assert "bookReaderChapterItems()" in books
    assert "selectBookReaderChapter(index)" in books
    assert "epubTocLabels" in books
    assert "await this.saveBookOffline(local)" in books
    assert "hl_pending_book_reader" in books
    assert ".booksReaderChapterDrawer" in css


def test_audiobook_discovery_caches_results_and_displays_artwork():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert "pimedia_audiobook_search_cache_v1" in books
    assert "audioPageSuggestionItems()" in books
    assert "cacheAudioSearch(q, this.audioResults, metadata)" in books
    assert "item.cover_url" in books
    assert "booksAudioSuggestions" in html
    assert "Best audiobook-only matches" in html
    assert "cached on this device" in html
    assert "booksAudioSourceResult" in html
    assert ".booksAudioSourceChoice:hover" in css
    assert "audioCatalogIdentity" in books
    assert "audioDisplayTitle" in books
    assert "recoverAudioCover" in books
    assert "hydrateBookCovers(this.audioResults.slice(0, 12), 8)" in books
    assert "booksAudioDetailTitle" in html


def test_book_library_activity_and_desktop_reader_controls_are_visible():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()
    api = (ROOT / "frontend/js/api.js").read_text()

    assert "Shared library activity" in html
    assert "Original downloader not recorded" in html
    assert "bookActivityGroups" in books
    assert "bookActivityRecord" in api
    assert "bookReaderScrollMax" in books
    assert "scrollBy({ top:" in books
    assert "themes?.fontSize" in books
    assert "pimedia-reader-overrides" in books
    assert "width: min(1440px, calc(100% - 148px))" in css
    assert ".booksReaderTap::after" in css
    assert "object-fit: contain" in css
    assert "installBookReaderContentControls" in books
    assert "ratio <= .32" in books and "ratio >= .68" in books
    assert "width: min(1440px, calc(100% - 148px))" in css


def test_books_cancel_and_device_manager_use_themed_responsive_ui():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert "booksCancelConfirmModal" in html
    assert "confirmBookCancel()" in html
    assert "confirm(`Cancel the book download" not in books
    assert "booksLinkedDevicesPanel" in html
    assert ".booksTransferManagerView > .contentGrid" in css
    assert "z-index: calc(var(--z-toolbar) + 20)" in css
    assert "padding-top: calc(var(--migration-topbar-h)" in css
    assert ".booksCinemaPage .bookLibraryInspector > *" in css
    assert "overflow-wrap: anywhere" in css
    assert "order: 20" not in css
    assert "grid-template-columns: minmax(0,1fr);" in css


def test_cancelled_book_requests_are_history_not_discover_failures():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()

    assert "bookDiscoverDownloadItems" in books
    assert "return 'cancelled'" in books
    assert "Request cancelled" in books
    assert "Remove cancelled request" in html
    assert "bookQueueRefreshBusy" in html
    assert "kindleAddressBusy || bookDeliveryBusy\">Refresh" not in html


def test_workspace_rail_keeps_full_height_visual_column_and_mobile_mock_exists():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    # Only the Books reader shell still uses the legacy side rail; the old Watch
    # and Music shells were removed with the glass rebuild.
    assert html.count('class="torrentSideSticky"') == 2
    assert ".torrentCinemaPage .torrentSideSticky" in css
    assert "top: calc(var(--migration-topbar-h)" in css
    assert "align-self: stretch" in css


def test_desktop_book_selection_expands_without_hiding_paths_or_actions():
    html = (ROOT / "frontend/index.html").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    inspector_start = html.index('<section class="bookLibraryInspector" aria-live="polite"')
    inspector_end = html.index('<section class="bookLibraryInspector bookLibraryInspectorEmpty"', inspector_start)
    inspector = html[inspector_start:inspector_end]

    assert "min-height: 720px" in css
    assert "overflow: visible" in css
    assert "word-break: break-word" in css
    assert inspector.index("bookLibraryPath") < inspector.index("bookLibraryInspectorActions")
    assert inspector.index("bookLibraryInspectorActions") < inspector.index("bookLibraryActivity")


def test_approved_books_mobile_flow_uses_real_navigation_and_delivery_actions():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert 'class="booksMobileV2"' in html
    assert 'aria-label="Books navigation"' in html
    assert html.count("setBookMobileSection('") >= 8
    assert "Go somewhere else" in html
    assert "Only devices linked to your account are shown." in html
    assert "bookMobileSendKindle(bookMobileDeliveryItem" in html
    assert "bookMobileSendKobo(bookMobileDeliveryItem" in html
    assert "bookMobileDownloadToDevice(bookMobileDeliveryItem)" in html
    assert "bookMobileOpenAppSwitcher" in books
    assert "sendSelectedBookToKindle(item" in books
    assert "sendSelectedBookToKobo(item" in books
    assert "openSelectedReader(item)" in books
    assert ".booksCinemaPage .booksMobileV2 { display: none; }" in css
    assert ".booksCinemaPage.booksMobileReaderActive .booksMobileV2" in css
    assert "grid-template-columns: repeat(4,minmax(0,1fr))" in css


def test_books_mobile_shell_is_full_bleed_and_uses_consistent_icons_and_feedback():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert "books-mobile-shell-active" in html
    assert "body.books-mobile-shell-active .booksCinemaPage .torrentCinemaFrame" in css
    assert "border-radius: 0" in css
    assert 'aria-label="Open settings"' in html
    assert "bookMobileUserInitial" not in html
    assert "bookMobileUserInitial" not in books
    assert '<span>↕</span>Transfers' not in html
    assert "booksMobileV2HeaderSearch" in html
    assert "bookMobileAddToList()" in html
    assert "if (!item || this.bookMobileListBusy) return false" in books
    assert "this.bookMobileListStatus = saved ? 'Saved' : 'Try again'" in books


def test_books_mobile_search_audio_and_offline_actions_are_explicit():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert "booksMobileV2SuggestionSkeletons" in html
    assert "booksSuggestionSkeletonStack" in html
    assert "bookSuggestionsOwner" in books
    assert "bookSuggestionsOwner==='desktop-top'" in html
    assert "bookSuggestionsOwner==='desktop-hero'" in html
    assert "bookSuggestionsOwner==='mobile-discover'" in html
    assert "_bookSuggestionRequestSeq" in books
    assert "this.bookSuggestionsOwner === requestOwner" in books
    assert "closeBookSuggestions('desktop-top')" in html
    assert "closeBookSuggestions('desktop-hero')" in html
    assert "closeBookSuggestions('mobile-discover')" in html
    assert "booksDesktopV2HeroSuggestions" in html
    assert "openBookSuggestions('desktop-hero')" in html
    assert "bookSuggestionSourceLabel(item)" in html
    assert "bookCoverBrokenUrls" in books
    assert "handleBookCoverError(item, $event.currentTarget.currentSrc || $event.currentTarget.src)" in html
    assert "API.booksSearch(q, 'oceanofpdf', limit)" in books
    assert "bookEditionIdentity(seed, result)" in books
    assert "match.identity.titleCoverage" in books
    assert "_loadAudiobookshelfDestination" in books
    assert "bookMobilePrimaryLabel" in books
    assert "bookMobileRemoveOffline" in books
    assert "Remove from this device" in html
    assert "booksMobileV2AudioGuide" in html
    assert "booksMobileV2AudioSuggestions" in html
    assert "Finding matches as you type" in html
    assert "chooseBookMobileAudioSuggestion(item)" in html
    assert "booksMobileV2AudioPickerMenu" in html
    assert "chooseBookMobileAudioSource(source.id)" in html
    assert "Download sources" in html
    assert "queueAudiobook(item)" in html
    assert "addAudiobookToList(item)" in html
    assert "await this.addAudiobookToList(item)" in books
    assert ".booksMobileV2AudioResult" in css
    assert ".booksMobileV2AudioSuggestions" in css
    assert ".booksMobileV2AudioPickerTrigger" in css
    assert ".booksMobileV2DetailActions.is-audio" in css


def test_books_mobile_lists_open_and_render_saved_titles():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert "bookMobileOpenList(list)" in html
    assert "bookMobileListDetailOpen && selectedList" in html
    assert "bookMobileOpenListItem(item)" in html
    assert "removeListItem(selectedList,item)" in html
    assert "Nothing is saved in this list yet." in html
    assert "bookMobileOpenList(list)" in books
    assert "bookMobileOpenListItem(item)" in books
    assert ".booksMobileV2ListItem" in css


def test_books_download_recovery_reader_and_english_auto_selection_are_explicit():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()

    assert "bookQueueEngineUnavailable" in books
    assert "findAnotherBookRelease" in books
    assert "bookEditionIsEnglish" in books
    assert "book_auto_import: true" in books
    assert "fallback_candidates: alternatives" in books
    assert "Download engine offline" in books
    assert "Search another source" in books
    # The reader has no tab of its own; it opens from a book.
    assert "<strong>Reader</strong>" not in html and "openSelectedReader(" in html
    assert "$store.app.openSettingsSection('health')" in html


def test_books_manage_offline_only_copies_and_reject_blank_reader_files():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()

    assert "bookPendingLibraryItems" in books
    assert "_offlineOnly: true" in books
    assert "removeCurrentReaderBook" in books
    assert "no readable pages" in books
    assert 'class="booksReaderInvalid"' in html
    assert 'class="queueList booksCompactList booksReaderDownloads"' in html
    assert "booksDesktopV2DownloadRing" in html
    assert '<template x-if="Boolean(item._pending)"><span class="booksDesktopV2DownloadRing"' in html
    assert ':disabled="Boolean(librarySelectedItem()?._pending)"' in html


def test_pdf_reader_blob_urls_are_allowed_by_the_app_content_policy():
    main = (ROOT / "backend/app/main.py").read_text()

    assert "frame-src 'self' blob: https://www.youtube-nocookie.com;" in main
    assert "media-src 'self' blob:;" in main
    assert "connect-src 'self' blob:;" in main


def test_approved_manga_mobile_mock_is_connected_to_live_workflows():
    html = (ROOT / "frontend/index.html").read_text()
    manga = (ROOT / "frontend/js/views/manga-cinema.js").read_text()
    css = (ROOT / "frontend/css/app.css").read_text()

    assert 'class="mangaMobileV2"' in html
    assert 'aria-label="Manga navigation"' in html
    assert "mangaMobileOpenContinue" in html
    assert "openCinemaRecommendation(item)" in html
    assert "mangaMobileOpenLibraryItem(item)" in html
    assert "mangaMobileReadOfflineGroup(group)" in html
    assert "mangaMobileRemoveOfflineGroup(group)" in html
    assert "mangaMobileChooseSource(row)" in html
    assert "saveOfflineChapter(chapter)" in html
    assert "openChapter(chapter,{returnSection:'detail'})" in html
    assert "mangaMobileVisitApp('workout')" in html
    assert "mangaMobileSourceRows()" in manga
    assert "mangaMobileOfflineGroups()" in manga
    assert "restoreSeriesReaderScale(chapter)" in manga
    assert "getMangaChapter" in manga
    assert ".mangaCinemaPage.mangaMobileReaderActive .torrentCinemaFrame > .torrentCinemaShell" in css


def test_reader_rework_paginates_cleans_promos_and_shows_covers():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    css = (ROOT / "frontend/css/books.css").read_text()

    # Real pages with a two-page spread on wide screens.
    assert "column-count:${coverSrc ? 1 : m.columns}" in books
    assert "spread ? 2 : 1" in books
    assert "zipReaderGoToPage" in books
    # The first page used to be a broken, stretched cover and an OceanofPDF line.
    assert "getAttributeNS(XLINK, 'href')" in books
    assert "readerImageOnlySource" in books
    assert "oceanofpdf" in books.lower() and "readerCleanEpubDocument(doc)" in books
    # Apple-style controls: Aa sheet, four page colours, fonts, layout.
    for theme in ("white", "sepia", "gray", "night"):
        assert f".booksImmersiveReader.rt-{theme}" in css
    assert "toggleBookReaderAa()" in html
    assert "setBookReaderFont('serif')" in html and "setBookReaderLayout('scroll')" in html
    assert "commitBookReaderScrub($event.target.value)" in html
    assert "min left in chapter" in books
    assert "/css/books.css?v=" in html


def test_adding_books_and_audiobooks_is_obvious():
    html = (ROOT / "frontend/index.html").read_text()
    books = (ROOT / "frontend/js/views/books.js").read_text()
    api = (ROOT / "frontend/js/api.js").read_text()

    assert 'class="booksAddSheet"' in html
    assert "openBookAdd('audiobook')" in html and "openBookAdd('book')" in html
    assert "Upload from this device" in html and "Already on the server" in html
    assert "uploadBookFiles($event.dataTransfer.files)" in html
    assert "bookUploadFolderName" in books
    assert "/api/v1/books/upload" in api
