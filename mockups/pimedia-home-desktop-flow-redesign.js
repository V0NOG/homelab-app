document.addEventListener('DOMContentLoaded', () => {
  const overview = document.querySelector('main.body');
  if (!overview) return;
  overview.classList.add('homePage', 'active');
  overview.dataset.page = 'overview';
  overview.insertAdjacentHTML('afterend', `
    <main class="body homePage" data-page="for-you">
      <section class="hero"><div><span class="eyebrow">Personalised across every library</span><h1>Made for your next quiet hour.</h1><p>Recommendations respond to what you watch, read, save, search and finish—without mixing another user's activity into yours.</p><div class="heroActions"><button class="primary">Refresh suggestions</button><button>Adjust interests</button></div></div><article class="resume"><span class="resumeArt" style="background:linear-gradient(145deg,#315f6f,#8c7ad8)"></span><div><small>Best next pick</small><strong>Frieren: Beyond Journey's End</strong><p>Anime · because you finished fantasy adventures</p><button>Open series</button></div></article></section>
      <header class="sectionHead"><span><small>Across PiMedia</small><h2>Recommended for Connor</h2></span><button>Why these?</button></header>
      <section class="recommendGrid"><article><small>Movie</small><strong>Dune: Part Two</strong><p>Epic science fiction related to recent Jellyfin playback.</p></article><article><small>Book</small><strong>The Priory of the Orange Tree</strong><p>High fantasy based on saved lists and completed books.</p></article><article><small>Music</small><strong>Dream-pop mix</strong><p>Built from recent listening, likes and offline saves.</p></article><article><small>Manga</small><strong>Omniscient Reader</strong><p>A progression series aligned with your reading history.</p></article><article><small>TV</small><strong>Severance</strong><p>A critically rated drama missing from your library.</p></article><article><small>Audiobook</small><strong>Project Hail Mary</strong><p>A complete English edition, available from your server.</p></article></section>
    </main>
    <main class="body homePage" data-page="activity">
      <section class="hero"><div><span class="eyebrow">Requests, playback and system work</span><h1>Everything that changed.</h1><p>A clear history of transfers, imports, offline saves and playback across your account.</p><div class="heroActions"><button class="primary">Mark all seen</button><button>Filter activity</button></div></div><article class="resume"><div style="grid-column:1/-1"><small>Automation</small><strong>12 jobs completed this week</strong><p>11 imported automatically · 1 needs review</p><div class="progress"><i style="width:92%"></i></div><button>Open transfers</button></div></article></section>
      <header class="sectionHead"><span><small>Today</small><h2>Account activity</h2></span><button>Export history</button></header>
      <section class="timeline"><article><span>TV</span><div><strong>The Pitt S02E05 imported</strong><small>Jellyfin naming and English subtitles verified automatically.</small></div><time>8 min</time></article><article><span>♫</span><div><strong>14 songs saved offline</strong><small>Stored for this device and ready without the server.</small></div><time>22 min</time></article><article><span>BK</span><div><strong>Reading position synced</strong><small>A Court of Thorns and Roses · Chapter 28 · 64%.</small></div><time>1 hr</time></article><article><span>DL</span><div><strong>Torrent retry scheduled</strong><small>Attempt 1 of 3; PiMedia will remove it if recovery keeps failing.</small></div><time>2 hr</time></article><article><span>SYS</span><div><strong>Nightly library scan finished</strong><small>Jellyfin, Navidrome, Books and Manga indexes are current.</small></div><time>3 hr</time></article></section>
    </main>`);

  const pages = [...document.querySelectorAll('.homePage')];
  const names = ['Overview', 'For you', 'Activity'];
  document.querySelectorAll('.nav button').forEach((button, index) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.nav button').forEach(item => item.classList.remove('active'));
      button.classList.add('active');
      pages.forEach((page, pageIndex) => page.classList.toggle('active', pageIndex === index));
      const crumb = document.querySelector('.crumb strong');
      if (crumb) crumb.textContent = names[index] || 'Overview';
    });
  });
});
