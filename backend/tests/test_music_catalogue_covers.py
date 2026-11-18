import asyncio
import pytest
from fastapi import HTTPException
from starlette.requests import Request
from app.routers import services
from app.services.music import hires_art

def request():
    return Request({'type':'http','headers':[],'method':'GET','path':'/api/v1/navidrome/cover/_hd','query_string':b''})

@pytest.fixture(autouse=True)
def signed_in(monkeypatch):
    monkeypatch.setattr(services,'_require_image_auth',lambda req:{'jellyfin_id':'test-user'})

def test_small_catalogue_cover_precedes_embedded_image(monkeypatch):
    calls=[]
    async def art(*args,**kwargs):calls.append((args,kwargs));return b'catalogue-cover','image/jpeg'
    monkeypatch.setattr(hires_art,'album_art',art)
    result=asyncio.run(services.navidrome_cover_hd(request(),artist='Test Artist',title='Song',album='Album',id='old-cover',size='small'))
    assert result.body==b'catalogue-cover'
    assert calls==[(('Test Artist','Song','Album','small'),{'wait':2})]
    assert result.headers['content-type']=='image/jpeg'

def test_pending_small_cover_is_retryable_not_cached_as_embedded(monkeypatch):
    async def art(*args,**kwargs):return None
    monkeypatch.setattr(hires_art,'album_art',art)
    monkeypatch.setattr(hires_art,'is_pending',lambda *args:True)
    result=asyncio.run(services.navidrome_cover_hd(request(),artist='Test Artist',title='Song',size='small'))
    assert result.status_code==202
    assert result.headers['cache-control']=='no-store'
    assert result.headers['retry-after']=='2'
    assert result.headers['x-pimedia-art-pending']=='1'

def test_missing_catalogue_art_is_404(monkeypatch):
    async def art(*args,**kwargs):return None
    monkeypatch.setattr(hires_art,'album_art',art)
    monkeypatch.setattr(hires_art,'is_pending',lambda *args:False)
    with pytest.raises(HTTPException) as error:asyncio.run(services.navidrome_cover_hd(request(),artist='Test Artist',title='Song',size='small'))
    assert error.value.status_code==404

def test_expanded_player_still_requests_large_cover(monkeypatch):
    calls=[]
    async def art(*args,**kwargs):calls.append((args,kwargs));return b'large-cover','image/jpeg'
    monkeypatch.setattr(hires_art,'album_art',art)
    assert asyncio.run(services.navidrome_cover_hd(request(),artist='Test Artist',title='Song')).body==b'large-cover'
    assert calls==[(('Test Artist','Song','','large'),{'wait':None})]

def test_invalid_size_is_rejected_before_provider(monkeypatch):
    with pytest.raises(HTTPException) as error:asyncio.run(services.navidrome_cover_hd(request(),size='huge'))
    assert error.value.status_code==400

def test_catalogue_covers_require_authentication(monkeypatch):
    def denied(req):raise HTTPException(401,'Sign in')
    monkeypatch.setattr(services,'_require_image_auth',denied)
    with pytest.raises(HTTPException) as error:asyncio.run(services.navidrome_cover_hd(request(),artist='Test Artist',title='Song',size='small'))
    assert error.value.status_code==401
