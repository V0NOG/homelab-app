(() => {
  const videoId = /^[\w-]{11}$/;
  const channelId = /^UC[\w-]{22}$/;
  const topics = [['featured', 'Explore'], ['film', 'Film & TV'], ['music', 'Music'], ['tech', 'Technology']];
  const icons = {
    brand: '<rect x="2" y="5" width="20" height="14" rx="4" fill="#ff5b54"/><path d="m10 9 6 3-6 3z" fill="#fff"/>',
    account: '<circle cx="12" cy="8" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    back: '<path d="m14 5-7 7 7 7"/>',
    play: '<path d="m9 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M9 5v14m6-14v14" stroke-width="3"/>',
    expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5h5v5"/>',
    volume: '<path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/>',
    muted: '<path d="M4 9h4l5-4v14l-5-4H4zm12 1 4 4m0-4-4 4"/>',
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

  class PiMediaYouTube extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.innerHTML = `
        <link rel="stylesheet" href="/css/watch-youtube.css?v=5">
        <section class="surface">
          <div class="browse">
            <div class="heading"><div>${icon('brand')}<h1>YouTube</h1></div><button class="account quiet" type="button" hidden>${icon('account')}<span></span></button></div>
            <form class="search-field" hidden>${icon('search')}<input type="search" aria-label="Search YouTube" placeholder="Search YouTube or paste a link" enterkeyhint="search" autocomplete="off" maxlength="500" required><button class="clear-search" type="button" aria-label="Clear search" hidden>${icon('clear')}</button></form>
            <nav class="segments" aria-label="YouTube views">
              <button type="button" data-view="home" aria-pressed="true">Home</button>
              <button type="button" data-view="subscriptions" aria-pressed="false">Subscriptions</button>
              <button type="button" data-view="history" aria-pressed="false">History</button>
            </nav>
            <p class="status" role="status" hidden></p>
            <div class="content"></div>
          </div>
          <section class="watch-page" aria-label="YouTube video" hidden>
            <button class="watch-back" type="button">${icon('back')} Back to YouTube</button>
            <div class="watch-layout">
              <article>
                <div class="watch-player">
                  <div class="video-slot"></div>
                  <div class="watch-feedback" role="status" hidden><p></p><button class="quiet" type="button" hidden>Try again</button></div>
                  <div class="watch-controls">
                    <input class="watch-seek" type="range" min="0" max="100" step="0.1" value="0" aria-label="Video position">
                    <div class="watch-controls-row">
                      <button class="watch-play" type="button" aria-label="Play">${icon('play')}</button>
                      <button class="watch-mute" type="button" aria-label="Mute">${icon('volume')}</button>
                      <span class="watch-time">0:00</span>
                      <button class="watch-expand" type="button" aria-label="Expand player">${icon('expand')}</button>
                    </div>
                  </div>
                </div>
                <div class="watch-info"></div>
                <section class="watch-comments"><h2 class="list-title">Comments</h2><div class="watch-comment-list"></div></section>
              </article>
              <aside class="watch-related"></aside>
            </div>
          </section>
        </section>`;
      this.ui = Object.fromEntries(['.browse','.account','.search-field','input','.clear-search','.segments','.status','.content',
        '.watch-page','.watch-back','.video-slot','.watch-play','.watch-mute','.watch-time','.watch-expand','.watch-seek',
        '.watch-feedback','.watch-info','.watch-comment-list','.watch-related']
        .map(selector => [selector.replace('.', ''), this.shadowRoot.querySelector(selector)]));
      this.view = 'home';
      this.query = '';
      this.request = 0;
      this.account = null;
      this.feed = null;
      this.suggestions = [];
      this.searchResults = [];
      this.searchChannels = [];
      this.channelDetails = new Map();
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
      this.ui['watch-back'].addEventListener('click', () => this.backWithinYouTube());
      this.ui['watch-play'].addEventListener('click', () => { this.player()?.toggle(); this.syncWatch(); });
      this.ui['watch-mute'].addEventListener('click', () => { this.player()?.toggleMute(); this.syncWatch(); });
      this.ui['watch-expand'].addEventListener('click', () => this.player()?.expandExternal());
      this.ui['watch-seek'].addEventListener('input', () => {
        const player = this.player();
        if (player?.duration) this.ui['watch-time'].textContent = player.fmt(player.duration * Number(this.ui['watch-seek'].value) / 100) + ' / ' + player.fmt(player.duration);
        this.seeking = true;
      });
      this.ui['watch-seek'].addEventListener('change', () => {
        const player = this.player();
        if (player?.duration) player.seekTo(player.duration * Number(this.ui['watch-seek'].value) / 100);
        this.seeking = false;
      });
      this.ui['watch-seek'].addEventListener('pointercancel', () => { this.seeking = false; });
      this.ui['watch-seek'].addEventListener('blur', () => { this.seeking = false; });
      this.ui['watch-feedback'].querySelector('button').addEventListener('click', () => this.player()?.retry());
      this.onFocus = () => { if (!this.account?.connected && !this.connecting) this.refreshAccount(); };
    }

    connectedCallback() {
      this.ui['search-field'].hidden = this.hasAttribute('workspace');
      const app = window.Alpine?.store('app');
      this.identity = app?.user?.jellyfin_id || app?.user?.username || '';
      window.addEventListener('focus', this.onFocus);
      this.renderBrowse();
      this.refreshAccount();
      this.loadSuggestions();
      this.loadDiscovery();
    }

    disconnectedCallback() {
      this.request++;
      clearTimeout(this.accountPoll);
      window.removeEventListener('focus', this.onFocus);
      clearInterval(this.watchTimer);
      if (this.player()?.external?.inlineSlot === this.ui['video-slot']) this.player().close();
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

    isSubscribed(id) {
      return this.follows().some(row => row.id === id);
    }

    toggleFollow(item) {
      const id = item.channel_id;
      if (!this.followsKey || !channelId.test(id)) return false;
      const follows = this.follows();
      const exists = follows.some(row => row.id === id);
      const next = exists ? follows.filter(row => row.id !== id)
        : [{ id, title: item.channel || 'YouTube channel' }, ...follows].slice(0, 100);
      try { localStorage.setItem(this.followsKey, JSON.stringify(next)); }
      catch { return exists; }
      if (this.isConnected) {
        const selected = next.find(row => row.id === this.localChannel) || next[0];
        if (this.view === 'subscriptions' && selected) this.loadChannel(selected.id);
        else this.renderBrowse();
      }
      return !exists;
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
      if (this.isConnected && (this.channelView?.id === id || (!this.query && this.view === 'subscriptions' && this.localChannel === id))) this.renderBrowse();
    }

    async loadChannelDetails(id) {
      if (!channelId.test(id) || this.channelDetails.has(id)) return;
      this.channelDetails.set(id, null);
      try { this.channelDetails.set(id, await API.ytChannel(id)); }
      catch { this.channelDetails.delete(id); return; }
      if (this.isConnected && (this.channelView?.id === id || this.searchChannels.some(row => row.id === id))) this.renderBrowse();
      if (this.isConnected && this.watchCurrent?.channel_id === id) this.renderWatchInfo();
    }

    openChannel(channel) {
      if (!channelId.test(channel.id)) return;
      this.channelView = channel;
      this.status('');
      this.loadChannel(channel.id);
      this.loadChannelDetails(channel.id);
    }

    closeChannel() {
      if (!this.channelView) return false;
      this.channelView = null;
      this.renderBrowse();
      return true;
    }

    channelCard(channel, details = false) {
      const info = this.channelDetails.get(channel.id) || channel;
      const card = node('div', details ? 'channel-card channel-page' : 'channel-card');
      if (info.banner) {
        const banner = node('img', 'channel-banner');
        banner.src = info.banner;
        banner.alt = '';
        card.append(banner);
      }
      const body = node('div', 'channel-card-body');
      const identity = details ? node('div', 'channel-identity') : node('button', 'channel-identity');
      if (!details) {
        identity.type = 'button';
        identity.addEventListener('click', () => this.openChannel(channel));
      }
      const avatar = info.avatar ? node('img', 'channel-avatar') : node('span', 'channel-avatar', (info.title || 'Y').charAt(0));
      if (info.avatar) { avatar.src = info.avatar; avatar.alt = ''; }
      const labels = node('span', 'channel-labels');
      const count = typeof info.subscribers === 'number' ? new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(info.subscribers) + ' subscribers' : '';
      labels.append(node(details ? 'h1' : 'strong', '', info.title), node('small', '', [info.handle, count].filter(Boolean).join(' · ')));
      identity.append(avatar, labels);
      const subscribed = this.isSubscribed(info.id);
      const button = this.makeButton(subscribed ? 'Subscribed' : 'Subscribe', () =>
        this.toggleFollow({ channel_id: info.id, channel: info.title }));
      button.classList.add('channel-subscribe');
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
        if (!this.account?.connected) this.empty(content, 'Follow your favourite channels', 'Open a video and tap Subscribe to find its uploads here.');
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
      if (this.channelView) {
        const channel = this.channelView;
        const uploads = this.channelUploads.get(channel.id);
        content.append(this.makeButton('Back', () => this.closeChannel()), this.channelCard(channel, true));
        if (uploads?.items?.length) this.list(content, 'Uploads', uploads.items);
        else if (!uploads || uploads.loading) this.loadingGrid(content);
        else if (uploads.error) this.empty(content, 'Uploads unavailable', uploads.error)
          .append(this.makeButton('Try again', () => { this.channelUploads.delete(channel.id); this.loadChannel(channel.id); }));
        else content.append(node('p', 'status', 'No uploads available.'));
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
      const resumable = history.find(item => item.position > 0 && (!item.duration || item.position < item.duration - 3));
      if (resumable) {
        const feature = node('button', 'feature');
        const copy = node('div');
        copy.append(node('span', '', 'Continue watching'), node('strong', '', resumable.title),
                    node('span', '', resumable.channel), node('span', 'resume', '▶ Resume'));
        feature.append(this.featureImage(resumable, feature), copy);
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
        if (this.hasAttribute('workspace') && image.naturalWidth < Math.max(700, (feature.parentElement?.clientWidth || 0) * 0.9)) {
          feature.style.setProperty('--feature-width', Math.min(640, image.naturalWidth) + 'px');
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
      this.ui['watch-page'].hidden = true;
      this.ui.browse.hidden = false;
      this.seeking = false;
      if (this.isConnected) {
        this.renderBrowse();
        const scroller = this.scroller();
        if (scroller) scroller.scrollTop = this.watchScroll || 0;
      }
    }

    showWatch(item, queue) {
      const scroller = this.scroller();
      if (!this.watchCurrent) this.watchScroll = scroller?.scrollTop || 0;
      this.watchCurrent = item;
      this.ui.browse.hidden = true;
      this.ui['watch-page'].hidden = false;
      this.renderWatchInfo();
      const related = this.ui['watch-related'];
      related.replaceChildren();
      this.list(related, 'Up next', queue.filter(row => row.id !== item.id).slice(0, 10));
      related.hidden = !related.childElementCount;
      if (scroller) scroller.scrollTop = 0;
      if (item.channel_id) this.loadChannelDetails(item.channel_id);
      this.loadComments(item);
      clearInterval(this.watchTimer);
      this.watchTimer = setInterval(() => this.syncWatch(), 160);
    }

    syncWatch() {
      const player = this.player();
      if (!this.watchCurrent || player?.external?.inlineSlot !== this.ui['video-slot']) return;
      const play = this.ui['watch-play'];
      const playLabel = player.paused || player.ended ? 'Play' : 'Pause';
      if (play.getAttribute('aria-label') !== playLabel) {
        play.setAttribute('aria-label', playLabel);
        play.innerHTML = icon(playLabel.toLowerCase());
      }
      const mute = this.ui['watch-mute'];
      const muteLabel = player.muted ? 'Unmute' : 'Mute';
      if (mute.getAttribute('aria-label') !== muteLabel) {
        mute.setAttribute('aria-label', muteLabel);
        mute.innerHTML = icon(player.muted ? 'muted' : 'volume');
      }
      const subscribe = this.ui['watch-info'].querySelector('.watch-subscribe');
      if (subscribe && subscribe.getAttribute('aria-pressed') !== String(!!player.external.subscribed)) {
        subscribe.textContent = player.external.subscribed ? 'Subscribed' : 'Subscribe';
        subscribe.setAttribute('aria-pressed', String(!!player.external.subscribed));
      }
      const seek = this.ui['watch-seek'];
      seek.disabled = !player.duration;
      if (!this.seeking) {
        seek.value = player.pct();
        this.ui['watch-time'].textContent = player.fmt(player.current) + (player.duration ? ' / ' + player.fmt(player.duration) : '');
      }
      const feedback = this.ui['watch-feedback'];
      feedback.hidden = !player.error && !player.loading && !player.waiting;
      feedback.querySelector('p').textContent = player.error || 'Loading video…';
      feedback.querySelector('button').hidden = !player.error;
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
        button.setAttribute('aria-pressed', String(subscribed));
        row.append(channel, button);
        content.append(row);
      }
      if (item.description || item.views) {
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
        if (!data.items?.length) list.append(node('p', 'status', 'No public comments available.'));
        for (const comment of data.items || []) {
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
      const startExpanded = player.open && !player.inline && player.external?.inlineSlot === slot;
      this.showWatch(current, queue);
      const nextIndex = queue.findIndex(row => row.id === item.id) + 1;
      const next = nextIndex ? queue.slice(nextIndex).find(row => videoId.test(row.id)) : null;
      const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
      const label = row => ({
        id: row.id, title: row.title, type: 'youtube', channel_id: row.channel_id, channel: row.channel,
        runtime_seconds: row.duration, thumb: thumb(row.id),
      });
      return player.play(item.id, {
        item: label(item), start,
        external: {
          inlineSlot: slot, startExpanded, onClose: () => this.closeWatch(),
          subscribed: this.isSubscribed(item.channel_id),
          subscribe: () => this.toggleFollow(current),
          playNext: next ? () => this.play({ ...next, position: 0 }, queue) : null,
          onProgress: (event, position, duration) => {
            if (!duration && !position) return;
            if (duration > 0) current.duration = duration;
            this.saveHistory(current, event === 'ended' ? 0 : position);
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
              this.renderWatchInfo();
              if (current.channel_id) this.loadChannelDetails(current.channel_id);
            }
            const resume = current.duration && position >= current.duration - 3 ? 0 : position;
            return {
              ...data, item: label(current), next: next ? label(next) : null,
              start_seconds: resume, subscribed: this.isSubscribed(current.channel_id),
              release: () => API.ytStop(data.token).catch(() => {}),
            };
          },
        },
      });
    }

    async search(query) {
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
        const { items, channels } = await API.ytSearch(query);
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
  customElements.define('pm-youtube', PiMediaYouTube);
})();
