/* PiMedia feedback chrome: puts the notification bell next to the settings
   gear in every top bar and keeps its badge in sync with the app store.
   Toasts, the notification centre and the confirm dialog live in
   index.html + js/app.js; their styles are in css/glass-feedback.css. */
(function () {
  const BELL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>';
  const bells = [];

  function addBells() {
    const gears = document.querySelectorAll('button[\\@click*="openSettingsOverlay"], button[\\@click*="openSettingsSection("]');
    gears.forEach(gear => {
      if (gear.dataset.gsBell) return;
      // Only top bars: skip in-page panels (Home's Server card, app grid…).
      if (gear.closest('.settingsPageOverlay, .gsNotifLayer, .gsSide, .modal, .gsPanel, .gsAppGrid, .gsStats')) return;
      if (!gear.closest('header, [class*="Top"], [class*="Header"], [class*="Toolbar"], [class*="Bar"], [class*="Actions"]')) return;
      gear.dataset.gsBell = '1';
      const bell = document.createElement('button');
      bell.type = 'button';
      bell.className = (gear.className || '') + ' gsBell';
      bell.setAttribute('aria-label', 'Notifications');
      bell.innerHTML = BELL + '<em class="gsBellBadge" hidden></em>';
      bell.addEventListener('click', e => {
        e.stopPropagation();
        window.Alpine?.store('app')?.toggleNotifPanel(bell);
      });
      gear.parentNode.insertBefore(bell, gear);
      bells.push(bell);
    });
  }

  function paint() {
    const app = window.Alpine?.store('app');
    if (!app) return;
    const count = app.notifBadge();
    const urgent = app.needsYouItems().length > 0 || app.notifications.some(n => !n.read && (n.type === 'bad' || n.type === 'warn'));
    const open = app.notifPanelOpen;
    bells.forEach(b => {
      const em = b.querySelector('.gsBellBadge');
      em.hidden = !count;
      em.textContent = count > 9 ? '9+' : String(count);
      em.classList.toggle('urgent', urgent);
      b.classList.toggle('is-open', open);
      b.setAttribute('aria-label', count ? `Notifications, ${count} new` : 'Notifications');
    });
  }

  document.addEventListener('alpine:initialized', () => {
    addBells();
    window.Alpine.effect(paint);
    // Late-rendered top bars (x-if pages) get their bell after a tab change.
    window.Alpine.effect(() => {
      void window.Alpine.store('app')?.activeTab;
      setTimeout(() => { addBells(); paint(); }, 250);
    });
  });
})();
