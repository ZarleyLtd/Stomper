/* Tap hint panel: the user taps along to the song (Beat on each counted beat, 1 on each bar's first
   beat) and picks the time signature, to correct the analyser's beat grid on its next run.
   Markup: #tapPanel in index.html. The page supplies the clock, the analysis and the sending:
     TapHint.open({ time, position, analysis, send })
       time()       -> the video time while the song is playing, else null (paused, ad)
       position()   -> the video time even when paused (for picking a time signature before playing)
       analysis(t)  -> the analyser's reading at time t: { bpm, timeSig, bpmUnsure, sigUnsure } or null
       send(hint, reset) -> Promise<boolean>, hint = { taps: [s], ones: [s], sigs: [[s, '6/8']] };
                    reset = Clear was pressed: this hint replaces all earlier ones for the song
                    (otherwise the analyser combines them, newer taps winning where they overlap)

   Taps come in passes: a pass is a stretch tapped without going back or stopping for long. Going
   back (or starting again after a break) starts a new pass, which replaces the taps of earlier
   passes over the stretch it covers, so re-tapping a part doesn't mix two sets of taps. */
window.TapHint = (function () {
  const $ = (id) => document.getElementById(id);
  const DOUBLE_TAP_S = 0.12; // a second tap this soon after the last is a bounce, not a beat
  const BREAK_S = 2.5;       // a gap longer than this starts a new pass
  const BAR_SIG = { 2: '6/8 or 2/4', 3: '3/4', 4: '4/4 or 12/8', 6: '6/8', 12: '12/8' };
  let ctx = null, taps = [], sigs = [], pass = 0, passStart = 0, last = null, timer = 0, wired = false;
  let cleared = false; // Clear was pressed since the panel opened: the next Send starts over

  function brief(text, el) { window.BriefMessage.show(text, el); }

  function reset() {
    taps = []; sigs = []; pass = 0; passStart = 0; last = null;
    render();
  }

  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

  /** The time signature in force at time t (the last one picked at or before t, else the first). */
  function sigAt(t) {
    let s = null;
    for (const [at, sig] of sigs) if (at <= t + 0.5) s = sig;
    return s || (sigs[0] && sigs[0][1]) || null;
  }

  /** What the current pass's taps say: { bpm, perBar, steady } (each null until there is enough). */
  function yourReading() {
    const cur = taps.filter((e) => e.pass === pass).sort((a, b) => a.t - b.t);
    const out = { bpm: null, perBar: null, steady: null };
    const recent = cur.slice(-9);
    if (recent.length < 4) return out;
    const gaps = recent.slice(1).map((e, i) => e.t - recent[i].t);
    const g = median(gaps);
    const good = gaps.filter((x) => Math.abs(Math.log(x / g)) < 0.4); // missed beats left out
    if (g > 0.15 && g < 3) out.bpm = Math.round(60 / (good.reduce((s, x) => s + x, 0) / good.length));
    const dev = median(good.map((x) => Math.abs(Math.log(x / g))));
    out.steady = dev < 0.035 ? 'steady' : dev < 0.08 ? 'a bit uneven' : 'uneven';
    // Beats per bar: taps from one "1" to the next, over the last few bars.
    const ones = cur.filter((e) => e.one).slice(-5);
    const counts = [];
    for (let k = 1; k < ones.length; k++) {
      counts.push(cur.filter((e) => e.t >= ones[k - 1].t - 0.01 && e.t < ones[k].t - 0.01).length);
    }
    if (counts.length) out.perBar = median(counts);
    return out;
  }

  /** How the analyser's tempo compares with the tapped one. */
  function compare(mine, theirs) {
    if (!mine || !theirs) return '';
    const r = mine / theirs;
    const near = (x, tol = 0.05) => Math.abs(Math.log(r / x)) < tol;
    if (near(1, 0.03)) return ' (same as yours)';
    if (near(1, 0.08)) return ' (close to yours)';
    if (near(2)) return ' (half yours)';
    if (near(0.5)) return ' (double yours)';
    if (near(1.5) || near(2 / 3)) return ' (3:2 against yours)';
    return ' (differs from yours)';
  }

  function render() {
    if (!ctx) return;
    const t = ctx.position();
    const cur = sigAt(t);
    document.querySelectorAll('#tapPanel [data-sig]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sig === cur)));
    const n = taps.length, bars = taps.filter((e) => e.one).length;
    $('tapStatus').textContent = n ? `${n} beat${n === 1 ? '' : 's'}` + (bars ? ` · ${bars} bar${bars === 1 ? '' : 's'}` : '')
      : cleared ? 'Starting over' : 'No taps yet';
    const you = yourReading();
    const parts = [];
    if (you.bpm) parts.push(`≈ ${you.bpm} bpm`);
    if (you.perBar) parts.push(`${you.perBar} a bar` + (BAR_SIG[you.perBar] ? ` → ${BAR_SIG[you.perBar]}` : ''));
    if (you.steady) parts.push(you.steady);
    $('tapYou').textContent = parts.length ? 'You: ' + parts.join(' · ')
      : 'You: tap a few beats to see your tempo; use 1 on each bar to see the bar length';
    const a = ctx.analysis(t);
    $('tapThem').textContent = a
      ? `Analyser here: ${a.timeSig || '?'}${a.sigUnsure ? '?' : ''} · ${a.bpm || '?'} bpm${a.bpmUnsure ? '?' : ''}${compare(you.bpm, a.bpm)}`
      : '';
    $('tapSend').disabled = n < 6 && !sigs.length;
    $('tapClear').disabled = cleared && !n && !sigs.length;
  }

  function tap(isOne, el) {
    const t = ctx && ctx.time();
    if (t == null) { brief('Play the song, then tap along', el); return; }
    if (last != null && Math.abs(t - last) < DOUBLE_TAP_S) return;
    if (last == null || t < last - 0.3 || t > last + BREAK_S) { pass++; passStart = t; } // went back, or a break
    // This pass replaces earlier passes' taps over the stretch it covers so far.
    taps = taps.filter((e) => e.pass === pass || e.t < passStart - 0.1 || e.t > t + 0.3);
    taps.push({ t, one: isOne, pass });
    last = t;
    el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit'); // replay the flash
    render();
  }

  function pickSig(sig, el) {
    const t = ctx.position();
    // Picking again within a few seconds replaces the last pick (a correction, not a change).
    const near = sigs.findIndex(([at]) => Math.abs(at - t) < 3);
    if (near >= 0) sigs.splice(near, 1);
    sigs.push([Math.round(t * 1000) / 1000, sig]);
    sigs.sort((a, b) => a[0] - b[0]);
    render();
    brief(sigs.length > 1 ? `${sig} from ${fmt(t)}` : sig, el);
  }

  function fmt(t) {
    const s = Math.max(0, Math.round(t));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  async function send(btn) {
    btn.disabled = true;
    const r3 = (t) => Math.round(t * 1000) / 1000;
    const sorted = [...taps].sort((a, b) => a.t - b.t);
    try {
      const ok = await ctx.send({
        taps: sorted.map((e) => r3(e.t)),
        ones: sorted.filter((e) => e.one).map((e) => r3(e.t)),
        sigs,
      }, cleared);
      if (ok) close();
    } finally { render(); }
  }

  function wire() {
    if (wired) return;
    wired = true;
    // pointerdown, not click: no delay, and the tap time is when the finger lands.
    const pad = (id, isOne) => {
      const el = $(id);
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); tap(isOne, el); });
      el.addEventListener('keydown', (e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); tap(isOne, el); }
      });
    };
    pad('tapOne', true);
    pad('tapBeat', false);
    document.querySelectorAll('#tapPanel [data-sig]').forEach((b) =>
      b.addEventListener('click', () => pickSig(b.dataset.sig, b)));
    $('tapClear').addEventListener('click', (e) => {
      reset();
      cleared = true;
      brief('Cleared. Your next Send replaces all earlier taps for this song', e.currentTarget);
    });
    $('tapSend').addEventListener('click', (e) => send(e.currentTarget));
  }

  function open(c) {
    ctx = c;
    wire();
    $('tapPanel').hidden = false;
    cleared = false;
    reset();
    clearInterval(timer);
    timer = setInterval(render, 1000); // the analyser's reading follows the song as it plays
  }

  function close() {
    clearInterval(timer);
    $('tapPanel').hidden = true;
    ctx = null;
  }

  const isOpen = () => !$('tapPanel').hidden;

  return { open, close, isOpen };
})();
