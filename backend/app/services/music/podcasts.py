"""Apple chart/search metadata and on-demand public podcast RSS playback."""

import asyncio
import hashlib
import json
import os
import tempfile
from threading import Lock
import re
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from xml.etree import ElementTree
from html.parser import HTMLParser

import httpx

from app.config import get_settings
from app.services import net_safety

APPLE = "https://itunes.apple.com"
CHART = "https://rss.marketingtools.apple.com/api/v2/us/podcasts/top/100/podcasts.json"
ITUNES = "{http://www.itunes.com/dtds/podcast-1.0.dtd}"
MEDIA = "{http://search.yahoo.com/mrss/}"
ART_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}
ART_MAX_BYTES = 8 * 1024 * 1024
_cache = OrderedDict()
_metadata_slots = asyncio.Semaphore(6)
_artwork_slots = asyncio.Semaphore(8)
_library_lock = Lock()


def _cached(key):
    entry = _cache.get(key)
    if entry and entry[0] > time.monotonic():
        return entry[1]
    return None


def _remember(key, value, ttl):
    _cache[key] = (time.monotonic() + ttl, value)
    _cache.move_to_end(key)
    if len(_cache) > 256:
        _cache.popitem(last=False)
    return value


def _artwork(value, *, allow_http=False):
    url = str(value or "")
    if not url.startswith(("https://", "http://") if allow_http else "https://"):
        return ""
    try:
        host = httpx.URL(url).host
    except httpx.InvalidURL:
        return ""
    if host.endswith(".mzstatic.com"):
        return re.sub(r"/[0-9]+x[0-9]+bb(?=\.[a-z]+(?:$|\?))", "/1200x1200bb", url)
    return url


def _rss_artwork(element):
    image = element.find(f"{ITUNES}image")
    thumbnail = element.find(f"{MEDIA}thumbnail")
    return (_artwork(image.get("href") if image is not None else None, allow_http=True)
            or _artwork(thumbnail.get("url") if thumbnail is not None else None, allow_http=True)
            or _artwork(element.findtext("image/url"), allow_http=True))


def _show(row):
    ident = str(row.get("collectionId") or row.get("id") or "")
    title = row.get("collectionName") or row.get("name")
    if not title or not re.fullmatch(r"[0-9]{1,16}", ident):
        return None
    artwork = _artwork(row.get("artworkUrl600") or row.get("artworkUrl100"))
    return {
        "id": ident,
        "title": str(title)[:300],
        "author": str(row.get("artistName") or "")[:200],
        "artwork": artwork,
    }


async def _apple_json(url, *, timeout=7, **params):
    async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
        response = await client.get(url, params=params)
        response.raise_for_status()
        return response.json()


async def _chart_rows():
    try:
        payload = await _apple_json(CHART, timeout=5)
        rows = payload.get("feed", {}).get("results", [])
        if rows:
            return rows
    except (httpx.HTTPError, ValueError):
        pass

    payload = await _apple_json(f"{APPLE}/us/rss/toppodcasts/limit=100/json", timeout=5)
    rows = payload.get("feed", {}).get("entry", [])
    return [
        {
            "id": row.get("id", {}).get("attributes", {}).get("im:id"),
            "name": row.get("im:name", {}).get("label"),
            "artistName": row.get("im:artist", {}).get("label"),
            "artworkUrl100": (row.get("im:image") or [{}])[-1].get("label"),
        }
        for row in rows
    ]


async def discover(query):
    key = ("discover", query.casefold())
    async with _metadata_slots:
        cached = _cached(key)
        if cached is not None:
            return cached
        if query:
            payload = await _apple_json(f"{APPLE}/search", term=query, media="podcast", entity="podcast", limit=60)
            rows = [row for row in payload.get("results", []) if row.get("feedUrl")]
        else:
            rows = await _chart_rows()
        shows = [show for row in rows if (show := _show(row))]
        return _remember(key, list({show["id"]: show for show in shows}.values()), 1800 if query else 3600)


async def _public_address(url):
    if url.scheme not in {"http", "https"} or not url.host or url.userinfo:
        raise ValueError("Invalid podcast URL")
    port = 443 if url.scheme == "https" else 80
    if url.port and url.port != port:
        raise ValueError("Invalid podcast port")
    records = await asyncio.to_thread(net_safety._resolve, url.host, port)
    addresses = list(dict.fromkeys(info[4][0] for info in records))
    if not addresses or not all(net_safety._ip_is_public(address) for address in addresses):
        raise ValueError("Podcast host must be public")
    return addresses


@asynccontextmanager
async def public_stream(url, *, method="GET", headers=None):
    """Validate each redirect and connect to a validated IP with the original TLS hostname."""
    target = httpx.URL(url)
    for _ in range(7):
        addresses = await _public_address(target)
        async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
            for address in addresses[:4]:
                request = client.build_request(
                    method, target.copy_with(host=address),
                    headers={"Host": target.host, "Accept-Encoding": "identity", **(headers or {})},
                    extensions={"sni_hostname": target.host},
                )
                try:
                    response = await client.send(request, stream=True)
                    break
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    continue
            else:
                raise httpx.ConnectError("Podcast host unavailable")
            try:
                if response.is_redirect and response.headers.get("location"):
                    target = target.join(response.headers["location"])
                    continue
                yield response
                return
            finally:
                await response.aclose()
    raise ValueError("Too many podcast redirects")


async def load_artwork(url):
    """Fetch a bounded raster image from a known podcast feed or catalogue."""
    if not url:
        return None
    try:
        async with _artwork_slots, asyncio.timeout(10), public_stream(url) as response:
            image_type = response.headers.get("content-type", "").split(";", 1)[0].lower()
            if response.status_code != 200 or image_type not in ART_TYPES:
                return None
            image = bytearray()
            async for chunk in response.aiter_bytes():
                image.extend(chunk)
                if len(image) > ART_MAX_BYTES:
                    return None
            return (bytes(image), image_type) if image else None
    except (httpx.HTTPError, OSError, ValueError):
        return None


class _EpisodeNotes(HTMLParser):
    """Publisher HTML becomes bounded plain text, never executable markup."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden += 1
        if not self.hidden and tag in {"p", "div", "br", "li", "h1", "h2", "h3"}:
            self.parts.append("\n" + ("• " if tag == "li" else ""))

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.hidden = max(0, self.hidden - 1)
        elif not self.hidden and tag in {"p", "div", "li", "h1", "h2", "h3"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def episode_notes(value):
    parser = _EpisodeNotes()
    parser.feed(value[:60000])
    lines = [re.sub(r"[\t\r \xa0]+", " ", line).strip() for line in "".join(parser.parts).split("\n")]
    return "\n\n".join(line for line in lines if line)[:12000].strip()


def parse_feed(data, *, show=None):
    document = data.decode("utf-8-sig")
    if "<!DOCTYPE" in document or "<!ENTITY" in document:
        raise ValueError("Unsupported RSS document")
    channel = ElementTree.fromstring(document).find("channel")
    if channel is None:
        raise ValueError("Podcast RSS feed unavailable")
    if show is not None:
        show["artwork"] = show["artwork"] or _rss_artwork(channel)
    episodes = {}
    for item in channel.iterfind("item"):
        enclosure = item.find("enclosure")
        title = (item.findtext("title") or "").strip()
        if enclosure is None or not title or not enclosure.get("type", "").lower().startswith("audio/"):
            continue
        url = enclosure.get("url", "")
        if not url.startswith(("https://", "http://")) or len(url) > 4096:
            continue
        guid = (item.findtext("guid") or "").strip() or url
        ident = hashlib.sha256(guid.encode()).hexdigest()[:32]
        episodes.setdefault(ident, {
            "id": ident, "title": title[:400], "published": (item.findtext("pubDate") or "")[:100],
            "duration": (item.findtext(f"{ITUNES}duration") or "")[:20],
            "artwork": _rss_artwork(item), "url": url,
            "description": episode_notes(item.findtext("{http://purl.org/rss/1.0/modules/content/}encoded")
                                         or item.findtext("description") or item.findtext(f"{ITUNES}summary") or ""),
        })
    return episodes


async def load_show(show_id):
    key = ("show", show_id)
    async with _metadata_slots:
        cached = _cached(key)
        if cached is not None:
            return cached
        async with asyncio.timeout(20):
            data = await _apple_json(f"{APPLE}/lookup", id=show_id, entity="podcast", country="us")
            row = next((row for row in data.get("results", []) if str(row.get("collectionId")) == show_id), {})
            show = _show(row)
            if not show or not row.get("feedUrl"):
                raise LookupError("This show has no public RSS feed")
            async with public_stream(row["feedUrl"]) as response:
                response.raise_for_status()
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                    if len(data) > 24 * 1024 * 1024:
                        raise ValueError("Podcast feed is too large")
            return _remember(key, (show, parse_feed(data, show=show)), 1200)

def _library_path(owner):
    return get_settings().app_user_data_dir / "podcasts" / f"{owner}.json"


def library(owner):
    try:
        return json.loads(_library_path(owner).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"following": {}, "saved": {}, "favorites": {}}


def set_library_item(owner, collection, key, item):
    with _library_lock:
        data = library(owner)
        entries = data[collection]
        if item is None:
            entries.pop(key, None)
        else:
            entries[key] = item
        path = _library_path(owner)
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
            try:
                json.dump(data, tmp, ensure_ascii=False)
                tmp.close()
                os.replace(tmp.name, path)
            finally:
                if os.path.exists(tmp.name):
                    os.unlink(tmp.name)
    return data
