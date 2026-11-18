/* Page motion and tab warm-up.

   1. Motion. When a page or an in-page section appears (Alpine x-show takes
      display:none off it), its content rises a few pixels and fades in,
      like a tab change on iOS. Fixed and sticky chrome (top bars, the
      phone tab bar) is left still, so only the content moves. The motion
      uses the Web Animations API with no fill, so no transform is left
      behind afterwards (a lingering transform would re-anchor fixed
      children). prefers-reduced-motion turns it off.

   2. Warm-up. A sustained hover can load the tab it targets during browser
      idle time. The other tabs leave the connection free for the active page. */
(() => {
  'use strict';

  const reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const desktop = window.matchMedia('(min-width: 761px)');
  const EASE = 'cubic-bezier(.22, .8, .25, 1)';
  const visible = el => el.getClientRects().length > 0;
  const CHROME = 'aside[class*="Side"], .gsTopBar, header[class*="Top"], .utilityDesktopV2Top, [role="dialog"], .pmPlayer, .miniPlayer';
  const motions = new WeakMap();

  function movableParts(root, depth = 0) {
    if (depth > 3) return [];
    const parts = [];
    for (const child of root.children) {
      if (child.matches(CHROME) || !visible(child)) continue;
      // Descend only past known chrome. No computed-style sweep through
      // thousands of posters, rows and badges on a single tab switch.
      if (child.querySelector(CHROME)) parts.push(...movableParts(child, depth + 1));
      else parts.push(child);
    }
    return parts;
  }

  function play(el, rise, duration) {
    if (typeof el.animate !== 'function') return;
    const box = el.getBoundingClientRect();
    if (box.bottom <= 0 || box.top >= innerHeight) return;
    motions.get(el)?.cancel();
    const anim = el.animate([
      { opacity: .78, translate: `0 ${rise}px` },
      { opacity: 1, translate: 'none' },
    ], { duration, easing: EASE });
    motions.set(el, anim);
  }

  function enterPage(page) {
    movableParts(page).slice(0, 10).forEach(part => play(part, 5, 160));
  }

  function enterSection(section) {
    if (section.matches(CHROME) || getComputedStyle(section).position === 'fixed') return;
    const rect = section.getBoundingClientRect();
    if (rect.height < 120 || rect.width < 200 || rect.bottom <= 0 || rect.top >= innerHeight) return;
    const parts = section.querySelector(CHROME) ? movableParts(section) : [section];
    parts.slice(0, 8).forEach(part => play(part, 4, 150));
  }

  const hiddenBefore = record => /display:\s*none/.test(record.oldValue || '');
  const shownNow = el => el.style.display !== 'none' && visible(el);

  let pendingPage = null;
  let activePage = null, pageObserver = null;
  const motionAllowed = () => desktop.matches && !reduce.matches && !document.hidden &&
    !document.documentElement.classList.contains('gs-sidebar-transition');

  function enterTab(tab) {
    if (!desktop.matches) {
      pageObserver?.disconnect();
      activePage = null;
      return;
    }
    if (!tab) return;
    const page = [...document.querySelectorAll('.app-main > .wrap[x-show]')]
      .find(el => el.getAttribute('x-show').includes(`'${tab}'`));
    if (!page) return;
    if (activePage !== page) {
      pageObserver?.disconnect();
      pageObserver = watch(page);
      activePage = page;
    }
    if (!motionAllowed()) return;
    pendingPage = page;
    let frames = 0;
    const next = () => {
      if (pendingPage !== page) return;
      if (!shownNow(page) && frames++ < 4) { requestAnimationFrame(next); return; }
      pendingPage = null;
      if (motionAllowed() && shownNow(page)) enterPage(page);
    };
    requestAnimationFrame(next);
  }

  function watch(root) {
    const pending = new Set();
    let frame = 0;
    const observer = new MutationObserver(records => {
      if (!motionAllowed()) return;
      for (const record of records) {
        const el = record.target;
        if (!/^(SECTION|MAIN|ARTICLE|DIV)$/.test(el.tagName) || !hiddenBefore(record) ||
            (!el.hasAttribute('x-show') && !el.hasAttribute('x-show.important')) || el.style.display === 'none') continue;
        if (el !== root && !pendingPage?.contains(el) && !el.closest('[role="dialog"]')) pending.add(el);
      }
      if (frame || !pending.size) return;
      // Batch visibility reads once per frame, outside Alpine's style changes.
      frame = requestAnimationFrame(() => {
        frame = 0;
        const shown = [...pending].filter(el => el.isConnected && shownNow(el));
        pending.clear();
        if (root !== activePage || !motionAllowed()) return;
        for (const el of shown) {
          if (shown.some(other => other !== el && other.contains(el))) continue;
          enterSection(el);
        }
      });
    });
    observer.observe(root, { subtree: true, attributes: true, attributeFilter: ['style'], attributeOldValue: true });
    return observer;
  }

  /* ---- Warm-up ------------------------------------------------------- */

  const warmed = new Set();
  function warm(tab) {
    if (!tab || warmed.has(tab)) return;
    const app = window.Alpine?.store?.('app');
    if (!app?.authed || app.offlineMode || !app.allowedTabs?.includes?.(tab) || app.activeTab === tab) return;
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

  let hoverTimer = 0, hoverGeneration = 0;
  document.addEventListener('pointerover', event => {
    if (event.pointerType === 'touch' || !desktop.matches) return;
    clearTimeout(hoverTimer);
    const tab = tabFor(event.target);
    const generation = ++hoverGeneration;
    if (!tab || navigator.connection?.saveData) return;
    hoverTimer = setTimeout(() => {
      const idle = window.requestIdleCallback || (fn => setTimeout(fn, 0));
      idle(() => { if (generation === hoverGeneration) warm(tab); });
    }, 160);
  }, { passive: true });

  // Exposed for tests and the console.
  window.PiMediaMotion = { enterPage, enterSection, movableParts, warm };

  function start() {
    const current = () => requestAnimationFrame(() => enterTab(window.Alpine?.store?.('app')?.activeTab));
    window.addEventListener('pimedia:auth-ready', current);
    desktop.addEventListener('change', current);
    current();
    window.addEventListener('app-tab-change', event => enterTab(event.detail));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
