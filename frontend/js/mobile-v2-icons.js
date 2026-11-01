const pm2Icons = {
  house:
    '<path d="M12.7 2.8a1.1 1.1 0 0 0-1.4 0L2.5 10.2a1 1 0 0 0 1.3 1.6l.7-.6V20a1.5 1.5 0 0 0 1.5 1.5H10v-5.8h4v5.8h4a1.5 1.5 0 0 0 1.5-1.5v-8.8l.7.6a1 1 0 0 0 1.3-1.6Z"/>',
  tv: '<path fill-rule="evenodd" d="M4.5 3.5h15A2.5 2.5 0 0 1 22 6v10a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 16V6a2.5 2.5 0 0 1 2.5-2.5Zm5.5 4.2v6.6l5.6-3.3Z"/><rect x="7" y="19.8" width="10" height="1.8" rx=".9"/>',
  note: '<path d="M19.5 2.6v13a3.3 3.3 0 1 1-2-3V7.6l-8 1.9v8.6a3.3 3.3 0 1 1-2-3V5.4a1 1 0 0 1 .8-1l10-2.3a1 1 0 0 1 1.2 1Z"/>',
  book: '<path d="M11 5.6C9 4.3 6 3.8 2.8 4.6a1 1 0 0 0-.8 1v13.2a.8.8 0 0 0 1 .8c3-.7 5.7-.3 8 1ZM13 5.6c2-1.3 5-1.8 8.2-1a1 1 0 0 1 .8 1v13.2a.8.8 0 0 1-1 .8c-3-.7-5.7-.3-8 1Z"/>',
  search:
    '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M10.5 3.5a7 7 0 1 1 0 14 7 7 0 0 1 0-14ZM15.6 15.6 21 21"/>',
  down: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M5 20h14"/>',
  chev: '<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="m2 2 5 5-5 5"/>',
  back: '<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M15 4 7 12l8 8"/>',
  close:
    '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6 6 18"/>',
  more: '<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>',
  vmore:
    '<circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/>',
  play: '<path d="M7 4.2v15.6a1 1 0 0 0 1.5.9l12.4-7.8a1 1 0 0 0 0-1.8L8.5 3.3A1 1 0 0 0 7 4.2Z"/>',
  pause:
    '<rect x="5.5" y="3.5" width="4.5" height="17" rx="1.3"/><rect x="14" y="3.5" width="4.5" height="17" rx="1.3"/>',
  fwd: '<path d="M2 6.2v11.6a.8.8 0 0 0 1.2.7L12 12.7v5.1a.8.8 0 0 0 1.2.7l9.4-5.8a.8.8 0 0 0 0-1.4L13.2 5.5a.8.8 0 0 0-1.2.7v5.1L3.2 5.5A.8.8 0 0 0 2 6.2Z"/>',
  rew: '<path d="M22 6.2v11.6a.8.8 0 0 1-1.2.7L12 12.7v5.1a.8.8 0 0 1-1.2.7l-9.4-5.8a.8.8 0 0 1 0-1.4l9.4-5.8a.8.8 0 0 1 1.2.7v5.1l8.8-5.8a.8.8 0 0 1 1.2.7Z"/>',
  plus: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M12 5v14M5 12h14"/>',
  check:
    '<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/>',
  filter:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 7h16M7 12h10M10 17h4"/>',
  gear: '<path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Zm8.3 4.5 1.6 1.3-1.9 3.3-2-.7a8 8 0 0 1-1.9 1.1l-.3 2.1h-3.8l-.3-2.1a8 8 0 0 1-1.9-1.1l-2 .7-1.9-3.3 1.6-1.3a8 8 0 0 1 0-2.2L2.1 9.6 4 6.3l2 .7a8 8 0 0 1 1.9-1.1l.3-2.1h3.8l.3 2.1a8 8 0 0 1 1.9 1.1l2-.7 1.9 3.3-1.6 1.3a8 8 0 0 1 0 2.2Z"/>',
  folder:
    '<path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6l2 2h7.4A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/>',
  cloud: '<path d="M7 19a5 5 0 0 1-.6-10A6.5 6.5 0 0 1 18.8 10 4.5 4.5 0 0 1 18 19Z"/>',
  wave: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0Z"/>',
  people:
    '<circle cx="9" cy="8" r="3.5"/><circle cx="17" cy="9" r="2.8"/><path d="M2 19a7 7 0 0 1 14 0ZM15.5 19a7 7 0 0 0-1.5-4.3A5 5 0 0 1 22 19Z"/>',
  heart:
    '<path d="M12 20.5S3 15 3 8.8A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 9 2.3C21 15 12 20.5 12 20.5Z"/>',
  sun: '<circle cx="12" cy="12" r="4.5"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  tablet:
    '<path d="M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm6 16.2a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/>',
  pulse:
    '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M2 12h4l3-7 5 14 3-7h5"/>',
  server:
    '<rect x="3" y="3.5" width="18" height="7" rx="2"/><rect x="3" y="13.5" width="18" height="7" rx="2"/>',
  yt: '<path d="M3 7.5A3 3 0 0 1 6 4.5h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/>',
  list: '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M9 6h11M9 12h11M9 18h11M4.5 6h0M4.5 12h0M4.5 18h0"/>',
  queue:
    '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M4 6h16M4 12h16M4 18h10"/>',
  airplay:
    '<path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1.5l-1.6-1.8H19V6H5v9.2h3.1L6.5 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm7 10 5.5 6.5h-11Z"/>',
  lyrics:
    '<path d="M4 4h16a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 20 17H9l-5 4v-4a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 4 4Z"/>',
  aa: '<path d="M2.5 19 8 5h2l5.5 14h-2.4l-1.4-3.7H5.3L3.9 19Zm3.6-5.8h4.8L8.5 7ZM16 19l3-8h1.5l3 8h-1.8l-.7-2h-2.6l-.7 2Zm3-3.4h1.7l-.9-2.6Z"/>',
  power:
    '<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M12 3v8M7 6.3a7.5 7.5 0 1 0 10 0"/>',
  mic: '<rect x="8.5" y="2.5" width="7" height="12" rx="3.5"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M5 11a7 7 0 0 0 14 0M12 18v3.5"/>',
  menu: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 7h16M4 12h16M4 17h16"/>',
  spk: '<path d="M3 9h4l5-4.5v15L7 15H3Z"/>',
  spkhi:
    '<path d="M3 9h4l5-4.5v15L7 15H3Z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
  bell: '<path d="M12 2.5a6 6 0 0 0-6 6v4.2L4 16v1.5h16V16l-2-3.3V8.5a6 6 0 0 0-6-6ZM9.5 19a2.5 2.5 0 0 0 5 0Z"/>',
};
Object.assign(pm2Icons, {
  shuffle:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 3-2 4-4m4-4c1-2 2-4 4-4h3m-4-4 4 4-4 4"/>',
  repeat:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 11V8a3 3 0 0 1 3-3h13m-4-4 4 4-4 4M20 13v3a3 3 0 0 1-3 3H4m4-4-4 4 4 4"/>',
  add: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 4v16M4 12h16"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
});
window.pm2Icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${pm2Icons[name] || pm2Icons.more}</svg>`;
