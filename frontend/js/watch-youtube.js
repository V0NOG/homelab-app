(() => {
  const recommendations = window.PiMediaYouTubeRecommendations;
  const views = ['home', 'subscriptions', 'history'];
  const videoId = /^[\w-]{11}$/;
  const channelId = /^UC[\w-]{22}$/;
  const topics = [['featured', 'Explore'], ['film', 'Film & TV'], ['music', 'Music'], ['tech', 'Technology']];
  const icons = {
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
  const uploadDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  const skeletonCards = '<div class="skeleton-grid" aria-hidden="true">' +
    '<div class="skeleton-card"><i></i><i></i></div>'.repeat(4) + '</div>';

  function videoUploadTime(item) {
    let date = item.published_at;
    if (!date && /^\d{8}$/.test(item.upload_date || '')) {
      date = `${item.upload_date.slice(0, 4)}-${item.upload_date.slice(4, 6)}-${item.upload_date.slice(6)}`;
    }
    const approximate = !date && Number.isFinite(item.published_at_estimate);
    const ms = approximate ? item.published_at_estimate * 1000 : Date.parse(date || '');
    if (!Number.isFinite(ms) || ms > Date.now()) return null;
    const days = Math.floor((Date.now() - ms) / 86400000);
    const [unit, value] = days >= 365 ? ['year', days / 365] : days >= 30 ? ['month', days / 30]
      : days >= 7 ? ['week', days / 7] : ['day', days];
    const time = node('time', 'upload-age', uploadAge.format(-Math.floor(value), unit));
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
              <article>
                <div class="watch-player">
                  <div class="video-slot"></div>
                </div>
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
      this.searchResults = [];
      this.searchChannels = [];
      this.channelDetails = new Map();
      this.topic = 'featured';
      this.discovery = new Map();
      this.channelUploads = new Map();
      this.followedArtwork = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          this.followedArtwork.unobserve(entry.target);
          this.loadChannelDetails(entry.target.dataset.channelId);
        }
      }, { rootMargin: '0px 160px' });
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
      this.ui['loading-error'].querySelector('button').addEventListener('click', () => this.loadStyles());
      this.loadStyles();
      this.ui.account.addEventListener('click', () => this.account?.connected ? this.switchView('subscriptions') : this.connect());
      this.onFocus = () => { if (!this.account?.connected && !this.connecting) this.refreshAccount(); };
    }

    async loadStyles() {
      this.ui['loading-error'].hidden = true;
      this.ui['loading-shell'].hidden = false;
      const links = ['/css/watch.css?v=12', '/css/watch-youtube.css?v=9'].map(href => {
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
      let theater = false;
      try { theater = !!this.viewModeKey && localStorage.getItem(this.viewModeKey) === 'theater'; } catch {}
      this.setTheater(theater);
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
      this.renderBrowse();
      this.refreshAccount();
      this.loadSuggestions();
      this.loadDiscovery();
    }

    disconnectedCallback() {
      this.request++;
      this.suggestionRequest++;
      this.touchEvents?.abort();
      this.endBrowseTouch(true);
      this.tabAnimation?.cancel();
      clearTimeout(this.accountPoll);
      window.removeEventListener('focus', this.onFocus);
      this.followedArtwork.disconnect();
      clearInterval(this.watchTimer);
      if (this.player()?.external?.inlineSlot === this.ui['video-slot']) this.player().close();
    }

    get viewModeKey() { return this.identity ? `pimedia.youtube.view-mode:${this.identity}` : ''; }

    setTheater(theater, remember = false) {
      this.theater = theater;
      this.ui['watch-page'].toggleAttribute('data-theater', theater);
      if (remember && this.viewModeKey) {
        try { localStorage.setItem(this.viewModeKey, theater ? 'theater' : 'inline'); } catch {}
      }
    }

    get historyKey() { return this.identity ? `pimedia.youtube.history:${this.identity}` : ''; }

    history() {
      try {
        const data = this.historyKey && JSON.parse(localStorage.getItem(this.historyKey) || '[]');
        return Array.isArray(data) ? data.filter(item => item && videoId.test(item.id)) : [];
      } catch { return []; }
    }

    saveHistory(item, position = item.position || 0, completed = false) {
      if (!this.historyKey) return;
      try {
        const previous = this.history();
        const record = { ...item, position, completed: completed || previous.some(row => row.id === item.id && row.completed) };
        const history = [record, ...previous.filter(row => row.id !== item.id)].slice(0, 40);
        localStorage.setItem(this.historyKey, JSON.stringify(history));
      } catch { /* Private browsing may disable storage. */ }
    }

    get followsKey() { return this.identity ? `pimedia.youtube.follows:${this.identity}` : ''; }

    follows() {
      try {
        const rows = this.followsKey && JSON.parse(localStorage.getItem(this.followsKey) || '[]');
        return Array.isArray(rows) ? rows.filter(row => channelId.test(row?.id)) : [];
      } catch { return []; }
    }

    isSubscribed(id) {
      return this.follows().some(row => row.id === id);
    }

    toggleFollow(item) {
      const id = item.channel_id;
      if (!this.followsKey || !channelId.test(id)) return false;
      const follows = this.follows();
      const exists = follows.some(row => row.id === id);
      const next = exists ? follows.filter(row => row.id !== id)
        : [{ id, title: item.channel || 'YouTube channel', avatar: this.channelDetails.get(id)?.avatar }, ...follows].slice(0, 100);
      try { localStorage.setItem(this.followsKey, JSON.stringify(next)); }
      catch { return exists; }
      if (this.isConnected) {
        const selected = next.find(row => row.id === this.localChannel) || next[0];
        if (this.view === 'subscriptions' && selected) this.loadChannel(selected.id);
        else this.renderBrowse();
        if (this.view === 'home') this.loadSuggestions();
      }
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
      this.localChannel = id;
      const previous = this.channelUploads.get(id);
      if (previous?.loading || (page === 1 && previous && !previous.error && !refresh)) {
        this.renderBrowse();
        return;
      }
      const existing = page === 1 && !refresh ? [] : previous?.items || [];
      this.channelUploads.set(id, { items: existing, loading: true, nextPage: previous?.nextPage });
      this.renderBrowse();
      try {
        const { items, next_page } = await API.ytChannelUploads(id, page, refresh);
        const videos = new Map([...(page === 1 ? [] : existing), ...(items || [])].map(video => [video.id, video]));
        this.channelUploads.set(id, { items: [...videos.values()], nextPage: next_page });
      } catch (error) {
        this.channelUploads.set(id, {
          items: existing, nextPage: previous?.nextPage, error: error.message || 'Could not load channel uploads.',
        });
      }
      if (this.isConnected && (this.channelView?.id === id || (!this.query && this.view === 'subscriptions' && this.localChannel === id))) this.renderBrowse();
    }

    async loadChannelDetails(id) {
      if (!channelId.test(id) || this.channelDetails.has(id)) return;
      this.channelDetails.set(id, null);
      try { this.channelDetails.set(id, await API.ytChannel(id)); }
      catch { this.channelDetails.set(id, false); }
      if (!this.isConnected) return;
      const visibleFollow = this.view === 'subscriptions' && this.follows().some(row => row.id === id);
      if (this.channelView?.id === id || this.searchChannels.some(row => row.id === id) || visibleFollow) this.renderBrowse();
      if (this.watchCurrent?.channel_id === id) this.renderWatchInfo();
    }

    openChannel(channel) {
      if (!channelId.test(channel.id)) return;
      if (!this.channelView) this.channelScroll = this.scroller()?.scrollTop || 0;
      this.channelView = channel;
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
      image.src = url;
      return image;
    }

    channelCard(channel, details = false) {
      const info = this.channelDetails.get(channel.id) || channel;
      const card = node('div', details ? 'channel-card channel-page' : 'channel-card');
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
      }
    }

    async connect() {
      if (this.connecting) return;
      this.connecting = true;
      const popup = window.open('', '_blank');
      if (popup) popup.opener = null;
      try {
        const { url } = await API.ytConnect();
        if (popup && !popup.closed) popup.location.href = url;
        else { window.location.assign(url); return; }
        this.status('Complete Google sign-in in the new tab.');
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
      if (event.touches.length !== 1 || touch.clientX < 24 || this.watchCurrent ||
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

    navigateView(view) {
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
        if (view === 'home') {
          const discovery = this.loadDiscovery(true);
          if (this.account?.connected) await this.loadFeed(true);
          await Promise.all([discovery, this.loadSuggestions(true)]);
        } else if (view === 'subscriptions') {
          const selected = this.follows().find(row => row.id === this.localChannel) || this.follows()[0];
          await Promise.all([
            selected && this.loadChannel(selected.id, 1, true),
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
      this.channelView = null;
      this.query = '';
      this.ui.input.value = '';
      this.ui['clear-search'].hidden = true;
      this.request++;
      this.status('');
      this.renderBrowse();
      if (view === 'home') { this.loadSuggestions(); this.loadDiscovery(); }
      if (view === 'subscriptions') {
        const follows = this.follows();
        const selected = follows.find(row => row.id === this.localChannel) || follows[0];
        if (selected) this.loadChannel(selected.id);
      }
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

    async recommendationCandidates(seeds, channels, refresh = false) {
      const topics = [...new Set(seeds.map(item => recommendations.query(item.title)).filter(Boolean))];
      const uploads = [...new Set(channels.filter(id => channelId.test(id)))];
      const groups = await Promise.all([
        ...topics.map(topic => this.recommendationSource('topic:' + topic, () => API.ytRecommendationCandidates(topic))),
        ...uploads.map(id => {
          const key = 'channel:' + id;
          if (refresh) this.recommendationSources.delete(key);
          return this.recommendationSource(key, () => API.ytChannelUploads(id, 1, refresh));
        }),
      ]);
      return groups.flat();
    }

    async loadSuggestions(refresh = false) {
      const history = this.history();
      const follows = this.recommendationFollows();
      const channels = recommendations.subscriptionChannels(follows, history, 4);
      const request = ++this.suggestionRequest;
      const active = () => this.isConnected && this.suggestionRequest === request;
      const publish = (candidates, subscriptionSeeds = []) => {
        if (!active()) return;
        this.suggestions = recommendations.rank({
          history: this.history(), follows, subscriptionSeeds, candidates, limit: 8,
        });
        if (!this.query && this.view === 'home' && !this.channelView && !this.watchCurrent) this.renderBrowse();
      };
      const linked = this.feed?.items || [];
      const uploads = await this.recommendationCandidates([], channels, refresh);
      if (!active()) return;
      const subscribed = [...linked, ...uploads];
      const topics = recommendations.seeds(subscribed.filter(row => row.title));
      if (subscribed.length) publish(subscribed, topics);
      const seeds = [...recommendations.seeds(history), ...topics].slice(0, history.length ? 3 : 2);
      const matches = await this.recommendationCandidates(seeds, []);
      publish([...subscribed, ...matches], topics);
    }

    makeButton(label, action) {
      const button = node('button', 'quiet', label);
      button.type = 'button';
      button.addEventListener('click', action);
      return button;
    }

    image(item) {
      const img = node('img');
      img.src = `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      return img;
    }

    card(item, queue) {
      const button = node('button', 'video');
      button.type = 'button';
      const thumb = node('span', 'thumb');
      thumb.append(this.image(item));
      const seconds = Math.floor(item.duration);
      if (seconds > 0) thumb.append(node('span', 'duration', `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`));
      const meta = node('span');
      const byline = node('small', 'video-byline', item.channel || 'YouTube');
      const uploaded = videoUploadTime(item);
      if (uploaded) byline.append(document.createTextNode(' · '), uploaded);
      meta.append(node('strong', '', item.title), byline);
      button.append(thumb, meta);
      button.addEventListener('click', () => this.play(item, queue));
      return button;
    }

    list(container, title, items) {
      const videos = (items || []).filter(item => videoId.test(item.id));
      if (!videos.length) return;
      if (title) container.append(node('h2', 'list-title', title));
      const grid = node('div', 'results');
      grid.append(...videos.map(item => this.card(item, videos)));
      container.append(grid);
    }

    empty(container, title, body) {
      const panel = node('div', 'empty');
      panel.append(node('h2', '', title), node('p', '', body));
      container.append(panel);
      return panel;
    }

    renderLocalSubscriptions(content) {
      const follows = this.follows();
      if (!follows.length) {
        if (!this.account?.connected) this.empty(content, 'Follow your favourite channels', 'Open a video and tap Subscribe to find its uploads here.');
        return;
      }
      content.append(node('h2', 'list-title', 'Channels you follow'));
      const strip = node('div', 'followed-channels');
      for (const row of follows) {
        const info = this.channelDetails.get(row.id) || row;
        const button = node('button', 'followed-channel');
        button.type = 'button';
        button.addEventListener('click', () => this.openChannel(info));
        const pending = this.channelDetails.get(row.id) == null;
        const art = node('span', 'followed-art');
        if (info.banner || pending) art.append(this.channelArtwork('followed-banner', info.banner, pending));
        art.append(this.channelArtwork('channel-avatar', info.avatar, pending, (info.title || 'Y').charAt(0)));
        button.append(art, node('strong', '', info.title));
        strip.append(button);
        if (!this.channelDetails.has(row.id)) {
          button.dataset.channelId = row.id;
          this.followedArtwork.observe(button);
        }
      }
      content.append(strip);
      const channel = this.channelUploads.get(this.localChannel);
      if (channel?.items?.length) this.list(content, 'Recent uploads', channel.items);
      else if (channel?.error) this.empty(content, 'Uploads unavailable', channel.error)
        .append(this.makeButton('Retry', () => { this.channelUploads.delete(this.localChannel); this.loadChannel(this.localChannel); }));
      else if (channel?.loading) this.showLoading(content);
      else if (channel) content.append(node('p', 'status', 'No uploads available.'));
    }

    showLoading(container) {
      const placeholder = node('div');
      placeholder.setAttribute('role', 'status');
      placeholder.setAttribute('aria-label', 'Loading videos');
      placeholder.innerHTML = skeletonCards;
      container.append(placeholder);
    }

    renderBrowse() {
      const content = this.ui.content;
      const followScroll = content.querySelector('.followed-channels')?.scrollLeft || 0;
      this.followedArtwork.disconnect();
      content.replaceChildren();
      if (!this.browseTouch) this.ui.segments.style.setProperty('--tab-position', views.indexOf(this.view));
      this.ui.segments.toggleAttribute('data-selected', !this.query);
      this.ui.segments.querySelectorAll('button').forEach(button =>
        button.setAttribute('aria-pressed', String(!this.query && button.dataset.view === this.view)));
      if (this.channelView) {
        const channel = this.channelView;
        const uploads = this.channelUploads.get(channel.id);
        content.append(this.makeButton('Back', () => this.closeChannel()), this.channelCard(channel, true));
        if (uploads?.items?.length) this.list(content, 'Uploads', uploads.items);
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
        for (const channel of this.searchChannels) content.append(this.channelCard(channel));
        this.list(content, 'Search results', this.searchResults);
        return;
      }
      const history = this.history();
      if (this.view === 'history') {
        if (history.length) {
          this.list(content, 'Watched in PiMedia', history);
          const clearHistory = this.makeButton('Clear history', () => {
            try { localStorage.removeItem(this.historyKey); } catch {}
            this.suggestionRequest++;
            this.suggestions = [];
            this.renderBrowse();
          });
          clearHistory.classList.add('list-action');
          content.append(clearHistory);
        } else this.empty(content, 'Nothing watched yet', 'Videos you open in PiMedia will appear here on this device.');
        return;
      }
      if (this.view === 'subscriptions') {
        this.renderLocalSubscriptions(content);
        const followed = content.querySelector('.followed-channels');
        if (followed) followed.scrollLeft = followScroll;
        if (!this.account?.connected) {
          if (this.account?.configured) this.empty(content, 'YouTube account', 'Connect to bring over your Google subscriptions.')
            .append(this.makeButton('Connect YouTube', () => this.connect()));
          return;
        }
        if (this.loadingFeed) { this.showLoading(content); return; }
        if (this.feedError) {
          this.empty(content, 'Subscriptions unavailable', this.feedError)
            .append(this.makeButton('Retry', () => this.loadFeed()), this.makeButton('Reconnect', () => this.connect()),
                    this.makeButton('Disconnect YouTube', () => this.disconnect()));
          return;
        }
        if (this.feed?.items?.length) this.list(content, 'Latest from subscriptions', this.feed.items);
        else this.empty(content, 'No recent uploads', 'New uploads from your channels will appear here.');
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
      const resumable = history.find(item => item.position > 0 && (!item.duration || item.position < item.duration - 3));
      if (resumable) {
        const feature = node('button', 'feature');
        const copy = node('div');
        copy.append(node('span', '', 'Continue watching'), node('strong', '', resumable.title),
                    node('span', '', resumable.channel), node('span', 'resume', '▶ Resume'));
        feature.append(this.featureImage(resumable, feature), copy);
        feature.addEventListener('click', () => this.play(resumable, this.feed?.items || this.suggestions));
        if (this.hasAttribute('workspace')) {
          const featured = node('div', 'home-featured');
          const companions = [...new Map([...this.suggestions, ...(discovery?.items || [])]
            .filter(item => videoId.test(item.id) && !history.some(row => row.id === item.id))
            .map(item => [item.id, item])).values()].slice(0, 2);
          companions.forEach(item => featuredIds.add(item.id));
          featured.append(feature, ...companions.map(item => this.card(item, companions)));
          content.append(featured);
        } else content.append(feature);
      }
      this.list(content, this.recommendationFollows().length ? 'Recommended for you' : 'Related to what you watched', this.suggestions.filter(item => !featuredIds.has(item.id)));
      const row = node('div', 'channel-row topics');
      for (const [topic, title] of topics) {
        const button = this.makeButton(title, () => { this.topic = topic; this.renderBrowse(); this.loadDiscovery(); });
        button.setAttribute('aria-pressed', String(topic === this.topic));
        row.append(button);
      }
      content.append(node('h2', 'list-title', 'Discover'), row);
      if (discovery?.items?.length) this.list(content, '', discovery.items.filter(item => !featuredIds.has(item.id)));
      else if (!discovery || discovery.loading) this.showLoading(content);
      else this.empty(content, 'Discovery unavailable', discovery.error || 'No videos were found for this topic.')
        .append(this.makeButton('Try again', () => { this.discovery.delete(this.topic); this.loadDiscovery(); }));
    }

    featureImage(item, feature) {
      const image = node('img');
      image.alt = '';
      image.decoding = 'async';
      const sizes = ['maxresdefault', 'sddefault', 'hqdefault'];
      let index = 0;
      const load = () => { image.src = `https://i.ytimg.com/vi/${item.id}/${sizes[index]}.jpg`; };
      const fallback = () => {
        if (++index < sizes.length) load();
        else { image.hidden = true; feature.classList.add('is-compact'); }
      };
      image.addEventListener('error', fallback);
      image.addEventListener('load', () => {
        if (image.naturalWidth < 300) { fallback(); return; }
        if (this.hasAttribute('workspace') && image.naturalWidth < (feature.clientWidth || 0)) {
          feature.classList.add('is-compact');
        }
      });
      load();
      return image;
    }

    player() { return window.Alpine?.store('player'); }

    scroller() { return this.closest('.scroll, .torrentDesktopV3Body'); }

    backWithinYouTube() {
      if (this.watchCurrent) {
        const player = this.player();
        if (player?.external?.inlineSlot === this.ui['video-slot']) player.close();
        else this.closeWatch();
        return true;
      }
      return this.closeChannel();
    }

    closeWatch() {
      clearInterval(this.watchTimer);
      this.watchCurrent = null;
      this.removeAttribute('data-watching');
      this.ui['watch-page'].hidden = true;
      this.ui.browse.hidden = false;
      if (this.isConnected) {
        this.renderBrowse();
        const scroller = this.scroller();
        if (scroller) scroller.scrollTop = this.watchScroll || 0;
        if (this.view === 'home' && !this.query && !this.channelView) this.loadSuggestions();
      }
    }

    showWatch(item, upcoming) {
      const scroller = this.scroller();
      if (!this.watchCurrent) this.watchScroll = scroller?.scrollTop || 0;
      this.watchCurrent = item;
      this.setAttribute('data-watching', '');
      this.ui['watch-comments'].open = false;
      this.ui['comment-preview'].hidden = true;
      this.ui.browse.hidden = true;
      this.ui['watch-page'].hidden = false;
      this.renderWatchInfo();
      this.renderUpNext(upcoming);
      if (scroller) scroller.scrollTop = 0;
      if (item.channel_id) this.loadChannelDetails(item.channel_id);
      this.loadComments(item);
      clearInterval(this.watchTimer);
      this.watchTimer = setInterval(() => this.syncWatchSubscription(), 250);
    }

    renderUpNext(items) {
      const related = this.ui['watch-related'];
      related.replaceChildren();
      this.list(related, 'Up next', items);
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

    renderWatchInfo() {
      const item = this.watchCurrent;
      if (!item) return;
      const content = this.ui['watch-info'];
      content.replaceChildren(node('h1', '', item.title));
      if (channelId.test(item.channel_id)) {
        const details = this.channelDetails.get(item.channel_id) || { id: item.channel_id, title: item.channel || 'YouTube channel' };
        const row = node('div', 'watch-channel');
        const channel = node('button', 'channel-identity');
        channel.type = 'button';
        const avatar = details.avatar ? node('img', 'channel-avatar') : node('span', 'channel-avatar', details.title.charAt(0));
        if (details.avatar) { avatar.src = details.avatar; avatar.alt = ''; }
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
      if (item.description || item.views != null || item.upload_date) {
        const about = node('details', 'watch-description');
        const parts = [];
        if (typeof item.views === 'number') parts.push(new Intl.NumberFormat().format(item.views) + ' views');
        if (/^\d{8}$/.test(item.upload_date || '')) parts.push(`${item.upload_date.slice(0,4)}-${item.upload_date.slice(4,6)}-${item.upload_date.slice(6)}`);
        about.append(node('summary', '', parts.join(' · ') || 'About this video'), node('p', '', item.description));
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

    play(item, queue = this.feed?.items || this.searchResults) {
      if (!videoId.test(item.id)) return;
      const player = this.player();
      if (!player) { this.status('PiMedia player is unavailable.'); return; }
      const previous = this.history().find(row => row.id === item.id);
      const start = Math.floor(item.position ?? previous?.position ?? 0);
      const current = { ...item };
      const slot = this.ui['video-slot'];
      const candidates = [...queue, ...this.suggestions, ...(this.feed?.items || [])];
      const rank = rows => recommendations.rank({
        current, history: this.history(), follows: this.recommendationFollows(), candidates: rows,
      });
      let upcoming = rank(candidates);
      this.showWatch(current, upcoming);
      const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
      const label = row => ({
        id: row.id, title: row.title, type: 'youtube', channel_id: row.channel_id, channel: row.channel,
        runtime_seconds: row.duration, thumb: thumb(row.id),
      });
      const external = {
        inlineSlot: slot, onClose: () => this.closeWatch(),
        theater: this.theater, setTheater: theater => this.setTheater(theater, true),
        subscribed: this.isSubscribed(item.channel_id),
        subscribe: () => this.toggleFollow(current),
        playNext: () => {
          if (upcoming[0]) return this.play({ ...upcoming[0], position: 0 }, upcoming);
        },
        onProgress: (event, position, duration) => {
          if (!duration && !position) return;
          if (duration > 0) current.duration = duration;
          this.saveHistory(current, event === 'ended' ? 0 : position, event === 'ended');
          if (this.isConnected && !this.query && ['ended', 'stop'].includes(event)) this.renderBrowse();
        },
        resolve: async position => {
          const data = await API.ytPlay(item.id);
          Object.assign(current, {
            title: data.title || current.title, channel: data.channel || current.channel,
            channel_id: data.channel_id || current.channel_id, duration: data.duration || current.duration,
            description: data.description, views: data.views, upload_date: data.upload_date,
          });
          if (this.watchCurrent === current) {
            upcoming = rank(candidates);
            this.renderUpNext(upcoming);
            const subscribedChannels = recommendations.subscriptionChannels(
              this.recommendationFollows(), [current, ...this.history()], 2,
            );
            this.recommendationCandidates([current], [current.channel_id, ...subscribedChannels]).then(items => {
              if (this.watchCurrent !== current || !player.open || player.closing ||
                  player.external?.resolve !== external.resolve || player.ended) return;
              upcoming = rank([...candidates, ...(this.feed?.items || []), ...items]);
              player.next = upcoming[0] ? label(upcoming[0]) : null;
              this.renderUpNext(upcoming);
            });
            this.renderWatchInfo();
            if (current.channel_id) this.loadChannelDetails(current.channel_id);
          }
          const resume = current.duration && position >= current.duration - 3 ? 0 : position;
          return {
            ...data, item: label(current), next: upcoming[0] ? label(upcoming[0]) : null,
            start_seconds: resume, subscribed: this.isSubscribed(current.channel_id),
            release: () => API.ytStop(data.token).catch(() => {}),
          };
        },
      };
      return player.play(item.id, { item: label(item), start, external });
    }

    async search(query, prefetched) {
      if (!query) return;
      if (this.watchCurrent) await this.player()?.close();
      const request = ++this.request;
      this.channelView = null;
      const id = idFromLink(query);
      if (id) {
        this.status('');
        this.play(this.history().find(item => item.id === id) || { id, title: 'YouTube video' });
        return;
      }
      if (query.length > 200 || /^https?:/i.test(query)) {
        this.status('Enter a shorter search or a YouTube video link.');
        return;
      }
      this.query = query;
      this.searchResults = [];
      this.searchChannels = [];
      this.renderBrowse();
      this.status('Searching YouTube…');
      try {
        const { items, channels } = prefetched || await API.ytSearch(query);
        if (request !== this.request) return;
        this.searchResults = items || [];
        this.searchChannels = channels || [];
        this.renderBrowse();
        this.searchChannels.forEach(channel => this.loadChannelDetails(channel.id));
        this.status(this.searchResults.length ? '' : 'No videos found.');
      } catch (error) {
        if (request === this.request) this.status(error.message || 'YouTube search failed.');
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
        this.rows = [
          ...(data.channels || []).slice(0, 2).map(item => ({ ...item, type: 'channel' })),
          ...(data.items || []).slice(0, 6).map(item => ({ ...item, type: 'video' })),
        ];
      } catch {
        if (this.open && query === this.query.trim()) this.failed = true;
      } finally {
        if (this.open && query === this.query.trim()) this.loading = false;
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

  customElements.define('pm-youtube', PiMediaYouTube);
})();
