/* Glass dropdown menus for native <select>s.
 *
 * On mouse/trackpad devices the browser's own select popup (white system
 * menu) clashes with the glass UI. This swaps it for a glass menu while the
 * native <select> stays the source of truth: picking an option sets
 * select.value and fires input + change, so x-model and @change keep working.
 * Phones and tablets keep the native picker (iOS wheel / Android sheet).
 * Opt a select out with data-native-select.
 */
(() => {
  const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)');
  let menu = null;
  let current = null;
  let activeIndex = -1;

  const eligible = (el) => el instanceof HTMLSelectElement
    && !el.multiple && !(el.size > 1) && !el.disabled
    && !el.closest('[data-native-select]')
    && document.documentElement.classList.contains('gs-glass')
    && (!fine || fine.matches);

  function close(focusBack = true) {
    if (!menu) return;
    menu.remove();
    menu = null;
    const sel = current;
    current = null;
    activeIndex = -1;
    sel?.removeAttribute('aria-expanded');
    if (focusBack) sel?.focus({ preventScroll: true });
  }

  function choose(index) {
    const sel = current;
    if (!sel) return;
    const opt = sel.options[index];
    if (!opt || opt.disabled) return;
    const changed = sel.selectedIndex !== index;
    sel.selectedIndex = index;
    close();
    if (changed) {
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function setActive(index) {
    if (!menu) return;
    const items = [...menu.querySelectorAll('.gsSelectItem')];
    items.forEach(b => b.classList.toggle('is-active', Number(b.dataset.index) === index));
    activeIndex = index;
    const el = items.find(b => Number(b.dataset.index) === index);
    el?.scrollIntoView({ block: 'nearest' });
  }

  function step(dir) {
    const opts = [...current.options];
    let i = activeIndex;
    for (let n = 0; n < opts.length; n += 1) {
      i = (i + dir + opts.length) % opts.length;
      if (!opts[i].disabled && !opts[i].hidden) return setActive(i);
    }
  }

  function place(sel) {
    const anchor = sel.closest('label, .lkDd, .booksDesktopV2Select') || sel;
    const r = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(r.width, 180);
    menu.style.minWidth = `${width}px`;
    const mh = menu.offsetHeight;
    const below = vh - r.bottom - 12;
    const top = (below >= Math.min(mh, 220) || below >= r.top - 12) ? r.bottom + 6 : Math.max(12, r.top - 6 - mh);
    menu.style.maxHeight = `${Math.max(140, top > r.top ? below : r.top - 18)}px`;
    let left = Math.min(r.left, vw - menu.offsetWidth - 12);
    if (r.right - menu.offsetWidth >= 12 && r.left + menu.offsetWidth > vw - 12) left = r.right - menu.offsetWidth;
    menu.style.left = `${Math.max(12, left)}px`;
    menu.style.top = `${top}px`;
  }

  function open(sel) {
    close(false);
    current = sel;
    menu = document.createElement('div');
    menu.className = 'gsSelectMenu';
    menu.setAttribute('role', 'listbox');
    const label = sel.getAttribute('aria-label') || sel.closest('label')?.querySelector('small, span')?.textContent || '';
    if (label) menu.setAttribute('aria-label', label.trim());
    let group = null;
    [...sel.options].forEach((opt, index) => {
      if (opt.hidden) return;
      const g = opt.parentElement instanceof HTMLOptGroupElement ? opt.parentElement : null;
      if (g && g !== group) {
        group = g;
        const h = document.createElement('div');
        h.className = 'gsSelectGroup';
        h.textContent = g.label;
        menu.appendChild(h);
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gsSelectItem';
      b.dataset.index = String(index);
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(index === sel.selectedIndex));
      b.disabled = opt.disabled;
      if (index === sel.selectedIndex) b.classList.add('is-selected');
      const t = document.createElement('span');
      t.textContent = opt.textContent;
      b.appendChild(t);
      b.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>');
      b.addEventListener('mousedown', e => e.preventDefault());
      b.addEventListener('click', () => choose(index));
      b.addEventListener('mousemove', () => { if (activeIndex !== index) setActive(index); });
      menu.appendChild(b);
    });
    document.body.appendChild(menu);
    sel.setAttribute('aria-expanded', 'true');
    place(sel);
    setActive(sel.selectedIndex);
    requestAnimationFrame(() => menu?.classList.add('is-open'));
  }

  document.addEventListener('mousedown', (e) => {
    const sel = e.target;
    if (menu && !menu.contains(sel) && sel !== current) close(false);
    if (e.button !== 0 || !eligible(sel)) return;
    e.preventDefault();
    if (current === sel) { close(); return; }
    sel.focus({ preventScroll: true });
    open(sel);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (menu && current) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); step(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); return; }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(activeIndex); return; }
      if (e.key === 'Tab') { close(false); return; }
      return;
    }
    const sel = e.target;
    if (eligible(sel) && (e.key === ' ' || e.key === 'Enter' || (e.altKey && e.key === 'ArrowDown'))) {
      e.preventDefault();
      open(sel);
    }
  }, true);

  const dismiss = (e) => { if (menu && !(e?.target instanceof Node && menu.contains(e.target))) close(false); };
  window.addEventListener('resize', dismiss);
  window.addEventListener('blur', dismiss);
  document.addEventListener('scroll', dismiss, true);
})();
