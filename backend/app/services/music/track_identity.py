"""Track identity normalization — ported from helper/track_identity.py."""
from __future__ import annotations
import re
import unicodedata

_NOISE_PATTERNS: list[tuple[re.Pattern, str]] = [
    (re.compile(
        r'[\(\[]\s*(?:'
        r'official\s+(?:music\s+)?(?:audio(?:\s+stream)?|video|lyric(?:s)?(?:\s+video)?|visuali[sz]er?|clip|hd|4k)|'
        r'official\s+(?:audio|video)|(?:music\s+)?(?:audio|video)\s+(?:official)|official|'
        r'lyrics?\s*(?:video)?|lyric\s*video|visuali[sz]er?|hd\s*(?:audio|video)?|4k\s*(?:audio|video)?|'
        r'\bHQ\b|\baudio\b|\bvideo\b|color\s*coded\s*(?:lyrics?|video)?|'
        r'remaster(?:ed)?(?:\s+\d{4})?|remastered\s+version|'
        r'remastered\s*[-–]?\s*featured\s+in\s+[^\)\]]*|featured?\s+in\s+[^\)\]]*|'
        r'from\s+(?:the\s+)?(?:movie|film|album|soundtrack|series|show|vault)[^\)\]]*|'
        r'from\s+["\'“”][^\)\]]*["\'”’][^\)\]]*|'
        r'full\s+(?:song|album|version)|extended\s+version|radio\s+edit|'
        r'original\s+(?:mix|version)|(?:explicit|clean)\s*(?:version)?|'
        r'feat\.?\s*[^\)\]]*|ft\.?\s*[^\)\]]*|'
        r'live(?:\s+at\s+[^\)\]]*)?|acoustic(?:\s+version)?|'
        r'(?:bonus\s+)?demo|(?:bonus\s+)?track|topic|'
        r'auto-generated\s+by\s+youtube|provided\s+to\s+youtube|'
        r'with\s+lyrics|\d{4}\s+remaster(?:ed)?|mp3|m4a|flac|320\s*kbps|192\s*kbps'
        r')\s*[\)\]]', re.IGNORECASE), ''),
    (re.compile(
        r'\s*[-–|]\s*(?:official\s+(?:music\s+)?(?:audio(?:\s+stream)?|video|lyric(?:s)?|visuali[sz]er?)|'
        r'official\s+(?:audio|video)|official|hq!?|hd!?|4k!?|lyrics?|color\s*coded\s*(?:lyrics?|video)?)\s*$',
        re.IGNORECASE), ''),
    (re.compile(r'\s*[-–|]\s*(?:hq|hd|4k)\s*!?\s*$', re.IGNORECASE), ''),
    (re.compile(r'\s*-\s*Topic\s*$', re.IGNORECASE), ''),
    (re.compile(r'Provided to YouTube by\s+[^\n]+', re.IGNORECASE), ''),
    (re.compile(r'\s*[｜|]\s*(?:official\s+(?:music\s+)?(?:video|audio|lyric(?:s)?(?:\s+video)?)|official)\s*(?=[｜|]|$)', re.IGNORECASE), ''),
    (re.compile(r'^\s*\[(?:mp3|flac|hq|hd|4k|320kbps|192kbps)\]\s*', re.IGNORECASE), ''),
    (re.compile(r'\s*\[(?:mp3|flac|hq|hd|4k|320kbps|192kbps)\]\s*$', re.IGNORECASE), ''),
]
_VERSION_RE = re.compile(
    r'[\(\[]\s*(remaster(?:ed)?(?:\s+\d{4})?|\d{4}\s+remaster(?:ed)?|remastered\s+version|'
    r'extended\s+(?:version|mix)|radio\s+edit|original\s+(?:mix|version)|'
    r'acoustic(?:\s+version)?|live(?:\s+at\s+[^\(\)\[\]]*)?|(?:explicit|clean)\s*(?:version)?'
    r')\s*[\)\]]', re.IGNORECASE)
_FEAT_RE = re.compile(r'[\(\[]\s*(?:feat(?:uring)?|ft)\.?\s+([^\)\]]+)\s*[\)\]]', re.IGNORECASE)
_NA_PREFIX_RE = re.compile(r'^(?:NA|N/A|Unknown)\s*-\s*', re.IGNORECASE)


def _unicode_normalize(s: str) -> str:
    s = unicodedata.normalize('NFD', s)
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return unicodedata.normalize('NFC', s)


def clean_youtube_title(raw: str) -> str:
    s = (raw or '').strip()
    if not s:
        return s
    s = _FEAT_RE.sub('', s)
    for pattern, replacement in _NOISE_PATTERNS:
        s = pattern.sub(replacement, s)
    s = re.sub(r'\s*-\s*$', '', s)
    s = re.sub(r'^\s*-\s*', '', s)
    s = re.sub(r'\s{2,}', ' ', s)
    s = re.sub(r'\s*\b(Official|Audio|Video|Music|HQ|HD|4K|Lyric|Lyrics|Visualizer|Topic)(\s+(Official|Audio|Video|Music|HQ|HD|4K|Lyric|Lyrics))*\b\s*!?\s*$', '', s, flags=re.I)
    return re.sub(r'\s{2,}', ' ', s).strip(' -–|!')


def _normalize_token(s: str) -> str:
    s = _unicode_normalize(s.lower())
    return re.sub(r'\s+', ' ', re.sub(r'[^\w\s]', ' ', s)).strip()


def known_album(value: str) -> str:
    album = (value or "").strip()
    return "" if _normalize_token(album) == "unknown album" else album


def _split_artist_title(raw: str) -> tuple[str, str]:
    for sep in (' - ', ' – ', ' — '):
        if sep in raw:
            a, t = raw.split(sep, 1)
            a, t = a.strip(), t.strip()
            if a.lower() not in ('na', 'n/a', 'unknown', ''):
                return a, t
    return '', raw.strip()


def strip_matching_artist_prefix(title: str, artist: str) -> str:
    """Remove a redundant artist prefix while preserving the rest of the title."""
    def key(value: str) -> str:
        value = unicodedata.normalize("NFKC", value).casefold()
        return " ".join(value.replace("’", "").replace("'", "").split())

    prefix, rest = _split_artist_title(title)
    return rest if rest and prefix and key(prefix) == key(artist) else title


def canonicalize(artist: str = '', title: str = '', raw: str = '') -> dict:
    wa = _NA_PREFIX_RE.sub('', (artist or '').strip())
    wt = _NA_PREFIX_RE.sub('', (title or '').strip())
    wr = (raw or '').strip()
    if wr and not (wa or wt):
        wa, wt = _split_artist_title(wr)
    if not wt and wr:
        wt = _NA_PREFIX_RE.sub('', wr)

    clean_t = clean_youtube_title(wt) or wt
    clean_a = clean_youtube_title(wa)
    vm = _VERSION_RE.search(wt)
    canon_version = vm.group(1).lower().strip() if vm else ''

    ca = _normalize_token(clean_a)
    ct = _normalize_token(clean_t)
    if ca in ('na', 'n a', 'n/a', 'unknown'):
        ca = ''

    if ca and ct:
        key = f"{ca}|||{ct}" + (f"|||{canon_version}" if canon_version else '')
    elif ct:
        key = f"|||{ct}" + (f"|||{canon_version}" if canon_version else '')
    else:
        key = ''

    return {
        'canonical_artist': ca, 'canonical_title': ct,
        'canonical_version': canon_version, 'canonical_track_key': key,
        'clean_title': clean_t, 'clean_artist': clean_a,
    }
