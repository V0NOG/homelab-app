/* Site-wide motion (desktop, tablet and the phone layer).

   page-motion.js moves page content in when a page appears. This file adds
   the rest of the Apple-style motion, all through the Web Animations API so
   it never fights the CSS that is already there:

   1. Press. Buttons, links and cards sink a little under the finger or
      pointer and spring back on release. It animates the individual `scale`
      property, so it composes with any transform an element already has,
      and it stands aside for elements whose own CSS already scales on
      :active. Works inside the phone layer's open shadow root too.

   2. Hover lift. On devices with a real pointer, artwork cards rise a few
      pixels while hovered (the `translate` property, same reasoning).

   3. Overlays. Any popover, menu, sheet, dialog or full-screen player that
      appears (Alpine x-show, x-if or a script inserting it) animates in, and
      animates out when it closes: a dialog scales up from 96 %, a bottom
      sheet slides up, a side drawer slides in, a full-screen player rises,
      a dimmed backdrop fades. Closing is drawn by a short-lived inert copy
      of the overlay, because x-show hides the real element at once.

   4. Pills. A tab or segment that becomes the active one gives a small
      spring pop, and freshly loaded <img> artwork fades in rather than
      snapping into place.

   Page and tab changes are left to page-motion.js and the phone layer: the
   whole screen never fades here. prefers-reduced-motion turns every effect
   off except a short opacity fade on overlays. */
(() => {
  'use strict';

  const mq = q => (window.matchMedia ? window.matchMedia(q) : { matches: false });
  const reduce = mq('(prefers-reduced-motion: reduce)');
  const finePointer = mq('(hover: hover) and (pointer: fine)');
  const supports = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
  if (!supports) return;

  // Curves. SPRING is a linear() approximation of a lightly damped spring
  // (about 8 % overshoot), the feel of UIKit's default spring.
  const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';
  const EASE_IN = 'cubic-bezier(.4, 0, 1, 1)';
  const SPRING = (() => {
    const pts = [];
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const v = 1 - Math.exp(-6.2 * t) * Math.cos(9.4 * t);
      pts.push(+v.toFixed(4));
    }
    pts[pts.length - 1] = 1;
    return `linear(${pts.join(', ')})`;
  })();
  const springOK = (() => {
    try { return CSS.supports('animation-timing-function', SPRING); } catch (_) { return false; }
  })();
  const BOUNCE = springOK ? SPRING : 'cubic-bezier(.34, 1.4, .64, 1)';

  // The first render after load or sign-in builds everything at once; none
  // of that is an overlay opening.
  let calmUntil = performance.now() + 1800;
  window.addEventListener('pimedia:auth-ready', () => { calmUntil = performance.now() + 1500; });
  const quietStart = () => performance.now() < calmUntil;

  const visible = el => !!el && el.isConnected && el.getClientRects().length > 0;
  const off = () => reduce.matches || document.hidden;
  const run = (el, frames, opts) => {
    try { return el.animate(frames, opts); } catch (_) { return null; }
  };

  /* ---- 1. Press -------------------------------------------------------- */

  const PRESSABLE = 'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="option"], summary, label.chip, .btn, .chip[tabindex], [tabindex="0"][class*="Card"], [tabindex="0"][class*="Row"]';
  // Things that are dragged, scrubbed or typed in must not shrink.
  const NO_PRESS = 'input, textarea, select, [contenteditable="true"], [class*="Seek"], [class*="seek"], [class*="Scrub"], [class*="Slider"], [class*="slider"], [role="slider"], [data-no-press], .txo';

  let pressed = null;

  function pressTarget(event) {
    const path = event.composedPath ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!(node instanceof Element)) continue;
      if (node.matches(NO_PRESS)) return null;
      if (node.matches(PRESSABLE)) return node;
      if (node === document.body || node instanceof ShadowRoot) break;
    }
    return null;
  }

  function pressDepth(el) {
    const r = el.getBoundingClientRect();
    const area = r.width * r.height;
    // Smaller things move more, big cards barely: the same felt distance.
    if (area > innerWidth * innerHeight * 0.35) return 0;
    if (r.width <= 48 && r.height <= 48) return 0.88;
    if (area < 9000) return 0.95;
    if (area < 60000) return 0.975;
    return 0.985;
  }

  function release(rec, cancelled) {
    if (!rec || rec.done) return;
    rec.done = true;
    const { el, down } = rec;
    // A quick tap that ended before the press began: play one short pulse
    // once the frame check has run.
    if (!down) { rec.tapped = !cancelled; return; }
    let from = rec.depth;
    try { from = parseFloat(getComputedStyle(el).scale) || rec.depth; } catch (_) {}
    down.cancel();
    const up = run(el, [{ scale: String(from) }, { scale: '1' }], {
      duration: cancelled ? 200 : 460,
      easing: cancelled ? EASE_OUT : BOUNCE,
    });
    if (up) up.id = 'pm-press-up';
  }

  document.addEventListener('pointerdown', event => {
    if (off() || event.button > 0) return;
    const el = pressTarget(event);
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    const depth = pressDepth(el);
    if (!depth) return;
    release(pressed, true);
    const before = getComputedStyle(el).transform;
    const rec = { el, depth, x: event.clientX, y: event.clientY, down: null, done: false };
    pressed = rec;
    // Let the stylesheet's own :active rules apply first. If one of them
    // already scales this element, leave it to that rule.
    requestAnimationFrame(() => {
      if (getComputedStyle(el).transform !== before) { rec.done = true; return; }
      if (rec.done) {
        if (rec.tapped && el.isConnected) run(el, [{ scale: '1' }, { scale: String(depth), offset: 0.3 }, { scale: '1' }], { duration: 340, easing: EASE_OUT });
        return;
      }
      if (pressed !== rec) return;
      el.getAnimations?.().forEach(a => { if (a.id === 'pm-press-up') a.cancel(); });
      rec.down = run(el, [{ scale: '1' }, { scale: String(depth) }], { duration: 110, easing: EASE_OUT, fill: 'forwards' });
    });
  }, { passive: true, capture: true });

  const endPress = cancelled => () => { const rec = pressed; pressed = null; release(rec, cancelled); };
  document.addEventListener('pointerup', endPress(false), { passive: true, capture: true });
  document.addEventListener('pointercancel', endPress(true), { passive: true, capture: true });
  window.addEventListener('blur', endPress(true));
  document.addEventListener('pointermove', event => {
    const rec = pressed;
    if (!rec) return;
    // A finger that starts scrolling or dragging is not a press.
    if (Math.abs(event.clientX - rec.x) + Math.abs(event.clientY - rec.y) > 12) { pressed = null; release(rec, true); }
  }, { passive: true, capture: true });
  // Keyboard activation gets the same feedback.
  document.addEventListener('keydown', event => {
    if (off() || event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
    const el = event.target instanceof Element && event.target.matches(PRESSABLE) && !event.target.matches(NO_PRESS) ? event.target : null;
    const depth = el && pressDepth(el);
    if (!depth) return;
    run(el, [{ scale: '1' }, { scale: String(depth), offset: 0.3 }, { scale: '1' }], { duration: 380, easing: EASE_OUT });
  });

  /* ---- 2. Hover lift --------------------------------------------------- */

  const hasArt = el => !!el.querySelector('img, [style*="background-image"], [class*="Art"], [class*="art"], [class*="Cover"], [class*="cover"], [class*="Poster"], [class*="poster"]');
  const liftable = new WeakMap();

  function canLift(el) {
    if (liftable.has(el)) return liftable.get(el);
    let ok = false;
    const r = el.getBoundingClientRect();
    if (r.width >= 90 && r.height >= 90 && r.width <= 520 && r.height <= 640 && !el.matches(NO_PRESS)) {
      const pos = getComputedStyle(el).position;
      ok = pos !== 'fixed' && pos !== 'sticky' && hasArt(el);
    }
    liftable.set(el, ok);
    return ok;
  }

  let lifted = null;
  function drop(el) {
    if (!el) return;
    let from = '0px -3px';
    try { from = getComputedStyle(el).translate || from; } catch (_) {}
    el.getAnimations?.().forEach(a => { if (a.id === 'pm-lift') a.cancel(); });
    if (from === 'none') return;
    run(el, [{ translate: from }, { translate: '0px 0px' }], { duration: 320, easing: EASE_OUT });
  }
  document.addEventListener('pointerover', event => {
    if (off() || !finePointer.matches || event.pointerType !== 'mouse') return;
    const el = pressTarget(event);
    const card = el && canLift(el) ? el : null;
    if (card === lifted) return;
    drop(lifted);
    lifted = card;
    if (!card) return;
    const a = run(card, [{ translate: '0px 0px' }, { translate: '0px -3px' }], { duration: 300, easing: EASE_OUT, fill: 'forwards' });
    if (a) a.id = 'pm-lift';
  }, { passive: true });
  document.addEventListener('pointerleave', () => { drop(lifted); lifted = null; }, { passive: true });

  /* ---- 3. Overlays ----------------------------------------------------- */

  // Overlays that already animate themselves (CSS animation, x-transition,
  // the phone layer, readers and video players) are left alone.
  // Fixed chrome (bars, sidebars, docks) is part of the page, not an overlay.
  const CHROME = 'header, nav, aside, [class*="TopBar"], [class*="Topbar"], [class*="Nav"], [class*="Dock"], [class*="TabBar"], [class*="Tabbar"], .gsSide, .wrap, .app-main > *';
  const SKIP_OVERLAY = '#pm3-host, .pm3Host, [class*="toast"], [class*="Toast"], video, iframe, canvas, .pmPlayer, [class*="Reader"][class*="Mode"], .txo, .pm-ghost, [data-no-motion]';
  const POPISH = /(menu|Menu|pop|Pop|dropdown|Dropdown|Suggest|suggest|Typeahead|typeahead|Sheet|sheet|Picker|Panel|Drawer|drawer|Modal|modal|Dialog|dialog|Results)/;
  const tracked = new WeakMap(); // overlay -> kind it entered with

  function hasTransitionAttr(el) {
    for (const attr of el.attributes) if (attr.name.startsWith('x-transition')) return true;
    return false;
  }

  function kindOf(el) {
    if (!(el instanceof HTMLElement) || el.matches(SKIP_OVERLAY) || el.matches(CHROME) || el.closest('.pm-ghost')) return null;
    if (hasTransitionAttr(el)) return null;
    const cs = getComputedStyle(el);
    if (cs.animationName && cs.animationName !== 'none') return null;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 28) return null;
    const vw = innerWidth, vh = innerHeight;
    const full = r.width >= vw * 0.9 && r.height >= vh * 0.9;
    if (cs.position === 'fixed') {
      if (full) {
        // A dimmed backdrop that holds one smaller card: fade the backdrop,
        // move the card.
        const kids = [...el.children].filter(visible);
        const card = kids.length === 1 ? kids[0] : null;
        const cr = card?.getBoundingClientRect();
        if (card && cr.width < vw * 0.92 && cr.height < vh * 0.94) return { kind: 'scrim', card, cardKind: placeOf(cr) };
        return { kind: 'screen' };
      }
      return { kind: placeOf(r) };
    }
    if (cs.position === 'absolute' && (POPISH.test(String(el.className)) || /^(menu|dialog|listbox)$/.test(el.getAttribute('role') || ''))) {
      return { kind: 'pop', origin: r.top > vh * 0.6 ? 'bottom' : 'top' };
    }
    return null;
  }

  function placeOf(r) {
    const vw = innerWidth, vh = innerHeight;
    if (r.bottom >= vh - 2 && r.width >= vw * 0.6 && r.top > vh * 0.15) return 'sheet';
    if (r.right >= vw - 2 && r.height >= vh * 0.8 && r.width < vw * 0.7) return 'drawerR';
    if (r.left <= 2 && r.height >= vh * 0.8 && r.width < vw * 0.7) return 'drawerL';
    if (Math.abs((r.left + r.right) / 2 - vw / 2) < vw * 0.12 && Math.abs((r.top + r.bottom) / 2 - vh / 2) < vh * 0.15) return 'dialog';
    return 'pop';
  }

  // Keyframes for each kind; `out` plays them backwards with a quicker curve.
  function frames(kind, origin) {
    switch (kind) {
      case 'sheet': return [{ transform: 'translate3d(0, 100%, 0)' }, { transform: 'none' }];
      case 'drawerR': return [{ transform: 'translate3d(100%, 0, 0)', opacity: 0.6 }, { transform: 'none', opacity: 1 }];
      case 'drawerL': return [{ transform: 'translate3d(-100%, 0, 0)', opacity: 0.6 }, { transform: 'none', opacity: 1 }];
      case 'dialog': return [{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }];
      case 'screen': return [{ opacity: 0, transform: 'translate3d(0, 28px, 0) scale(.985)' }, { opacity: 1, transform: 'none' }];
      case 'fade': return [{ opacity: 0 }, { opacity: 1 }];
      default: return [{ opacity: 0, transform: `translate3d(0, ${origin === 'bottom' ? 6 : -6}px, 0) scale(.96)` }, { opacity: 1, transform: 'none' }];
    }
  }
  const DUR_IN = { sheet: 460, drawerR: 420, drawerL: 420, dialog: 360, screen: 440, fade: 220, pop: 240 };

  function animateIn(el, info) {
    const quiet = reduce.matches;
    const opts = kind => ({ duration: quiet ? 160 : DUR_IN[kind] || 260, easing: kind === 'dialog' || kind === 'pop' ? BOUNCE : EASE_OUT });
    if (info.kind === 'scrim') {
      run(el, frames('fade'), { duration: quiet ? 160 : 260, easing: 'ease-out' });
      if (!quiet) run(info.card, frames(info.cardKind), opts(info.cardKind));
      return;
    }
    if (quiet) { run(el, frames('fade'), { duration: 160, easing: 'ease-out' }); return; }
    // Popovers grow out of the edge they hang from.
    if (info.kind === 'pop' && !el.style.transformOrigin) {
      const a = run(el, frames('pop', info.origin), opts('pop'));
      if (a) el.style.setProperty('--pm-origin', info.origin);
      return;
    }
    run(el, frames(info.kind, info.origin), opts(info.kind));
  }

  // Closing: draw an inert copy where the overlay was and animate that out.
  function ghost(original, parent, next, info) {
    if (!parent || !parent.isConnected || !visible(parent)) return;
    if (original.querySelector('video, iframe, canvas')) return;
    let copy;
    try { copy = original.cloneNode(true); } catch (_) { return; }
    copy.setAttribute('x-ignore', '');
    copy.removeAttribute('id');
    copy.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    copy.classList.add('pm-ghost');
    copy.setAttribute('aria-hidden', 'true');
    copy.inert = true;
    copy.style.display = info.display || '';
    copy.style.pointerEvents = 'none';
    try { parent.insertBefore(copy, next && next.parentNode === parent ? next : original.nextSibling); } catch (_) { return; }
    const quiet = reduce.matches;
    const dur = quiet ? 120 : Math.round((DUR_IN[info.kind === 'scrim' ? info.cardKind : info.kind] || 240) * 0.62);
    let anim;
    if (info.kind === 'scrim') {
      anim = run(copy, [{ opacity: 1 }, { opacity: 0 }], { duration: dur, easing: 'ease-in', fill: 'forwards' });
      const card = [...copy.children].find(c => c.tagName === info.card.tagName && c.className === info.card.className);
      if (card && !quiet) run(card, frames(info.cardKind).slice().reverse(), { duration: dur, easing: EASE_IN, fill: 'forwards' });
    } else {
      const f = quiet ? frames('fade') : frames(info.kind, info.origin);
      anim = run(copy, f.slice().reverse(), { duration: dur, easing: EASE_IN, fill: 'forwards' });
    }
    const done = () => copy.remove();
    if (anim) { anim.onfinish = done; anim.oncancel = done; } else done();
    setTimeout(done, dur + 200);
  }

  function shown(el) {
    if (quietStart() || !el.isConnected || !visible(el)) return;
    if (el.closest('.pm-ghost')) return;
    const info = kindOf(el);
    if (!info) return;
    info.display = el.style.display;
    tracked.set(el, info);
    animateIn(el, info);
  }

  function hidden(el, parent, next) {
    const info = tracked.get(el);
    if (!info) return;
    tracked.delete(el);
    if (document.hidden) return;
    ghost(el, parent, next, info);
  }

  /* ---- 4. Pills and artwork -------------------------------------------- */

  const PILL = /(^|\s)(active|on|is-current|is-active|selected)(\s|$)/;
  function pillPop(el) {
    if (off() || quietStart() || !visible(el) || !el.matches('button, [role="tab"], a, .chip') || el.matches('.gsApp, [class*="Nav"] *')) return;
    // Only pills in a row of siblings (segmented controls, tab strips).
    const sibs = el.parentElement ? [...el.parentElement.children].filter(n => n.tagName === el.tagName) : [];
    if (sibs.length < 2) return;
    const r = el.getBoundingClientRect();
    if (r.width > 260 || r.height > 64 || r.width < 20) return;
    el.getAnimations?.().forEach(a => { if (a.id === 'pm-pill') a.cancel(); });
    const a = run(el, [{ scale: '.92' }, { scale: '1' }], { duration: 420, easing: BOUNCE });
    if (a) a.id = 'pm-pill';
  }

  function fadeImg(img) {
    if (off() || img.complete || img.dataset.pmFade) return;
    img.dataset.pmFade = '1';
    const start = performance.now();
    img.addEventListener('load', () => {
      // Instant loads (memory cache) need no fade.
      if (performance.now() - start < 60 || !visible(img)) return;
      run(img, [{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
    }, { once: true });
  }

  /* ---- Watcher --------------------------------------------------------- */

  const wasHidden = rec => /display:\s*none/.test(rec.oldValue || '');
  const nowHidden = el => el.style.display === 'none';

  function observe(root) {
    const mo = new MutationObserver(records => {
      if (document.hidden) return;
      const toShow = new Set();
      for (const rec of records) {
        const el = rec.target;
        if (rec.type === 'attributes') {
          if (!(el instanceof HTMLElement) || el.classList.contains('pm-ghost')) continue;
          if (rec.attributeName === 'style') {
            if (wasHidden(rec) && !nowHidden(el)) toShow.add(el);
            else if (!wasHidden(rec) && nowHidden(el)) hidden(el, el.parentNode, el.nextSibling);
          } else if (rec.attributeName === 'class') {
            const before = rec.oldValue || '';
            if (PILL.test(el.className) && !PILL.test(before)) pillPop(el);
          }
          continue;
        }
        for (const node of rec.addedNodes) {
          if (!(node instanceof HTMLElement) || node.classList.contains('pm-ghost')) continue;
          if (node.tagName === 'IMG') fadeImg(node);
          else node.querySelectorAll?.('img').forEach(fadeImg);
          toShow.add(node);
        }
        for (const node of rec.removedNodes) {
          if (node instanceof HTMLElement && tracked.has(node)) hidden(node, rec.target, rec.nextSibling);
        }
      }
      if (!toShow.size) return;
      // Outermost only: a card inside an appearing backdrop moves with it.
      // Walk up the tree instead of comparing every pair: a big list render
      // adds hundreds of nodes and the pairwise check froze the page.
      toShow.forEach(el => {
        for (let p = el.parentElement; p; p = p.parentElement) if (toShow.has(p)) return;
        shown(el);
      });
    });
    mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'], attributeOldValue: true });
  }

  window.PiMediaMotionFX = { kindOf, frames, pressDepth, SPRING: BOUNCE };

  function start() { observe(document.body); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
