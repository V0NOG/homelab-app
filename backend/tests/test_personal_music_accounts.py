import asyncio
import copy
import json
from pathlib import Path

import pytest

from app import config
from app.auth import navidrome_store
from app.services.media import navidrome as nav, navidrome_admin as admin
from app.services.music import personal_accounts as accounts, personal_library


@pytest.fixture
def music_accounts(monkeypatch, tmp_path):
    for key, value in {
        "MUSIC_PRIVATE_ROOT": tmp_path / "PrivateMusic", "APP_USER_DATA_DIR": tmp_path / "users",
        "FINAL_MUSIC_DIR": tmp_path / "Music", "USER_MEDIA_ROOT": tmp_path / "Music/Users",
        "MUSICREQ_BASE_DIR": tmp_path / "requests", "NAVIDROME_ADMIN_USERNAME": "owner",
        "NAVIDROME_ADMIN_PASSWORD": "ServiceAdminPass123", "NAVIDROME_URL": "http://navidrome:4533",
        "MUSIC_LEGACY_OWNER": "owner",
    }.items():
        monkeypatch.setenv(key, str(value))
    config.get_settings.cache_clear()
    monkeypatch.setattr(accounts, "_lock", asyncio.Lock())
    state = {"libraries": [{"id": 1, "name": "Shared", "path": "/music", "defaultNewUsers": True}],
             "users": [{"id": "admin", "username": "owner", "admin": True}], "passwords": {}, "assigned": {}, "calls": []}
    async def request(method, path, body=None):
        state["calls"].append((method, path))
        if path.startswith("/library"):
            if method == "GET":
                return copy.deepcopy(state["libraries"])
            if method == "PUT":
                state["libraries"] = [copy.deepcopy(body) if row["id"] == body["id"] else row for row in state["libraries"]]
                return body
            if method == "POST":
                assert (tmp_path / "PrivateMusic" / Path(body["path"]).name).is_dir()
                state["libraries"].append({**body, "id": len(state["libraries"]) + 1})
                return state["libraries"][-1]
        if path.endswith("/library"):
            identity = path.split("/")[2]
            if method == "PUT":
                state["assigned"][identity] = body["libraryIds"]
            return [row for row in state["libraries"] if row["id"] in state["assigned"].get(identity, [])]
        raise AssertionError((method, path))
    async def users():
        return copy.deepcopy(state["users"])
    async def create(username, password, is_admin=False):
        assert not is_admin
        assert not any(row.get("defaultNewUsers") for row in state["libraries"])
        user = {"id": "u-" + username, "username": username, "admin": False}
        state["users"].append(user)
        state["passwords"][username] = password
        return user
    async def folders(endpoint, params=None, user=None, password=None, **kwargs):
        identity = next((row["id"] for row in state["users"] if row["username"] == user), None)
        if state["passwords"].get(user) != password:
            return {"status": "failed"}
        return {"status": "ok", "musicFolders": {"musicFolder": [row for row in state["libraries"] if row["id"] in state["assigned"].get(identity, [])]}}
    async def ping(user, password):
        return state["passwords"].get(user) == password
    monkeypatch.setattr(admin, "_request_json", request)
    monkeypatch.setattr(admin, "list_users", users)
    monkeypatch.setattr(admin, "create_user", create)
    monkeypatch.setattr(nav, "_get", folders)
    monkeypatch.setattr(navidrome_store, "_ping", ping)
    nav._PERSONAL_ACCESS.clear()
    yield state, tmp_path
    config.get_settings.cache_clear()


def provision(name="alice", identity="jellyfin-alice", password="AlicePassword123"):
    return asyncio.run(accounts.provision(name, identity, password))


def test_new_user_gets_only_own_library_and_is_linked(music_accounts):
    state, root = music_accounts
    alice = provision()
    bob = provision("bobby", "jellyfin-bobby", "BobbyPassword123")
    assert alice["linked"] and bob["linked"]
    assert state["assigned"][alice["id"]] == [alice["library_id"]]
    assert state["assigned"][bob["id"]] == [bob["library_id"]]
    assert alice["library_id"] != bob["library_id"]
    assert navidrome_store.get_credentials("jellyfin-alice") == ("alice", "AlicePassword123")
    assert (root / "users/jellyfin-alice/navidrome.json").stat().st_mode & 0o777 == 0o600
    assert "AlicePassword123" not in json.dumps(alice)
    assert not list(root.glob("users/*/navidrome_pending.json"))


def test_retries_reuse_library_and_account(music_accounts):
    state, _ = music_accounts
    first = provision()
    assert provision() == first
    assert len(state["users"]) == 2
    assert len(state["libraries"]) == 2


def test_admin_gets_separate_non_admin_listener(music_accounts):
    state, _ = music_accounts
    result = provision("owner", "jellyfin-owner", "AdminPassword123")
    assert result["username"].startswith("owner-atrium-")
    assert next(row for row in state["users"] if row["id"] == result["id"])["admin"] is False
    assert state["users"][0]["admin"] is True
    assert navidrome_store.get_credentials("jellyfin-owner")[0] == result["username"]


def test_partial_setup_recovers_generated_credentials(music_accounts, monkeypatch):
    state, root = music_accounts
    assign = admin.assign_library
    async def failed(*args):
        raise RuntimeError("temporary assignment failure")
    monkeypatch.setattr(admin, "assign_library", failed)
    with pytest.raises(RuntimeError):
        provision("owner", "jellyfin-owner", None)
    assert navidrome_store.get_credentials("jellyfin-owner") is None
    assert (root / "users/jellyfin-owner/navidrome_pending.json").stat().st_mode & 0o777 == 0o600
    monkeypatch.setattr(admin, "assign_library", assign)
    assert provision("owner", "jellyfin-owner", None)["linked"]
    assert len(state["users"]) == 2


def test_existing_account_shared_assignment_is_replaced(music_accounts):
    state, _ = music_accounts
    state["users"].append({"id": "existing", "username": "alice", "admin": False})
    state["passwords"]["alice"] = "AlicePassword123"
    state["assigned"]["existing"] = [1]
    result = provision()
    assert state["assigned"]["existing"] == [result["library_id"]]
    assert 1 not in state["assigned"]["existing"]


def test_library_conflict_does_not_create_or_link_user(music_accounts):
    state, _ = music_accounts
    state["libraries"].append({"id": 2, "name": "Atrium - alice", "path": "/music/other", "defaultNewUsers": False})
    with pytest.raises(ValueError, match="conflict"):
        provision()
    assert len(state["users"]) == 1
    assert navidrome_store.get_credentials("jellyfin-alice") is None


def test_migration_preserves_originals_and_does_not_restore_deleted_songs(music_accounts):
    _, root = music_accounts
    original = root / "Music/Old.mp3"
    original.parent.mkdir()
    original.write_bytes(b"music")
    owner = provision("owner", "jellyfin-owner", "OwnerPassword123")
    provision()
    assert accounts._migrate_legacy("alice", "alice") == 0
    assert accounts._migrate_legacy("owner", owner["username"]) == 1
    copy = next(personal_library.folder_for(owner["username"]).glob("*.mp3"))
    assert copy.read_bytes() == original.read_bytes()
    copy.unlink()
    assert accounts._migrate_legacy("owner", owner["username"]) == 0
    assert original.exists() and not copy.exists()


def test_safe_folder_names_support_email_usernames(music_accounts):
    _, root = music_accounts
    folder = personal_library.folder_for("user@example.com")
    assert folder.parent == root / "PrivateMusic"
    assert folder == personal_library.folder_for("USER@example.com")
    for name in ("../alice", "_recordings/other", "", "../../secret"):
        with pytest.raises(ValueError):
            personal_library.folder_for(name)


def test_generated_listener_password_survives_jellyfin_login(music_accounts):
    provision('alice', 'jellyfin-alice', None)
    saved = navidrome_store.get_credentials('jellyfin-alice')
    assert provision('alice', 'jellyfin-alice', 'DifferentPrimaryPassword')['linked']
    assert navidrome_store.get_credentials('jellyfin-alice') == saved


def test_owner_playlist_is_copied_to_personal_song_ids_once(music_accounts, monkeypatch):
    state, root = music_accounts
    account = provision('owner', 'jellyfin-owner', None)
    source = root / 'Music' / 'Track.mp3'
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_bytes(b'audio')
    accounts._migrate_legacy('owner', account['username'])
    async def users(): return [{'Name': 'owner', 'Id': 'jellyfin-owner'}]
    monkeypatch.setattr(accounts.jellyfin, 'get_jellyfin_users', users)
    calls = []
    async def native(method, endpoint, body=None):
        assert endpoint.startswith('/song?')
        return [{'id': 'old', 'libraryPath': '/music', 'libraryId': 1, 'path': 'Track.mp3'},
                {'id': 'new', 'libraryId': account['library_id'], 'path': 'Track.mp3'}]
    async def subsonic(endpoint, params=None, user=None, password=None, **kwargs):
        if 'getScanStatus' in endpoint: return {'status': 'ok', 'scanStatus': {'scanning': False}}
        if 'getPlaylists' in endpoint:
            return {'status': 'ok', 'playlists': {'playlist': [{'id': 'original', 'name': 'Favourites', 'owner': 'owner'}] if user == 'owner' else []}}
        if 'getPlaylist' in endpoint:
            return {'status': 'ok', 'playlist': {'entry': [{'id': 'old'}]}}
        if 'createPlaylist' in endpoint:
            calls.append(params)
            assert user == account['username'] and params['songId'] == ['new']
            return {'status': 'ok', 'playlist': {'id': 'copied'}}
        raise AssertionError(endpoint)
    monkeypatch.setattr(admin, '_request_json', native)
    monkeypatch.setattr(nav, '_get', subsonic)
    asyncio.run(accounts._migrate_owner_playlists(account))
    asyncio.run(accounts._migrate_owner_playlists(account))
    assert len(calls) == 1
    assert source.exists()


def test_offline_ids_follow_only_the_callers_migrated_files(music_accounts, monkeypatch):
    state, root = music_accounts
    account = provision('owner', 'jellyfin-owner', None)
    source = root / 'Music' / 'Track.mp3'
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_bytes(b'audio')
    accounts._migrate_legacy('owner', account['username'])
    async def native(*args):
        return [{'id': 'old', 'libraryPath': '/music', 'path': 'Track.mp3'},
                {'id': 'new', 'libraryPath': '/music-private/' + account['username'], 'path': 'Track.mp3'},
                {'id': 'other', 'libraryPath': '/music-private/alice', 'path': 'Track.mp3'}]
    monkeypatch.setattr(admin, '_request_json', native)
    assert asyncio.run(accounts.migrated_song_ids(account['username'], ['old'])) == {'old': 'new'}
    assert asyncio.run(accounts.migrated_song_ids('alice', ['old'])) == {}
