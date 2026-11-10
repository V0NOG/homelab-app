from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import json
import sqlite3
from types import SimpleNamespace

import httpx
import pytest

from app.services.books import oceanofpdf as ocean, source_index


def book(**changes):
    row = asdict(ocean.BookResult('kafka', 'Kafka on the Shore', 'Haruki Murakami', '2002',
                                 'English', 0, 'epub', 'https://oceanofpdf.com/authors/haruki-murakami/kafka/'))
    row.update(changes)
    return row


def test_shared_catalog_survives_new_connections_and_ranks_novel_first():
    source_index.remember([book(), book(id='collection', author='Books LLC',
        title='Novels by Haruki Murakami: Kafka on the Shore, Norwegian Wood',
        download_url='https://oceanofpdf.com/authors/books-llc/novels/')])
    for query in ('Kafka on the Shore', 'Kafka on the Shore by Murakami', 'Murakami Kafka Shore'):
        found = source_index.lookup(query)
        assert found[0]['title'] == 'Kafka on the Shore'
        assert found[0]['author'] == 'Haruki Murakami'
    assert not source_index.lookup('Kafka by another author')
    assert not source_index.lookup("%' OR 1=1 --")


def test_only_public_stable_metadata_is_saved():
    source_index.remember([book(username='private-user', cookie='private-cookie', query='private-query'),
                           book(download_url='https://fs1.oceanofpdf.com/file?md5=secret&expires=99'),
                           book(download_url='https://oceanofpdf.com/authors/a/book/?token=secret'),
                           book(download_url='https://oceanofpdf.com.evil.test/authors/a/book/')])
    with sqlite3.connect(source_index._path()) as db:
        saved = db.execute('SELECT metadata FROM editions').fetchall()
    assert len(saved) == 1
    assert 'private-' not in saved[0][0]
    assert 'secret' not in saved[0][0]
    assert json.loads(saved[0][0])['source_url'] == book()['download_url']


def test_concurrent_users_deduplicate_and_update_editions():
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(lambda _: source_index.remember([book()]), range(15)))
    source_index.remember([book(year='2005')])
    assert len(source_index.lookup('Kafka')) == 1
    assert source_index.lookup('Kafka')[0]['year'] == '2005'
    source_index.remember([book(extension='pdf')])
    assert len(source_index.lookup('Kafka')) == 2


def test_saved_match_avoids_provider_and_memory_cache(monkeypatch):
    source_index.remember([book()])
    monkeypatch.setattr(ocean, '_search_cache', {})
    def forbidden():
        pytest.fail('A saved edition must not contact OceanofPDF')
    monkeypatch.setattr(ocean, '_session', forbidden)
    result = ocean._search_sync_outcome('Kafka on the Shore by Murakami', 20)
    assert result.state == 'cached'
    assert result.items[0].download_url == book()['download_url']


def test_new_search_populates_catalog_and_session_test_stays_fresh(monkeypatch):
    calls = []
    def request(*args, **kwargs):
        calls.append(True)
        return httpx.Response(200, request=httpx.Request('GET', ocean._BASE), text='''
        <article><h2><a href="/authors/haruki-murakami/kafka/">[EPUB] Kafka on the Shore</a></h2>
        Author: Haruki Murakami Language: English</article>''')
    monkeypatch.setattr(ocean, '_session', lambda: SimpleNamespace())
    monkeypatch.setattr(ocean, '_request_html', request)
    monkeypatch.setattr(ocean, '_search_cache', {})
    assert ocean._search_sync_outcome('Kafka', 10).state == 'ok'
    assert ocean._search_sync_outcome('Kafka by Murakami', 10).state == 'cached'
    assert ocean._search_sync_outcome('Kafka', 10, use_cache=False).state == 'ok'
    assert len(calls) == 2


def test_unavailable_catalog_does_not_break_live_search(monkeypatch, tmp_path):
    path = tmp_path / 'corrupt.sqlite3'
    path.write_text('not a database')
    monkeypatch.setattr(source_index, '_path', lambda: path)
    assert source_index.lookup('Kafka') == []
    source_index.remember([book()])  # optional cache writes must not fail a search
