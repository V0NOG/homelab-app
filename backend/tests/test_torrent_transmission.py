from app.services.torrent import transmission as tx


def test_get_info_parses_modern_transmission_transfer_fields(monkeypatch):
    monkeypatch.setattr(tx, "_host", lambda: "127.0.0.1:9091")
    monkeypatch.setattr(tx, "_run", lambda *args: """
NAME
  Id: 27
  Name: Example Anime
  Hash: abcdef1234

TRANSFER
  State: Downloading
  Location: /mnt/media/Downloads/Torrents/_staging/example
  Percent Done: 42%
  ETA: 5 minutes (300 seconds)
  Download Speed: 2.00 MB/s
  Upload Speed: 12 KB/s
  Have: 5.04 GB (5.04 GB verified)
  Total size: 12.00 GB (12.00 GB wanted)
  Downloaded: 5.04 GB
""")

    info = tx.get_info_sync(27)

    assert info["percent"] == 42.0
    assert info["state"] == "downloading"
    assert info["rate_download_kib"] == 2048.0
    assert info["rate_upload_kib"] == 12.0
    assert info["eta"] == "5m"
    assert info["eta_seconds"] == 300
    assert info["size_bytes"] == int(12.0 * 1024**3)
    assert info["downloaded_bytes"] == int(5.04 * 1024**3)
    assert info["remaining_bytes"] == info["size_bytes"] - info["downloaded_bytes"]


def test_get_info_computes_eta_when_transmission_reports_unknown(monkeypatch):
    monkeypatch.setattr(tx, "_host", lambda: "127.0.0.1:9091")
    monkeypatch.setattr(tx, "_run", lambda *args: """
NAME
  Id: 28
  Name: Fallback ETA
  Hash: fedcba4321

TRANSFER
  State: Downloading
  Percent Done: 50%
  ETA: Unknown
  Download Speed: 4 MB/s
  Total size: 8 GB (8 GB wanted)
  Downloaded: 4 GB
""")

    info = tx.get_info_sync(28)

    assert info["eta_seconds"] == 1024
    assert info["eta"] == "17m"
    assert info["remaining_bytes"] == 4 * 1024**3


def test_get_info_keeps_have_bytes_when_downloaded_is_none(monkeypatch):
    monkeypatch.setattr(tx, "_host", lambda: "127.0.0.1:9091")
    monkeypatch.setattr(tx, "_run", lambda *args: """
NAME
  Id: 28
  Name: Rechecking Anime
  Hash: fedcba4321

TRANSFER
  State: Verifying (38%)
  Percent Done: 38.4%
  ETA: 0 seconds (0 seconds)
  Download Speed: 0 B/s
  Have: 4.02 GB (4.02 GB verified)
  Total size: 10.46 GB (10.46 GB wanted)
  Downloaded: None
""")

    info = tx.get_info_sync(28)

    assert info["state"] == "verifying (38%)"
    assert info["percent"] == 38.4
    assert info["eta"] is None
    assert info["downloaded_bytes"] == int(4.02 * 1024**3)
    assert info["remaining_bytes"] == info["size_bytes"] - info["downloaded_bytes"]
