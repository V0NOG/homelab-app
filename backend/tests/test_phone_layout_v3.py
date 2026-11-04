"""The v3 phone layout ships as three static files wired into the shell."""
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[2] / "frontend"


def test_phone_layout_assets_are_loaded_and_cached():
    html = (FRONTEND / "index.html").read_text(encoding="utf-8")
    sw = (FRONTEND / "sw.js").read_text(encoding="utf-8")
    for asset in ("/js/phone/pm3-icons.js", "/js/phone/pm3.js"):
        assert asset in html
        assert f"'{asset}'" in sw
    assert "'/css/pm3.css'" in sw
    assert (FRONTEND / "css" / "pm3.css").is_file()


def test_phone_layout_is_phone_only_and_isolated():
    js = (FRONTEND / "js" / "phone" / "pm3.js").read_text(encoding="utf-8")
    css = (FRONTEND / "css" / "pm3.css").read_text(encoding="utf-8")
    assert "max-width: 700px" in js
    assert "attachShadow" in js
    assert ":host" in css
    # No external font host: the app CSP only allows same-origin fonts.
    assert "fonts.googleapis" not in css and "Roboto Flex" not in css
