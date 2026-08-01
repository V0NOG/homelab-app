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

    assert "bookAutoImportConfidence" in js
    assert "scheduleBookAutoImport" in js
    assert "bindBookQueueAutomation" in js
    assert "pimedia:auth-ready" in js
    assert "delivery_target: 'library'" in js
    assert "media.length === 1" in js
    assert "metadataVerified" in js
    assert "Manual check required" in js
    assert "Cancel request" in html
