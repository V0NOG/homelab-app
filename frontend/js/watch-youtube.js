(() => {
  const videoId = /^[\w-]{11}$/;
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
        <style>
          :host{display:block;color:inherit;font:inherit;--line:color-mix(in srgb,currentColor 22%,transparent)}
          *{box-sizing:border-box}
          .surface{padding:4px 0 24px}
          :host([workspace]) .surface{padding:20px clamp(16px,3vw,32px)}
          header,form,.now{display:flex;align-items:center;gap:10px}
          header{justify-content:space-between;margin-bottom:16px}
          :host(:not([workspace])) header{display:none}
          h2,h3,p{margin:0}
          [hidden]{display:none!important}
          button,input,a{font:inherit}
          button,input{color:inherit;border:1px solid var(--line);border-radius:12px;min-height:44px}
          button{cursor:pointer;padding:8px 14px;background:color-mix(in srgb,currentColor 8%,transparent)}
          input{flex:1;min-width:0;padding:8px 12px;background:transparent;font-size:16px}
          a{color:inherit}
          .status{margin:12px 0;font-size:.875rem;opacity:.8}
          .player{margin:0 0 16px}
          iframe{display:block;width:100%;height:auto;aspect-ratio:16/9;min-height:200px;border:0;background:#000;border-radius:12px}
          .now{justify-content:space-between;flex-wrap:wrap;padding-top:10px}
          .now a{font-size:.875rem}
          .results{display:grid;gap:8px}
          .video{display:grid;grid-template-columns:minmax(0,116px) minmax(0,1fr);text-align:left;align-items:center;gap:12px;padding:6px}
          .video[aria-current=true]{outline:2px solid currentColor;outline-offset:-2px}
          .video img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;background:#222;border-radius:8px}
          .video span{display:grid;gap:4px;overflow-wrap:anywhere}
          small{opacity:.75}
          @media(min-width:680px){
            :host([workspace]) .layout.playing{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(235px,1fr);gap:20px;align-items:start}
            :host([workspace]) .layout:not(.playing) .results{grid-template-columns:repeat(2,minmax(0,1fr))}
          }
        </style>
        <section class="surface">
          <header><h2>YouTube</h2><button class="close" type="button" hidden>Done</button></header>
          <form><input type="search" aria-label="Search YouTube or paste a video link" placeholder="Search or paste a video link" maxlength="500" required><button>Search</button></form>
          <p class="status" role="status"></p>
          <div class="layout">
            <section class="player" aria-label="YouTube player" hidden>
              <div class="frame"></div>
              <div class="now"><h3></h3><a target="_blank" rel="noopener noreferrer">Open on YouTube</a></div>
            </section>
            <div class="results" aria-label="Search results"></div>
          </div>
        </section>`;
      this.ui = Object.fromEntries(['form','input','.close','.status','.layout','.player','.frame','h3','a','.results']
        .map(selector => [selector.replace('.', ''), this.shadowRoot.querySelector(selector)]));
      this.request = 0;
      this.shadowRoot.addEventListener('keydown', event => {
        if (event.target === this.ui.input && /^[1-9]$/.test(event.key)) event.stopPropagation();
      });
      this.ui.form.addEventListener('submit', event => {
        event.preventDefault();
        this.search(this.ui.input.value.trim());
      });
    }

    connectedCallback() {
      const dialog = this.closest('dialog');
      if (!dialog || this.dialog === dialog) return;
      this.dialog = dialog;
      this.ui.close.hidden = false;
      this.ui.close.addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => this.stop());
    }

    disconnectedCallback() {
      this.stop();
      this.request++;
    }

    stop() {
      this.ui.frame.replaceChildren();
      this.ui.player.hidden = true;
      this.ui.layout.classList.remove('playing');
      this.ui.results.querySelector('[aria-current]')?.removeAttribute('aria-current');
    }

    play(item, button) {
      if (!videoId.test(item.id)) return;
      this.stop();
      if (button) button.setAttribute('aria-current', 'true');
      const frame = document.createElement('iframe');
      frame.title = item.title;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      frame.src = `https://www.youtube-nocookie.com/embed/${item.id}?autoplay=1&playsinline=1`;
      this.ui.h3.textContent = item.title;
      this.ui.a.href = `https://www.youtube.com/watch?v=${item.id}`;
      this.ui.frame.append(frame);
      this.ui.player.hidden = false;
      this.ui.layout.classList.add('playing');
      if (!this.hasAttribute('workspace')) this.ui.player.scrollIntoView({ block: 'nearest' });
    }

    async search(query) {
      if (!query) return;
      const request = ++this.request;
      const id = idFromLink(query);
      if (id) {
        this.ui.status.textContent = '';
        this.play({ id, title: 'YouTube video' });
        return;
      }
      if (query.length > 200 || /^https?:/i.test(query)) {
        this.ui.status.textContent = 'Enter a shorter search or a YouTube video link.';
        return;
      }
      this.ui.status.textContent = 'Searching YouTube…';
      this.ui.results.replaceChildren();
      try {
        const { items } = await API.ytSearch(query);
        if (request !== this.request) return;
        for (const item of items || []) {
          if (!videoId.test(item.id)) continue;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'video';
          const thumbnail = document.createElement('img');
          thumbnail.src = `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
          thumbnail.alt = '';
          thumbnail.loading = 'lazy';
          const labels = document.createElement('span');
          const title = document.createElement('strong');
          title.textContent = item.title;
          const meta = document.createElement('small');
          const seconds = Math.floor(item.duration);
          const duration = seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
          meta.textContent = [item.channel, duration].filter(Boolean).join(' · ');
          labels.append(title, meta);
          button.append(thumbnail, labels);
          button.addEventListener('click', () => this.play(item, button));
          this.ui.results.append(button);
        }
        this.ui.status.textContent = this.ui.results.childElementCount ? '' : 'No videos found.';
      } catch (error) {
        if (request === this.request) this.ui.status.textContent = error.message || 'YouTube search failed.';
      }
    }
  }
  customElements.define('pm-youtube', PiMediaYouTube);
})();
