import asyncio

from app.services.music import radio


def test_interleave_starts_with_new_and_alternates():
    lib = [{"id": "a", "kind": "library"}, {"id": "b", "kind": "library"}]
    new = [{"id": "x", "kind": "new"}, {"id": "y", "kind": "new"}, {"id": "z", "kind": "new"}]
    out = radio.interleave(lib, new, 10)
    assert [row["id"] for row in out] == ["x", "a", "y", "b", "z"]
    assert len(radio.interleave(lib, new, 3)) == 3


def test_new_only_mode_never_returns_library_songs(monkeypatch):
    async def fake_new(claims, **kwargs):
        return [{"kind": "new", "recommendationId": "r1", "title": "T", "artist": "A", "preview": {"url": "u"}}]

    async def fake_similar(*args, **kwargs):  # must not be called in "new" mode
        raise AssertionError("library radio used in new-only mode")

    monkeypatch.setattr(radio, "_new_songs", fake_new)
    monkeypatch.setattr(radio.autoplay, "similar_songs", fake_similar)
    payload = asyncio.run(radio.build({"sub": "u"}, title="Song", artist="Artist", mode="new"))
    assert payload["mode"] == "new"
    assert [row["kind"] for row in payload["items"]] == ["new"]


def test_mix_mode_includes_library_and_new(monkeypatch):
    async def fake_new(claims, **kwargs):
        return [{"kind": "new", "recommendationId": "r1"}]

    async def fake_similar(*args, **kwargs):
        return {"seed": None, "items": [{"id": "s1", "title": "L"}]}

    monkeypatch.setattr(radio, "_new_songs", fake_new)
    monkeypatch.setattr(radio.autoplay, "similar_songs", fake_similar)
    payload = asyncio.run(radio.build({"sub": "u"}, song_id="s0", title="Song", artist="Artist", mode="bogus"))
    assert payload["mode"] == "mix"
    assert [row["kind"] for row in payload["items"]] == ["new", "library"]
