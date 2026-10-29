// First-run setup wizard. Shown instead of the sign-in form until an admin
// finishes setup. Talks only to /api/v1/setup/*, with its own short-lived
// setup session (never stored: a reload asks for the code again).
function setupWizard() {
  return {
    checked: false,
    needsSetup: false,
    step: 'code',
    steps: ['code', 'account', 'media', 'extras', 'finish'],
    busy: false,
    setupErr: '',
    session: '',
    code: '',
    username: '',
    password: '',
    confirm: '',
    existingJellyfin: false,
    jellyfinUrl: '',
    jellyfin: null,
    services: null,
    music: { use: true, existing: false, url: '', done: null, err: '' },
    books: { use: true, existing: false, url: '', done: null, err: '' },
    tmdbKey: '',
    restarting: false,
    resumed: false,

    async init() {
      try {
        const r = await fetch('/api/v1/setup/status', { cache: 'no-store' });
        const data = r.ok ? await r.json() : {};
        this.needsSetup = !!data.needs_setup;
      } catch (_) {
        this.needsSetup = false;
      }
      this.checked = true;
    },

    stepIndex() { return this.steps.indexOf(this.step); },

    async call(path, method = 'GET', body) {
      const headers = { 'Content-Type': 'application/json' };
      if (this.session) headers.Authorization = `Bearer ${this.session}`;
      let r;
      try {
        r = await fetch(`/api/v1/setup${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      } catch (_) {
        throw new Error('PiMedia didn’t answer. Check it’s still running.');
      }
      const data = await r.json().catch(() => ({}));
      if (r.status === 401 && path !== '/session') {
        this.session = '';
        this.step = 'code';
        throw new Error('Your setup session ran out. Enter the setup code again.');
      }
      if (!r.ok) {
        const detail = Array.isArray(data.detail) ? (data.detail[0]?.msg || 'Check the fields') : data.detail;
        throw new Error(detail || `Setup failed (HTTP ${r.status})`);
      }
      return data;
    },

    async run(fn) {
      if (this.busy) return;
      this.setupErr = '';
      this.busy = true;
      try { await fn(); } catch (e) { this.setupErr = e.message || String(e); } finally { this.busy = false; }
    },

    submitCode() {
      return this.run(async () => {
        const data = await this.call('/session', 'POST', { code: this.code });
        this.session = data.token;
        this.services = await this.call('/services');
        const jf = this.services?.jellyfin || {};
        this.jellyfinUrl = jf.url || '';
        // A Jellyfin that's already set up needs its existing admin login.
        this.existingJellyfin = !!(jf.reachable && !jf.needs_wizard) || !jf.url;
        this.music.url = this.services?.navidrome?.url || '';
        this.books.url = this.services?.audiobookshelf?.url || '';
        this.music.use = !!this.services?.navidrome?.reachable;
        this.books.use = !!this.services?.audiobookshelf?.reachable;
        const progress = this.services?.progress || {};
        if (jf.connected && progress.jellyfin_done) {
          // Reloaded after the account step: pick up where it stopped. The
          // password isn't kept anywhere, so Music & books asks for it again.
          this.resumed = true;
          this.username = progress.username || '';
          this.existingJellyfin = !jf.bundled;
          this.jellyfin = { server_name: jf.server_name, bundled: jf.bundled, url: jf.url,
                            libraries_added: progress.libraries_added || [] };
          if (progress.navidrome_done) { this.music.done = { url: this.music.url }; }
          if (progress.audiobookshelf_done) { this.books.done = { url: this.books.url }; }
          this.step = 'media';
          return;
        }
        this.step = 'account';
      });
    },

    accountProblem() {
      if (!this.username.trim()) return 'Choose a username';
      if (this.password.length < 8) return 'Use at least 8 characters for the password';
      if (!this.existingJellyfin && this.password !== this.confirm) return 'The passwords don’t match';
      if (this.existingJellyfin && !/^https?:\/\//i.test(this.jellyfinUrl.trim())) return 'Enter your Jellyfin address, starting with http://';
      return '';
    },

    submitAccount() {
      const problem = this.accountProblem();
      if (problem) { this.setupErr = problem; return; }
      return this.run(async () => {
        this.jellyfin = await this.call('/jellyfin', 'POST', {
          url: this.jellyfinUrl.trim(),
          username: this.username.trim(),
          password: this.password,
          create_libraries: true,
        });
        this.step = 'media';
      });
    },

    async connectOne(kind) {
      const svc = kind === 'navidrome' ? this.music : this.books;
      if (svc.done && svc.use) return;
      svc.err = '';
      svc.done = null;
      if (!svc.use) return;
      try {
        svc.done = await this.call(`/${kind}`, 'POST', {
          url: svc.url.trim(), username: this.username.trim(), password: this.password,
        });
      } catch (e) {
        svc.err = e.message;
        throw e;
      }
    },

    jellyfinLabel() {
      const jf = this.jellyfin || {};
      if (jf.bundled) return 'Bundled · ready';
      try { return `${new URL(jf.url || this.jellyfinUrl).host} · connected`; } catch (_) { return 'Connected'; }
    },

    needsPasswordAgain() {
      return this.resumed && ((this.music.use && !this.music.done) || (this.books.use && !this.books.done));
    },

    submitMedia() {
      if (this.needsPasswordAgain() && this.password.length < 8) {
        this.setupErr = 'Enter your admin password so PiMedia can sign in to these services';
        return;
      }
      return this.run(async () => {
        const results = await Promise.allSettled([this.connectOne('navidrome'), this.connectOne('audiobookshelf')]);
        if (results.some(r => r.status === 'rejected')) {
          throw new Error('One service didn’t connect. Fix it, or untick it and connect it later in Settings.');
        }
        this.step = 'extras';
      });
    },

    submitExtras() {
      return this.run(async () => {
        if (this.tmdbKey.trim()) await this.call('/options', 'PUT', { values: { TMDB_API_KEY: this.tmdbKey.trim() } });
        this.step = 'finish';
      });
    },

    finish() {
      return this.run(async () => {
        await this.call('/finish', 'POST');
        this.restarting = true;
        this.password = '';
        this.confirm = '';
        await this.waitForRestart();
      });
    },

    async waitForRestart() {
      // PiMedia exits and Docker brings it back with the new settings.
      await new Promise(r => setTimeout(r, 2500));
      for (let i = 0; i < 60; i++) {
        try {
          const r = await fetch('/api/v1/setup/status', { cache: 'no-store' });
          if (r.ok && !(await r.json()).needs_setup) break;
        } catch (_) { /* still restarting */ }
        await new Promise(r => setTimeout(r, 1500));
      }
      try { localStorage.setItem('hl_last_username', this.username.trim()); } catch (_) {}
      window.location.reload();
    },

    back() {
      // A resumed wizard can't redo the account step; Jellyfin is already set up.
      if (this.resumed && this.step === 'media') return;
      const i = this.stepIndex();
      if (i > 1) this.step = this.steps[i - 1];
      this.setupErr = '';
    },
  };
}
window.setupWizard = setupWizard;
