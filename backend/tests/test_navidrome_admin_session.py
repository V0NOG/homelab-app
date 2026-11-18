import asyncio
from types import SimpleNamespace
from app.services.media import navidrome_admin as admin


def test_bulk_provisioning_reuses_admin_login(monkeypatch):
    settings = SimpleNamespace(navidrome_url='http://navidrome:4533', navidrome_admin_username='service', navidrome_admin_password='private')
    monkeypatch.setattr(admin, 'get_settings', lambda: settings)
    monkeypatch.setattr(admin, '_SESSION', None)
    monkeypatch.setattr(admin, '_SESSION_LOCK', asyncio.Lock())
    calls = []
    async def login(client):
        calls.append(client)
        return {'Authorization': 'Bearer test'}
    monkeypatch.setattr(admin, '_login_uncached', login)
    async def run():
        await asyncio.gather(*(admin._login('client') for _ in range(20)))
        assert len(calls) == 1
        settings.navidrome_admin_password = 'rotated'
        await admin._login('client')
        assert len(calls) == 2
    asyncio.run(run())
