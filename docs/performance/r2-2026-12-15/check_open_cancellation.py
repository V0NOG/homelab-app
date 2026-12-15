import asyncio, threading
from app.services.music import library_metadata as repair

async def main():
    entered, release, finished = threading.Event(), threading.Event(), threading.Event()
    class Connection:
        closed = False
        def close(self):
            self.closed = True
    db = Connection()
    def connect(*args):
        entered.set()
        assert release.wait(5)
        finished.set()
        return db
    repair.connect = connect
    task = asyncio.create_task(repair.sync_once(limit=0))
    assert await asyncio.to_thread(entered.wait, 5)
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass
    finally:
        release.set()
    assert await asyncio.to_thread(finished.wait, 5)
    await asyncio.sleep(.05)
    print({'cancelled_during_connect': True, 'connection_closed': db.closed})
    assert db.closed, 'Connection opening after caller cancellation bypasses finally cleanup'
asyncio.run(main())
