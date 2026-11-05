from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_book_reader_side_taps_turn_pages():
    books = (ROOT / "frontend/js/views/books.js").read_text()
    html = (ROOT / "frontend/index.html").read_text()
    assert "handleBookReaderSideTap(clientX, area = null)" in books
    side = books.split("handleBookReaderSideTap(clientX, area = null)", 1)[1][:1200]
    assert "this.bookReaderPrev();" in side and "this.bookReaderNext();" in side
    # The canvas margins and the epub wrap both route clicks to the side-tap handler.
    assert 'class="booksReaderCanvas" x-show="bookReaderItem" @click="handleBookReaderCanvasTap($event)"' in html
    assert '@click.stop="handleBookReaderCanvasTap($event)"' in html
