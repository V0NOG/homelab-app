(() => {
  const videoId = /^[\w-]{11}$/;
  const channelId = /^UC[\w-]{22}$/;
  const topics = [['featured', 'Explore'], ['film', 'Film & TV'], ['music', 'Music'], ['tech', 'Technology']];
  const icons = {
    brand: '<rect x="2" y="5" width="20" height="14" rx="4" fill="#ff5b54"/><path d="m10 9 6 3-6 3z" fill="#fff"/>',
    account: '<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    clear: '<path d="m8 8 8 8m0-8-8 8"/>',
    back: '<path d="m14 5-7 7 7 7"/>',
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

  let playerApi;
  function youtubePlayerApi() {
    if (window.YT?.Player) return Promise.resolve(window.YT);
    if (!playerApi) {
      playerApi = new Promise(resolve => {
        const previous = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
          try { previous?.(); } finally { resolve(window.YT); }
        };
        const script = node('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.addEventListener('error', () => resolve(null), { once: true });
        document.head.append(script);
        setTimeout(() => resolve(window.YT?.Player ? window.YT : null), 8000);
      });
    }
    return playerApi;
  }

  class PiMediaYouTube extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.innerHTML = `
        <link rel="stylesheet" href="/css/watch-youtube.css?v=2">
        <section class="surface">
          <div class="browse">
            <div class="heading"><div>${icon('brand')}<h1>YouTube</h1></div><button class="account quiet" type="button" hidden>${icon('account')}<span></span></button></div>
            <form class="search-field">${icon('search')}<input type="search" aria-label="Search YouTube" placeholder="Search YouTube or paste a link" enterkeyhint="search" autocomplete="off" maxlength="500" required><button class="clear-search" type="button" aria-label="Clear search" hidden>${icon('clear')}</button></form>
            <nav class="segments" aria-label="YouTube views">
              <button type="button" data-view="home" aria-pressed="true">Home</button>
              <button type="button" data-view="subscriptions" aria-pressed="false">Subscriptions</button>
              <button type="button" data-view="history" aria-pressed="false">History</button>
            </nav>
            <p class="status" role="status" hidden></p>
            <div class="content"></div>
          </div>
          <section class="player" aria-label="YouTube player" hidden>
            <button class="player-back" type="button">${icon('back')} YouTube</button>
            <div class="player-layout">
              <article><div class="frame"></div><h1 class="video-title"></h1>
                <div class="video-details"><p></p><div class="video-actions"><button class="quiet follow" type="button" hidden></button><a class="quiet" target="_blank" rel="noopener noreferrer">Open in YouTube ↗</a></div></div>
              </article>
              <aside class="next"><h2 class="list-title">Up next</h2><div class="results"></div></aside>
            </div>
          </section>
        </section>`;
      this.ui = Object.fromEntries(['.browse','.account','.search-field','input','.clear-search','.follow','.segments','.status','.content','.player','.frame','.video-title','.video-details','.next','.player-back']
        .map(selector => [selector.replace('.', ''), this.shadowRoot.querySelector(selector)]));
      this.view = 'home';
      this.query = '';
      this.request = 0;
      this.account = null;
      this.feed = null;
      this.suggestions = [];
      this.searchResults = [];
      this.topic = 'featured';
      this.discovery = new Map();
      this.channelUploads = new Map();
      this.ui.input.addEventListener('keydown', event => event.stopPropagation());
      this.ui['search-field'].addEventListener('click', event => { if (event.target === this.ui['search-field']) this.ui.input.focus(); });
      this.ui.input.addEventListener('input', () => { this.ui['clear-search'].hidden = !this.ui.input.value; });
      this.ui['clear-search'].addEventListener('click', () => {
        this.switchView(this.view);
        this.ui.input.focus({ preventScroll: true });
      });
      this.ui.follow.addEventListener('click', () => this.toggleFollow());
      this.ui['search-field'].addEventListener('submit', event => {
        event.preventDefault();
        this.ui.input.blur();
        this.search(this.ui.input.value.trim());
      });
      this.ui.segments.addEventListener('click', event => {
        const target = event.target.closest('[data-view]');
        if (target) this.switchView(target.dataset.view);
      });
      this.ui.account.addEventListener('click', () => this.account?.connected ? this.switchView('subscriptions') : this.connect());
      this.ui['player-back'].addEventListener('click', () => this.backToBrowse());
      this.onFocus = () => { if (!this.account?.connected && !this.connecting) this.refreshAccount(); };
    }

    connectedCallback() {
      const app = window.Alpine?.store('app');
      this.identity = app?.user?.jellyfin_id || app?.user?.username || '';
      window.addEventListener('focus', this.onFocus);
      this.renderBrowse();
      this.refreshAccount();
      this.loadSuggestions();
      this.loadDiscovery();
    }

    disconnectedCallback() {
      this.stop();
      this.request++;
      clearTimeout(this.accountPoll);
      window.removeEventListener('focus', this.onFocus);
    }

    get historyKey() { return this.identity ? `pimedia.youtube.history:${this.identity}` : ''; }

    history() {
      try {
        const data = this.historyKey && JSON.parse(localStorage.getItem(this.historyKey) || '[]');
        return Array.isArray(data) ? data.filter(item => item && videoId.test(item.id)) : [];
      } catch { return []; }
    }

    saveHistory(item, position = item.position || 0) {
      if (!this.historyKey) return;
      try {
        const history = [{ ...item, position }, ...this.history().filter(row => row.id !== item.id)].slice(0, 40);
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

    toggleFollow() {
      const current = this.current;
      if (!this.followsKey || !channelId.test(current?.channel_id)) return;
      const follows = this.follows();
      const exists = follows.some(row => row.id === current.channel_id);
      const next = exists ? follows.filter(row => row.id !== current.channel_id)
        : [{ id: current.channel_id, title: current.channel || 'YouTube channel' }, ...follows].slice(0, 100);
      try { localStorage.setItem(this.followsKey, JSON.stringify(next)); }
      catch { return; }
      this.updateFollowButton();
    }

    updateFollowButton() {
      const id = this.current?.channel_id;
      this.ui.follow.hidden = !this.followsKey || !channelId.test(id);
      const follows = this.follows().some(row => row.id === id);
      this.ui.follow.textContent = follows ? 'Following' : 'Follow channel';
      this.ui.follow.setAttribute('aria-pressed', String(follows));
    }

    async loadDiscovery() {
      const topic = this.topic;
      if (this.discovery.has(topic)) return;
      this.discovery.set(topic, { loading: true });
      if (!this.query && this.view === 'home') this.renderBrowse();
      try {
        const { items } = await API.ytDiscover(topic);
        this.discovery.set(topic, { items: items || [] });
      } catch (error) {
        this.discovery.set(topic, { error: error.message || 'YouTube could not load videos.' });
      }
      if (this.isConnected && !this.query && this.view === 'home' && this.topic === topic) this.renderBrowse();
    }

    async loadChannel(id) {
      this.localChannel = id;
      if (this.channelUploads.has(id)) { this.renderBrowse(); return; }
      this.channelUploads.set(id, { loading: true });
      this.renderBrowse();
      try {
        const { items } = await API.ytChannelUploads(id);
        this.channelUploads.set(id, { items: items || [] });
      } catch (error) {
        this.channelUploads.set(id, { error: error.message || 'Could not load channel uploads.' });
      }
      if (this.isConnected && !this.query && this.view === 'subscriptions' && this.localChannel === id) this.renderBrowse();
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

    async loadFeed() {
      this.loadingFeed = true;
      this.feedError = '';
      if (!this.query) this.renderBrowse();
      try { this.feed = await API.ytFeed(); }
      catch (error) { this.feedError = error.message || 'Subscriptions could not load.'; }
      finally {
        this.loadingFeed = false;
        if (this.isConnected && !this.query) this.renderBrowse();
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
      } catch (error) { this.status(error.message || 'Could not disconnect YouTube.'); }
      finally { this.disconnecting = false; }
    }

    status(message) {
      this.ui.status.textContent = message;
      this.ui.status.hidden = !message;
    }

    switchView(view) {
      this.view = view;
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

    async loadSuggestions() {
      const recent = this.history()[0];
      if (!recent?.channel || this.suggestionSeed === recent.id) return;
      this.suggestionSeed = recent.id;
      const topic = recent.title.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 7).join(' ');
      try {
        const { items } = await API.ytSearch((topic || recent.channel).slice(0, 160));
        if (!this.isConnected || this.suggestionSeed !== recent.id) return;
        const watched = new Set(this.history().map(item => item.id));
        this.suggestions = (items || []).filter(item => !watched.has(item.id)).slice(0, 8);
        if (!this.query && this.view === 'home') this.renderBrowse();
      } catch { /* Search and subscriptions remain available. */ }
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
      meta.append(node('strong', '', item.title), node('small', '', item.channel || 'YouTube'));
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
        if (!this.account?.connected) this.empty(content, 'Follow your favourite channels', 'Open a video and tap Follow channel to find its uploads here.');
        return;
      }
      content.append(node('h2', 'list-title', 'Channels you follow'));
      const strip = node('div', 'channel-row topics');
      for (const row of follows) {
        const button = this.makeButton(row.title, () => this.loadChannel(row.id));
        button.setAttribute('aria-pressed', String(this.localChannel === row.id));
        strip.append(button);
      }
      content.append(strip);
      const channel = this.channelUploads.get(this.localChannel);
      if (channel?.items?.length) this.list(content, 'Recent uploads', channel.items);
      else if (channel?.error) this.empty(content, 'Uploads unavailable', channel.error)
        .append(this.makeButton('Retry', () => { this.channelUploads.delete(this.localChannel); this.loadChannel(this.localChannel); }));
      else if (channel?.loading) this.loadingGrid(content);
      else if (channel) content.append(node('p', 'status', 'No uploads available.'));
    }

    loadingGrid(container) {
      const grid = node('div', 'results skeleton');
      grid.setAttribute('role', 'status');
      grid.setAttribute('aria-label', 'Loading videos');
      for (let index = 0; index < 4; index++) {
        const card = node('div', 'video');
        card.append(node('div', 'thumb'), node('div', 'skeleton-line'));
        grid.append(card);
      }
      container.append(grid);
    }

    renderBrowse() {
      const content = this.ui.content;
      content.replaceChildren();
      this.ui.segments.querySelectorAll('button').forEach(button =>
        button.setAttribute('aria-pressed', String(!this.query && button.dataset.view === this.view)));
      if (this.query) {
        this.list(content, 'Search results', this.searchResults);
        return;
      }
      const history = this.history();
      if (this.view === 'history') {
        if (history.length) {
          this.list(content, 'Watched in PiMedia', history);
          content.append(this.makeButton('Clear history', () => {
            try { localStorage.removeItem(this.historyKey); } catch {}
            this.suggestionSeed = '';
            this.suggestions = [];
            this.renderBrowse();
          }));
        } else this.empty(content, 'Nothing watched yet', 'Videos you open in PiMedia will appear here on this device.');
        return;
      }
      if (this.view === 'subscriptions') {
        this.renderLocalSubscriptions(content);
        if (!this.account?.connected) {
          if (this.account?.configured) this.empty(content, 'YouTube account', 'Connect to bring over your Google subscriptions.')
            .append(this.makeButton('Connect YouTube', () => this.connect()));
          return;
        }
        if (this.loadingFeed) { this.empty(content, 'Loading subscriptions', 'Getting recent uploads from YouTube…'); return; }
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
            const link = node('a', 'quiet', channel.title);
            link.href = 'https://www.youtube.com/channel/' + channel.id;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            channels.append(link);
          }
          content.append(channels);
          if (this.feed.channels.length > this.feed.feed_channel_limit) {
            content.append(node('p', 'status', `Recent uploads cover ${this.feed.feed_channel_limit} subscribed channels.`));
          }
        }
        content.append(this.makeButton('Disconnect YouTube', () => this.disconnect()));
        return;
      }
      const resumable = history.find(item => item.position > 0 && (!item.duration || item.position < item.duration - 3));
      if (resumable) {
        const feature = node('button', 'feature');
        const copy = node('div');
        copy.append(node('span', '', 'Continue watching'), node('strong', '', resumable.title),
                    node('span', '', resumable.channel), node('span', 'resume', '▶ Resume'));
        feature.append(this.image(resumable), copy);
        feature.addEventListener('click', () => this.play(resumable, this.feed?.items || this.suggestions));
        content.append(feature);
      }
      this.list(content, 'Latest from subscriptions', this.feed?.items);
      this.list(content, 'Related to what you watched', this.suggestions);
      const row = node('div', 'channel-row topics');
      for (const [topic, title] of topics) {
        const button = this.makeButton(title, () => { this.topic = topic; this.renderBrowse(); this.loadDiscovery(); });
        button.setAttribute('aria-pressed', String(topic === this.topic));
        row.append(button);
      }
      content.append(node('h2', 'list-title', 'Discover'), row);
      const discovery = this.discovery.get(this.topic);
      if (!discovery || discovery.loading) this.loadingGrid(content);
      else if (discovery.items?.length) this.list(content, '', discovery.items);
      else this.empty(content, 'Discovery unavailable', discovery.error || 'No videos were found for this topic.')
        .append(this.makeButton('Try again', () => { this.discovery.delete(this.topic); this.loadDiscovery(); }));
    }

    stop() {
      clearInterval(this.progressTimer);
      if (this.current) {
        try {
          const position = this.player?.getCurrentTime?.();
          if (Number.isFinite(position)) this.saveHistory(this.current, position);
        } catch { /* A blocked embed may not expose its position. */ }
      }
      this.current = null;
      try { this.player?.destroy(); } catch {}
      this.player = null;
      this.ui.frame.replaceChildren();
      this.ui.player.hidden = true;
      this.ui.browse.hidden = false;
    }

    backToBrowse() {
      if (!this.current) return false;
      this.stop();
      this.renderBrowse();
      if (!this.query && this.view === 'home') this.loadSuggestions();
      const scroller = this.closest('.scroll, .torrentDesktopV3Body');
      if (scroller) scroller.scrollTop = this.browseScroll || 0;
      return true;
    }

    play(item, queue = this.feed?.items || this.searchResults) {
      if (!videoId.test(item.id)) return;
      const scroller = this.closest('.scroll, .torrentDesktopV3Body');
      if (!this.current) this.browseScroll = scroller?.scrollTop || 0;
      this.stop();
      const previous = this.history().find(row => row.id === item.id);
      const start = Math.floor(item.position ?? previous?.position ?? 0);
      this.current = { ...item, position: start };
      this.updateFollowButton();
      this.saveHistory(this.current);
      const frame = node('iframe');
      frame.title = item.title;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      const params = new URLSearchParams({ autoplay: '1', playsinline: '1', enablejsapi: '1', origin: location.origin });
      if (start > 0) params.set('start', String(start));
      frame.src = `https://www.youtube-nocookie.com/embed/${item.id}?${params}`;
      this.ui['video-title'].textContent = item.title;
      this.ui['video-details'].querySelector('p').textContent = item.channel || 'YouTube';
      this.ui['video-details'].querySelector('a').href = `https://www.youtube.com/watch?v=${item.id}`;
      const next = this.ui.next.querySelector('.results');
      const others = queue.filter(row => row.id !== item.id && videoId.test(row.id)).slice(0, 8);
      next.replaceChildren(...others.map(row => this.card(row, queue)));
      this.ui.next.hidden = !others.length;
      this.ui.frame.append(frame);
      this.ui.browse.hidden = true;
      this.ui.player.hidden = false;
      if (scroller) scroller.scrollTop = 0;
      youtubePlayerApi().then(YT => {
        if (!YT?.Player || !frame.isConnected || this.ui.frame.firstChild !== frame) return;
        try {
          this.player = new YT.Player(frame, {
            events: { onReady: event => {
              if (this.ui.frame.firstChild !== frame || !this.current) return;
              this.progressTimer = setInterval(() => {
                if (!this.current || event.target.getPlayerState?.() !== 1) return;
                const duration = event.target.getDuration?.();
                const position = event.target.getCurrentTime?.();
                if (duration > 0) this.current.duration = duration;
                if (Number.isFinite(position)) this.saveHistory(this.current, position);
              }, 5000);
            } },
          });
        } catch { /* The embedded player still works without history tracking. */ }
      });
    }

    async search(query) {
      if (!query) return;
      this.backToBrowse();
      const request = ++this.request;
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
      this.renderBrowse();
      this.status('Searching YouTube…');
      try {
        const { items } = await API.ytSearch(query);
        if (request !== this.request) return;
        this.searchResults = items || [];
        this.renderBrowse();
        this.status(this.searchResults.length ? '' : 'No videos found.');
      } catch (error) {
        if (request === this.request) this.status(error.message || 'YouTube search failed.');
      }
    }
  }
  customElements.define('pm-youtube', PiMediaYouTube);
})();
