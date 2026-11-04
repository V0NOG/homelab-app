/* AirPlay and casting for PiMedia's players.

   Safari (iPhone, iPad, Mac) gets the system AirPlay picker for music,
   audiobooks and video. Other browsers get the Remote Playback API picker
   (Chrome's Cast list) for the Watch video when it plays a plain file or
   native HLS; hls.js/MSE streams cannot be handed to a remote device, so the
   button stays hidden for those.

   Music and audiobook streams authenticate with a cookie that a TV or
   speaker would not have, so outside Safari they are not offered for
   casting (AirPlay is different: the phone keeps streaming and sends audio
   on). The Watch stream URLs carry their own session token, so a receiver
   on the LAN can fetch them.

   Alpine.store('remote') exposes per-player state:
     available.music / available.video  - show the button
     active.music / active.video        - currently playing on another device */
(() => {
  'use strict';

  const isSafariPicker = el => typeof el?.webkitShowPlaybackTargetPicker === 'function';

  function store() { return window.Alpine?.store?.('remote'); }

  function setState(kind, key, value) {
    const s = store();
    if (s && s[key][kind] !== value) s[key][kind] = value;
  }

  const bound = new WeakSet();
  function bind(el, kind, { allowCast = false } = {}) {
    if (!el || bound.has(el)) return;
    bound.add(el);
    el.setAttribute('x-webkit-airplay', 'allow');
    if (window.WebKitPlaybackTargetAvailabilityEvent) {
      el.addEventListener('webkitplaybacktargetavailabilitychanged', event => {
        setState(kind, 'available', event.availability === 'available');
      });
      el.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
        setState(kind, 'active', !!el.webkitCurrentPlaybackTargetIsWireless);
      });
      return;
    }
    if (!allowCast || !el.remote) return;
    const watch = () => {
      el.remote.cancelWatchAvailability().catch(() => {}).finally(() => {
        el.remote.watchAvailability(available => setState(kind, 'available', !!available))
          .catch(() => setState(kind, 'available', false));
      });
    };
    // Availability depends on the source, so re-check whenever it changes.
    el.addEventListener('loadedmetadata', watch);
    el.addEventListener('emptied', () => setState(kind, 'available', false));
    const sync = () => setState(kind, 'active', el.remote.state === 'connected' || el.remote.state === 'connecting');
    el.remote.addEventListener('connect', sync);
    el.remote.addEventListener('connecting', sync);
    el.remote.addEventListener('disconnect', sync);
  }

  async function prompt(el) {
    if (!el) return;
    try {
      if (isSafariPicker(el)) { el.webkitShowPlaybackTargetPicker(); return; }
      if (el.remote?.prompt) { await el.remote.prompt(); return; }
    } catch (error) {
      if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return;
      window.Alpine?.store?.('app')?.toast?.('This stream can\'t be sent to another device from this browser.', 'warn');
      return;
    }
    window.Alpine?.store?.('app')?.toast?.('No AirPlay or Cast device is available from this browser.', 'warn');
  }

  function label(kind) {
    const s = store();
    if (s?.active?.[kind]) return 'Playing on another device';
    return window.WebKitPlaybackTargetAvailabilityEvent ? 'AirPlay' : 'Cast to a device';
  }

  document.addEventListener('alpine:init', () => {
    window.Alpine.store('remote', {
      available: { music: false, video: false },
      active: { music: false, video: false },
      label,
      prompt(kind) {
        const el = kind === 'video'
          ? document.getElementById('pmPlayerVideo')
          : document.querySelector('audio.musicPreviewAudioHidden[data-pm-global-audio]') || window.Alpine.store('previewPlayer')?._audioEl;
        return prompt(el);
      },
    });
  });

  function start() {
    bind(document.getElementById('pmPlayerVideo'), 'video', { allowCast: true });
    bind(document.querySelector('audio.musicPreviewAudioHidden[data-pm-global-audio]'), 'music');
  }

  // The players can render after sign-in, so also bind on first playback.
  // (Safari only reports AirPlay availability for an element it knows about.)
  document.addEventListener('loadstart', event => {
    const el = event.target;
    if (el?.id === 'pmPlayerVideo') bind(el, 'video', { allowCast: true });
    else if (el?.matches?.('audio[data-pm-global-audio]')) bind(el, 'music');
  }, true);

  window.PiMediaRemote = { bind, prompt };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
