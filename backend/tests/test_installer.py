import os
import stat
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
INSTALL = ROOT / "ops" / "install" / "install.sh"


def _run(tmp_path, *args):
    fakebin = tmp_path / "bin"
    fakebin.mkdir(exist_ok=True)
    docker = fakebin / "docker"
    docker.write_text('#!/bin/sh\ncase "$1" in version) echo 27.0;; esac\nexit 0\n')
    docker.chmod(0o755)
    env = {**os.environ, "PATH": f"{fakebin}:{os.environ['PATH']}"}
    env.pop("PIMEDIA_HOME", None)
    return subprocess.run(["bash", str(INSTALL), "--yes", "--no-start", "--dir", str(tmp_path / "pm"), *args],
                          env=env, capture_output=True, text=True, timeout=60)


def _env(tmp_path):
    lines = (tmp_path / "pm" / ".env").read_text().splitlines()
    return dict(line.split("=", 1) for line in lines if "=" in line and not line.startswith("#"))


@pytest.mark.skipif(not INSTALL.exists(), reason="installer missing")
def test_installer_writes_private_settings_and_asks_for_the_wizard(tmp_path):
    res = _run(tmp_path, "--existing", "navidrome")
    assert res.returncode == 0, res.stderr
    env = _env(tmp_path)
    assert len(env["JWT_SECRET"]) == 64 and len(env["TORRENT_API_KEY"]) == 32
    assert env["COMPOSE_PROFILES"] == "jellyfin,audiobookshelf,transmission"
    assert env["JELLYFIN_URL"] == "http://jellyfin:8096" and "NAVIDROME_URL" not in env
    assert stat.S_IMODE((tmp_path / "pm" / ".env").stat().st_mode) == 0o600
    assert (tmp_path / "pm" / "appdata" / "pimedia" / "user_data" / "_system" / "setup_pending").exists()
    for folder in ("Movies", "TV", "Music", "Audiobooks", "Books", "Downloads/Torrents/_staging"):
        assert (tmp_path / "pm" / "media" / folder).is_dir()
    # Secrets never go to the terminal.
    assert env["JWT_SECRET"] not in res.stdout + res.stderr


def test_rerunning_keeps_secrets_choices_and_hand_added_settings(tmp_path):
    assert _run(tmp_path, "--existing", "jellyfin").returncode == 0
    first = _env(tmp_path)
    with open(tmp_path / "pm" / ".env", "a") as fh:
        fh.write("TMDB_API_KEY=mine\n")
    for _ in range(2):
        assert _run(tmp_path).returncode == 0
    again = _env(tmp_path)
    assert again["JWT_SECRET"] == first["JWT_SECRET"]
    assert again["TRANSMISSION_PASSWORD"] == first["TRANSMISSION_PASSWORD"]
    assert again["PIMEDIA_EXISTING"] == "jellyfin" and "JELLYFIN_URL" not in again
    assert again["TMDB_API_KEY"] == "mine"


def test_finished_setup_is_not_reopened_by_a_rerun(tmp_path):
    assert _run(tmp_path).returncode == 0
    system = tmp_path / "pm" / "appdata" / "pimedia" / "user_data" / "_system"
    (system / "setup_pending").unlink()
    (system / "setup_complete").write_text("1\n")
    assert _run(tmp_path).returncode == 0
    assert not (system / "setup_pending").exists()


def test_installer_from_the_image_bundle_keeps_a_copy_with_the_install(tmp_path):
    bundle = tmp_path / "bundle"
    bundle.mkdir()
    for name in ("install.sh", "docker-compose.yml", "README.md"):
        (bundle / name).write_bytes((INSTALL.parent / name).read_bytes())
    fakebin = tmp_path / "bin"
    fakebin.mkdir()
    (fakebin / "docker").write_text('#!/bin/sh\ncase "$1" in version) echo 27.0;; esac\nexit 0\n')
    (fakebin / "docker").chmod(0o755)
    env = {**os.environ, "PATH": f"{fakebin}:{os.environ['PATH']}"}
    res = subprocess.run(["bash", str(bundle / "install.sh"), "--yes", "--no-start", "--dir", str(tmp_path / "pm")],
                         env=env, capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    assert (tmp_path / "pm" / "install.sh").exists() and (tmp_path / "pm" / "docker-compose.yml").exists()
    assert str(tmp_path / "pm" / "docker-compose.yml") in res.stdout
    # The image bundle can't build from source.
    res = subprocess.run(["bash", str(bundle / "install.sh"), "--yes", "--no-start", "--build", "--dir", str(tmp_path / "pm")],
                         env=env, capture_output=True, text=True, timeout=60)
    assert res.returncode != 0 and "source" in res.stderr


def test_compose_uses_the_published_image_and_the_build_file_builds():
    yaml = pytest.importorskip("yaml")
    compose = yaml.safe_load((INSTALL.parent / "docker-compose.yml").read_text())
    assert compose["services"]["pimedia"]["image"].startswith("${PIMEDIA_IMAGE:-ghcr.io/v0nog/pimedia")
    assert "build" not in compose["services"]["pimedia"]
    build = yaml.safe_load((INSTALL.parent / "docker-compose.build.yml").read_text())
    assert build["services"]["pimedia"]["build"]["dockerfile"] == "ops/pimedia/Dockerfile"
    dockerfile = (ROOT / "ops" / "pimedia" / "Dockerfile").read_text()
    assert "/usr/local/bin/installer" in dockerfile and "COPY ops/install/install.sh" in dockerfile
