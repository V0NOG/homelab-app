function podcastEpisodeMeta(episode) {
  const date = new Date(episode.published);
  const parts = String(episode.duration || '').trim().split(':');
  const seconds = parts.every(part => /^\d+$/.test(part))
    ? parts.reduce((time, part) => time * 60 + Number(part), 0) : 0;
  return [
    Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { dateStyle: 'medium' }) : '',
    seconds > 0 ? `${Math.max(1, Math.round(seconds / 60))} min` : '',
  ].filter(Boolean).join(' · ');
}

function podcastIsOffline() {
  return Alpine.store('app')?.offlineMode ?? (navigator.onLine === false);
}

function podcastEpisodePlaying(show, episode) {
  const player = Alpine.store('previewPlayer');
  return !!(player?.playing && player.openKey === `podcast:${show?.id}:${episode?.id}`);
}

function podcastArtwork(show, episode) {
  if (!show?.id || !(episode?.artwork || show.artwork)) return '';
  return API.podcastArtworkUrl(show.id, episode?.artwork ? episode.id : '');
}

const retiredPodcastCovers = new Set();

function prunePodcastCovers() {
  if (!retiredPodcastCovers.size) return;
  const active = new Set((Alpine.store('previewPlayer')?.queue || []).map(track => track.artworkUrl));
  for (const cover of retiredPodcastCovers) {
    if (active.has(cover)) continue;
    URL.revokeObjectURL(cover);
    retiredPodcastCovers.delete(cover);
  }
}

function releasePodcastCovers(entries) {
  for (const { cover } of entries) if (cover) retiredPodcastCovers.add(cover);
  setTimeout(prunePodcastCovers, 1000);
}

function podcastDownloadJobId(show, episode, owner = API.cacheIdentity(true)) {
  return 'podcast-offline:' + JSON.stringify([owner, show.id, episode.id]);
}

async function queuePodcastDownload(show, episode) {
  const owner = API.cacheIdentity(true);
  if (!owner) throw new Error('Sign in to download an episode');
  const id = podcastDownloadJobId(show, episode, owner);
  const jobs = Alpine.store('offlineDownloads');
  if (jobs?.items.some(row => row.id === id && row.status === 'active')) return;
  jobs?.upsert({ id, owner, kind: 'podcast', title: episode.title, artwork: podcastArtwork(show, episode),
    retry: { show, episode }, subtitle: 'Saving episode offline', status: 'active', progress: 0 });
  try {
    await PiMediaOffline.savePodcast(show, episode, progress => {
      if (owner === API.cacheIdentity(true)) jobs?.upsert({ id, owner, progress });
    });
    jobs?.complete(id, { owner, subtitle: 'Ready offline' });
  } catch (error) {
    jobs?.fail(id, error.message || 'Could not download this episode', { owner });
    throw error;
  }
}

function podcastQueueTrack(entry, nextOffset = null) {
  const { show, episode } = entry;
  return {
    key: `podcast:${show.id}:${episode.id}`,
    title: episode.title,
    sub: show.title,
    provider: 'podcast',
    mediaKind: 'podcast',
    artworkUrl: entry.cover || podcastArtwork(show, episode),
    podcastEntry: { show, episode },
    podcastNextOffset: nextOffset,
    streamUrl: API.podcastEpisodeUrl(show.id, episode.id),
  };
}

function playPodcastEpisode(show, episode, entries = [], nextOffset = null) {
  const selected = podcastQueueTrack({ show, episode });
  const queue = Array.from(new Map(entries.map((entry, index) => {
    const track = podcastQueueTrack(entry, index === entries.length - 1 ? nextOffset : null);
    return [track.key, track];
  })).values());
  Alpine.store('previewPlayer')?.play(queue.find(track => track.key === selected.key) || selected, queue);
}

let podcastPlayRequest = 0;
async function resolvePodcastTrack(player, track, queue) {
  const { show, episode } = track.podcastEntry;
  const request = ++podcastPlayRequest;
  if (player.active && player.openKey === track.key) {
    player.toggle();
    return;
  }
  player._xfUnlock?.();
  const owner = API.cacheIdentity(true);
  const previous = player.openKey;
  const download = await PiMediaOffline.getPodcast(show, episode).catch(() => null);
  if (request !== podcastPlayRequest || owner !== API.cacheIdentity(true) || player.openKey !== previous) return;
  if (!download && podcastIsOffline()) {
    player.playing = false;
    Alpine.store('app')?.toast('Download this episode while online to play it offline.', 'error', 4000, { record: false });
    return;
  }
  player.play({
    ...track,
    podcastEntry: null,
    artworkUrl: download ? (download.image ? URL.createObjectURL(download.image) : '') : podcastArtwork(show, episode),
    offlinePodcast: !!download,
    streamUrl: download ? URL.createObjectURL(download.audio) : track.streamUrl,
  }, queue);
}

async function advancePodcastPage(player) {
  const current = player.item;
  const entry = player.queue.find(track => track.key === current?.key);
  if (!entry?.podcastEntry || entry.podcastNextOffset == null || player.podcastPageLoading || podcastIsOffline()) return;
  player.podcastPageLoading = true;
  const owner = API.cacheIdentity(true);
  try {
    const id = entry.podcastEntry.show.id;
    let offset = entry.podcastNextOffset;
    const known = new Set(player.queue.map(track => track.key));
    while (offset != null) {
      const page = await API.podcastEpisodes(id, offset);
      if (player.item !== current || owner !== API.cacheIdentity(true)) return;
      const next = page.episodes.map(episode => podcastQueueTrack({ show: page.show, episode })).filter(track => !known.has(track.key));
      if (next.length) {
        next.at(-1).podcastNextOffset = page.next_offset;
        player.play(next[0], [...player.queue, ...next]);
        return;
      }
      offset = page.next_offset > offset ? page.next_offset : null;
    }
    entry.podcastNextOffset = null;
  } catch (error) {
    if (player.item === current) player.error = error.message || 'Could not load the next episode';
  } finally {
    player.podcastPageLoading = false;
  }
}

function podcastsView() {
  return {
    query: '',
    library: { following: {}, saved: {}, favorites: {} },
    showingLibrary: false,
    showingDownloads: false,
    downloads: [],
    transfer: '',
    episodeMenu: null,
    episodeDetail: null,
    openEpisode(show, episode, entries = [], nextOffset = null, anchor = null) {
      this.closeEpisodeMenu();
      this.error = '';
      this.episodeDetail = { show, episode, entries, nextOffset, loading: false, error: '',
        anchor, returnY: window.scrollY };
      this.loadEpisode();
      Alpine.nextTick(() => {
        document.getElementById('podcast-episode-title')?.focus({ preventScroll: true });
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
    },
    async loadEpisode() {
      const detail = this.episodeDetail, owner = API.cacheIdentity(true);
      if (!detail || detail.loading || podcastIsOffline() || detail.episode.description != null) return;
      detail.loading = true; detail.error = '';
      try {
        const data = await API.podcastEpisode(detail.show.id, detail.episode.id);
        if (this.episodeDetail === detail && owner === API.cacheIdentity(true)) {
          detail.show = data.show; detail.episode = data.episode;
        }
      } catch (error) {
        if (this.episodeDetail === detail && owner === API.cacheIdentity(true)) detail.error = error.message || 'Could not load show notes';
      } finally {
        if (this.episodeDetail === detail) detail.loading = false;
      }
    },
    closeEpisode() {
      const detail = this.episodeDetail;
      window.PiMediaNav?.check();
      if (!window.PiMediaNav?.back()) this.episodeDetail = null;
      Alpine.nextTick(() => {
        detail?.anchor?.focus({ preventScroll: true });
        window.scrollTo({ top: detail?.returnY || 0, behavior: 'instant' });
      });
    },
    detailArtwork() {
      const detail = this.episodeDetail;
      if (!detail) return '';
      const download = this.downloads.find(row => row.show.id === detail.show.id && row.episode.id === detail.episode.id);
      return download?.cover || (podcastIsOffline() ? '' : podcastArtwork(detail.show, detail.episode));
    },
    get tab() {
      return this.showingDownloads ? 'downloads' : this.showingLibrary ? 'library' : 'shows';
    },
    openEpisodeMenu(anchor, show, episode) {
      if (this.episodeMenu?.anchor === anchor) { this.closeEpisodeMenu(); return; }
      this.episodeMenu = { anchor, show, episode, key: show.id + ':' + episode.id };
      Alpine.nextTick(() => {
        const menu = document.getElementById('podcast-episode-menu');
        if (!menu || this.episodeMenu?.anchor !== anchor || !anchor.isConnected) return;
        const rect = anchor.getBoundingClientRect();
        const { width, height } = menu.getBoundingClientRect();
        menu.style.left = Math.max(8, Math.min(rect.right - width, document.documentElement.clientWidth - width - 8)) + 'px';
        menu.style.top = (rect.bottom + 6 + height <= window.innerHeight - 8
          ? rect.bottom + 6 : Math.max(8, rect.top - 6 - height)) + 'px';
        [...menu.querySelectorAll('button:not(:disabled)')].find(button => button.getClientRects().length)?.focus({ preventScroll: true });
      });
    },
    closeEpisodeMenu(restoreFocus = false) {
      const anchor = this.episodeMenu?.anchor;
      this.episodeMenu = null;
      if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
    },
    runEpisodeAction(action) {
      const { show, episode } = this.episodeMenu || {};
      if (!episode) return;
      this.closeEpisodeMenu(true);
      if (action === 'download') this.toggleDownload(show, episode);
      else this.updateLibrary(action, show, episode);
    },
    resetAccount() {
      this.closeEpisodeMenu();
      this.episodeDetail = null;
      ++this.request;
      this.library = { following: {}, saved: {}, favorites: {} };
      this.saving = false;
      releasePodcastCovers(this.downloads);
      this.downloads = [];
      this.transfer = '';
      this.loading = false;
      this.error = '';
    },
    async refreshDownloads() {
      const previous = this.downloads;
      const owner = API.cacheIdentity(true);
      const rows = await PiMediaOffline.listPodcasts();
      if (owner !== API.cacheIdentity(true) || this.downloads !== previous) {
        releasePodcastCovers(rows);
        return;
      }
      this.downloads = rows;
      releasePodcastCovers(previous);
    },
    openDownloads() {
      this.closeEpisodeMenu();
      this.episodeDetail = null;
      ++this.request;
      this.showingDownloads = true;
      this.showingLibrary = false;
      this.show = null;
      this.loading = false;
      this.error = '';
      this.refreshDownloads().catch(error => { this.error = error.message; });
    },
    isDownloaded(show, episode) {
      return !!episode && this.downloads.some(row => row.show.id === show?.id && row.episode.id === episode.id);
    },
    async toggleDownload(show, episode) {
      if (this.transfer) return;
      const owner = API.cacheIdentity(true);
      this.transfer = show.id + ':' + episode.id;
      this.error = '';
      try {
        if (this.isDownloaded(show, episode)) await PiMediaOffline.removePodcast(show, episode);
        else await queuePodcastDownload(show, episode);
        if (owner === API.cacheIdentity(true)) await this.refreshDownloads();
      } catch (error) {
        if (owner === API.cacheIdentity(true)) this.error = error.message || 'Could not update your downloads';
      } finally {
        if (owner === API.cacheIdentity(true)) this.transfer = '';
      }
    },
    saving: false,
    lastQuery: '',
    shows: [],
    visibleCount: 24,
    showObserver: null,
    show: null,
    episodes: [],
    nextOffset: null,
    loading: false,
    error: '',
    request: 0,
    mountShows(sentinel) {
      this.unmountShows();
      if (podcastIsOffline()) { this.openDownloads(); return; }
      this.refreshDownloads().catch(() => {});
      this.showObserver = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting || this.show || this.showingLibrary || this.showingDownloads || this.loading) return;
        this.visibleCount += 24;
      }, { rootMargin: '300px' });
      this.showObserver.observe(sentinel);
      this.search();
    },
    unmountShows() {
      this.closeEpisodeMenu();
      ++this.request;
      this.showObserver?.disconnect();
      this.showObserver = null;
    },
    async openLibrary() {
      this.closeEpisodeMenu();
      this.episodeDetail = null;
      const request = ++this.request;
      this.showingDownloads = false;
      this.showingLibrary = true;
      this.show = null;
      this.loading = true;
      this.error = '';
      try {
        const library = await API.podcastLibrary();
        if (request === this.request) this.library = library;
      } catch (error) {
        if (request === this.request) this.error = error.message || 'Could not load your library';
      } finally {
        if (request === this.request) this.loading = false;
      }
    },
    async updateLibrary(collection, show, episode) {
      if (this.saving) return;
      const key = episode ? `${show.id}:${episode.id}` : show.id;
      this.saving = true;
      this.error = '';
      const owner = API.cacheIdentity(true);
      try {
        const library = await API.podcastLibrarySet(collection, show.id, !this.library[collection][key], episode?.id);
        if (owner === API.cacheIdentity(true)) this.library = library;
      } catch (error) {
        if (owner === API.cacheIdentity(true)) this.error = error.message || 'Could not update your library';
      } finally {
        if (owner === API.cacheIdentity(true)) this.saving = false;
      }
    },
    async search(top = false) {
      this.closeEpisodeMenu();
      this.episodeDetail = null;
      this.showingLibrary = false;
      this.showingDownloads = false;
      if (top) this.query = '';
      this.lastQuery = this.query.trim();
      const request = ++this.request;
      this.show = null;
      this.shows = [];
      this.visibleCount = 24;
      this.loading = true;
      this.error = '';
      try {
        const data = await API.podcastSearch(this.lastQuery);
        if (request === this.request) this.shows = data.items || [];
      } catch (error) {
        if (request === this.request) this.error = error.message || 'Could not load podcasts';
      } finally {
        if (request === this.request) this.loading = false;
      }
    },
    backToShows() {
      this.closeEpisodeMenu();
      ++this.request;
      this.show = null;
      this.loading = false;
      this.error = '';
    },
    async openShow(show, offset = 0) {
      this.closeEpisodeMenu();
      this.episodeDetail = null;
      const request = ++this.request;
      this.show = show;
      if (!offset) {
        this.episodes = [];
        this.nextOffset = null;
      }
      this.error = '';
      this.loading = true;
      try {
        const data = await API.podcastEpisodes(show.id, offset);
        if (request !== this.request) return;
        this.show = data.show;
        this.episodes = [...this.episodes, ...data.episodes];
        this.nextOffset = data.next_offset;
        API.podcastLibrary().then(library => { if (request === this.request && !this.saving) this.library = library; }).catch(() => {});
      } catch (error) {
        if (request === this.request) this.error = error.message || 'Could not load episodes';
      } finally {
        if (request === this.request) this.loading = false;
      }
    },
  };
}
