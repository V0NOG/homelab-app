/* Ambient atmospheric background — calm graphite depth, Apple TV aesthetic */
(function () {
  var canvas = document.createElement('canvas');
  canvas.id = 'bgShader';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;z-index:-1;width:100%;height:100%;pointer-events:none;display:block;';
  document.body.insertBefore(canvas, document.body.firstChild);
  document.body.style.background = 'transparent';

  var ctx = canvas.getContext('2d');
  var t = 0, last = 0;

  /*
   * Dark mode: near-black graphite with barely-perceptible cool-blue atmospheric glow.
   * NO purple, NO cyan, NO vivid colour. Think Apple TV homescreen.
   * Saturation: 10-18%  |  Lightness: 30-42%  |  Alpha: 0.08-0.16
   */
  var darkOrbs = [
    { cx:0.68, cy:0.22, xA:0.15, yA:0.18, xF:0.17, yF:0.13, xP:0.0, yP:0.0,  r:0.62, h:220, s:16, l:38, a:0.16 },
    { cx:0.82, cy:0.74, xA:0.11, yA:0.16, xF:0.13, yF:0.17, xP:2.1, yP:1.3,  r:0.50, h:226, s:12, l:34, a:0.11 },
    { cx:0.18, cy:0.52, xA:0.13, yA:0.15, xF:0.19, yF:0.21, xP:4.2, yP:2.7,  r:0.44, h:218, s:14, l:40, a:0.08 },
  ];

  /* Light mode: almost-white, barely-there warmth */
  var lightOrbs = [
    { cx:0.68, cy:0.22, xA:0.15, yA:0.18, xF:0.17, yF:0.13, xP:0.0, yP:0.0,  r:0.60, h:220, s:10, l:64, a:0.05 },
  ];

  function resize() { canvas.width = window.innerWidth; canvas.height = window.innerHeight; }

  function draw() {
    var w = canvas.width, h = canvas.height;
    var dark = document.documentElement.getAttribute('data-theme') !== 'light';
    var orbs  = dark ? darkOrbs : lightOrbs;

    ctx.fillStyle = dark ? '#000000' : '#f2f2f7';
    ctx.fillRect(0, 0, w, h);

    for (var i = 0; i < orbs.length; i++) {
      var o = orbs[i];
      var x = (o.cx + o.xA * Math.sin(t * o.xF + o.xP)) * w;
      var y = (o.cy + o.yA * Math.cos(t * o.yF + o.yP)) * h;
      var rad = o.r * Math.max(w, h);
      var grd = ctx.createRadialGradient(x, y, 0, x, y, rad);
      grd.addColorStop(0,    'hsla(' + o.h + ',' + o.s + '%,' + o.l + '%,' + o.a + ')');
      grd.addColorStop(0.50, 'hsla(' + o.h + ',' + o.s + '%,' + o.l + '%,' + (o.a * 0.25) + ')');
      grd.addColorStop(1,    'transparent');
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, w, h);
    }

    /* Soft vignette on dark — deepens corners, adds cinematic weight */
    if (dark) {
      var v = ctx.createRadialGradient(w*0.5, h*0.42, h*0.18, w*0.5, h*0.42, h*0.88);
      v.addColorStop(0, 'transparent');
      v.addColorStop(1, 'rgba(3,3,6,0.44)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, w, h);
    }

    t += 0.004;
  }

  /* Drawn once, then again only when the window size or the theme changes.
   * It used to redraw the full-screen canvas 25 times a second for an orb
   * drift too slow to see; every redraw also made the browser re-blur every
   * glass panel on top of it, which kept Safari's page process near 100% CPU
   * and made PiMedia feel slow. */
  var pending = 0;
  function redraw() {
    if (pending) return;
    pending = requestAnimationFrame(function () { pending = 0; draw(); });
  }
  var sizeTimer = 0;
  function onResize() {
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(function () { resize(); redraw(); }, 120);
  }

  t = 6;
  resize();
  draw();
  window.addEventListener('resize', onResize, { passive: true });
  try {
    new MutationObserver(redraw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  } catch (e) {}
})();
