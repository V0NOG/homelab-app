import asyncio
import json
from types import SimpleNamespace

from app.routers import services
from app.services.media import navidrome as nav


def test_offline_check_distinguishes_missing_from_failed_requests(monkeypatch):
    monkeypatch.setattr(services, 'require_auth', lambda req: {'sub': 'listener'})
    async def credentials(claims): return 'listener', 'private'
    async def get(path, params=None, **kwargs):
        assert kwargs['user'] == 'listener'
        if 'getScanStatus' in path: return {'status': 'ok', 'scanStatus': {'scanning': False}}
        ident = params['id']
        if ident == 'missing': return {'status': 'failed', 'error': {'code': 70}}
        if ident == 'auth-failure': return {'status': 'failed', 'error': {'code': 40}}
        if ident == 'network': return {}
        return {'status': 'ok', 'song': {'id': ident, 'title': 'DARE', 'album': 'Demon Days'}}
    async def body(): return {'ids': ['exists', 'missing', 'auth-failure', 'network']}
    monkeypatch.setattr(nav, 'viewer_credentials', credentials)
    monkeypatch.setattr(nav, '_get', get)
    result = asyncio.run(services.navidrome_offline_check(SimpleNamespace(json=body)))
    assert result['missing'] == ['missing']
    assert [row['id'] for row in result['items']] == ['exists']


def test_offline_cleanup_waits_for_completed_scan(monkeypatch):
    monkeypatch.setattr(services, 'require_auth', lambda req: {})
    async def credentials(claims): return 'listener', 'private'
    async def get(path, **kwargs): return {'status': 'ok', 'scanStatus': {'scanning': True}}
    async def body(): return {'ids': ['song']}
    monkeypatch.setattr(nav, 'viewer_credentials', credentials)
    monkeypatch.setattr(nav, '_get', get)
    assert asyncio.run(services.navidrome_offline_check(SimpleNamespace(json=body)))['deferred']
