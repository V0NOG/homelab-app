from app.services.manga.sources import mangakatana


def test_mangakatana_listing_and_series_parsers():
    html = """
    <html>
      <head>
        <meta property="og:title" content="Solo Leveling - MangaKatana" />
        <meta name="description" content="Summary: Hunters fight dungeons." />
        <meta property="og:image" content="/covers/solo.jpg" />
      </head>
      <body>
        <div class="item">
          <a href="/manga/solo-leveling.12345/c200">[Cover]</a>
          <a href="/manga/solo-leveling.12345" title="Solo Leveling">Solo Leveling</a>
          <img data-src="/covers/solo.jpg" />
          <span>Chapter 200</span>
          <a href="/manga/solo-leveling.12345/c1">First Chapter</a>
          <a href="/genre/action">Action</a>
        </div>
        <div class="chapters">
          <a href="/manga/solo-leveling.12345/c200">Chapter 200 Finale</a>
          <a href="/manga/solo-leveling.12345/c199">Chapter 199</a>
        </div>
      </body>
    </html>
    """

    results = mangakatana._parse_listing(html, 5)
    assert results[0].source == "mangakatana"
    assert results[0].source_id == "solo-leveling.12345"
    assert results[0].title == "Solo Leveling"
    assert results[0].latest_chapter == "200"

    series = mangakatana._parse_series("solo-leveling.12345", html)
    assert series.title == "Solo Leveling"
    assert series.description == "Hunters fight dungeons."
    assert series.latest_chapter == "200"
    assert series.chapter_count == 3


def test_mangakatana_chapters_and_pages_parsers():
    chapters_html = """
    <a href="/manga/solo-leveling.12345/c12.5">Chapter 12.5 Side Story</a>
    <a href="/manga/solo-leveling.12345/c12">Chapter 12</a>
    <a href="/manga/other.1/c1">Chapter 1</a>
    """
    chapters = mangakatana._parse_chapters("solo-leveling.12345", chapters_html, 10)
    assert [chapter.chapter for chapter in chapters] == ["12.5", "12"]
    assert chapters[0].readable_at == "https://mangakatana.com/manga/solo-leveling.12345/c12.5"

    pages = mangakatana._parse_pages("""
    <div id="readerarea">
      <img data-src="/imgs/solo/001.jpg" />
      <img src="https://i.mangakatana.com/imgs/solo/002.webp" />
      <img src="/assets/logo.png" />
    </div>
    <script>
      var chapterImages = ["//i.mangakatana.com/imgs/solo/003.jpg", "/imgs/solo/004.avif"];
    </script>
    """)
    assert [page["index"] for page in pages] == [0, 1, 2, 3]
    assert pages[0]["url"] == "https://mangakatana.com/imgs/solo/001.jpg"
    assert pages[1]["url"] == "https://i.mangakatana.com/imgs/solo/002.webp"
    assert pages[2]["url"] == "https://i.mangakatana.com/imgs/solo/003.jpg"
    assert pages[3]["url"] == "https://mangakatana.com/imgs/solo/004.avif"
