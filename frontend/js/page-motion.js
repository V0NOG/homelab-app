/* Page motion and tab warm-up.

   1. Motion. When a page or an in-page section appears (Alpine x-show takes
      display:none off it), its content rises a few pixels and fades in,
      like a tab change on iOS. Fixed and sticky chrome (top bars, the
      phone tab bar) is left still, so only the content moves. The motion
      uses the Web Animations API with no fill, so no transform is left
      behind afterwards (a lingering transform would re-anchor fixed
      children). prefers-reduced-motion turns it off.

   2. Warm-up. A tab's data used to load only once the tab was opened, so a
      first visit could show an empty page for a moment. Now a tab starts
      loading when the pointer heads for its nav button, and the main media
      tabs warm one by one once the first page has gone quiet. */
(() => {
  'use strict';

  const reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const EASE = 'cubic-bezier(.22, 1, .36, 1)';
  const PAGE_MS = 420;
  const SECTION_MS = 300;

  const visible = el => el.getClientRects().length > 0;
  const pinned = el => {
    const pos = getComputedStyle(el).position;
    return pos === 'fixed' || pos === 'sticky';
  };

  // Pinned elements inside `root`, found in one pass.
  // Known page chrome counts as pinned even before its own x-show has run.
  const CHROME = '.gsTopBar, header[class*="Top"], [class*="MobileV2Nav"], .pmMobileNav';
  function pinnedWithin(root) {
    const found = new Set(root.querySelectorAll(CHROME));
    for (const el of root.querySelectorAll('*')) {
      if (!found.has(el) && pinned(el) && visible(el)) found.add(el);
    }
    return [...found];
  }

  // The largest set of subtrees under `root` that can move without moving a
  // pinned element: descend only into children that contain one.
  function movableParts(root, pins, depth = 0, minDepth = 0) {
    if (!pins.length && depth >= minDepth) return [root];
    if (depth > 4) return [];
    const parts = [];
    for (const child of root.children) {
      if (!visible(child) || pins.includes(child)) continue;
      const inside = pins.filter(pin => child.contains(pin));
      if (!inside.length && depth + 1 >= minDepth) parts.push(child);
      else parts.push(...movableParts(child, inside, depth + 1, minDepth));
    }
    return parts;
  }

  function play(el, { rise, duration, scale = 1, delay = 0 }) {
    if (typeof el.animate !== 'function') return;
    try {
      el.getAnimations?.().forEach(anim => { if (anim.id === 'pm-enter') anim.cancel(); });
      const anim = el.animate([
        { opacity: 0, transform: `translate3d(0, ${rise}px, 0) scale(${scale})` },
        { opacity: 1, transform: 'none' },
      ], { duration, delay, easing: EASE });
      anim.id = 'pm-enter';
    } catch (_) {}
  }

  function enterPage(page) {
    // Never move the page element itself: its fixed bars can appear a frame
    // after it does, and a transform on it would carry them along.
    const parts = movableParts(page, pinnedWithin(page), 0, 1).slice(0, 24);
    parts.forEach((part, index) => play(part, {
      rise: 14,
      scale: 0.994,
      duration: PAGE_MS,
      // A light stagger reads as one motion rather than a cascade.
      delay: Math.min(index, 3) * 28,
    }));
  }

  function enterSection(section) {
    // Fixed overlays (sheets, pickers, players) are animated by motion.js.
    if (getComputedStyle(section).position === 'fixed') return;
    const rect = section.getBoundingClientRect();
    // Skip small toggles (chips, badges, spinners) and anything off screen.
    if (rect.height < 120 || rect.width < 200 || rect.bottom < 0 || rect.top > innerHeight) return;
    const parts = movableParts(section, pinnedWithin(section)).slice(0, 12);
    parts.forEach(part => play(part, { rise: 8, duration: SECTION_MS }));
  }

  const hiddenBefore = record => /display:\s*none/.test(record.oldValue || '');
  const shownNow = el => el.style.display !== 'none' && visible(el);

  function watch(root) {
    const observer = new MutationObserver(records => {
      if (reduce.matches || document.hidden) return;
      const pages = new Set();
      const sections = new Set();
      for (const record of records) {
        const el = record.target;
        if (!(el instanceof HTMLElement) || !hiddenBefore(record) || !shownNow(el)) continue;
        if (el.classList.contains('wrap') && el.parentElement?.classList.contains('app-main')) pages.add(el);
        else if (!el.closest('.app-main')) continue;
        else if (/^(SECTION|MAIN|ARTICLE|DIV)$/.test(el.tagName) && !el.closest('[role="dialog"]')) sections.add(el);
      }
      if (!pages.size && !sections.size) return;
      // Run straight away (still before the next paint) so the content never
      // flashes in at full opacity first. Mutation observers fire after
      // Alpine's batch of x-show changes, so the pinned bars are laid out.
      pages.forEach(enterPage);
      sections.forEach(section => {
        // A section inside a page that is entering already moves with it.
        for (const page of pages) if (page.contains(section)) return;
        // Nested sections that appear together: animate the outermost only.
        for (const other of sections) if (other !== section && other.contains(section)) return;
        enterSection(section);
      });
    });
    // .app-main sits inside an x-if that renders after sign-in, so watch
    // the body and filter.
    observer.observe(root, { subtree: true, attributes: true, attributeFilter: ['style'], attributeOldValue: true });
  }

  /* ---- Warm-up ------------------------------------------------------- */

  const warmed = new Set();
  function warm(tab) {
    if (!tab || warmed.has(tab)) return;
    const app = window.Alpine?.store?.('app');
    if (!app?.authed || !app.allowedTabs?.includes?.(tab) || app.activeTab === tab) return;
    warmed.add(tab);
    window.dispatchEvent(new CustomEvent('pimedia:warm-tab', { detail: tab }));
  }

  const TAB_IN_CLICK = /showTab\(\s*['"]([a-z_]+)['"]/;
  function tabFor(target) {
    const el = target?.closest?.('[data-tab], [\\@click*="showTab("], [x-on\\:click*="showTab("]');
    if (!el) return '';
    if (el.dataset.tab) return el.dataset.tab;
    const handler = el.getAttribute('@click') || el.getAttribute('x-on:click') || '';
    return (handler.match(TAB_IN_CLICK) || [])[1] || '';
  }

  let hoverTimer = 0;
  document.addEventListener('pointerover', event => {
    clearTimeout(hoverTimer);
    const tab = tabFor(event.target);
    // A short pause filters out a pointer that only passes over the sidebar.
    if (tab) hoverTimer = setTimeout(() => warm(tab), 90);
  }, { passive: true });
  document.addEventListener('touchstart', event => warm(tabFor(event.target)), { passive: true });
  document.addEventListener('focusin', event => warm(tabFor(event.target)));

  let idleStarted = false;
  function idleWarm() {
    if (idleStarted) return;
    idleStarted = true;
    const conn = navigator.connection || {};
    if (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || '')) return;
    const order = ['activity', 'torrent_cinema', 'music_cinema', 'books', 'manga_cinema'];
    const idle = window.requestIdleCallback || (fn => setTimeout(fn, 200));
    let i = 0;
    const next = () => {
      const app = window.Alpine?.store?.('app');
      if (!app?.authed || app.offlineMode) return;
      if (i >= order.length) return;
      warm(order[i++]);
      // One tab at a time, well apart, so warm-up never competes with what
      // the user is doing on the current page.
      setTimeout(() => idle(next, { timeout: 4000 }), 2500);
    };
    setTimeout(() => idle(next, { timeout: 4000 }), 6000);
  }

  // Exposed for tests and the console.
  window.PiMediaMotion = { enterPage, enterSection, movableParts, pinnedWithin, warm };

  function start() {
    watch(document.body);
    window.addEventListener('pimedia:auth-ready', idleWarm, { once: true });
    if (window.Alpine?.store?.('app')?.authed) idleWarm();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
