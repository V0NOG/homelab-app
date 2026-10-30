import json
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
MOBILE = ROOT / "mobile"


def test_health_identifies_pimedia_for_the_app():
    from fastapi import FastAPI
    from app.routers import services
    app = FastAPI()
    app.include_router(services.router)
    assert TestClient(app).get("/health").json() == {"status": "ok", "app": "pimedia"}


def test_homeport_android_shell_can_reach_lan_servers():
    config = json.loads((MOBILE / "capacitor.config.json").read_text())
    assert config["appId"] == "com.v0nog.homeport" and config["appName"] == "Homeport"
    assert config["server"]["cleartext"] is True and config["server"]["allowNavigation"] == ["*"]
    assert "Homeport/" in config["appendUserAgent"]
    manifest = (MOBILE / "android" / "app" / "src" / "main" / "AndroidManifest.xml").read_text()
    assert 'android:usesCleartextTraffic="true"' in manifest and "android.permission.CAMERA" in manifest
    gradle = (MOBILE / "android" / "app" / "build.gradle").read_text()
    # Release signing comes from the environment only; no keystore in the repo.
    assert 'System.getenv("HOMEPORT_KEYSTORE")' in gradle
    assert not list(MOBILE.rglob("*.jks")) and not list(MOBILE.rglob("*.keystore"))


def test_connect_screen_checks_the_server_before_opening_it():
    js = (MOBILE / "www" / "app.js").read_text()
    assert "/health" in js and "data.app !== 'pimedia'" in js
    assert "params.has('switch')" in js


def test_pimedia_offers_the_apps_page_and_never_caches_the_apk():
    html = (ROOT / "frontend" / "index.html").read_text()
    assert "section==='apps'" in html and 'href="/downloads/homeport.apk"' in html
    assert "https://localhost/?switch=1" in html
    sw = (ROOT / "frontend" / "sw.js").read_text()
    assert "url.pathname.startsWith('/downloads/')" in sw
    assert (ROOT / "frontend" / "vendor" / "qrcode-generator-2.0.4.js").exists()
