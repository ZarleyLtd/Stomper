/* Tap hint panel: the user taps along to the song (Beat on each counted beat, 1 on each bar's first
   beat) and picks the time signature, to correct the analyser's beat grid on its next run.
   Markup: #tapPanel in index.html. The page supplies the clock and the sending:
     TapHint.open({ time, position, send })
       time()      -> the video time while the song is playing, else null (paused, ad)
       position()  -> the video time even when paused (for picking a time signature before playing)
       send(hint)  -> Promise<boolean>, hint = { taps: [s], ones: [s], sigs: [[s, '6/8']] }  */
window.TapHint = (function () {
  const $ = (id) => document.getElementById(id);
  const DOUBLE_TAP_S = 0.12; // a second tap this soon after the last is a bounce, not a beat
  let ctx = null, h = null, wired = false;

  function brief(text, el) { window.BriefMessage.show(text, el); }

  function reset() {
    h = { taps: [], ones: [], sigs: [] };
    render();
  }

  /** The time signature in force at time t (the last one picked at or before t, else the first). */
  function sigAt(t) {
    let s = null;
    for (const [at, sig] of h.sigs) if (at <= t + 0.5) s = sig;
    return s || (h.sigs[0] && h.sigs[0][1]) || null;
  }

  function render() {
    if (!h) return;
    const t = ctx ? ctx.position() : 0;
    const cur = sigAt(t);
    document.querySelectorAll('#tapPanel [data-sig]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sig === cur)));
    const n = h.taps.length;
    let text = n ? `${n} beat${n === 1 ? '' : 's'}` : 'No taps yet';
    if (h.ones.length) text += ` · ${h.ones.length} bar${h.ones.length === 1 ? '' : 's'}`;
    const recent = h.taps.slice(-9).sort((a, b) => a - b);
    if (recent.length >= 4) {
      const gaps = recent.slice(1).map((x, i) => x - recent[i]).sort((a, b) => a - b);
      const g = gaps[gaps.length >> 1];
      if (g > 0.15 && g < 3) text += ` · ≈ ${Math.round(60 / g)} bpm`;
    }
    $('tapStatus').textContent = text;
    $('tapSend').disabled = n < 6 && !h.sigs.length;
    $('tapClear').disabled = !n && !h.sigs.length;
  }

  function tap(isOne, el) {
    const t = ctx && ctx.time();
    if (t == null) { brief('Play the song, then tap along', el); return; }
    const last = h.taps[h.taps.length - 1];
    if (last != null && Math.abs(t - last) < DOUBLE_TAP_S) return;
    h.taps.push(t);
    if (isOne) h.ones.push(t);
    el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit'); // replay the flash
    render();
  }

  function pickSig(sig, el) {
    const t = ctx.position();
    // Picking again within a few seconds replaces the last pick (a correction, not a change).
    const last = h.sigs[h.sigs.length - 1];
    if (last && Math.abs(last[0] - t) < 3) h.sigs.pop();
    h.sigs.push([Math.round(t * 1000) / 1000, sig]);
    h.sigs.sort((a, b) => a[0] - b[0]);
    render();
    brief(h.sigs.length > 1 ? `${sig} from ${fmt(t)}` : sig, el);
  }

  function fmt(t) {
    const s = Math.max(0, Math.round(t));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  async function send(btn) {
    btn.disabled = true;
    try {
      const ok = await ctx.send({
        taps: h.taps.map((t) => Math.round(t * 1000) / 1000),
        ones: h.ones.map((t) => Math.round(t * 1000) / 1000),
        sigs: h.sigs,
      });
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
    $('tapClear').addEventListener('click', (e) => { reset(); brief('Cleared', e.currentTarget); });
    $('tapSend').addEventListener('click', (e) => send(e.currentTarget));
  }

  function open(c) {
    ctx = c;
    wire();
    reset();
    $('tapPanel').hidden = false;
  }

  function close() {
    $('tapPanel').hidden = true;
    ctx = null;
    h = null;
  }

  const isOpen = () => !$('tapPanel').hidden;

  return { open, close, isOpen };
})();
