/* Ambient mesh-gradient background — drawn on a canvas behind the app */
(function () {
  var canvas = document.createElement('canvas');
  canvas.id = 'bgShader';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;z-index:-1;width:100%;height:100%;pointer-events:none;display:block;';
  document.body.insertBefore(canvas, document.body.firstChild);

  /* Make body transparent so the canvas bg shows */
  document.body.style.background = 'transparent';

  var ctx = canvas.getContext('2d');
  var t = 0;
  var last = 0;

  /* Orb config: cx/cy = center (0–1 fraction), xAmp/yAmp = drift range, hue = HSL */
  var orbs = [
    { cx:0.15, cy:0.20, xAmp:0.32, yAmp:0.28, xFreq:0.26, yFreq:0.19, xPh:0.0, yPh:0.0, r:0.60, h:215, s:95, l:60 },
    { cx:0.78, cy:0.60, xAmp:0.22, yAmp:0.32, xFreq:0.20, yFreq:0.28, xPh:2.1, yPh:1.3, r:0.50, h:272, s:85, l:65 },
    { cx:0.50, cy:0.82, xAmp:0.28, yAmp:0.18, xFreq:0.33, yFreq:0.22, xPh:4.2, yPh:2.7, r:0.44, h:190, s:90, l:55 },
    { cx:0.85, cy:0.15, xAmp:0.18, yAmp:0.22, xFreq:0.18, yFreq:0.36, xPh:1.0, yPh:3.5, r:0.38, h:240, s:80, l:62 },
  ];

  function resize() {
    canvas.width  = window.innerWidth;
    canvas.height = window.innerHeight;
  }

  function isDark() {
    return document.documentElement.getAttribute('data-theme') !== 'light';
  }

  function draw() {
    var w = canvas.width, h = canvas.height;
    var dark = isDark();

    /* Base background */
    ctx.fillStyle = dark ? '#000000' : '#f2f2f7';
    ctx.fillRect(0, 0, w, h);

    /* Ambient orbs */
    var baseA = dark ? 0.20 : 0.07;
    for (var i = 0; i < orbs.length; i++) {
      var o = orbs[i];
      var x = (o.cx + o.xAmp * Math.sin(t * o.xFreq + o.xPh)) * w;
      var y = (o.cy + o.yAmp * Math.cos(t * o.yFreq + o.yPh)) * h;
      var rad = o.r * Math.max(w, h) * 0.75;
      var grd = ctx.createRadialGradient(x, y, 0, x, y, rad);
      grd.addColorStop(0,   'hsla(' + o.h + ',' + o.s + '%,' + o.l + '%,' + baseA + ')');
      grd.addColorStop(0.45,'hsla(' + o.h + ',' + o.s + '%,' + o.l + '%,' + (baseA * 0.38) + ')');
      grd.addColorStop(1,   'transparent');
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, w, h);
    }

    t += 0.007;
  }

  function loop(ts) {
    if (ts - last > 40) { /* ~24fps — easy on the Pi */
      draw();
      last = ts;
    }
    requestAnimationFrame(loop);
  }

  resize();
  window.addEventListener('resize', resize, { passive: true });
  requestAnimationFrame(loop);
})();
