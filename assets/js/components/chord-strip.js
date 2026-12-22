/* Sliding chord strip: previous | CURRENT | next, centred on the current chord.
   One chip per chord change; slides sideways when the chord changes on the beat.
   While paused, a chord can be opened to show its other shapes in the strip's place (showShapes). */
(function () {
  function ChordStrip(el) {
    this.el = el;
    this.track = document.createElement('div');
    this.track.className = 'track';
    el.appendChild(this.track);
    this.shapes = document.createElement('div');
    this.shapes.className = 'strip-shapes';
    this.shapes.dataset.help = 'player.chordShapes';
    this.shapes.hidden = true;
    el.appendChild(this.shapes);
    this.starts = []; // beat index where each chip's chord starts
    this.idx = -2;
    window.addEventListener('resize', () => this.position(false));
  }

  /** shapes: chord shape per beat ('N' = no chord). */
  ChordStrip.prototype.build = function (shapes) {
    const chips = [];
    this.starts = [];
    let last = null;
    shapes.forEach((s, i) => {
      if (s === 'N' || s === last) return;
      last = s;
      this.starts.push(i);
      chips.push(`<div class="chip" data-chord="${attr(s)}"><div class="chip-name">${s}</div>${window.chordDiagram(s, 60)}</div>`);
    });
    this.hideShapes();
    this.track.innerHTML = chips.join('');
    const keep = this.idx;
    this.idx = -2;
    this.setIndex(keep === -2 ? -1 : keep, false);
  };

  /** Call with the current beat index (-1 before the first beat). */
  ChordStrip.prototype.setBeat = function (beat) {
    const s = this.starts;
    let lo = 0, hi = s.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m] <= beat) { ans = m; lo = m + 1; } else hi = m - 1; }
    this.setIndex(ans, true);
  };

  ChordStrip.prototype.setIndex = function (idx, animate) {
    if (idx === this.idx) return;
    const chips = this.track.children;
    if (chips[this.idx]) chips[this.idx].classList.remove('on');
    this.idx = idx;
    if (chips[idx]) chips[idx].classList.add('on');
    this.position(animate);
  };

  ChordStrip.prototype.position = function (animate) {
    const w = this.el.clientWidth / 3;
    this.el.style.setProperty('--chip-w', w + 'px');
    this.track.style.transition = animate ? '' : 'none';
    this.track.style.transform = `translateX(${(1 - this.idx) * w}px)`;
    if (!animate) void this.track.offsetWidth; // apply without animating, then restore transition
    this.track.style.transition = '';
  };

  /** The chord of the chip at a tap target, or of the current chip (the first before the song starts). */
  ChordStrip.prototype.chordAt = function (target) {
    const chip = (target && target.closest && target.closest('.chip')) || this.track.children[Math.max(0, this.idx)];
    return chip ? chip.dataset.chord : null;
  };

  ChordStrip.prototype.shapesOpen = function () { return !this.shapes.hidden; };

  /** Shows every known shape of a chord in the strip's place, the strip's own shape first. */
  ChordStrip.prototype.showShapes = function (name) {
    const list = window.Music.guitarShapes(name);
    if (!list.length) return false;
    this.shapes.innerHTML = `<div class="shapes-name">${name}</div>`
      + list.map((sh, i) => `<div class="shape${i ? '' : ' main'}">${window.chordDiagram(name, 60, sh)}</div>`).join('')
      + (list.length < 2 ? '<div class="shapes-none">No other shapes known</div>' : '');
    this.shapes.hidden = false;
    this.shapes.scrollLeft = 0;
    this.el.classList.add('shapes-open');
    return true;
  };

  ChordStrip.prototype.hideShapes = function () {
    this.shapes.hidden = true;
    this.el.classList.remove('shapes-open');
  };

  const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  window.ChordStrip = ChordStrip;
})();
