"""Mobile library contract: user isolation, pagination, errors and ranged playback."""
import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import deps
from app.routers import services
from app.services.media import jellyfin


@pytest.fixture
def upstream(monkeypatch):
    requests = []
    settings = SimpleNamespace(jellyfin_url='http://jellyfin:8096', jellyfin_api_key='test-upstream-key')
    monkeypatch.setattr(jellyfin, 'get_settings', lambda: settings)
    monkeypatch.setattr(services, 'get_settings', lambda: settings)
    state = {'status': 200, 'type': 'Movie'}

    class Video(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'video'

    async def respond(request):
        requests.append(request)
        if request.url.path.startswith('/Videos/'):
            return httpx.Response(206, headers={'content-type': 'video/mp4', 'content-range': 'bytes 0-4/5', 'content-length': '5'}, stream=Video())
        row = {'Id': 'movie-1', 'Name': 'A movie', 'Type': state['type'], 'Path': '/private/movie.mkv', 'MediaSources': [{'Path': 'private'}], 'UserData': {'PlaybackPositionTicks': 123}}
        data = {'Items': [row], 'TotalRecordCount': 121} if request.url.path.endswith('/Items') else row
        return httpx.Response(state['status'], json=data)

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs))
    claims = {'sub': 'viewer', 'jellyfin_id': 'viewer-1', 'role': 'user'}
    verify = lambda token: claims if token == 'test-user-token' else None
    monkeypatch.setattr(deps, 'verify_token', verify)
    monkeypatch.setattr(services, 'verify_token', verify)
    app = FastAPI()
    app.include_router(services.router)
    return TestClient(app), requests, state, claims


AUTH = {'Authorization': 'Bearer test-user-token'}


def test_library_uses_signed_in_user_and_server_pagination(upstream):
    client, requests, _, _ = upstream
    result = client.get('/api/v1/jellyfin/library?kind=tv&start=60&limit=60&sort=title&user_id=another-user', headers=AUTH)
    assert result.status_code == 200
    assert requests[-1].url.path == '/Users/viewer-1/Items'
    assert requests[-1].url.params['StartIndex'] == '60'
    assert requests[-1].url.params['IncludeItemTypes'] == 'Series'
    assert requests[-1].url.params['SortBy'] == 'SortName'
    assert result.json()['total'] == 121
    assert 'Path' not in result.json()['items'][0]
    assert 'MediaSources' not in result.json()['items'][0]
    assert 'test-upstream-key' not in result.text


def test_missing_identity_and_invalid_queries_do_not_fetch(upstream):
    client, requests, _, claims = upstream
    assert client.get('/api/v1/jellyfin/library').status_code == 401
    assert client.get('/api/v1/jellyfin/play/movie-1').status_code == 401
    assert client.get('/api/v1/jellyfin/library?limit=500', headers=AUTH).status_code == 422
    assert client.get('/api/v1/jellyfin/library?kind=invalid', headers=AUTH).status_code == 422
    claims['jellyfin_id'] = ''
    assert client.get('/api/v1/jellyfin/library', headers=AUTH).status_code == 403
    assert requests == []


def test_inaccessible_title_never_starts_stream(upstream):
    client, requests, state, _ = upstream
    state['status'] = 403
    assert client.get('/api/v1/jellyfin/play/movie-1', headers=AUTH).status_code == 404
    assert len(requests) == 1
    assert requests[0].url.path == '/Users/viewer-1/Items/movie-1'


def test_episode_list_is_scoped_and_paginated(upstream):
    client, requests, _, _ = upstream
    result = client.get('/api/v1/jellyfin/library/series-1/episodes?start=120', headers=AUTH)
    assert result.status_code == 200
    assert requests[0].url.path == '/Users/viewer-1/Items/series-1'
    assert requests[1].url.params['ParentId'] == 'series-1'
    assert requests[1].url.params['StartIndex'] == '120'
    assert requests[1].url.params['IncludeItemTypes'] == 'Episode'


def test_video_range_and_cookie_auth(upstream):
    client, requests, _, _ = upstream
    client.cookies.set('hl_preview_token', 'test-user-token')
    result = client.get('/api/v1/jellyfin/play/movie-1', headers={'Range': 'bytes=0-4'})
    assert result.status_code == 206
    assert result.content == b'video'
    assert result.headers['content-range'] == 'bytes 0-4/5'
    assert result.headers['cache-control'] == 'private, no-store'
    assert requests[-1].url.path == '/Videos/movie-1/stream'
    assert requests[-1].headers['Range'] == 'bytes=0-4'
    assert 'test-upstream-key' not in str(result.headers)


@pytest.mark.parametrize('value', ['bytes=-', 'bytes=0-1,4-5', 'other=1-2'])
def test_invalid_range_does_not_fetch_media(upstream, value):
    client, requests, _, _ = upstream
    assert client.get('/api/v1/jellyfin/play/movie-1', headers={**AUTH, 'Range': value}).status_code == 416
    assert not any(r.url.path.startswith('/Videos/') for r in requests)


def test_series_cannot_be_streamed_and_upstream_error_is_clear(upstream):
    client, _, state, _ = upstream
    state['type'] = 'Series'
    assert client.get('/api/v1/jellyfin/play/series-1', headers=AUTH).status_code == 400
    state['status'] = 500
    assert client.get('/api/v1/jellyfin/library', headers=AUTH).status_code == 502
