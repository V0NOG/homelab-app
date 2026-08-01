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
    assert "Download once. Choose what happens next." in html
    assert "Ready to import" in html
    assert "Import selected book" in html
    assert "this.bookTransferTarget = 'library'" in js
