from app.services.manga.sources import hivetoons


def test_hivetoons_listing_prefers_series_title_over_format_badge():
    html = """
    <div class="series-card">
      <a href="/series/baek-xx" title="Baek XX">
        <img alt="Baek XX" src="/covers/baek.webp" />
        <span>Manhwa</span>
      </a>
      <div>
        <a href="/series/baek-xx" title="Baek XX">Baek XX</a>
        <p>Ongoing</p>
        <a href="/series/baek-xx/chapter-188">
          <span>Chapter 188</span>
          <time datetime="2026-08-02T20:51:28.919Z">about 10 hours ago</time>
        </a>
      </div>
    </div>
    """

    results = hivetoons._parse_listing(html, 5)
    assert len(results) == 1
    assert results[0].title == "Baek XX"
    assert results[0].title != "Manhwa"
    assert results[0].latest_chapter == "188"


def test_hivetoons_chapters_include_exact_upload_timestamp():
    html = """
    <a href="/series/baek-xx/chapter-188">
      <span>Chapter 188</span>
      <time datetime="2026-08-02T20:51:28.919Z">about 10 hours ago</time>
    </a>
    """

    chapters = hivetoons._parse_chapters("baek-xx", html, 5)
    # Only the newest chapter is rendered; earlier ones are gap-filled without timestamps.
    assert len(chapters) == 5
    assert chapters[0].chapter == "188"
    assert chapters[0].published_at == "2026-08-02T20:51:28.919Z"
    assert [c.chapter for c in chapters[1:]] == ["187", "186", "185", "184"]
    assert all(c.published_at == "" for c in chapters[1:])


def test_hivetoons_chapters_read_metadata_from_astro_payload():
    html = """
    <a href="/series/baek-xx/chapter-188">
      <span>Chapter 188</span><span>Reintroducing Project ONE-Sync</span><span>New</span>
    </a>
    <script>
      &quot;number&quot;:[0,188],&quot;slug&quot;:[0,&quot;chapter-188&quot;],
      &quot;title&quot;:[0,&quot;Reintroducing Project ONE-Sync&quot;],
      &quot;createdAt&quot;:[0,&quot;2026-08-02T20:51:28.919Z&quot;]
    </script>
    """

    chapters = hivetoons._parse_chapters("baek-xx", html, 5)
    assert chapters[0].title == "Reintroducing Project ONE-Sync"
    assert chapters[0].published_at == "2026-08-02T20:51:28.919Z"

    series = hivetoons._parse_series("baek-xx", html)
    assert series.latest_chapter == "188"
    # Gap-filling adds chapters 1-187 behind the rendered chapter 188.
    assert series.chapter_count == 188
