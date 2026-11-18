/* Artwork and player motion. Presentation only: never owns the audio clock. */
(() => {
  const states = new WeakMap();
  const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const visible = el => el?.isConnected && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden';
  function cancel(state) {
    state?.animations?.forEach(animation => animation.cancel());
    state?.ghosts?.forEach(node => node.remove());
  }
  function artworkSnapshot(art) {
    if (!art) return null;
    const copy = document.createElement('span'); copy.setAttribute('aria-hidden', 'true');
    Object.assign(copy.style, { position: 'absolute', inset: '0', display: 'block', borderRadius: 'inherit',
      backgroundImage: getComputedStyle(art).backgroundImage, backgroundSize: 'cover', backgroundPosition: 'center', pointerEvents: 'none' });
    // Keep already-decoded artwork while the next source decodes, including the
    // phone's HD layer. Never clone Alpine bindings or duplicate controls.
    art.querySelectorAll(':scope > img').forEach(img => {
      if (!img.complete || !img.naturalWidth || getComputedStyle(img).opacity === '0') return;
      const image = document.createElement('img'); image.src = img.currentSrc || img.src; image.alt = '';
      Object.assign(image.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'cover', borderRadius: 'inherit' });
      copy.append(image);
    });
    return copy;
  }
  function fadeLength(previousKey) {
    const jam = window.Alpine?.store('jam');
    const transition = jam?.session?.transition;
    if (transition && previousKey === 'jam:' + transition.fromId) {
      return Math.max(0, Math.min(6, transition.seconds - jam._position(jam.session))) * 1000;
    }
    const player = window.Alpine?.store('previewPlayer');
    if (player?._xfSwitchedAt && Date.now() - player._xfSwitchedAt < 1500) return Math.min(6, player.crossfadeFadeLength?.() || 6) * 1000;
    return 0;
  }
  function sync(root, key, open = true) {
    if (!root) return;
    const previous = states.get(root);
    if (!open || !key) { cancel(previous); states.delete(root); return; }
    if (previous?.key === key) {
      previous.snapshot = artworkSnapshot(root.querySelector('.mdpArt, .npart'));
      return; // Presence/timeline polls do not restart motion.
    }
    cancel(previous);
    const state = { key, animations: [], ghosts: [], snapshot: null };
    states.set(root, state);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (states.get(root) !== state || !visible(root)) return;
      const art = root.querySelector('.mdpArt, .npart');
      const title = root.querySelector('.musicDesktopV2Player > header > span, .npti');
      state.snapshot = artworkSnapshot(art);
      // An image loading later must become the outgoing image next time.
      art?.querySelectorAll('img').forEach(image => image.addEventListener('load', () => {
        if (states.get(root) === state) state.snapshot = artworkSnapshot(art);
      }, { once: true }));
      if (reduced() || !art?.animate) return;
      const fade = previous ? fadeLength(previous.key) : 0;
      const duration = fade > 250 ? fade : previous ? 440 : 560;
      if (previous?.snapshot) {
        const old = previous.snapshot;
        art.style.position = 'relative';
        old.dataset.musicArtGhost = '';
        art.append(old); state.ghosts.push(old);
        const dissolve = old.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: 'ease-in-out', fill: 'forwards' });
        state.animations.push(dissolve);
        dissolve.finished.then(() => old.remove()).catch(() => {});
      }
      state.animations.push(art.animate(previous ? [{ transform: 'scale(.985)' }, { transform: 'scale(1)' }]
        : [{ opacity: 0, transform: 'translateY(12px) scale(.96)' }, { opacity: 1, transform: 'none' }],
        { duration, easing: 'cubic-bezier(.22,.8,.25,1)' }));
      if (title?.animate) state.animations.push(title.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
        { duration: fade ? 700 : 420, delay: previous ? 0 : 60, easing: 'cubic-bezier(.22,.8,.25,1)', fill: 'backwards' }));
    }));
  }
  function exit(surface) {
    if (reduced() || !visible(surface) || !surface.animate) return;
    const rect = surface.getBoundingClientRect();
    const copy = surface.cloneNode(true);
    for (const node of [copy, ...copy.querySelectorAll('*')]) {
      for (const attr of [...node.attributes]) if (/^(x-|@|:)/.test(attr.name) || attr.name === 'id') node.removeAttribute(attr.name);
    }
    copy.inert = true; copy.setAttribute('aria-hidden', 'true'); copy.dataset.musicExit = '';
    Object.assign(copy.style, { position: 'fixed', inset: 'auto', top: rect.top + 'px', left: rect.left + 'px', width: rect.width + 'px', height: rect.height + 'px',
      margin: '0', pointerEvents: 'none', zIndex: '9999', overflow: 'hidden', display: 'block' });
    const container = surface.getRootNode() === document ? document.body : surface.getRootNode();
    container.append(copy);
    const animation = copy.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(18px) scale(.985)' }],
      { duration: 300, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'forwards' });
    const timer = setTimeout(() => copy.remove(), 500);
    animation.finished.catch(() => {}).finally(() => { clearTimeout(timer); copy.remove(); });
  }
  function endJam() {
    const desktop = document.querySelector('.musicDesktopV2Overlay');
    if (desktop && getComputedStyle(desktop).display !== 'none') exit(desktop);
    const phone = document.querySelector('#pm3')?.shadowRoot?.querySelector('#phone > .app[data-r="nowplaying"]');
    if (phone) exit(phone);
  }
  window.AtriumMusicMotion = { sync, endJam };
})();
