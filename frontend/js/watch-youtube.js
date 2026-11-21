(() => {
  const offlineSaves = new Map();
  const qualityOptions = [720, 1080, 1440, 2160];
  window.PiMediaYouTubeDownloadQuality = {
    options: qualityOptions,
    get() {
      const height = Number(localStorage.getItem('pimedia.youtube.offline-height'));
      return qualityOptions.includes(height) ? height : 1080;
    },
    set(value) {
      if (qualityOptions.includes(Number(value))) localStorage.setItem('pimedia.youtube.offline-height', value);
    },
  };
  const recommendations = window.PiMediaYouTubeRecommendations;
  const views = ['home', 'subscriptions', 'history'];
  const restrictedAvailability = new Set(['subscriber_only', 'premium_only', 'needs_auth', 'private']);
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const hoverPointer = window.matchMedia?.('(any-hover: hover) and (any-pointer: fine)');
  const cardMotion = new WeakMap();
  const videoId = /^[\w-]{11}$/;
  const channelId = /^UC[\w-]{22}$/;
  const channelFilters = [['latest', 'Latest'], ['popular', 'Popular'], ['shorts', 'Shorts']];
  const searchTypes = [['all', 'All'], ['videos', 'Videos'], ['channels', 'Channels']];
  const searchOrders = [['relevance', 'Relevance'], ['latest', 'Upload date'], ['popular', 'Most viewed']];
  const topics = [['featured', 'Explore'], ['film', 'Film & TV'], ['music', 'Music'], ['tech', 'Technology']];
  const icons = {
    back: '<path d="m14 6-6 6 6 6"/>',
    account: '<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    clear: '<path d="m8 8 8 8m0-8-8 8"/>',
  };
  const icon = name => `<svg viewBox="0 0 24 24" class="${name}" aria-hidden="true">${icons[name]}</svg>`;
  const node = (tag, className, label) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (label) el.textContent = label;
    return el;
  };
  function idFromLink(value) {
    let url;
    try { url = new URL(value); } catch { return ''; }
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    let id;
    if (url.hostname === 'youtu.be') id = url.pathname.split('/')[1];
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
      if (url.pathname === '/watch') id = url.searchParams.get('v');
      else id = url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1];
    }
    return id && videoId.test(id) ? id : '';
  }

  const uploadAge = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const recentUploadAge = new Intl.RelativeTimeFormat(undefined, { numeric: 'always' });
  const uploadDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  const skeletonCards = '<div class="skeleton-grid" aria-hidden="true">' +
    '<div class="skeleton-card"><i></i><i></i></div>'.repeat(4) + '</div>';

  function uploadTimestamp(item) {
    const timestamp = Date.parse(item.published_at) || Number(item.published_at_estimate) * 1000;
    if (timestamp > 0) return timestamp;
    if (!/^\d{8}$/.test(item.upload_date || '')) return 0;
    const date = item.upload_date;
    return Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`) || 0;
  }

  function videoUploadTime(item) {
    const ms = uploadTimestamp(item);
    if (!ms || ms > Date.now()) return null;
    const age = Date.now() - ms;
    const hasTime = Boolean(Date.parse(item.published_at) || item.published_at_estimate);
    const approximate = !item.published_at && Boolean(item.published_at_estimate);
    const days = Math.floor(age / 86400000);
    const [unit, value] = days >= 365 ? ['year', days / 365] : days >= 30 ? ['month', days / 30]
      : days > 10 ? ['week', days / 7] : ['day', days];
    const hours = Math.floor(age / 3600000);
    const label = hasTime && hours < 48
      ? hours ? recentUploadAge.format(-hours, 'hour') : uploadAge.format(-Math.floor(age / 60000), 'minute')
      : uploadAge.format(-Math.floor(value), unit);
    const time = node('time', 'upload-age', label);
    if (!approximate) {
      time.dateTime = new Date(ms).toISOString();
      time.title = uploadDate.format(ms);
    }
    return time;
  }

  class PiMediaYouTube extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.innerHTML = `
        <style>
          [hidden] { display: none !important; }
          .loading-shell { padding-block: 2px 24px; }
          .skeleton-heading, .skeleton-tabs, .skeleton-card i {
            display: block;
            background: var(--fill, color-mix(in srgb, currentColor 11%, transparent));
          }
          .skeleton-heading { width: 132px; height: 30px; border-radius: 8px; margin-bottom: 16px; }
          .skeleton-tabs { width: min(320px, 100%); height: 36px; border-radius: 18px; margin-bottom: 20px; }
          .skeleton-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 15px; }
          .skeleton-card i:first-child { aspect-ratio: 16/9; border-radius: 10px; }
          .skeleton-card i:last-child { width: 70%; height: 11px; border-radius: 6px; margin-top: 8px; }
          @media (min-width: 900px) { :host([workspace]) .skeleton-grid { grid-template-columns: repeat(4,minmax(0,1fr)); } }
          .loading-error button { font: inherit; color: inherit; }
        </style>
        <div class="loading-shell" role="status" aria-label="Loading YouTube">
          <div class="skeleton-heading"></div><div class="skeleton-tabs"></div>${skeletonCards}
        </div>
        <div class="loading-error" hidden>Couldn’t load YouTube. <button type="button">Retry</button></div>
        <section class="surface" hidden>
          <div class="browse">
            <div class="heading"><div><h1>YouTube</h1></div><button class="account quiet" type="button" hidden>${icon('account')}<span></span></button></div>
            <form class="search-field" hidden>${icon('search')}<input type="search" aria-label="Search YouTube" placeholder="Search YouTube or paste a link" enterkeyhint="search" autocomplete="off" maxlength="500" required><button class="clear-search" type="button" aria-label="Clear search" hidden>${icon('clear')}</button></form>
            <nav class="segments" aria-label="YouTube views">
              <button type="button" data-view="home" aria-pressed="true">Home</button>
              <button type="button" data-view="subscriptions" aria-pressed="false">Subscriptions</button>
              <button type="button" data-view="history" aria-pressed="false">History</button>
            </nav>
            <p class="status" role="status" hidden></p>
            <div class="pull-refresh" hidden>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path class="refresh-arrow" d="M20 11a8 8 0 1 0-2 6m2-12v6h-6"/><circle class="refresh-spinner" cx="12" cy="12" r="8" pathLength="100"/></svg>
              <span class="refresh-status" role="status"></span>
            </div>
            <div class="content"></div>
          </div>
          <section class="watch-page" aria-label="YouTube video" hidden>
            <div class="watch-layout">
              <div class="watch-player">
                <div class="video-slot"></div>
              </div>
              <article>
                <div class="watch-info"></div>
                <details class="watch-comments"><summary><span class="comments-heading">Comments</span><span class="comment-preview" hidden></span></summary><div class="watch-comment-list"></div></details>
              </article>
              <aside class="watch-related"></aside>
            </div>
          </section>
        </section>`;
      this.ui = Object.fromEntries(['.surface','.loading-shell','.loading-error','.browse','.account','.search-field','input','.clear-search','.segments','.status','.pull-refresh','.refresh-status','.content',
        '.watch-page','.video-slot','.watch-info','.watch-comments','.comment-preview','.watch-comment-list','.watch-related']
        .map(selector => [selector.replace('.', ''), this.shadowRoot.querySelector(selector)]));
      this.view = 'home';
      this.query = '';
      this.request = 0;
      this.account = null;
      this.feed = null;
      this.suggestions = [];
      this.suggestionRequest = 0;
      this.recommendationSources = new Map();
      this.subscriptionUploads = new Map();
      this.uploadRequests = new Map();
      this.recommendationObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) this.loadMoreSuggestions();
      }, { rootMargin: '0px 0px 180px' });
      this.playQueue = [];
      this.searchResults = [];
      this.searchChannels = [];
      this.channelDetails = new Map();
      this.offlineBusy = offlineSaves;
      try {
        const stored = JSON.parse(localStorage.getItem('pimedia.youtube.channel-art.v1') || '[]');
        for (const [id, entry] of stored) {
          if (channelId.test(id) && entry.expires > Date.now()) this.channelDetails.set(id, entry);
        }
      } catch {}
      this.topic = 'featured';
      this.discovery = new Map();
      this.channelUploads = new Map();
      this.channelFilter = 'latest';
      this.searchType = 'all';
      this.searchOrder = 'relevance';
      this.followedArtwork = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          this.followedArtwork.unobserve(entry.target);
          this.loadChannelDetails(entry.target.dataset.channelId);
        }
      }, { rootMargin: '0px 160px' });
      const frame = this.ui['video-slot'].parentElement;
      frame.addEventListener('pointerdown', event => this.startWatchDismiss(event));
      frame.addEventListener('pointermove', event => this.moveWatchDismiss(event));
      frame.addEventListener('pointerup', event => {
        if (event.pointerId === this.watchDrag?.id) this.endWatchDismiss();
      });
      frame.addEventListener('pointercancel', event => {
        if (event.pointerId === this.watchDrag?.id) this.endWatchDismiss(true);
      });
      frame.addEventListener('click', event => {
        if (!this.dismissAnimation) return;
        event.stopPropagation();
        event.preventDefault();
      }, true);
      this.ui.input.addEventListener('keydown', event => event.stopPropagation());
      this.ui['search-field'].addEventListener('click', event => { if (event.target === this.ui['search-field']) this.ui.input.focus(); });
      this.ui.input.addEventListener('input', () => { this.ui['clear-search'].hidden = !this.ui.input.value; });
      this.ui['clear-search'].addEventListener('click', () => {
        this.switchView(this.view);
        this.ui.input.focus({ preventScroll: true });
      });
      this.ui['search-field'].addEventListener('submit', event => {
        event.preventDefault();
        this.ui.input.blur();
        this.search(this.ui.input.value.trim());
      });
      this.ui.segments.addEventListener('click', event => {
        const target = event.target.closest('[data-view]');
        if (target) this.navigateView(target.dataset.view);
      });
      for (const event of ['pointerover', 'focusin', 'pointerdown']) {
        this.ui.segments.addEventListener(event, e => {
          if (e.target.closest('[data-view="subscriptions"]')) this.warmSubscriptions();
        }, { passive: true });
      }
      this.ui['loading-error'].querySelector('button').addEventListener('click', () => { this.stylesReady = this.loadStyles(); });
      this.stylesReady = this.loadStyles();
      this.addEventListener('pointerover', () => window.PiMediaWarmVideoEngine?.(), { once: true });
      this.ui.account.addEventListener('click', () => this.account?.connected ? this.navigateView('subscriptions') : this.connect());
      this.onFocus = () => {
        if (document.hidden) return;
        this.profile?.refresh();
        if (!this.account?.connected && !this.connecting) this.refreshAccount();
      };
    }

    async loadStyles() {
      this.ui['loading-error'].hidden = true;
      this.ui['loading-shell'].hidden = false;
      const links = ['/css/watch.css?v=787', '/css/watch-youtube.css?v=786'].map(href => {
        const link = node('link');
        link.rel = 'stylesheet';
        link.href = href;
        return link;
      });
      try {
        await Promise.all(links.map(link => new Promise((resolve, reject) => {
          link.addEventListener('load', resolve, { once: true });
          link.addEventListener('error', reject, { once: true });
          this.shadowRoot.append(link);
        })));
        this.ui.surface.hidden = false;
      } catch {
        links.forEach(link => link.remove());
        this.ui['loading-error'].hidden = false;
      } finally {
        this.ui['loading-shell'].hidden = true;
      }
    }

    connectedCallback() {
      this.ui['search-field'].hidden = this.hasAttribute('workspace');
      const app = window.Alpine?.store('app');
      this.identity = app?.user?.jellyfin_id || app?.user?.username || '';
      this.theaterPreference = null;
      this.suggestions = [];
      this.suggestionPages = [];
      this.homeSnapshot = null;
      this.uploadRequests = new Map();
      this.restrictedVideos = new Set();
      try {
        const ids = JSON.parse(localStorage.getItem('pimedia.youtube.restricted:' + this.identity) || '[]');
        this.restrictedVideos = new Set(ids.filter(id => videoId.test(id)));
      } catch {}
      const cacheKey = this.identity && 'pimedia.youtube.uploads.v2:' + this.identity;
      this.subscriptionUploads = new Map();
      try {
        if (cacheKey) this.subscriptionUploads = new Map(JSON.parse(localStorage.getItem(cacheKey) || '[]'));
        if (this.identity) this.homeSnapshot = JSON.parse(localStorage.getItem('pimedia.youtube.home.v3:' + this.identity) || 'null');
      } catch {}
      this.profile = new PiMediaYouTubeProfile(this.identity, this.legacyProfile(),
        (before, after, kind) => this.profileChanged(before, after, kind),
        (kind, error) => {
          if (kind === 'watch' || kind === 'interest') return;
          const message = { follow: 'Could not save this subscription.', unfollow: 'Could not remove this subscription.',
            'clear-history': 'Could not clear YouTube history.', dismiss: 'Could not save recommendation feedback.' }[kind];
          const hint = error?.status === 422 ? ' Atrium rejected the update.' : ' Try again when Atrium is reachable.';
          window.Alpine?.store('app')?.toast?.(message + hint, 'warn');
        });
      this.setTheater(this.preferredTheater(this.profile.state.theater));
      this.restoreHomeSnapshot();
      this.profile.refresh();
      this.profilePoll = setInterval(() => { if (!document.hidden) this.profile?.refresh(); }, 30000);
      document.addEventListener('visibilitychange', this.onFocus);
      const scroll = !this.hasAttribute('workspace') && this.scroller();
      if (scroll) {
        this.touchEvents = new AbortController();
        const { signal } = this.touchEvents;
        scroll.addEventListener('touchstart', event => this.startBrowseTouch(event), { signal, passive: true });
        scroll.addEventListener('touchmove', event => this.moveBrowseTouch(event), { signal, passive: false });
        scroll.addEventListener('touchend', () => this.endBrowseTouch(), { signal });
        scroll.addEventListener('touchcancel', () => this.endBrowseTouch(true), { signal });
      }
      window.addEventListener('focus', this.onFocus);
      this.offlineEvents = new AbortController();
      const { signal } = this.offlineEvents;
      window.addEventListener('blur', () => this.stopVideoPreview(), { signal });
      for (const event of ['pimedia:offline-mode-change', 'pimedia:offline-downloads-changed']) {
        window.addEventListener(event, () => this.loadSavedVideos(), { signal });
      }
      this.loadSavedVideos();
      this.renderBrowse();
      this.refreshAccount();
      if (this.view === 'home') this.loadSuggestions();
      else if (this.view === 'subscriptions') this.loadSubscriptionUploads();
    }

    disconnectedCallback() {
      this.stopVideoPreview();
      this.videoMenu?.close();
      if (this.recentFrame) cancelAnimationFrame(this.recentFrame);
      this.recentFrame = 0;
      this.request++;
      this.suggestionRequest++;
      this.touchEvents?.abort();
      this.offlineEvents?.abort();
      clearInterval(this.profilePoll);
      document.removeEventListener('visibilitychange', this.onFocus);
      this.endBrowseTouch(true);
      this.tabAnimation?.cancel();
      clearTimeout(this.accountPoll);
      window.removeEventListener('focus', this.onFocus);
      this.followedArtwork.disconnect();
      this.recommendationObserver.disconnect();
      clearInterval(this.watchTimer);
      const player = this.player();
      if (player?.external?.inlineSlot === this.ui['video-slot'] && !player.minimized && !player.closing) {
        player.minimizeVideo();
      }
    }

    legacyProfile() {
      const empty = { history: [], follows: [], theater: null };
      if (!this.identity) return empty;
      try {
        const history = JSON.parse(localStorage.getItem('pimedia.youtube.history:' + this.identity) || '[]');
        const follows = JSON.parse(localStorage.getItem('pimedia.youtube.follows:' + this.identity) || '[]');
        const mode = localStorage.getItem('pimedia.youtube.view-mode:' + this.identity);
        return {
          history: Array.isArray(history) ? history.filter(row => videoId.test(row?.id)).slice(0, 40)
            .map(row => this.profileVideo(row, row.position, row.completed)) : [],
          follows: Array.isArray(follows) ? follows.filter(row => channelId.test(row?.id)).slice(0, 100)
            .map(row => ({ id: row.id, title: String(row.title || 'YouTube channel').slice(0, 200) })) : [],
          theater: mode === null ? null : mode === 'theater',
        };
      } catch { return empty; }
    }

    profileVideo(item, position, completed) {
      const seconds = value => Math.min(100000000, Math.max(0, Number(value) || 0));
      return {
        id: item.id, title: String(item.title || 'YouTube video').slice(0, 250),
        channel: String(item.channel || '').slice(0, 200), channel_id: String(item.channel_id || '').slice(0, 100),
        duration: seconds(item.duration), position: seconds(position), completed: !!completed,
        upload_date: String(item.upload_date || '').slice(0, 8), published_at: String(item.published_at || '').slice(0, 40),
        published_at_estimate: Number.isInteger(item.published_at_estimate) && item.published_at_estimate >= 0 &&
          item.published_at_estimate <= 4102444800 ? item.published_at_estimate : null,
      };
    }

    profileChanged(before, after, kind) {
      if (!this.isConnected) return;
      if (before.theater !== after.theater) this.setTheater(this.preferredTheater(after.theater));
      const followsChanged = JSON.stringify(before.follows) !== JSON.stringify(after.follows);
      const historyChanged = JSON.stringify(before.history) !== JSON.stringify(after.history);
      if (followsChanged) {
        if (this.view === 'subscriptions') this.loadSubscriptionUploads();
        else if (this.view === 'home') this.loadSuggestions();
        if (this.watchCurrent) {
          const external = this.player()?.external;
          if (external?.inlineSlot === this.ui['video-slot']) external.subscribed = this.isSubscribed(this.watchCurrent.channel_id);
          this.renderWatchInfo();
        }
      }
      if (historyChanged && (kind === 'clear-history' || (!kind && !this.watchCurrent))) {
        if (kind === 'clear-history') this.suggestions = [];
        if (this.view === 'home') this.loadSuggestions();
      }
      if (JSON.stringify(before.dismissed || []) !== JSON.stringify(after.dismissed || [])) {
        if (this.view === 'home' && !this.query && !this.channelView && !this.watchCurrent) this.renderBrowse();
        this.player()?.external?.refreshQueue?.();
        if (this.view === 'home' && !this.query) this.loadSuggestions();
      }
      const interestsChanged = JSON.stringify(before.interests || []) !== JSON.stringify(after.interests || []);
      if (interestsChanged && this.view === 'home' && !this.query && !this.watchCurrent) this.loadSuggestions();
      if (followsChanged || (historyChanged && !this.watchCurrent)) this.renderBrowse();
    }

    preferredTheater(accountPreference) {
      if (this.theaterPreference != null) return this.theaterPreference;
      try {
        const saved = this.identity && localStorage.getItem('pimedia.youtube.theater:' + this.identity);
        if (saved === '0' || saved === '1') return saved === '1';
      } catch {}
      return !!accountPreference;
    }

    setTheater(theater, remember = false) {
      theater = this.hasAttribute('workspace') && theater === true;
      const page = this.ui['watch-page'];
      const frame = this.ui['video-slot'].parentElement;
      const animate = this.theater !== theater && !page.hidden &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches;
      const from = animate ? frame.getBoundingClientRect() : null;
      if (this.theater !== theater) this.theaterAnimation?.cancel();
      this.theater = theater;
      page.toggleAttribute('data-theater', theater);
      if (from?.width && from.height) {
        const to = frame.getBoundingClientRect();
        if (to.width && to.height) {
          this.theaterAnimation = frame.animate([
            { transformOrigin: 'top left', transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` },
            { transformOrigin: 'top left', transform: 'none' },
          ], { duration: 300, easing: 'cubic-bezier(.22,.75,.22,1)' });
        }
      }
      const external = this.player()?.external;
      if (external?.inlineSlot === this.ui['video-slot']) external.theater = theater;
      if (remember && this.hasAttribute('workspace')) {
        this.theaterPreference = theater;
        try {
          if (this.identity) localStorage.setItem('pimedia.youtube.theater:' + this.identity, theater ? '1' : '0');
        } catch {}
      }
    }

    history() { return this.profile?.state.history || []; }
    follows() { return this.profile?.state.follows || []; }

    saveHistory(item, position = item.position || 0, completed = false) {
      const latest = this.history()[0];
      if (latest?.id === item.id && Math.abs(latest.position - position) < 1 && (!completed || latest.completed)) return;
      this.profile?.change({ kind: 'watch', video: this.profileVideo(item, position, completed) });
    }

    isSubscribed(id) {
      return this.follows().some(row => row.id === id);
    }

    toggleFollow(item) {
      const id = item.channel_id;
      if (!this.profile?.active() || typeof id !== 'string' || !channelId.test(id)) return false;
      const exists = this.isSubscribed(id);
      this.profile.change({
        kind: exists ? 'unfollow' : 'follow',
        channel: { id, title: Array.from(String(item.channel || 'YouTube channel')).slice(0, 200).join('') },
      });
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) requestAnimationFrame(() => {
        const buttons = [...this.shadowRoot.querySelectorAll(`.channel-subscribe[data-channel-id="${id}"]`)];
        if (this.watchCurrent?.channel_id === id) {
          const shared = this.player()?.root()?.querySelector('.pmPSubscribe');
          if (shared) buttons.push(shared);
        }
        for (const button of buttons) {
          if (!button.getClientRects().length) continue;
          button.getAnimations().forEach(animation => animation.cancel());
          button.animate([
            { transform: 'scale(.9)', opacity: .75 },
            { transform: exists ? 'scale(1.03)' : 'scale(1.09)', opacity: 1, offset: .58 },
            { transform: 'scale(1)', opacity: 1 },
          ], { duration: 320, easing: 'cubic-bezier(.2,.75,.2,1)' });
        }
      });
      return !exists;
    }

    async loadDiscovery(refresh = false) {
      const topic = this.topic;
      const previous = this.discovery.get(topic);
      if (previous?.loading || (previous && !refresh)) return;
      this.discovery.set(topic, { ...previous, loading: true });
      if (!this.query && this.view === 'home') this.renderBrowse();
      try {
        const { items } = await API.ytDiscover(topic, refresh);
        this.discovery.set(topic, { items: items || [] });
      } catch (error) {
        this.discovery.set(topic, { items: previous?.items, error: error.message || 'YouTube could not load videos.' });
      }
      if (this.isConnected && !this.query && this.view === 'home' && this.topic === topic) this.renderBrowse();
    }

    async loadChannel(id, page = 1, refresh = false) {
      const sort = this.channelFilter;
      const key = id + ':' + sort;
      const previous = this.channelUploads.get(key);
      if (previous?.loading || (page === 1 && previous && !previous.error && !refresh)) {
        this.renderBrowse();
        return;
      }
      const existing = page === 1 && !refresh ? [] : previous?.items || [];
      this.channelUploads.set(key, { items: existing, loading: true, nextPage: previous?.nextPage });
      this.renderBrowse();
      try {
        const { items, next_page } = await API.ytChannelUploads(id, page, refresh, sort);
        const videos = new Map([...(page === 1 ? [] : existing), ...(items || [])].map(video => [video.id, video]));
        this.channelUploads.set(key, { items: [...videos.values()], nextPage: next_page });
      } catch (error) {
        this.channelUploads.set(key, {
          items: existing, nextPage: previous?.nextPage, error: error.message || 'Could not load channel uploads.',
        });
      }
      if (this.isConnected && this.channelView?.id === id && this.channelFilter === sort) this.renderBrowse();
    }

    playChannelUploads(channel, sort, uploads) {
      const items = uploads.items.filter(item => this.availableVideo(item));
      if (!items.length) return;
      const sequence = { channel, sort, items, nextPage: uploads.nextPage };
      this.play({ ...items[0], position: 0 }, [], false, sequence);
    }

    async loadChannelQueuePage(sequence) {
      if (!sequence.nextPage) return;
      if (sequence.loading) return sequence.loading;
      const page = sequence.nextPage;
      sequence.loading = API.ytChannelUploads(sequence.channel, page, false, sequence.sort).then(({ items, next_page }) => {
        const ids = new Set(sequence.items.map(item => item.id));
        sequence.items.push(...(items || []).filter(item => {
          if (ids.has(item.id) || !this.availableVideo(item)) return false;
          ids.add(item.id);
          return true;
        }));
        sequence.nextPage = next_page > page ? next_page : null;
      }).catch(() => { sequence.nextPage = null; }).finally(() => { sequence.loading = null; });
      return sequence.loading;
    }

    async loadChannelDetails(id) {
      if (!channelId.test(id)) return;
      const cached = this.channelDetails.get(id);
      if (cached || cached === false) return;
      this.channelRequests ||= new Map();
      if (this.channelRequests.has(id)) return this.channelRequests.get(id);
      const request = this.fetchChannelDetails(id).finally(() => this.channelRequests.delete(id));
      this.channelRequests.set(id, request);
      return request;
    }

    async fetchChannelDetails(id) {
      this.channelDetails.set(id, null);
      try {
        const info = await API.ytChannel(id);
        this.channelDetails.set(id, { ...info, expires: Date.now() + 24 * 60 * 60_000 });
        try {
          const cache = [...this.channelDetails].filter(([, row]) => row?.expires > Date.now()).slice(-120);
          localStorage.setItem('pimedia.youtube.channel-art.v1', JSON.stringify(cache));
        } catch {}
      }
      catch { this.channelDetails.set(id, false); }
      if (!this.isConnected) return;
      const tile = this.followedStrip?.querySelector(`[data-channel-id="${id}"]`);
      const followed = this.follows().find(row => row.id === id);
      if (tile && followed) this.updateFollowedTile(tile, followed);
      if (this.channelView?.id === id) this.renderBrowse();
      else if (this.query) {
        const channel = this.searchChannels.find(row => row.id === id);
        const result = this.shadowRoot.querySelector(`.channel-card[data-channel-id="${id}"]`);
        if (channel && result) {
          const updated = this.channelCard(channel);
          result.replaceWith(updated);
          updated.querySelectorAll('img[data-artwork]').forEach(image => { image.src = image.dataset.artwork; });
        }
        for (const card of this.shadowRoot.querySelectorAll(`.video-actions[data-channel-id="${id}"]`)) {
          this.setVideoByline(card.querySelector('.video-byline'), card.videoItem);
        }
      }
      if (this.watchCurrent?.channel_id === id) this.renderWatchInfo();
    }

    openChannel(channel) {
      if (!channelId.test(channel.id)) return;
      if (!this.channelView) this.channelScroll = this.scroller()?.scrollTop || 0;
      this.channelView = channel;
      this.channelFilter = 'latest';
      this.status('');
      this.loadChannel(channel.id);
      this.loadChannelDetails(channel.id);
      this.scroller()?.scrollTo(0, 0);
    }

    closeChannel() {
      if (!this.channelView) return false;
      this.channelView = null;
      this.renderBrowse();
      this.scroller()?.scrollTo(0, this.channelScroll || 0);
      return true;
    }

    channelArtwork(className, url, pending, fallback = '') {
      if (!url) return node('span', className + (pending ? ' skeleton-art' : ''), pending ? '' : fallback);
      const image = node('img', className + ' skeleton-art');
      image.alt = '';
      image.loading = 'lazy';
      image.addEventListener('load', () => image.classList.remove('skeleton-art'), { once: true });
      image.addEventListener('error', () => {
        if (fallback) image.replaceWith(node('span', className, fallback));
        else image.remove();
      }, { once: true });
      image.dataset.artwork = url;
      return image;
    }

    channelCard(channel, details = false) {
      const info = this.channelDetails.get(channel.id) || channel;
      const card = node('div', details ? 'channel-card channel-page' : 'channel-card');
      card.dataset.channelId = channel.id;
      const pending = this.channelDetails.get(channel.id) == null;
      if (info.banner || pending) card.append(this.channelArtwork('channel-banner', info.banner, pending));
      const body = node('div', 'channel-card-body');
      const identity = details ? node('div', 'channel-identity') : node('button', 'channel-identity');
      if (!details) {
        identity.type = 'button';
        identity.addEventListener('click', () => this.openChannel(channel));
      }
      const avatar = this.channelArtwork('channel-avatar', info.avatar, pending, (info.title || 'Y').charAt(0));
      const labels = node('span', 'channel-labels');
      const count = typeof info.subscribers === 'number' ? new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(info.subscribers) + ' subscribers' : '';
      labels.append(node(details ? 'h1' : 'strong', '', info.title), node('small', '', [info.handle, count].filter(Boolean).join(' · ')));
      identity.append(avatar, labels);
      const subscribed = this.isSubscribed(info.id);
      const button = this.makeButton(subscribed ? 'Subscribed' : 'Subscribe', () =>
        this.toggleFollow({ channel_id: info.id, channel: info.title }));
      button.classList.add('channel-subscribe');
      button.dataset.channelId = info.id;
      button.setAttribute('aria-pressed', String(subscribed));
      body.append(identity, button);
      card.append(body);
      return card;
    }

    async refreshAccount() {
      try {
        const account = await API.ytAccount();
        if (!this.isConnected) return false;
        if (!account.connected) this.feed = null;
        this.account = account;
        this.ui.account.hidden = !account.configured;
        this.ui.account.querySelector('span').textContent = account.connected ? 'Account' : 'Connect YouTube';
        if (account.connected && !this.feed && !this.loadingFeed) this.loadFeed();
        else if (!this.query) this.renderBrowse();
        return account.connected;
      } catch { return false; }
    }

    async loadFeed(refresh = false) {
      if (this.loadingFeed) return;
      this.loadingFeed = true;
      this.feedError = '';
      if (!this.query) this.renderBrowse();
      try { this.feed = await API.ytFeed(refresh); }
      catch (error) { this.feedError = error.message || 'Subscriptions could not load.'; }
      finally {
        this.loadingFeed = false;
        if (this.isConnected && !this.query) this.renderBrowse();
        if (this.isConnected && this.view === 'home' && !this.refreshing) this.loadSuggestions();
        if (this.isConnected && this.view === 'subscriptions') this.loadSubscriptionUploads();
      }
    }

    async connect() {
      if (this.connecting) return;
      this.connecting = true;
      const native = window.webkit?.messageHandlers?.atriumYouTubeSignIn;
      const popup = native ? null : window.open('', '_blank');
      if (popup) popup.opener = null;
      try {
        const { url } = await API.ytConnect();
        if (native) native.postMessage(url);
        else if (popup && !popup.closed) popup.location.href = url;
        else { window.location.assign(url); return; }
        this.status(native ? 'Complete Google sign-in in Safari, then return to Atrium.' : 'Complete Google sign-in in the new tab.');
        const deadline = Date.now() + 180000;
        const check = async () => {
          if (!this.isConnected) return;
          if (await this.refreshAccount()) {
            this.connecting = false;
            this.status('');
            return;
          }
          if (Date.now() < deadline) this.accountPoll = setTimeout(check, 4000);
          else {
            this.connecting = false;
            this.status('Connect YouTube to try again.');
          }
        };
        this.accountPoll = setTimeout(check, 1500);
      } catch (error) {
        popup?.close();
        this.connecting = false;
        this.status(error.message || 'Google sign-in could not start.');
      }
    }

    async disconnect() {
      if (this.disconnecting) return;
      this.disconnecting = true;
      try {
        await API.ytDisconnect();
        this.feed = null;
        await this.refreshAccount();
        if (this.view === 'home') this.loadSuggestions();
      } catch (error) { this.status(error.message || 'Could not disconnect YouTube.'); }
      finally { this.disconnecting = false; }
    }

    status(message) {
      this.ui.status.textContent = message;
      this.ui.status.hidden = !message;
    }

    startBrowseTouch(event) {
      this.endBrowseTouch(true);
      const touch = event.touches[0];
      const target = event.composedPath()[0];
      if (event.touches.length !== 1 || touch.clientX < 24 || (this.watchCurrent && !this.minimized) ||
          this.ui.surface.hidden || target.closest?.('input, textarea, select')) return;
      this.browseTouch = {
        x: touch.clientX, y: touch.clientY,
        atTop: (this.scroller()?.scrollTop || 0) <= 1,
        rail: target.closest?.('.topics, .followed-channels'),
      };
    }

    moveBrowseTouch(event) {
      const gesture = this.browseTouch;
      if (!gesture) return;
      if (event.touches.length !== 1) { this.endBrowseTouch(true); return; }
      const touch = event.touches[0];
      const dx = touch.clientX - gesture.x, dy = touch.clientY - gesture.y;
      if (!gesture.axis) {
        const pulling = gesture.atTop && !this.refreshing && !this.query && !this.channelView &&
          this.view !== 'history' && dy > Math.abs(dx) * 1.25;
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8 && !pulling) return;
        if (Math.abs(dx) > Math.abs(dy) * 1.25) {
          const rail = gesture.rail;
          if (rail && (dx < 0 ? rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 1 : rail.scrollLeft > 1)) {
            this.endBrowseTouch(true);
            return;
          }
          gesture.axis = 'tabs';
        }
        else if (pulling) gesture.axis = 'refresh';
        else { this.endBrowseTouch(true); return; }
      }
      if (event.cancelable) event.preventDefault();
      const index = views.indexOf(this.view);
      if (gesture.axis === 'tabs') {
        gesture.target = views[index + (dx < 0 ? 1 : -1)];
        gesture.distance = Math.abs(dx);
        const offset = gesture.target ? Math.sign(dx) * Math.min(64, Math.abs(dx) * 0.38) : Math.max(-18, Math.min(18, dx * 0.14));
        this.ui.content.style.transform = `translate3d(${offset}px,0,0)`;
        const progress = gesture.target ? Math.min(0.92, Math.abs(dx) / Math.max(1, this.ui.content.clientWidth * 0.55)) : 0;
        this.ui.segments.classList.add('dragging');
        this.ui.segments.style.setProperty('--tab-position', index - Math.sign(dx) * progress);
      } else {
        gesture.distance = dy;
        const status = this.ui['pull-refresh'];
        status.hidden = false;
        const progress = Math.max(0, Math.min(1, dy / 66));
        status.style.setProperty('--pull', progress);
        status.toggleAttribute('data-ready', dy >= 66);
      }
    }

    endBrowseTouch(cancelled = false) {
      const gesture = this.browseTouch;
      if (!gesture) return;
      this.browseTouch = null;
      this.ui.content.style.transform = '';
      this.ui.segments.classList.remove('dragging');
      this.ui.segments.style.setProperty('--tab-position', views.indexOf(this.view));
      if (!this.refreshing) this.ui['pull-refresh'].hidden = true;
      if (cancelled) return;
      if (gesture.axis === 'tabs' && gesture.target && gesture.distance >= 54) this.navigateView(gesture.target);
      if (gesture.axis === 'refresh' && gesture.distance >= 66) this.refreshBrowse();
    }

    async navigateView(view) {
      if (this.watchCurrent && !this.minimized) {
        const player = this.player();
        if (player?.external?.inlineSlot === this.ui['video-slot']) await player.backFromVideo();
        else this.closeWatch();
        if (this.watchCurrent && !this.minimized) return;
      }
      const direction = Math.sign(views.indexOf(view) - views.indexOf(this.view));
      this.tabAnimation?.cancel();
      this.switchView(view);
      if (this.hasAttribute('workspace') || !direction) return;
      this.scroller()?.scrollTo(0, 0);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      this.tabAnimation = this.ui.content.animate([
        { transform: `translate3d(${direction * 30}px,0,0)`, opacity: 0.68 },
        { transform: 'translate3d(0,0,0)', opacity: 1 },
      ], { duration: 210, easing: 'cubic-bezier(.2,.75,.2,1)' });
    }

    async refreshBrowse() {
      if (this.refreshing) return;
      this.refreshing = true;
      const status = this.ui['pull-refresh'];
      status.hidden = false;
      status.setAttribute('data-refreshing', '');
      status.style.setProperty('--pull', 1);
      this.ui['refresh-status'].textContent = 'Refreshing…';
      const view = this.view;
      try {
        await this.profile?.refresh();
        if (view === 'home') {
          const discovery = this.loadDiscovery(true);
          if (this.account?.connected) await this.loadFeed(true);
          await Promise.all([discovery, this.loadSuggestions(true)]);
        } else if (view === 'subscriptions') {
          await Promise.all([
            this.loadSubscriptionUploads(true),
            this.account?.connected && this.loadFeed(true),
          ]);
        }
      } finally {
        this.refreshing = false;
        status.hidden = true;
        status.removeAttribute('data-refreshing');
        status.removeAttribute('data-ready');
        this.ui['refresh-status'].textContent = '';
      }
    }

    switchView(view) {
      this.view = view;
      this.searchOrigin = null;
      this.channelView = null;
      this.query = '';
      this.ui.input.value = '';
      this.ui['clear-search'].hidden = true;
      this.request++;
      this.status('');
      if (view === 'subscriptions') this.loadSubscriptionUploads();
      this.renderBrowse();
      if (view === 'home') this.loadSuggestions();
    }

    channelName(item) {
      const name = item.channel?.trim();
      if (name && name.toLowerCase() !== 'youtube') return name;
      return this.channelDetails.get(item.channel_id)?.title ||
        this.recommendationFollows().find(channel => channel.id === item.channel_id)?.title || item.channel_handle || '';
    }

    labelChannelUploads(items, id) {
      return items.map(item => {
        const upload = { ...item, channel_id: id };
        return { ...upload, channel: this.channelName(upload) };
      });
    }

    channelUploadItems(id, refresh = false) {
      const cached = this.subscriptionUploads.get(id);
      if (!refresh && cached?.items && cached.expires > Date.now()) return Promise.resolve(this.labelChannelUploads(cached.items, id));
      const requests = this.uploadRequests;
      const cache = this.subscriptionUploads;
      const key = id + (refresh ? ':refresh' : '');
      if (!requests.has(key)) {
        const request = API.ytChannelUploads(id, 1, refresh)
          .then(result => {
            const items = this.labelChannelUploads(result.items || [], id);
            if (!cache.get(id)?.loading) cache.set(id, { items, expires: Date.now() + 10 * 60_000 });
            return items;
          })
          .finally(() => requests.delete(key));
        requests.set(key, request);
      }
      return requests.get(key);
    }

    warmSubscriptions() {
      const app = window.Alpine?.store('app');
      const connection = navigator.connection;
      if (!this.hasAttribute('workspace') || !this.isConnected || document.hidden || !app?.authed || app.offlineMode ||
          connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType || '') ||
          !this.recommendationFollows().length || Date.now() - (this.subscriptionWarmAt || 0) < 10_000) return;
      this.subscriptionWarmAt = Date.now();
      this.loadSubscriptionUploads(false, 2);
    }

    scheduleRecentUploads() {
      if (this.recentFrame) return;
      this.recentFrame = requestAnimationFrame(() => {
        this.recentFrame = 0;
        if (this.isConnected && !this.query && this.view === 'subscriptions' && !this.channelView) {
          this.renderRecentUploads();
          this.observeFollowedArtwork();
        }
      });
    }

    async loadSubscriptionUploads(refresh = false, limit = Infinity) {
      // The Google uploads playlist has no membership marker. Read the
      // channel's public uploads, where yt-dlp can report availability.
      const linked = (this.feed?.channels || []).slice(0, this.feed?.feed_channel_limit || 40);
      const ids = [...new Set([...this.follows(), ...linked].map(row => row.id).filter(id => channelId.test(id)))];
      const now = Date.now();
      const active = () => this.isConnected && !this.query && this.view === 'subscriptions' && !this.channelView;
      const pending = ids.filter(id => {
        const current = this.subscriptionUploads.get(id);
        return !current?.loading && (refresh || !current || current.expires <= now);
      }).slice(0, limit);
      if (!pending.length) return;
      for (const id of pending) {
        this.subscriptionUploads.set(id, { ...this.subscriptionUploads.get(id), loading: true });
      }
      if (active()) this.scheduleRecentUploads();
      const cache = this.subscriptionUploads;
      const worker = async () => {
        while (pending.length && this.isConnected) {
          const id = pending.shift();
          const previous = this.subscriptionUploads.get(id);
          try {
            const items = await this.channelUploadItems(id, refresh);
            cache.set(id, { items, expires: Date.now() + 10 * 60_000 });
          } catch {
            cache.set(id, { items: previous?.items || [], expires: Date.now() + 60_000 });
          }
          if (cache !== this.subscriptionUploads) return;
          if (active()) this.scheduleRecentUploads();
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker));
      if (cache !== this.subscriptionUploads) return;
      for (const id of pending) {
        const previous = this.subscriptionUploads.get(id);
        if (previous) previous.loading = false;
      }
      this.saveUploadSnapshot();
      if (active()) this.scheduleRecentUploads();
    }

    saveUploadSnapshot() {
      if (!this.identity) return;
      const followed = new Set(this.recommendationFollows().map(row => row.id));
      const saved = [...this.subscriptionUploads].filter(([id, entry]) =>
        followed.has(id) && entry.items && !entry.loading).slice(0, 100);
      try { localStorage.setItem('pimedia.youtube.uploads.v2:' + this.identity, JSON.stringify(saved)); } catch {}
    }

    recentSubscriptionUploads() {
      const followed = this.recommendationFollows();
      const local = followed.map(row => this.subscriptionUploads.get(row.id)?.items || []);
      const batches = local;
      const items = new Map();
      const count = Math.max(0, ...batches.map(batch => batch.length));
      for (let index = 0; index < count; index++) {
        for (const batch of batches) {
          const row = batch[index];
          if (row && this.availableVideo(row) && (!items.has(row.id) || row.published_at)) items.set(row.id, row);
        }
      }
      return [...items.values()].sort((a, b) => uploadTimestamp(b) - uploadTimestamp(a));
    }

    recommendationFollows() {
      return [...new Map([...this.follows(), ...(this.feed?.channels || [])]
        .filter(channel => channelId.test(channel.id)).map(channel => [channel.id, channel])).values()];
    }

    recommendationSource(key, load) {
      const cached = this.recommendationSources.get(key);
      if (cached && cached.expires > Date.now()) return cached.items;
      const entry = { expires: Date.now() + 10 * 60_000 };
      entry.items = load().then(result => result.items || []).catch(() => {
        if (this.recommendationSources.get(key) === entry) this.recommendationSources.delete(key);
        return [];
      });
      this.recommendationSources.set(key, entry);
      if (this.recommendationSources.size > 24) this.recommendationSources.delete(this.recommendationSources.keys().next().value);
      return entry.items;
    }

    async recommendationCandidates(seeds, channels, refresh = false, onResults) {
      const topics = [...new Set(seeds.map(item => recommendations.query(item.title)).filter(Boolean))];
      const uploads = [...new Set(channels.filter(id => channelId.test(id)))];
      const requests = [
        ...topics.map(topic => this.recommendationSource('topic:' + topic, () => API.ytRecommendationCandidates(topic))),
        ...uploads.map(id => {
          const key = 'channel:' + id;
          if (refresh) this.recommendationSources.delete(key);
          return this.recommendationSource(key, async () => ({ items: await this.channelUploadItems(id, refresh) }));
        }),
      ];
      const groups = await Promise.all(requests.map(async request => {
        const items = await request;
        if (items.length) onResults?.(items);
        return items;
      }));
      return groups.flat();
    }

    recordInterest(action, title, channel = '') {
      const topic = recommendations.query(title).slice(0, 200);
      if (topic && !Alpine.store('app').offlineMode) {
        this.profile?.change({ kind: 'interest', interest: { action, title: topic, channel_id: channel || '' } });
      }
    }

    availableVideo(item) {
      return !this.restrictedVideos?.has(item.id) && !restrictedAvailability.has(item.availability);
    }

    hideRestrictedVideo(id) {
      this.restrictedVideos.add(id);
      if (this.restrictedVideos.size > 256) this.restrictedVideos.delete(this.restrictedVideos.values().next().value);
      if (this.identity) {
        try { localStorage.setItem('pimedia.youtube.restricted:' + this.identity, JSON.stringify([...this.restrictedVideos])); }
        catch {}
      }
      this.renderBrowse();
    }

    recommendedItems(rows) {
      const dismissed = new Set(this.profile?.state.dismissed || []);
      return rows.filter(item => !dismissed.has(item.id) && this.availableVideo(item));
    }

    homeSignals() {
      return JSON.stringify([
        2, // Re-rank snapshots from before the subscription mix changed.
        this.history().slice(0, 15).map(row => [row.id, row.completed || row.position >= Math.min(45, (row.duration || 85) * .35)]),
        this.recommendationFollows().map(row => row.id).sort(),
        this.profile?.state.interests || [],
        this.profile?.state.dismissed || [],
      ]);
    }

    restoreHomeSnapshot() {
      const snapshot = this.homeSnapshot;
      if (snapshot?.signals !== this.homeSignals() || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.pages)) return;
      this.suggestions = snapshot.items;
      this.suggestionPages = snapshot.pages;
    }

    async loadSuggestions(refresh = false) {
      const signals = this.homeSignals();
      if (!refresh && this.homeSnapshot?.signals === signals && this.homeSnapshot.expires > Date.now()) return;
      const profile = this.profile;
      const history = this.history();
      const follows = this.recommendationFollows();
      const channels = recommendations.subscriptionChannels(follows, history, 6);
      const request = ++this.suggestionRequest;
      this.loadingMoreSuggestions = false;
      const active = () => this.isConnected && this.profile === profile && this.suggestionRequest === request;
      const publish = (candidates, subscriptionSeeds = []) => {
        if (!active()) return;
        this.suggestions = recommendations.rank({
          history: this.history(), follows, subscriptionSeeds, candidates: candidates.filter(item => this.availableVideo(item)), limit: 24,
          signals: profile?.state.interests, dismissed: profile?.state.dismissed,
        });
        if (!this.query && this.view === 'home' && !this.channelView && !this.watchCurrent) this.renderBrowse();
      };
      const linked = this.recentSubscriptionUploads();
      const watched = recommendations.seeds(history);
      const genre = watched.map(item => recommendations.topicQuery(item.title)).find(Boolean);
      const recentInterest = profile?.state.interests?.[0];
      const seeds = [...watched.slice(0, 1), ...(recentInterest ? [recentInterest] : []), ...(genre ? [{ title: genre }] : []), ...watched.slice(1)].slice(0, 3);
      const early = [...linked];
      const publishEarly = items => {
        early.push(...items);
        if (!this.suggestions.length && early.length) publish(early, linked);
      };
      publishEarly([]);
      const uploadsRequest = this.recommendationCandidates([], channels, refresh, publishEarly);
      const watchMatches = this.recommendationCandidates(seeds, [], false, publishEarly);
      const uploads = await uploadsRequest;
      if (!active()) return;
      this.saveUploadSnapshot();
      const subscribed = [...linked, ...uploads];
      const topics = recommendations.seeds(subscribed.filter(row => row.title), true);
      const matches = await watchMatches;
      const remaining = await this.recommendationCandidates(topics.slice(0, 3 - seeds.length), []);
      if (!active()) return;
      const chosen = new Set(channels);
      this.suggestionPages = [
        ...follows.filter(row => !chosen.has(row.id)).map(row => ({ id: row.id, page: 1 })),
        ...channels.map(id => ({ id, page: 2 })),
      ];
      const candidates = [...subscribed, ...matches, ...remaining];
      if (!candidates.length && this.homeSnapshot?.signals === signals && this.suggestions.length) return;
      publish(candidates, topics);
      if (this.identity && this.suggestions.length && this.homeSignals() === signals) {
        this.homeSnapshot = { signals, expires: Date.now() + 5 * 60_000, items: this.suggestions, pages: this.suggestionPages };
        try { localStorage.setItem('pimedia.youtube.home.v3:' + this.identity, JSON.stringify(this.homeSnapshot)); } catch {}
      }
    }

    async loadMoreSuggestions() {
      if (this.loadingMoreSuggestions || !this.suggestionPages?.length || !this.isConnected ||
          this.view !== 'home' || this.query || this.channelView || this.watchCurrent) return;
      const request = this.suggestionRequest;
      const pages = this.suggestionPages.slice(0, 4);
      this.loadingMoreSuggestions = true;
      const more = this.ui.content.querySelector('.recommendations-more');
      if (more) {
        more.disabled = true;
        more.textContent = 'Loading more videos…';
      }
      const results = await Promise.all(pages.map(async ({ id, page }) => {
        try {
          const result = await API.ytChannelUploads(id, page);
          return { id, ...result, items: this.labelChannelUploads(result.items || [], id) };
        }
        catch { return { id, items: [] }; }
      }));
      if (this.suggestionRequest !== request) return;
      const candidates = results.flatMap(result => result.items || []);
      this.suggestionPages = [...this.suggestionPages.slice(pages.length),
        ...results.filter(result => result.next_page).map(result => ({ id: result.id, page: result.next_page }))];
      const existing = new Set(this.suggestions.map(row => row.id));
      const next = recommendations.rank({
        history: this.history(), follows: this.recommendationFollows(), candidates, limit: 48,
        signals: this.profile?.state.interests, dismissed: this.profile?.state.dismissed,
      }).filter(row => !existing.has(row.id));
      this.suggestions = [...this.suggestions, ...next];
      this.loadingMoreSuggestions = false;
      if (!this.isConnected || this.view !== 'home' || this.query || this.channelView || this.watchCurrent) return;
      const grid = this.ui.content.querySelector('.home-recommendations .results');
      if (!grid || !more?.isConnected) { this.renderBrowse(); return; }
      this.updateVideoGrid(grid, [...grid.videoItems, ...next])();
      if (!this.suggestionPages.length) more.remove();
      else {
        more.disabled = false;
        more.textContent = 'Load more recommendations';
      }
    }

    makeButton(label, action) {
      const button = node('button', 'quiet', label);
      button.type = 'button';
      button.addEventListener('click', action);
      return button;
    }

    image(item) {
      const img = node('img');
      img.dataset.artwork = `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      if (item.offlineRecord) {
        window.PiMediaOffline.youtubeCoverObjectUrl(item.offlineRecord).then(url => {
          if (!url) return;
          if (!img.isConnected) { URL.revokeObjectURL(url); return; }
          img.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
          img.src = url;
        }).catch(() => {});
      }
      return img;
    }

    setVideoByline(byline, item) {
      const creator = this.channelName(item);
      const uploaded = videoUploadTime(item);
      byline.replaceChildren(creator);
      if (uploaded) {
        if (creator) byline.append(document.createTextNode(' · '));
        byline.append(uploaded);
      }
    }

    card(item, queue) {
      const button = node('button', 'video');
      button.type = 'button';
      const thumb = node('span', 'thumb');
      thumb.append(this.image(item));
      const seconds = Math.floor(item.duration);
      if (seconds > 0) thumb.append(node('span', 'duration', `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`));
      const meta = node('span', 'video-meta');
      const byline = node('small', 'video-byline');
      this.setVideoByline(byline, item);
      meta.append(node('strong', '', item.title), byline);
      button.append(thumb, meta);
      const card = this.videoActions(item, button);
      card.videoItem = item;
      if (channelId.test(item.channel_id)) card.dataset.channelId = item.channel_id;
      button.addEventListener('click', () => this.play(card.videoItem || item, typeof queue === 'function' ? queue() : queue));
      return card;
    }

    videoActions(item, button) {
      const card = node('div', 'video-actions' + (button.classList.contains('feature') ? ' featured-actions' : ''));
      const trigger = this.videoMore(item);
      card.append(button, trigger);
      const artwork = button.querySelector('.thumb, .feature-art');
      card.addEventListener('pointerenter', event => {
        if (event.pointerType === 'touch' || !hoverPointer?.matches || reduceMotion?.matches) return;
        const video = card.videoItem || item;
        if (!artwork || !videoId.test(video.id) || video.offlineRecord || !this.availableVideo(video) || this.videoMenu ||
            (video.duration > 0 && video.duration < 30) || Alpine.store('app')?.offlineMode) return;
        this.stopVideoPreview();
        const preview = { artwork };
        this.videoPreview = preview;
        preview.timer = setTimeout(() => this.startVideoPreview(preview, video.id), 550);
      });
      card.addEventListener('pointerleave', () => {
        if (this.videoPreview?.artwork === artwork) this.stopVideoPreview();
      });
      card.addEventListener('contextmenu', event => {
        event.preventDefault();
        this.openVideoActions(card.videoItem || item, trigger, event);
      });
      trigger.videoItem = () => card.videoItem || item;
      return card;
    }

    async startVideoPreview(preview, id) {
      const pending = this.previewRequests ||= new Set();
      if (pending.size >= 2) await Promise.race([...pending].map(request => request.catch(() => {})));
      if (this.videoPreview !== preview) return;
      const current = this.player()?.video?.();
      if (!preview.artwork.isConnected || (current && !current.paused)) {
        this.stopVideoPreview();
        return;
      }
      preview.timer = setTimeout(() => this.stopVideoPreview(), 9000);
      try {
        const request = API.ytPlay(id, 360);
        pending.add(request);
        const source = await request.finally(() => pending.delete(request));
        if (this.videoPreview !== preview || !preview.artwork.isConnected) {
          if (source?.token) API.ytStop(source.token).catch(() => {});
          if (this.videoPreview === preview) this.stopVideoPreview();
          return;
        }
        preview.token = source.token;
        const clip = preview.clip = node('video', 'thumbnail-preview');
        clip.muted = clip.defaultMuted = clip.playsInline = true;
        clip.setAttribute('aria-hidden', 'true');
        clip.tabIndex = -1;
        const stop = () => {
          if (this.videoPreview === preview) this.stopVideoPreview();
        };
        clip.addEventListener('playing', () => {
          clip.toggleAttribute('data-playing', true);
          clearTimeout(preview.timer);
          preview.timer = setTimeout(stop, 3000);
        }, { once: true });
        clip.addEventListener('ended', stop, { once: true });
        clip.addEventListener('error', stop, { once: true });
        preview.artwork.append(clip);
        if (source.kind === 'file' || clip.canPlayType('application/vnd.apple.mpegurl')) {
          clip.src = source.url;
        } else {
          await window.PiMediaWarmVideoEngine?.();
          if (this.videoPreview !== preview) return;
          const Hls = window.Hls;
          if (!Hls?.isSupported()) { stop(); return; }
          const hls = preview.hls = new Hls({ enableWorker: false, maxBufferLength: 4, backBufferLength: 0 });
          hls.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) stop(); });
          hls.loadSource(source.url);
          hls.attachMedia(clip);
        }
        await clip.play();
      } catch {
        if (this.videoPreview === preview) this.stopVideoPreview();
      }
    }

    stopVideoPreview() {
      const preview = this.videoPreview;
      if (!preview) return;
      this.videoPreview = null;
      clearTimeout(preview.timer);
      preview.hls?.destroy();
      if (preview.clip) {
        preview.clip.pause();
        preview.clip.removeAttribute('src');
        preview.clip.load();
        preview.clip.remove();
      }
      if (preview.token) API.ytStop(preview.token).catch(() => {});
    }

    videoMore(item) {
      const trigger = node('button', 'video-more');
      trigger.type = 'button';
      trigger.setAttribute('aria-label', 'More options for ' + item.title);
      trigger.setAttribute('aria-expanded', 'false');
      trigger.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="13" cy="8" r="1.2"/></svg>';
      trigger.addEventListener('click', event => this.openVideoActions(trigger.videoItem?.() || item, trigger, event));
      return trigger;
    }

    async openVideoActions(item, trigger, event) {
      this.stopVideoPreview();
      const wasOpen = this.videoMenu?.trigger === trigger;
      this.videoMenu?.close();
      if (wasOpen && event?.type !== 'contextmenu') return;
      const popup = node('div', 'video-options');
      const save = this.makeButton('Save offline', () => {
        if (save.getAttribute('aria-disabled') === 'true') return;
        close(true);
        this.saveOffline(item);
      });
      const saveLabel = node('span', '', 'Save offline');
      save.classList.add('video-option');
      save.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m-4-4 4 4 4-4M5 16v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3"/></svg>';
      const tile = node('span', 'video-option-icon');
      tile.append(save.firstElementChild);
      save.append(tile, saveLabel);
      const queued = this.playQueue.some(row => row.id === item.id);
      const queue = this.makeButton(queued ? 'Remove from queue' : 'Add to queue', () => {
        if (queue.getAttribute('aria-disabled') === 'true') return;
        if (queued) this.playQueue = this.playQueue.filter(row => row.id !== item.id);
        else {
          this.playQueue.push(item);
          this.recordInterest('queue', item.title, item.channel_id);
        }
        close(true);
        this.player()?.external?.refreshQueue?.();
        Alpine.store('app')?.toast(queued ? 'Removed from queue' : 'Added to queue');
      });
      queue.classList.add('video-option');
      const queueLabel = node('span', '', queue.textContent);
      const queueTile = node('span', 'video-option-icon');
      const queueMark = queued ? 'M17 16h5' : 'M19.5 13.5v5M17 16h5';
      queueTile.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h16M3 11h12M3 16h10' + queueMark + '"/></svg>';
      queue.replaceChildren(queueTile, queueLabel);
      if (item.id === this.watchCurrent?.id) {
        queueLabel.textContent = 'Now playing';
        queue.setAttribute('aria-disabled', 'true');
      }
      popup.append(queue, save);
      if (this.profile?.active()) {
        const dismissed = this.profile.state.dismissed?.includes(item.id);
        const feedback = this.makeButton('Not interested', () => {
          if (dismissed || !this.profile?.active()) return;
          close(true);
          this.profile.change({ kind: 'dismiss', dismissed_video: item.id });
        });
        feedback.classList.add('video-option');
        feedback.disabled = !!dismissed;
        const icon = node('span', 'video-option-icon');
        icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m6.4 6.4 11.2 11.2"/></svg>';
        feedback.replaceChildren(icon, node('span', '', dismissed ? 'Marked not interested' : 'Not interested'));
        popup.append(feedback);
      }
      const close = this.openOptions(popup, trigger);
      const record = await window.PiMediaOffline?.getFile?.(this.offlineRoot(), item.id + '.mp4').catch(() => null);
      const savedAtQuality = record?.youtube_compatible && (record.youtube_requested_height ?? record.youtube_height) === window.PiMediaYouTubeDownloadQuality.get();
      if (this.offlineBusy.has('youtube-offline:' + API.cacheIdentity() + ':' + item.id) || record) {
        saveLabel.textContent = this.offlineBusy.has('youtube-offline:' + API.cacheIdentity() + ':' + item.id) ? 'Saving…' : savedAtQuality ? 'Saved offline' : 'Replace offline copy';
        if (this.offlineBusy.has('youtube-offline:' + API.cacheIdentity() + ':' + item.id) || savedAtQuality) save.setAttribute('aria-disabled', 'true');
      }
    }

    openOptions(popup, trigger) {
      const close = (restore = false) => {
        controller.abort();
        popup.remove();
        trigger.setAttribute('aria-expanded', 'false');
        this.videoMenu = null;
        if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
      };
      const controller = new AbortController();
      const { signal } = controller;
      this.videoMenu = { trigger, close };
      trigger.setAttribute('aria-expanded', 'true');
      if (popup.showPopover) popup.popover = 'manual';
      this.shadowRoot.append(popup);
      popup.showPopover?.();
      const bounds = trigger.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? innerWidth);
      const bottom = top + (viewport?.height ?? innerHeight);
      const x = bounds.right - popup.offsetWidth;
      const y = bounds.bottom + 3 + popup.offsetHeight <= bottom - 8
        ? bounds.bottom + 3 : bounds.top - popup.offsetHeight - 3;
      popup.style.left = Math.max(left + 8, Math.min(x, right - popup.offsetWidth - 8)) + 'px';
      popup.style.top = Math.max(top + 8, Math.min(y, bottom - popup.offsetHeight - 8)) + 'px';
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        popup.style.transformOrigin = y > bounds.top ? 'top right' : 'bottom right';
        popup.animate([{ opacity: 0, scale: .96 }, { opacity: 1, scale: 1 }],
          { duration: 170, easing: 'cubic-bezier(.2,.75,.2,1)' });
      }
      document.addEventListener('pointerdown', e => {
        if (!e.composedPath().some(target => target === popup || target === trigger)) close();
      }, { signal, capture: true });
      window.addEventListener('scroll', e => { if (!e.composedPath().includes(popup)) close(); }, { signal, capture: true });
      window.addEventListener('resize', () => close(), { signal });
      popup.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } }, { signal });
      const buttons = [...popup.querySelectorAll('button')];
      popup.addEventListener('keydown', e => {
        const index = buttons.indexOf(this.shadowRoot.activeElement);
        const next = { ArrowDown: (index + 1) % buttons.length, ArrowUp: (index + buttons.length - 1) % buttons.length,
          Home: 0, End: buttons.length - 1 }[e.key];
        if (next == null) return;
        e.preventDefault();
        buttons[next]?.focus();
      }, { signal });
      (popup.querySelector('[aria-checked="true"]') || buttons[0])?.focus({ preventScroll: true });
      return close;

    }

    searchSort() {
      const order = searchOrders.find(([key]) => key === this.searchOrder)[1];
      const trigger = this.makeButton('', () => {
        const wasOpen = this.videoMenu?.trigger === trigger;
        this.videoMenu?.close();
        if (wasOpen) return;
        const popup = node('div', 'video-options');
        popup.setAttribute('role', 'menu');
        popup.setAttribute('aria-label', 'Sort videos');
        for (const [key, title] of searchOrders) {
          const option = this.makeButton(title, () => {
            this.searchOrder = key;
            this.renderBrowse();
            this.shadowRoot.querySelector('.search-sort')?.focus({ preventScroll: true });
          });
          option.classList.add('video-option');
          option.setAttribute('role', 'menuitemradio');
          option.setAttribute('aria-checked', String(key === this.searchOrder));
          popup.append(option);
        }
        this.openOptions(popup, trigger);
      });
      trigger.classList.add('search-sort');
      trigger.setAttribute('aria-haspopup', 'menu');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.append(node('span', '', 'Sort videos'), node('strong', '', order));
      trigger.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>');
      return trigger;
    }

    list(container, title, items) {
      const videos = [...new Map((items || []).filter(item => videoId.test(item.id)).map(item => [item.id, item])).values()];
      if (!videos.length) return;
      if (title) container.append(node('h2', 'list-title', title));
      const grid = node('div', 'results');
      grid.dataset.videoGrid = JSON.stringify([this.view, this.query, this.channelView?.id, title, title ? '' : this.topic]);
      grid.videoItems = videos;
      container.append(grid);
    }

    updateVideoGrid(grid, items) {
      const existing = new Map([...grid.children].map(card => [card.dataset.videoId, card]));
      const reordered = items.length !== existing.size ||
        items.some((item, index) => grid.children[index]?.dataset.videoId !== item.id);
      const animate = reordered && !reduceMotion?.matches;
      const visible = rect => rect.width && rect.height && rect.bottom > 0 && rect.top < innerHeight;
      const from = new Map();
      if (animate) {
        for (const card of existing.values()) {
          const rect = card.getBoundingClientRect();
          if (visible(rect)) from.set(card, rect);
        }
      }
      grid.videoItems = items;
      const added = new Set();
      items.forEach((item, index) => {
        let card = existing.get(item.id);
        existing.delete(item.id);
        if (!card) {
          card = this.card(item, () => grid.videoItems);
          card.dataset.videoId = item.id;
          const image = card.querySelector('img[data-artwork]');
          if (image && !image.hidden) image.src = image.dataset.artwork;
          added.add(card);
        } else if (card.videoItem !== item) {
          card.videoItem = item;
          const title = card.querySelector('.video-meta strong');
          if (title.textContent !== item.title) title.textContent = item.title;
          this.setVideoByline(card.querySelector('.video-byline'), item);
        }
        if (grid.children[index] !== card) grid.insertBefore(card, grid.children[index] || null);
      });
      existing.forEach(card => card.remove());
      return () => {
        if (!animate || !grid.isConnected) return;
        const changes = [];
        for (const card of new Set([...from.keys(), ...added])) {
          if (card.parentElement !== grid) continue;
          cardMotion.get(card)?.cancel();
          const rect = card.getBoundingClientRect();
          if (!visible(rect)) continue;
          const start = from.get(card);
          const x = start ? start.left - rect.left : 0;
          const y = start ? start.top - rect.top : 9;
          if (start && Math.abs(x) < 1 && Math.abs(y) < 1) continue;
          changes.push({ card, enter: !start, x, y });
        }
        let index = 0;
        for (const { card, enter, x, y } of changes) {
          const animation = card.animate([
            { translate: `${x}px ${y}px`, opacity: enter ? .2 : 1 },
            { translate: 'none', opacity: 1 },
          ], { duration: 300, delay: enter ? Math.min(index++, 5) * 25 : 0, easing: 'cubic-bezier(.22,.8,.25,1)', fill: 'backwards' });
          cardMotion.set(card, animation);
        }
      };
    }

    empty(container, title, body) {
      const panel = node('div', 'empty');
      panel.append(node('h2', '', title), node('p', '', body));
      container.append(panel);
      return panel;
    }

    updateFollowedTile(button, row) {
      const info = this.channelDetails.get(row.id) || row;
      const pending = this.channelDetails.get(row.id) == null;
      const art = node('span', 'followed-art');
      if (info.banner || pending) art.append(this.channelArtwork('followed-banner', info.banner, pending));
      art.append(this.channelArtwork('channel-avatar', info.avatar, pending, (info.title || 'Y').charAt(0)));
      for (const image of art.querySelectorAll('img[data-artwork]')) image.src = image.dataset.artwork;
      button.replaceChildren(art, node('strong', '', info.title));
    }

    renderLocalSubscriptions(content) {
      const follows = this.follows();
      if (!follows.length) {
        if (!this.account?.connected) this.empty(content, 'Follow your favourite channels', 'Open a video and tap Subscribe to find its uploads here.');
        return;
      }
      content.append(node('h2', 'list-title', 'Channels you follow'));
      const strip = this.followedStrip ||= node('div', 'followed-channels');
      const existing = new Map([...strip.children].map(button => [button.dataset.channelId, button]));
      const buttons = follows.map(row => {
        if (existing.has(row.id)) return existing.get(row.id);
        const button = node('button', 'followed-channel');
        button.type = 'button';
        button.dataset.channelId = row.id;
        button.addEventListener('click', () => this.openChannel(this.channelDetails.get(row.id) || row));
        this.updateFollowedTile(button, row);
        return button;
      });
      if (buttons.length !== strip.children.length || buttons.some((button, index) => button !== strip.children[index])) {
        strip.replaceChildren(...buttons);
      }
      content.append(strip);
    }

    observeFollowedArtwork() {
      const strip = this.followedStrip;
      if (!strip?.isConnected) return;
      const loading = this.recommendationFollows().some(row => this.subscriptionUploads.get(row.id)?.loading);
      if (loading && !this.ui.content.querySelector('.subscription-recent .results')) return;
      for (const button of strip.children) {
        if (!this.channelDetails.has(button.dataset.channelId)) this.followedArtwork.observe(button);
      }
    }

    renderRecentUploads(container = this.ui.content.querySelector('.subscription-recent')) {
      if (!container) return;
      const recent = this.recentSubscriptionUploads();
      this.recentCards = recent;
      let grid = container.querySelector('.results');
      if (recent.length) {
        if (!grid) {
          grid = node('div', 'results');
          container.replaceChildren(node('h2', 'list-title', 'Recent uploads'), grid);
        }
        this.updateVideoGrid(grid, recent)();
        return;
      }
      container.replaceChildren();
      if (this.loadingFeed || this.recommendationFollows().some(row => this.subscriptionUploads.get(row.id)?.loading)) this.showLoading(container);
      else if (this.recommendationFollows().length) container.append(node('p', 'status', 'No recent uploads available.'));
    }

    showLoading(container) {
      const placeholder = node('div');
      placeholder.setAttribute('role', 'status');
      placeholder.setAttribute('aria-label', 'Loading videos');
      placeholder.innerHTML = skeletonCards;
      container.append(placeholder);
    }

    retainArtwork(container, render) {
      const existing = new Map();
      for (const image of container.querySelectorAll('img[data-artwork]')) {
        if (image.closest('.results')) continue;
        const key = image.dataset.artwork;
        const group = existing.get(key) || [];
        group.push(image);
        existing.set(key, group);
      }
      const draft = document.createDocumentFragment();
      render(draft);
      const grids = new Map([...container.querySelectorAll('.results[data-video-grid]')]
        .map(grid => [grid.dataset.videoGrid, grid]));
      const motions = [];
      for (const next of draft.querySelectorAll('.results[data-video-grid]')) {
        const grid = grids.get(next.dataset.videoGrid) || next;
        motions.push(this.updateVideoGrid(grid, next.videoItems));
        if (grid !== next) next.replaceWith(grid);
      }
      for (const image of draft.querySelectorAll('img[data-artwork]')) {
        if (image.closest('.results')) continue;
        const previous = existing.get(image.dataset.artwork)?.shift();
        if (previous && previous !== image && previous.className.replace(' skeleton-art', '') === image.className.replace(' skeleton-art', '')) image.replaceWith(previous);
        else if (!image.getAttribute('src') && !image.hidden) image.src = image.dataset.artwork;
      }
      const recent = container.querySelector('.subscription-recent');
      const placeholder = draft.querySelector('.subscription-recent');
      if (recent && placeholder) {
        // Keep the existing grid connected while refreshing either side of it.
        while (recent.previousSibling) recent.previousSibling.remove();
        while (recent.nextSibling) recent.nextSibling.remove();
        while (placeholder.previousSibling) recent.before(draft.firstChild);
        placeholder.remove();
        container.append(draft);
        this.renderRecentUploads(recent);
      } else container.replaceChildren(draft);
      motions.forEach(play => play());
    }

    renderBrowse() {
      this.stopVideoPreview();
      this.videoMenu?.close();
      const content = this.ui.content;
      content.toggleAttribute('data-home', this.view === 'home' && !this.query && !this.channelView);
      const followScroll = content.querySelector('.followed-channels')?.scrollLeft || 0;
      this.followedArtwork.disconnect();
      this.recommendationObserver.disconnect();
      this.retainArtwork(content, draft => this.renderBrowseContent(draft));
      const followed = content.querySelector('.followed-channels');
      if (followed) {
        followed.scrollLeft = followScroll;
        this.observeFollowedArtwork();
      }
    }

    filterButtons(label, options, value, select) {
      const bar = node('div', 'channel-row filter-row');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', label);
      for (const [key, title] of options) {
        const button = this.makeButton(title, () => select(key));
        button.dataset.filter = key;
        button.setAttribute('aria-pressed', String(value === key));
        bar.append(button);
      }
      return bar;
    }

    async loadSavedVideos() {
      if (!Alpine.store('app').offlineMode) {
        if (this.savedVideos) { this.savedVideos = null; this.renderBrowse(); }
        return;
      }
      const files = await window.PiMediaOffline.listFiles().catch(() => []);
      if (!this.isConnected || !Alpine.store('app').offlineMode) return;
      this.savedVideos = files.filter(item => item.youtube_id).map(item => ({
        ...item, id: item.youtube_id, title: item.title || item.filename, offlineRecord: item,
      }));
      this.renderBrowse();
    }

    renderBrowseContent(content) {
      if (!this.browseTouch) this.ui.segments.style.setProperty('--tab-position', views.indexOf(this.view));
      this.ui.segments.toggleAttribute('data-selected', !this.query);
      this.ui.segments.querySelectorAll('button').forEach(button =>
        button.setAttribute('aria-pressed', String(!this.query && !this.channelView && button.dataset.view === this.view)));
      if (this.hasAttribute('workspace')) this.dispatchEvent(new CustomEvent('pimedia:youtube-view', { bubbles: true }));
      if (Alpine.store('app').offlineMode) {
        const saved = this.savedVideos;
        if (!saved) this.showLoading(content);
        else if (saved.length) this.list(content, 'Saved on this device', saved);
        else this.empty(content, 'No saved YouTube videos', 'Save a video while online to watch it here.');
        return;
      }
      if (this.channelView) {
        const channel = this.channelView;
        const uploads = this.channelUploads.get(channel.id + ':' + this.channelFilter);
        content.append(this.makeButton('Back', () => this.closeChannel()), this.channelCard(channel, true));
        const sort = this.channelFilter;
        const controls = node('div', 'channel-upload-controls');
        controls.append(this.filterButtons('Channel uploads', channelFilters, sort, filter => {
          if (filter === this.channelFilter) return;
          this.channelFilter = filter;
          this.loadChannel(channel.id);
          this.shadowRoot.querySelector('[aria-label="Channel uploads"] [aria-pressed="true"]')?.focus({ preventScroll: true });
        }));
        if (sort !== 'shorts') {
          const playAll = this.makeButton('Play All', () => this.playChannelUploads(channel.id, sort, uploads));
          playAll.classList.add('channel-play-all');
          playAll.disabled = !uploads?.items?.some(item => this.availableVideo(item));
          controls.append(playAll);
        }
        content.append(controls);
        if (uploads?.items?.length) this.list(content, '', uploads.items);
        if (uploads?.error) {
          this.empty(content, 'Uploads unavailable', uploads.error)
            .append(this.makeButton('Try again', () => this.loadChannel(channel.id, uploads.nextPage || 1)));
        } else if (uploads?.nextPage) {
          const more = this.makeButton(uploads.loading ? 'Loading…' : 'Load more', () => this.loadChannel(channel.id, uploads.nextPage));
          more.classList.add('list-action');
          more.disabled = !!uploads.loading;
          content.append(more);
        } else if (!uploads || uploads.loading) this.showLoading(content);
        else if (!uploads.items?.length) content.append(node('p', 'status', 'No uploads available.'));
        return;
      }
      if (this.query) {
        if (this.hasAttribute('workspace')) {
          const back = this.makeButton('Back', () => this.closeSearch());
          back.classList.add('search-back');
          back.insertAdjacentHTML('afterbegin', icon('back'));
          content.append(back);
        }
        content.append(this.filterButtons('Result type', searchTypes, this.searchType, type => {
          this.searchType = type;
          this.renderBrowse();
          this.shadowRoot.querySelector('[aria-label="Result type"] [aria-pressed="true"]')?.focus({ preventScroll: true });
        }));
        if (this.searchType !== 'videos') {
          for (const channel of this.searchChannels) content.append(this.channelCard(channel));
          if (this.searchType === 'channels' && !this.searching && !this.searchChannels.length) {
            content.append(node('p', 'status', 'No matching channels.'));
          }
        }
        if (this.searchType !== 'channels' && this.searchResults.length) {
          content.append(this.searchSort());
          const items = [...this.searchResults];
          const date = item => Number(item.published_at_estimate) || Date.parse(String(item.upload_date || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')) / 1000 || 0;
          if (this.searchOrder === 'latest') items.sort((a, b) => date(b) - date(a));
          if (this.searchOrder === 'popular') items.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
          this.list(content, 'Search results', items);
        }
        return;
      }
      const history = this.history();
      if (this.view === 'history') {
        if (history.length) {
          this.list(content, 'Watched in Atrium', history);
          const clearHistory = this.makeButton('Clear history', () => {
            this.suggestionRequest++;
            this.profile?.change({ kind: 'clear-history' });
          });
          clearHistory.classList.add('list-action');
          content.append(clearHistory);
        } else this.empty(content, 'Nothing watched yet', 'Videos you open in Atrium will appear here on this device.');
        return;
      }
      if (this.view === 'subscriptions') {
        this.renderLocalSubscriptions(content);
        const uploads = node('div', 'subscription-recent');
        content.append(uploads);
        if (!this.ui.content.querySelector('.subscription-recent')) this.renderRecentUploads(uploads);
        if (!this.account?.connected) {
          if (this.account?.configured) this.empty(content, 'YouTube account', 'Connect to bring over your Google subscriptions.')
            .append(this.makeButton('Connect YouTube', () => this.connect()));
          return;
        }
        if (this.loadingFeed) return;
        if (this.feedError) {
          this.empty(content, 'Subscriptions unavailable', this.feedError)
            .append(this.makeButton('Retry', () => this.loadFeed()), this.makeButton('Reconnect', () => this.connect()),
                    this.makeButton('Disconnect YouTube', () => this.disconnect()));
          return;
        }
        if (!this.recommendationFollows().length) this.empty(content, 'No recent uploads', 'New uploads from your channels will appear here.');
        if (this.feed?.channels?.length) {
          content.append(node('h2', 'list-title', 'Subscribed channels'));
          const channels = node('div', 'channel-row');
          for (const channel of this.feed.channels) {
            if (!/^UC[\w-]{22}$/.test(channel.id)) continue;
            channels.append(this.makeButton(channel.title, () => this.openChannel(channel)));
          }
          content.append(channels);
          if (this.feed.channels.length > this.feed.feed_channel_limit) {
            content.append(node('p', 'status', `Recent uploads cover ${this.feed.feed_channel_limit} subscribed channels.`));
          }
        }
        content.append(this.makeButton('Disconnect YouTube', () => this.disconnect()));
        return;
      }
      const discovery = this.discovery.get(this.topic);
      const featuredIds = new Set();
      const resumable = history.find(item => this.availableVideo(item) && item.position > 0 && (!item.duration || item.position < item.duration - 3));
      if (resumable) {
        const feature = node('button', 'feature');
        const copy = node('span', 'feature-meta');
        copy.append(node('span', '', 'Continue watching'), node('strong', '', resumable.title),
                    node('span', '', this.channelName(resumable)));
        feature.setAttribute('aria-label', 'Resume ' + resumable.title);
        const artwork = node('span', 'feature-art');
        artwork.append(this.featureImage(resumable), node('span', 'resume', '▶ Resume'));
        feature.append(artwork, copy);
        feature.addEventListener('click', () => this.play(resumable, this.suggestions));
        if (this.hasAttribute('workspace')) {
          const featured = node('div', 'home-featured');
          const available = [...new Map(this.recommendedItems(this.suggestions)
            .filter(item => videoId.test(item.id) && !history.some(row => row.id === item.id))
            .map(item => [item.id, item])).values()];
          const companions = available.slice(0, available.length >= 4 ? 4 : 2);
          companions.forEach(item => featuredIds.add(item.id));
          featured.append(this.videoActions(resumable, feature), ...companions.map(item => this.card(item, companions)));
          content.append(featured);
        } else content.append(this.videoActions(resumable, feature));
      }
      const recommended = node('div', 'home-recommendations');
      this.list(recommended, this.recommendationFollows().length ? 'Recommended for you' : 'Related to what you watched', this.recommendedItems(this.suggestions).filter(item => !featuredIds.has(item.id)));
      if (recommended.childElementCount) content.append(recommended);
      if (this.suggestions.length && (this.loadingMoreSuggestions || this.suggestionPages?.length)) {
        const more = this.makeButton(this.loadingMoreSuggestions ? 'Loading more videos…' : 'Load more recommendations',
          () => this.loadMoreSuggestions());
        more.classList.add('list-action', 'recommendations-more');
        more.disabled = this.loadingMoreSuggestions;
        content.append(more);
        if (this.suggestions.length >= 12 && !this.loadingMoreSuggestions) this.recommendationObserver.observe(more);
      }
      const explore = node('details', 'watch-description');
      explore.open = !!this.exploreOpen;
      explore.append(node('summary', '', 'Explore YouTube'));
      explore.addEventListener('toggle', () => {
        if (!explore.isConnected) return;
        this.exploreOpen = explore.open;
        if (explore.open && !this.discovery.has(this.topic)) this.loadDiscovery();
      });
      if (explore.open && !discovery) queueMicrotask(() => {
        if (explore.isConnected && explore.open) this.loadDiscovery();
      });
      content.append(explore);
      const row = node('div', 'channel-row topics');
      for (const [topic, title] of topics) {
        const button = this.makeButton(title, () => { this.topic = topic; this.renderBrowse(); this.loadDiscovery(); });
        button.setAttribute('aria-pressed', String(topic === this.topic));
        row.append(button);
      }
      explore.append(row);
      if (discovery?.items?.length) this.list(explore, '', discovery.items.filter(item => !featuredIds.has(item.id) && this.availableVideo(item)));
      else if (!discovery || discovery.loading) this.showLoading(explore);
      else this.empty(explore, 'Discovery unavailable', discovery.error || 'No videos were found for this topic.')
        .append(this.makeButton('Try again', () => { this.discovery.delete(this.topic); this.loadDiscovery(); }));
    }

    featureImage(item) {
      const image = node('img');
      image.alt = '';
      image.decoding = 'async';
      image.dataset.artwork = 'resume:' + item.id;
      const sizes = ['maxresdefault', 'sddefault', 'hqdefault'];
      let index = 0;
      const load = () => { image.src = `https://i.ytimg.com/vi/${item.id}/${sizes[index]}.jpg`; };
      const fallback = () => {
        if (++index < sizes.length) load();
        else image.hidden = true;
      };
      image.addEventListener('error', fallback);
      image.addEventListener('load', () => {
        if (image.naturalWidth < 300) fallback();
      });
      load();
      return image;
    }

    player() { return window.Alpine?.store('player'); }

    scroller() {
      const workspace = this.closest('.scroll, .torrentDesktopV3Workspace');
      if (workspace) return workspace;
      for (let parent = this.parentElement; parent; parent = parent.parentElement) {
        if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
      }
      return document.scrollingElement;
    }

    startWatchDismiss(event) {
      if (event.pointerType !== 'touch' || !event.isPrimary || this.dismissAnimation || this.minimized ||
          this.hasAttribute('workspace') || !this.watchCurrent || this.player()?.fullscreen ||
          this.player()?.menu || this.scroller()?.scrollTop > 2 ||
          event.composedPath().some(el => el.matches?.('button,input,select,.pmPBottom,.pmPMenu,.pmPEpisodes'))) return;
      this.watchDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, distance: 0, frame: 0 };
    }

    moveWatchDismiss(event) {
      const drag = this.watchDrag;
      if (!drag || event.pointerId !== drag.id) return;
      const dy = event.clientY - drag.y;
      if (!drag.distance && (dy < -8 || Math.abs(event.clientX - drag.x) > Math.max(9, dy))) {
        this.watchDrag = null;
        return;
      }
      if (dy < 6 && !drag.distance) return;
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      drag.distance = Math.max(0, dy);
      if (drag.frame || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      drag.frame = requestAnimationFrame(() => {
        drag.frame = 0;
        this.ui['watch-page'].style.translate = `0 ${drag.distance * .84}px`;
      });
    }

    async endWatchDismiss(cancelled = false) {
      const drag = this.watchDrag;
      this.watchDrag = null;
      if (!drag) return;
      if (drag.frame) cancelAnimationFrame(drag.frame);
      this.dismissAnimation = true;
      const page = this.ui['watch-page'];
      if (!drag.distance && !page.style.translate) { this.dismissAnimation = false; return; }
      const close = !cancelled && drag.distance > 76;
      const current = this.watchCurrent;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const animation = page.animate([
          { translate: `0 ${drag.distance * .84}px`, opacity: 1 },
          { translate: close ? `0 ${Math.max(window.innerHeight * .35, drag.distance * .84 + 80)}px` : '0 0', opacity: close ? 0 : 1 },
        ], { duration: 220, easing: 'cubic-bezier(.22,.75,.22,1)', fill: 'forwards' });
        await animation.finished.catch(() => {});
        if (close && this.watchCurrent === current) this.player()?.minimizeVideo();
        animation.cancel();
      } else if (close && this.watchCurrent === current) {
        this.player()?.minimizeVideo();
      }
      page.style.translate = '';
      setTimeout(() => { this.dismissAnimation = false; }, 0);
    }

    setMinimized(minimized) {
      this.minimized = minimized;
      this.toggleAttribute('data-watching', !minimized);
      this.toggleAttribute('data-minimized', minimized);
      this.ui.browse.hidden = !minimized;
      this.ui['watch-page'].hidden = minimized;
      const scroller = this.watchScroller || this.scroller();
      if (scroller) {
        if (minimized) scroller.scrollTop = this.watchScroll || 0;
        else {
          this.watchScroll = scroller.scrollTop;
          scroller.scrollTop = 0;
        }
      }
    }

    backWithinYouTube() {
      if (this.watchCurrent) {
        const player = this.player();
        if (player?.external?.inlineSlot === this.ui['video-slot']) {
          if (this.minimized) return this.closeChannel();
          player.backFromVideo();
        }
        else this.closeWatch();
        return true;
      }
      return this.closeChannel();
    }

    closeWatch() {
      clearInterval(this.watchTimer);
      const wasMinimized = this.minimized;
      this.watchCurrent = null;
      this.minimized = false;
      this.removeAttribute('data-watching');
      this.removeAttribute('data-minimized');
      this.ui['watch-page'].hidden = true;
      this.ui.browse.hidden = false;
      if (this.isConnected) {
        this.renderBrowse();
        const scroller = this.watchScroller || this.scroller();
        if (scroller && !wasMinimized) scroller.scrollTop = this.watchScroll || 0;
        if (this.view === 'home' && !this.query && !this.channelView) this.loadSuggestions();
      }
    }

    showWatch(item, upcoming, keepMini) {
      const scroller = this.scroller();
      if (!this.watchCurrent || this.minimized) {
        this.watchScroller = scroller;
        this.watchScroll = scroller?.scrollTop || 0;
      }
      this.watchCurrent = item;
      this.ui['video-slot'].parentElement.style.removeProperty('--watch-aspect');
      this.ui['watch-comments'].open = false;
      this.commentsFor = null;
      this.ui['comment-preview'].hidden = true;
      this.setMinimized(keepMini);
      this.renderWatchInfo();
      this.renderUpNext(upcoming);
      if (scroller && !keepMini) scroller.scrollTop = 0;
      if (item.channel_id) this.loadChannelDetails(item.channel_id);
      this.ui['watch-comment-list'].replaceChildren(node('p', 'status', 'Loading comments…'));
      clearInterval(this.watchTimer);
      this.watchTimer = setInterval(() => this.syncWatchSubscription(), 250);
    }

    renderUpNext(items) {
      const related = this.ui['watch-related'];
      this.retainArtwork(related, draft => this.list(draft, 'Up next', items));
      related.hidden = !related.childElementCount;
    }

    syncWatchSubscription() {
      const player = this.player();
      if (!this.watchCurrent || player?.external?.inlineSlot !== this.ui['video-slot']) return;
      const subscribe = this.ui['watch-info'].querySelector('.watch-subscribe');
      if (subscribe && subscribe.getAttribute('aria-pressed') !== String(!!player.external.subscribed)) {
        subscribe.textContent = player.external.subscribed ? 'Subscribed' : 'Subscribe';
        subscribe.setAttribute('aria-pressed', String(!!player.external.subscribed));
      }
    }

    offlineRoot() { return 'youtube-' + API.cacheIdentity(); }

    async saveOffline(item) {
      const offline = window.PiMediaOffline;
      const owner = API.cacheIdentity();
      if (!offline?.saveFile || !owner || this.offlineBusy.has('youtube-offline:' + API.cacheIdentity() + ':' + item.id)) return;
      const rel = item.id + '.mp4';
      const height = window.PiMediaYouTubeDownloadQuality.get();
      const root = this.offlineRoot();
      const job = 'youtube-offline:' + owner + ':' + item.id;
      const downloads = window.Alpine?.store('offlineDownloads');
      const app = window.Alpine?.store('app');
      const artwork = 'https://i.ytimg.com/vi/' + item.id + '/mqdefault.jpg';
      const notify = (message, tone) => {
        if (window.PiMediaPhone?.state.on) {
          window.PiMediaPhone.toast(item.title, { detail: message, art: artwork, ic: tone === 'bad' ? 'warn' : tone === 'ok' ? 'check' : 'dl', long: tone === 'bad' });
        } else app?.toast?.(message, tone);
      };
      const controller = new AbortController();
      const { signal } = controller;
      const transfer = { controller };
      this.offlineBusy.set(job, transfer);
      let jobUrl;
      const headers = { Authorization: 'Bearer ' + localStorage.getItem('hl_token') };
      const request = async (url, method = 'GET') => {
        const response = await fetch(url, { method, headers, signal, cache: 'no-store' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || 'Could not prepare this download.');
        return data;
      };
      notify('Preparing YouTube download…');
      downloads?.upsert({ id: job, kind: 'video', title: item.title, artwork, subtitle: 'Preparing an offline copy', status: 'active', total: 100, progress: 1 });
      try {
        const saved = await offline.getFile(root, rel);
        if (saved?.youtube_compatible && (saved.youtube_requested_height ?? saved.youtube_height) === height) {
          downloads?.complete(job, { title: item.title, subtitle: 'Already saved offline' });
          notify('Already saved offline.', 'ok');
          return;
        }
        const tracks = [...(this.player()?.item?.id === item.id ? this.player().subtitles : [])].sort((a, b) =>
          Number(b.index === this.player()?.subIndex) - Number(a.index === this.player()?.subIndex)).slice(0, 4);
        const captions = await Promise.all(tracks.map(async track => {
          try {
            const response = await fetch(track.url, { signal: AbortSignal.timeout(8000) });
            if (!response.ok) return null;
            const text = await response.text();
            return text.length <= 500000 ? { index: track.index, label: track.label, language: track.language, text } : null;
          } catch { return null; }
        }));
        if (API.cacheIdentity() !== owner) throw new Error('Sign in again to save this video.');
        const { token } = await request(`/api/v1/youtube/offline/${item.id}/prepare?height=${height}`, 'POST');
        jobUrl = '/api/v1/youtube/offline/jobs/' + token;
        let prepared = await request(jobUrl);
        while (!prepared.ready) {
          await new Promise(resolve => setTimeout(resolve, 2000));
          if (signal.aborted) throw signal.reason;
          prepared = await request(jobUrl);
        }
        const actualHeight = Number(prepared.height);
        if (!Number.isInteger(actualHeight) || actualHeight < 1 || actualHeight > height) {
          throw new Error('Atrium did not return a compatible offline video.');
        }
        downloads?.upsert({ id: job, subtitle: 'Saving to this device' });
        await offline.saveFile({
          root, rel, filename: rel, title: item.title, ext: 'mp4', browser_playable: true,
          youtube_id: item.id, youtube_owner: owner, youtube_compatible: true, youtube_height: actualHeight, youtube_requested_height: height, youtube_subtitles: captions.filter(Boolean),
          poster_url: artwork,
        }, jobUrl + '/file', progress => {
          const percent = progress.total > 1 ? Math.min(100, Math.round(progress.saved * 100 / progress.total)) : 0;
          downloads?.upsert({ id: job, kind: 'video', title: item.title, status: 'active',
            subtitle: progress.saved ? 'Saving to this device' : 'Preparing an offline copy', progress: percent || 1 });
        }, { headers, signal, jobId: job, largeVideo: true, contentType: 'video/mp4',
          minBytes: 1, validateResponse: response => {
            if (response.headers.get('X-PiMedia-Video-Codecs') !== 'h264,aac' || Number(response.headers.get('X-PiMedia-Video-Height')) !== actualHeight) {
              throw new Error('Atrium did not return a compatible offline video.');
            }
          }, blockedContentTypes: ['text/', 'application/json'] });
        downloads?.complete(job, { title: item.title, subtitle: 'Ready offline' });
      } catch (error) {
        if (transfer.stopped) {
          const paused = transfer.stopped === 'pause';
          downloads?.upsert({ id: job, status: paused ? 'paused' : 'cancelled', error: '', progress: 0,
            subtitle: paused ? 'Paused. Resume to restart the download.' : 'Cancelled' });
          notify(paused ? 'Download paused' : 'Download cancelled');
          return;
        }
        const message = error?.message || 'Could not save the YouTube video.';
        downloads?.fail(job, message);
      } finally {
        this.offlineBusy.delete(job);
        if (jobUrl) fetch(jobUrl, { method: 'DELETE', headers, keepalive: true }).catch(() => {});
        window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed'));
      }
    }

    renderWatchInfo() {
      if (this.ui['watch-info']?.contains(this.videoMenu?.trigger)) this.videoMenu.close();
      const item = this.watchCurrent;
      if (!item) return;
      this.retainArtwork(this.ui['watch-info'], content => this.renderWatchDetails(content, item));
    }

    renderWatchDetails(content, item) {
      const title = node('div', 'watch-heading');
      title.append(node('h1', '', item.title));
      const more = this.videoMore(item);
      title.append(more);
      content.append(title);
      if (channelId.test(item.channel_id)) {
        const details = this.channelDetails.get(item.channel_id) || { id: item.channel_id, title: item.channel || 'YouTube channel' };
        const row = node('div', 'watch-channel');
        const channel = node('button', 'channel-identity');
        channel.type = 'button';
        const avatar = details.avatar ? node('img', 'channel-avatar') : node('span', 'channel-avatar', details.title.charAt(0));
        if (details.avatar) { avatar.dataset.artwork = details.avatar; avatar.src = details.avatar; avatar.alt = ''; }
        const labels = node('span', 'channel-labels');
        labels.append(node('strong', '', details.title));
        if (typeof details.subscribers === 'number') {
          labels.append(node('small', '', new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(details.subscribers) + ' subscribers'));
        }
        channel.append(avatar, labels);
        channel.addEventListener('click', async () => { await this.player()?.close(); this.openChannel(details); });
        const subscribed = this.isSubscribed(item.channel_id);
        const button = this.makeButton(subscribed ? 'Subscribed' : 'Subscribe', () => {
          const state = this.toggleFollow(item);
          const player = this.player();
          if (player?.external) player.external.subscribed = state;
          button.textContent = state ? 'Subscribed' : 'Subscribe';
          button.setAttribute('aria-pressed', String(state));
        });
        button.classList.add('channel-subscribe', 'watch-subscribe');
        button.dataset.channelId = item.channel_id;
        button.setAttribute('aria-pressed', String(subscribed));
        row.append(channel, button);
        content.append(row);
      }
      const uploaded = videoUploadTime(item);
      if (item.description || item.views != null || uploaded) {
        const about = node('details', 'watch-description');
        const summary = node('summary');
        if (typeof item.views === 'number') summary.append(new Intl.NumberFormat().format(item.views) + ' views');
        if (uploaded) {
          if (summary.hasChildNodes()) summary.append(' · ');
          summary.append(uploaded);
        }
        if (!summary.hasChildNodes()) summary.textContent = 'About this video';
        about.append(summary, node('p', '', item.description));
        content.append(about);
      }
    }

    async loadComments(item) {
      const list = this.ui['watch-comment-list'];
      list.replaceChildren(node('p', 'status', 'Loading comments…'));
      try {
        const data = await API.ytComments(item.id);
        if (this.watchCurrent !== item) return;
        list.replaceChildren();
        const comments = data.items || [];
        if (!comments.length) list.append(node('p', 'status', 'No public comments available.'));
        const top = comments.reduce((best, comment) => !best || (comment.likes || 0) > (best.likes || 0) ? comment : best, null);
        if (top) {
          const preview = this.ui['comment-preview'];
          preview.replaceChildren(node('strong', '', top.author), node('span', '', top.text));
          preview.hidden = false;
        }
        for (const comment of comments) {
          const row = node('article', 'watch-comment');
          const avatar = comment.avatar ? node('img', 'channel-avatar') : node('span', 'channel-avatar', comment.author?.charAt(0) || 'Y');
          if (comment.avatar) { avatar.src = comment.avatar; avatar.alt = ''; avatar.loading = 'lazy'; }
          const body = node('div');
          const header = node('div', 'comment-byline');
          header.append(node('strong', '', comment.author), node('small', '', comment.date));
          body.append(header, node('p', '', comment.text));
          if (comment.likes > 0) body.append(node('small', '', new Intl.NumberFormat().format(comment.likes) + ' likes'));
          row.append(avatar, body);
          list.append(row);
        }
      } catch {
        if (this.watchCurrent !== item) return;
        list.replaceChildren(node('p', 'status', 'Comments are unavailable.'),
          this.makeButton('Try again', () => this.loadComments(item)));
      }
    }

    play(item, queue = this.searchResults.length ? this.searchResults : this.recentSubscriptionUploads(), keepMini = false, sequence = null) {
      this.stopVideoPreview();
      if (item.offlineRecord) {
        const page = document.querySelector('.offlinePage');
        return page && Alpine.$data(page).playVideoInPlayer(item.offlineRecord);
      }
      if (!videoId.test(item.id)) return;
      const player = this.player();
      if (!player) { this.status('Atrium player is unavailable.'); return; }
      this.playQueue = this.playQueue.filter(row => row.id !== item.id);
      const previous = this.history().find(row => row.id === item.id);
      const start = Math.floor(item.position ?? previous?.position ?? 0);
      const current = { ...item };
      const slot = this.ui['video-slot'];
      const candidates = [...queue, ...this.suggestions, ...this.recentSubscriptionUploads()];
      const followedIds = new Set(this.recommendationFollows().map(channel => channel.id));
      const rank = rows => recommendations.rank({
        current, history: this.history(), follows: this.recommendationFollows(), candidates: rows,
        subscriptionSeeds: rows.filter(row => followedIds.has(row.channel_id)).slice(0, 24),
        signals: this.profile?.state.interests, dismissed: this.profile?.state.dismissed,
      });
      let upcoming = sequence ? [] : rank(candidates);
      let recommendationRequest = 0;
      const ordered = () => sequence ? sequence.items.slice(sequence.items.findIndex(row => row.id === item.id) + 1).filter(row => this.availableVideo(row)) : [...this.playQueue.filter(item => this.availableVideo(item)), ...this.recommendedItems(upcoming).filter(row => !this.playQueue.some(queued => queued.id === row.id))];
      this.showWatch(current, ordered(), keepMini);
      const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
      const label = row => ({
        id: row.id, title: row.title, type: 'youtube', channel_id: row.channel_id, channel: row.channel,
        runtime_seconds: row.duration, thumb: thumb(row.id),
      });
      let watch = this;
      let theaterBeforeMinimize = this.theater;
      const external = {
        inlineSlot: slot,
        inlineReady: () => watch.watchCurrent === current && (watch.hasAttribute('workspace')
          ? Alpine.store('app')?.activeTab === 'torrent_cinema'
          : !!watch.closest('.app:not(.txo)')),
        restoreInline: async () => {
          const phone = document.documentElement.classList.contains('pm3-on');
          if (phone) window.PiMediaPhone.open('youtube');
          else window.PiMediaGlass.openYouTube();
          await Alpine.nextTick();
          const workspace = () => phone
            ? document.getElementById('pm3')?.shadowRoot?.querySelector('.app:not(.txo) pm-youtube')
            : document.querySelector('pm-youtube[workspace]');
          let target = workspace();
          if (!target) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            target = workspace();
          }
          if (!target) return;
          await target.stylesReady;
          if (target !== workspace() || !target.isConnected || target.ui.surface.hidden ||
              player.external?.resolve !== external.resolve || player.closing) return;

          // Keep the active session and its queue even when navigation
          // destroyed the component that originally opened this video.
          const active = player.external;
          let rows;
          try { rows = ordered(); } catch { rows = active.upcoming || []; }
          target.showWatch(current, rows, true);
          watch = target;
          active.inlineSlot = watch.ui['video-slot'];
          active.setTheater = watch.hasAttribute('workspace') ? theater => watch.setTheater(theater, true) : undefined;
          watch.setTheater(theaterBeforeMinimize, true);
          watch.commentsFor = current;
          watch.loadComments(current);
        },
        onMinimize: () => {
          if (!watch.minimized) theaterBeforeMinimize = watch.theater;
          watch.setMinimized(true);
        },
        onExpand: () => {
          watch.setTheater(theaterBeforeMinimize);
          watch.setMinimized(false);
        },
        onClose: () => watch.closeWatch(),
        theater: this.theater, setTheater: this.hasAttribute('workspace') ? theater => this.setTheater(theater, true) : undefined,
        subscribed: this.isSubscribed(item.channel_id),
        subscribe: () => watch.toggleFollow(current),
        upcoming: ordered().map(label),
        refreshQueue: () => {
          if (player.external?.resolve !== external.resolve) return;
          const rows = ordered();
          player.external.upcoming = rows.map(label);
          player.next = rows.length ? label(rows[0]) : null;
          watch.renderUpNext(rows);
        },
        playNext: async id => {
          while (sequence?.nextPage && !id && !ordered().length && player.external?.resolve === external.resolve && !player.closing) {
            await watch.loadChannelQueuePage(sequence);
          }
          if (player.external?.resolve !== external.resolve || player.closing) return;
          const rows = ordered();
          const next = id ? rows.find(row => row.id === id) : rows[0];
          if (next) return watch.play({ ...next, position: 0 }, upcoming, player.minimized, sequence);
        },
        onProgress: (event, position, duration) => {
          if (!duration && !position) return;
          if (duration > 0) current.duration = duration;
          watch.saveHistory(current, event === 'ended' ? 0 : position, event === 'ended');
          if (this.isConnected && !this.query && ['ended', 'stop'].includes(event)) this.renderBrowse();
        },
        resolve: async (position, fresh = false, avoid = '') => {
          const together = !!Alpine.store('watchTogether')?.session;
          const height = together ? Math.max(1080, external.quality || 1080) : external.quality ?? Number(localStorage.getItem('pimedia.youtube.playback-height') || 1080);
          let data;
          try {
            data = await API.ytPlay(item.id, height, fresh, avoid, together);
          } catch (error) {
            try {
              const reason = error.data?.detail?.code;
              if (fresh || ['YOUTUBE_UPSTREAM_CHECK', 'YOUTUBE_MEDIA_DNS'].includes(reason)
                  || ![502, 503, 504].includes(error.status) || watch.watchCurrent !== current || player.closing) throw error;
              await new Promise(resolve => setTimeout(resolve, 500));
              if (watch.watchCurrent !== current || player.closing) throw error;
              data = await API.ytPlay(item.id, height, true, avoid, together);
            } catch (failure) {
              if (failure.data?.detail?.code === 'YOUTUBE_RESTRICTED') {
                if (player.external?.resolve === external.resolve) player.external.unavailable = true;
                if (watch.watchCurrent === current) watch.hideRestrictedVideo(item.id);
              }
              throw failure;
            }
          }
          Object.assign(current, {
            title: data.title || current.title, channel: data.channel || current.channel,
            channel_id: data.channel_id || current.channel_id, duration: data.duration || current.duration,
            description: data.description, views: data.views ?? current.views,
            upload_date: data.upload_date || current.upload_date,
            published_at_estimate: data.published_at_estimate ?? current.published_at_estimate,
          });
          if (this.watchCurrent === current) {
            if (sequence) {
              if (ordered().length < 3 && sequence.nextPage) {
                const fill = async () => {
                  while (sequence.nextPage && !ordered().length && this.watchCurrent === current) await this.loadChannelQueuePage(sequence);
                  if (sequence.nextPage && ordered().length < 3 && this.watchCurrent === current) await this.loadChannelQueuePage(sequence);
                  if (player.external?.resolve !== external.resolve || player.closing) return;
                  const hadNext = player.next;
                  external.refreshQueue();
                  if (!hadNext && player.next && player.ended && !player.upNextDismissed) player._startUpNext?.();
                };
                fill();
              }
            } else {
              upcoming = rank(candidates);
              external.refreshQueue();
              const subscribedChannels = recommendations.subscriptionChannels(
                this.recommendationFollows().filter(channel => channel.id !== current.channel_id), this.history(), 4,
              );
              const topic = recommendations.topicQuery(current.title);
              const seeds = topic ? [current, { title: topic }] : [current];
              const request = ++recommendationRequest;
              const discovered = [];
              this.recommendationCandidates(seeds, [current.channel_id, ...subscribedChannels], false, items => {
                if (this.watchCurrent !== current || !player.open || player.closing ||
                    player.external?.resolve !== external.resolve || player.ended || request !== recommendationRequest) return;
                discovered.push(...items);
                upcoming = rank([...candidates, ...this.recentSubscriptionUploads(), ...discovered]);
                external.refreshQueue();
              }).catch(() => {});
            }
            this.renderWatchInfo();
            API.ytSegments(item.id).then(({ segments }) => {
              if (Array.isArray(segments) && this.watchCurrent === current && player.external?.resolve === external.resolve) player.segments = segments;
            }).catch(() => {});
            if (this.commentsFor !== current) {
              this.commentsFor = current;
              this.loadComments(current);
            }
            if (current.channel_id) this.loadChannelDetails(current.channel_id);
          }
          const resume = current.duration && position >= current.duration - 3 ? 0 : position;
          const next = ordered()[0];
          return {
            ...data, item: label(current), next: next ? label(next) : null,
            start_seconds: resume, subscribed: this.isSubscribed(current.channel_id),
            release: () => API.ytStop(data.token).catch(() => {}),
          };
        },
      };
      return player.play(item.id, { item: label(item), start, external, keepMini });
    }

    closeSearch() {
      const origin = this.searchOrigin;
      this.switchView(this.view);
      if (origin?.channel) {
        this.channelView = origin.channel;
        this.channelFilter = origin.filter;
        this.renderBrowse();
      }
      this.scroller()?.scrollTo(0, origin?.scroll || 0);
    }

    async search(query, prefetched) {
      if (!query) return;
      const id = idFromLink(query);
      if (id) {
        this.request++;
        this.status('');
        this.play(this.history().find(item => item.id === id) || { id, title: 'YouTube video' });
        return;
      }
      if (query.length > 200 || /^https?:/i.test(query)) {
        this.status('Enter a shorter search or a YouTube video link.');
        return;
      }
      const request = ++this.request;
      if (this.watchCurrent && !this.minimized) {
        const player = this.player();
        if (player?.external?.inlineSlot === this.ui['video-slot']) await player.backFromVideo();
        else this.closeWatch();
        if (request !== this.request || (this.watchCurrent && !this.minimized)) return;
      }
      if (!this.query) {
        this.searchOrigin = { channel: this.channelView, filter: this.channelFilter, scroll: this.scroller()?.scrollTop || 0 };
      }
      this.channelView = null;
      this.query = query;
      this.searching = true;
      this.searchType = 'all';
      this.searchOrder = 'relevance';
      this.searchResults = [];
      this.searchChannels = [];
      this.renderBrowse();
      this.status('Searching YouTube…');
      try {
        const { items, channels } = prefetched || await API.ytSearch(query);
        if (request !== this.request) return;
        this.searching = false;
        this.searchResults = items || [];
        if (this.searchResults.length || channels?.length) this.recordInterest('search', query);
        this.searchChannels = channels || [];
        this.renderBrowse();
        const creators = new Set(this.searchChannels.map(channel => channel.id));
        for (const item of this.searchResults) {
          if (creators.size >= 4) break;
          if (!item.channel && channelId.test(item.channel_id)) creators.add(item.channel_id);
        }
        creators.forEach(id => this.loadChannelDetails(id));
        this.status(this.searchResults.length || this.searchChannels.length ? '' : 'No matches found.');
      } catch (error) {
        if (request === this.request) {
          this.searching = false;
          this.status(error.message || 'YouTube search failed.');
        }
      }
    }
  }
  window.pmYouTubeSearch = () => ({
    query: '',
    rows: [],
    active: -1,
    open: false,
    loading: false,
    failed: false,
    timer: 0,
    pending: null,
    result: null,

    target() {
      return this.$el.closest('.torrentDesktopV3Workspace')?.querySelector('pm-youtube[workspace]');
    },
    clear() {
      this.schedule('');
      const target = this.target();
      if (target?.query) target.switchView(target.view);
      this.$refs.search.focus({ preventScroll: true });
    },
    dismiss() {
      clearTimeout(this.timer);
      this.open = false;
      this.active = -1;
    },
    schedule(value = this.query) {
      this.query = value;
      clearTimeout(this.timer);
      this.rows = [];
      this.active = -1;
      this.failed = false;
      const query = this.query.trim();
      this.open = query.length >= 2 && query.length <= 200 && !/^https?:/i.test(query);
      this.loading = this.open;
      if (this.open) this.timer = setTimeout(() => this.suggest(query), 350);
    },
    lookup(query) {
      if (this.result?.query === query) return Promise.resolve(this.result.data);
      if (this.pending?.query === query) return this.pending.promise;
      const request = { query };
      request.promise = API.ytSearch(query).then(data => {
        if (this.pending?.promise === request.promise) this.result = { query, data };
        return data;
      }).finally(() => { if (this.pending?.promise === request.promise) this.pending = null; });
      this.pending = request;
      return request.promise;
    },
    async suggest(query) {
      try {
        const data = await this.lookup(query);
        if (!this.open || query !== this.query.trim()) return;
        const target = this.target();
        this.rows = [
          ...(data.channels || []).slice(0, 2).map(item => ({
            ...item, type: 'channel', subscribed: !!target?.isSubscribed(item.id), avatar: target?.channelDetails.get(item.id)?.avatar || '',
          })),
          ...(data.items || []).slice(0, 6).map(item => ({ ...item, type: 'video' })),
        ];
        for (const row of this.rows.filter(item => item.type === 'channel' && !item.avatar)) {
          target?.loadChannelDetails(row.id).then(() => {
            if (!this.open || this.query.trim() !== query) return;
            const current = this.rows.find(item => item.type === 'channel' && item.id === row.id);
            if (current) current.avatar = target.channelDetails.get(row.id)?.avatar || '';
          });
        }
      } catch {
        if (this.open && query === this.query.trim()) this.failed = true;
      } finally {
        if (this.open && query === this.query.trim()) this.loading = false;
      }
    },
    async toggleSuggestionFollow(row) {
      const target = this.target();
      if (!target?.profile?.active() || row.savingFollow) return;
      row.savingFollow = true;
      row.subscribed = target.toggleFollow({ channel_id: row.id, channel: row.title });
      try { await target.profile.queue; }
      finally {
        row.subscribed = target.isSubscribed(row.id);
        row.savingFollow = false;
      }
    },
    step(direction) {
      if (!this.open || !this.rows.length) return;
      this.active = (this.active < 0 && direction < 0) ? this.rows.length - 1
        : (this.active + direction + this.rows.length) % this.rows.length;
      this.$nextTick(() => this.$el.querySelector(`#yt-suggestion-${this.active}`)?.scrollIntoView({ block: 'nearest' }));
    },
    async submit(choice) {
      const target = this.target();
      const query = this.query.trim();
      if (!target || !query) return;
      const selected = choice || (this.open && this.rows[this.active]);
      this.dismiss();
      let data;
      try {
        if (this.result?.query === query) data = this.result.data;
        else if (this.pending?.query === query) data = await this.pending.promise;
      } catch {}
      if (!target.isConnected || query !== this.query.trim()) return;
      await target.search(query, data);
      if (!selected || !target.isConnected || query !== this.query.trim()) return;
      if (selected.type === 'channel') target.openChannel(selected);
      else target.play(selected, data?.items);
    },
  });

  window.PiMediaYouTubeOffline = {
    act(job, action, title) {
      const prefix = 'youtube-offline:' + API.cacheIdentity() + ':';
      if (!job.startsWith(prefix)) return;
      const id = job.slice(prefix.length);
      if (!videoId.test(id)) return;
      const active = offlineSaves.get(job);
      if (active && ['pause', 'cancel'].includes(action)) {
        active.stopped = action;
        active.controller.abort();
      } else if (!active && action === 'cancel') {
        Alpine.store('offlineDownloads')?.upsert({ id: job, status: 'cancelled', error: '', subtitle: 'Cancelled' });
      } else if (!active && action === 'retry') {
        PiMediaYouTube.prototype.saveOffline.call({
          offlineBusy: offlineSaves, offlineRoot: () => 'youtube-' + API.cacheIdentity(), player: () => null,
        }, { id, title });
      }
    },
  };
  customElements.define('pm-youtube', PiMediaYouTube);
})();
