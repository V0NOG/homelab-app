/* Hover arrows for horizontal carousels.

   The carousels hide their scrollbars (css/scrollbars.css), so a mouse user
   without a trackpad still needs a way to move along a row. The first time
   the pointer enters a carousel, two arrow buttons are added to its parent
   (never inside it, so Alpine's x-for templates are left alone). Each arrow
   pages by most of the visible width and only shows while it can move. */
(() => {
  const SELECTOR = '.pmStrip, .pmDiscoverRail, .pmMusicStrip, .pmBookShelf, .gsShelf';
  if (!window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

  const ICON = {
    prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  };

  function update(strip) {
    const arrows = strip._pmArrows;
    if (!arrows) return;
    const max = strip.scrollWidth - strip.clientWidth;
    arrows.prev.classList.toggle('can', strip.scrollLeft > 4);
    arrows.next.classList.toggle('can', strip.scrollLeft < max - 4);
    const host = strip.parentElement;
    const art = strip.querySelector('img');
    const top = strip.offsetTop + (art ? Math.min(art.offsetHeight || strip.clientHeight, strip.clientHeight) / 2 : strip.clientHeight / 2);
    if (host) host.style.setProperty('--pm-car-top', `${Math.round(top)}px`);
  }

  function attach(strip) {
    const host = strip.parentElement;
    if (!host) return;
    if (!strip._pmArrows) {
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      host.classList.add('pmCarHost');
      const make = dir => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `pmCarArrow ${dir}`;
        b.setAttribute('aria-label', dir === 'prev' ? 'Scroll left' : 'Scroll right');
        b.tabIndex = -1;
        b.innerHTML = ICON[dir];
        b.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          const step = Math.max(200, strip.clientWidth * 0.85) * (dir === 'prev' ? -1 : 1);
          strip.scrollBy({ left: step, behavior: 'smooth' });
        });
        host.appendChild(b);
        return b;
      };
      strip._pmArrows = { prev: make('prev'), next: make('next') };
      strip.addEventListener('scroll', () => update(strip), { passive: true });
    }
    update(strip);
  }

  document.addEventListener('pointerover', e => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const host = target.closest('.pmCarHost');
    const strip = target.closest(SELECTOR) || (host && host.querySelector(SELECTOR));
    if (strip) attach(strip);
  }, { passive: true });
})();
