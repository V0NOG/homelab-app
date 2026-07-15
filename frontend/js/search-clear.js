(() => {
  const selector = 'input[data-main-search], #paletteInput';

  function clearInput(input) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, '');
    else input.value = '';

    input.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'deleteContentBackward',
    }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus({ preventScroll: true });
  }

  function enhance(input) {
    if (!(input instanceof HTMLInputElement) || input.dataset.searchClearReady === 'true') return;
    input.dataset.searchClearReady = 'true';

    const wrap = document.createElement('span');
    wrap.className = 'themedSearchInput';
    input.before(wrap);
    wrap.append(input);

    const button = document.createElement('button');
    button.className = 'themedSearchClear';
    button.type = 'button';
    button.setAttribute('aria-label', 'Clear search');
    button.setAttribute('title', 'Clear search');
    button.innerHTML = '<svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    button.addEventListener('click', () => clearInput(input));
    wrap.append(button);
  }

  function enhanceAll(root = document) {
    if (root instanceof HTMLInputElement && root.matches(selector)) enhance(root);
    root.querySelectorAll?.(selector).forEach(enhance);
  }

  function start() {
    enhanceAll();
    new MutationObserver(records => {
      for (const record of records) record.addedNodes.forEach(node => enhanceAll(node));
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
