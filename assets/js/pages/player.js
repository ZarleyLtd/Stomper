/* Player page: YouTube embed + beat grid + chord strip + synced lyrics. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const st = {
    id: null, song: null, capo: 0, simple: true, lyricOffset: 0,
    lines: [], shapes: [], beatIdx: -2, lineIdx: -2, rowTop: -1, userScrollUntil: 0,
    loop: null,        // { a, b, start, end }: beat indices and times; playback repeats start..end
    loopSetup: null,   // null when off; { first: null | beat index } while picking the two beats
    loopSeekAt: 0,
  };
  let player = null, playerReady = false, pendingId = null, strip = null;
  let clockBase = { t: 0, at: 0 }, lastRaw = -1, shown = 0;
  let library = [];
  let queued = new Map(); // video id -> { id, title, artist, status: 'queued' | 'failed' }, waiting for the analyzer
  let favourites = new Set(); // video ids the connected user has marked as favourite
  // Song library lives in Supabase (schema stomper), served by the stomper-api Edge Function.
  const api = (params) => window.StomperApi.get(params);
  const lib = { sort: 'title', favsOnly: false };

  // ---------------------------------------------------------------- prefs (per song, per device)
  const prefKey = (id) => 'stomper:' + id;
  const LAST_KEY = 'stomper:lastSong'; // the song open last time, reopened when the app starts
  function loadPrefs(id) {
    try { return JSON.parse(localStorage.getItem(prefKey(id))) || {}; } catch { return {}; }
  }
  function savePrefs() {
    if (!st.id) return;
    try {
      localStorage.setItem(prefKey(st.id), JSON.stringify({ capo: st.capo, lyricOffset: st.lyricOffset }));
      localStorage.setItem('stomper:simple', st.simple ? '1' : '0');
    } catch { /* storage unavailable: settings just won't persist */ }
  }

  // ---------------------------------------------------------------- YouTube
  window.onYouTubeIframeAPIReady = function () {
    player = new YT.Player('player', {
      width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: location.origin },
      events: {
        onReady: () => { playerReady = true; if (pendingId) cue(pendingId); },
        onStateChange: onPlayerState,
        onError: (e) => {
          const why = {
            2: 'bad video id', 5: 'HTML5 player error', 100: 'video removed or private',
            101: 'the owner has disabled playback on other sites', 150: 'the owner has disabled playback on other sites',
            152: 'YouTube refused this page (open it in Chrome or Edge, not an editor preview)',
            153: 'no page address was sent (open it in Chrome or Edge, not an editor preview or file)',
          }[e.data] || 'unknown';
          $('meta').textContent = `YouTube error ${e.data}: ${why}`;
        },
      },
    });
  };
  function cue(id) {
    if (!playerReady) { pendingId = id; return; }
    pendingId = null;
    player.cueVideoById(id);
  }
  /** A seek requested before first playback or around an ad can be dropped: re-apply it
   *  (up to 3 times within 20 s of the tap) while the video plays far from the target. */
  function checkPendingSeek(raw, inAd) {
    const p = st.pendingSeek;
    if (!p) return;
    if (inAd) { p.at = performance.now(); return; } // wait for the ad to finish
    if (performance.now() - p.at > 20000 || p.tries >= 3) { st.pendingSeek = null; return; }
    if (player.getPlayerState() !== YT.PlayerState.PLAYING) return;
    if (performance.now() - (p.last || 0) < 2500) return; // space retries out (an ad may be playing)
    if (raw < p.t - 2 || raw > p.t + 20) { p.tries++; p.last = performance.now(); player.seekTo(p.t, true); }
  }

  /** Play button over the lyrics: shown when a song is loaded but not playing (not during ads). */
  function updateLyricsPlay() {
    if (!playerReady) return;
    const s = player.getPlayerState();
    const P = YT.PlayerState;
    $('lyricsPlay').hidden = !(s === P.PAUSED || s === P.CUED || s === P.ENDED);
  }

  function isPlaying() {
    const s = player.getPlayerState();
    return s === YT.PlayerState.PLAYING || s === YT.PlayerState.BUFFERING;
  }

  function togglePlay() {
    if (!playerReady) return;
    if (isPlaying()) player.pauseVideo();
    else player.playVideo();
  }

  /** Chord strip tap: pauses while playing. While paused, opens the other shapes of the tapped chord;
   *  a tap on those closes them again. */
  function onStripTap(e) {
    if (!playerReady) return;
    if (strip.shapesOpen()) { strip.hideShapes(); return; }
    if (isPlaying()) { player.pauseVideo(); return; }
    const name = strip.chordAt(e && e.target);
    if (name) strip.showShapes(name);
  }

  function onPlayerState() {
    updateLyricsPlay();
    if (playerReady && isPlaying()) strip.hideShapes(); // playing again: back to the chords
    // Unanalysed song: once the video is loaded, try LRCLIB for lyrics. The channel name
    // (often the only place the artist appears) comes from oEmbed; the player leaves it empty.
    if (!st.song && !st.lines.length && !st.lyricsTried && player.getVideoData) {
      const data = player.getVideoData();
      if (data.title) {
        st.lyricsTried = true;
        const id = st.id, duration = player.getDuration() || 0;
        window.Lyrics.videoInfo(id)
          .then((info) => window.Lyrics.searchByTitle(
            (info && info.title) || data.title, duration, (info && info.author) || data.author))
          .then((lrc) => {
            if (st.id !== id) return;
            if (lrc) { st.lines = window.Lyrics.parseLrc(lrc); st.lineIdx = -2; }
            else setLyricText('', 'No synced lyrics found', '');
          })
          .catch(() => { if (st.id === id) setLyricText('', 'Lyrics lookup failed', ''); });
      }
    }
  }

  /** Smoothed playback time: the iframe only reports time a few times a second. */
  function now() {
    if (!playerReady || !player.getCurrentTime) return 0;
    const raw = player.getCurrentTime() || 0;
    // During a YouTube ad the player reports UNSTARTED (-1) while the clock runs on the ad's time.
    const inAd = player.getPlayerState() === YT.PlayerState.UNSTARTED && raw > 0.1;
    if (inAd !== st.inAd) {
      st.inAd = inAd;
      st.beatIdx = -2; st.lineIdx = -2;
      $('adNote').hidden = !inAd;
    }
    checkPendingSeek(raw, inAd);
    if (inAd) { shown = 0; return 0; }
    const t = performance.now();
    if (raw !== lastRaw) { lastRaw = raw; clockBase = { t: raw, at: t }; }
    let est = raw;
    if (player.getPlayerState() === YT.PlayerState.PLAYING) {
      est = clockBase.t + ((t - clockBase.at) / 1000) * (player.getPlaybackRate() || 1);
    }
    if (est < shown && shown - est < 0.2) est = shown; // avoid flicker backwards
    shown = est;
    return est;
  }

  // ---------------------------------------------------------------- songs played (previous / next arrows)
  // The songs opened since the app was opened (sessionStorage, so a fresh start begins a new list) and
  // where we are in it. Opening a song from anywhere but the arrows drops anything ahead, like browser history.
  const PLAYED_KEY = 'stomper:played';
  const played = (() => {
    try {
      const h = JSON.parse(sessionStorage.getItem(PLAYED_KEY));
      if (h && Array.isArray(h.ids) && h.pos >= 0 && h.pos < h.ids.length) return h;
    } catch { /* start a new list */ }
    return { ids: [], pos: -1 };
  })();

  function savePlayed() {
    try { sessionStorage.setItem(PLAYED_KEY, JSON.stringify(played)); } catch { /* kept in memory only */ }
  }

  function rememberPlayed(id) {
    if (played.ids[played.pos] === id) return; // same song again (a reload, or reopened after queueing)
    played.ids = played.ids.slice(0, played.pos + 1);
    played.ids.push(id);
    if (played.ids.length > 100) played.ids.shift();
    played.pos = played.ids.length - 1;
    savePlayed();
  }

  function updateSongNav() {
    $('prevSong').hidden = played.pos <= 0;
    $('nextSong').hidden = played.pos >= played.ids.length - 1;
  }

  function stepSong(delta) {
    const pos = played.pos + delta;
    if (pos < 0 || pos >= played.ids.length) return;
    played.pos = pos;
    savePlayed();
    openSong(played.ids[pos], { fromHistory: true });
  }

  // ---------------------------------------------------------------- song loading
  /** opts.auto: the user pasted this link, so queue it for chords if it isn't analysed (connected users).
   *  opts.fromHistory: opened with the previous / next arrows, so the list of songs played is left as it is. */
  async function openSong(id, opts) {
    st.id = id; st.song = null; st.lines = []; st.lyricsTried = false;
    st.beatIdx = -2; st.lineIdx = -2; st.rowTop = -1;
    st.loop = null; st.loopSetup = null; updateLoopUi();
    closeTapHint();
    const p = loadPrefs(id);
    st.capo = p.capo || 0; st.lyricOffset = p.lyricOffset || 0;
    if (location.hash !== '#v=' + id) history.replaceState(null, '', '#v=' + id);
    if (!(opts && opts.fromHistory)) rememberPlayed(id);
    updateSongNav();
    try { localStorage.setItem(LAST_KEY, id); } catch { /* not remembered */ }
    showNowTitle();
    updateFavBtn();
    cue(id);
    try {
      st.song = (await api({ action: 'song', id })).song;
    } catch { st.song = null; }
    if (st.id !== id) return; // user switched song meanwhile
    if (st.song) {
      st.key = window.Music.keyOf(st.song.chords);
      // Lyrics are fetched live (not stored in the public repo).
      st.lyricsTried = true;
      const s = st.song;
      window.Lyrics.fetchFor(s.artist, s.title, s.duration)
        .then((lrc) => {
          if (st.id !== id) return;
          if (lrc) { st.lines = window.Lyrics.parseLrc(lrc); st.lineIdx = -2; }
          else setLyricText('', 'No synced lyrics found', '');
        })
        .catch(() => { if (st.id === id) setLyricText('', 'Lyrics lookup failed', ''); });
    }
    showNowTitle();
    showBanner();
    if (opts && opts.auto && !st.song && window.Account.isSignedIn() && !queued.has(id)) queueSong(id, $('naText'));
    if (!st.lines.length) setLyricText('', 'Looking for lyrics…', '');
    refreshChords();
  }

  function refreshChords() {
    const chords = st.song ? st.song.chords : [];
    const tonic = st.song ? st.key.tonic : null;
    st.shapes = st.song
      ? window.Music.beatShapes(chords, st.song.bass, st.song.downbeats, st.capo, st.simple, tonic)
      : [];
    $('capoVal').textContent = st.capo === 0 ? 'no capo' : 'capo ' + st.capo;
    showMeta(Math.max(0, st.beatIdx));
    $('simpleBtn').setAttribute('aria-pressed', st.simple);
    const best = window.Music.bestCapo(chords, st.simple);
    // Suggested capo: just the fret number in a green button (0 = no capo).
    const bestLabel = 'Suggested capo: ' + (best.capo === 0 ? 'none' : 'fret ' + best.capo);
    $('bestBtn').textContent = String(best.capo);
    $('bestBtn').setAttribute('aria-label', bestLabel + (best.capo === st.capo ? '' : ' (tap to use)'));
    $('bestBtn').title = bestLabel;
    $('bestBtn').disabled = !st.song || best.capo === st.capo;
    renderGrid();
    markLoop();
    strip.build(st.shapes);
    st.beatIdx = -2;
    savePrefs();
  }

  /** The section (time signature and tempo) at beat i: the last one starting at or before it. */
  function sectionAt(i) {
    const secs = st.song.sections;
    if (!secs || !secs.length) return { beat: 0, timeSig: st.song.timeSig, bpm: st.song.bpm };
    let s = secs[0];
    for (const x of secs) if (x.beat <= i) s = x;
    return s;
  }

  /** Artist · title · tempo · time signature, of the section playing at beat i. The key estimate is
   *  only used for sharp/flat spelling; it isn't reliable enough to show. */
  function showMeta(i) {
    if (!st.song) { st.metaSection = null; $('meta').textContent = 'Not analysed yet: lyrics only'; return; }
    const r = reading(i);
    st.metaSection = r.section;
    const parts = [st.song.artist, st.song.title, `${r.bpm || '?'} bpm${r.bpmUnsure ? '?' : ''}`];
    if (r.timeSig) parts.push(r.timeSig + (r.sigUnsure ? '?' : ''));
    $('meta').textContent = parts.join(' · ');
  }

  /** The analyser's tempo and time signature at beat i, and whether it was unsure of each: a "?"
   *  comes from gridCheck.doubts, unless someone's tap hint set this section. */
  function reading(i) {
    const s = sectionAt(i);
    const doubts = s.hint ? [] : (st.song.gridCheck && st.song.gridCheck.doubts) || [];
    const has = (...kinds) => kinds.some((k) => doubts.includes(k));
    return { section: s, bpm: s.bpm, timeSig: s.timeSig,
      bpmUnsure: has('level', 'split', 'unsteady'), sigUnsure: has('meter', 'split') };
  }

  // ---------------------------------------------------------------- beat grid
  function renderGrid() {
    const grid = $('grid');
    grid.innerHTML = '';
    if (!st.song) return;
    const n = st.song.beats.length;
    const downs = st.song.downbeats.filter((d) => d > 0 && d < n);
    const starts = [0, ...downs];
    const frag = document.createDocumentFragment();
    starts.forEach((s, k) => {
      const e = k + 1 < starts.length ? starts[k + 1] : n;
      const bar = document.createElement('div');
      bar.className = 'bar';
      for (let i = s; i < e; i++) {
        const cell = document.createElement('button');
        cell.className = 'beat';
        cell.dataset.i = i;
        const shape = st.shapes[i];
        if (i === 0 || shape !== st.shapes[i - 1]) {
          cell.textContent = shape === 'N' ? 'N.C.' : shape;
          cell.classList.add('change');
          if (shape.length > 4) cell.classList.add('long');
          if (shape === 'N') cell.classList.add('nc');
        } else if (i === s && shape !== 'N') {
          cell.textContent = shape; // chord carried over from the previous bar
          cell.classList.add('cont');
          if (shape.length > 4) cell.classList.add('long');
        }
        bar.appendChild(cell);
      }
      frag.appendChild(bar);
    });
    grid.appendChild(frag);
  }

  function beatAt(t) {
    const b = st.song.beats;
    let lo = 0, hi = b.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (b[m] <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }

  // ---------------------------------------------------------------- lyrics
  /** Sets the three lyric lines. The current one sits in an inner run (one span per word when
   *  words are timed) that slides left if it is too wide: see slideLyric. */
  function setLyricText(prev, cur, next, words) {
    $('lyPrev').textContent = prev; $('lyNext').textContent = next;
    const run = document.createElement('span');
    run.className = 'ly-run';
    if (words) run.innerHTML = words.map((w) => `<span>${esc(w.text)}</span>`).join('');
    else run.textContent = cur;
    $('lyNow').replaceChildren(run);
    measureLyric();
  }

  /** How far the current line overflows its box (0 if it fits). */
  function measureLyric() {
    const box = $('lyNow'), run = box.firstElementChild;
    st.lyOver = 0; st.lyX = 0;
    box.classList.remove('long');
    if (!run) return;
    run.style.transform = '';
    const over = run.offsetWidth - box.clientWidth;
    if (over > 1) { st.lyOver = over; box.classList.add('long'); }
  }

  /** A line too wide for the screen stays at its start for the first half of its time, slides left
   *  until 90% of its time, then rests at its end. Driven by playback time, so pausing freezes it. */
  function slideLyric(line, nextLine, lt) {
    if (!st.lyOver) return;
    const dur = Math.max(0.5, (nextLine ? nextLine.t : line.t + 4) - line.t);
    const p = (lt - line.t) / dur;
    const k = Math.min(1, Math.max(0, (p - 0.5) / 0.4));
    const x = Math.round(k * st.lyOver * 2) / 2;
    if (x === st.lyX) return;
    st.lyX = x;
    $('lyNow').firstElementChild.style.transform = `translateX(${-x}px)`;
  }

  // ---------------------------------------------------------------- frame loop
  function frame() {
    const t = now();
    keepLooping(t);
    if (st.song && st.song.beats.length) {
      const i = beatAt(t);
      if (i !== st.beatIdx) {
        const grid = $('grid');
        grid.querySelector('.beat.on')?.classList.remove('on');
        const cell = i >= 0 ? grid.querySelector(`.beat[data-i="${i}"]`) : null;
        if (cell) {
          cell.classList.add('on');
          const top = cell.parentElement.offsetTop;
          if (top !== st.rowTop && performance.now() > st.userScrollUntil) {
            st.rowTop = top;
            grid.scrollTo({ top: Math.max(0, top - grid.clientHeight * 0.25), behavior: 'smooth' });
          }
        }
        strip.setBeat(i);
        st.beatIdx = i;
        if (st.song.sections && st.song.sections.length > 1 && sectionAt(Math.max(0, i)) !== st.metaSection) {
          showMeta(Math.max(0, i));
        }
      }
    }
    if (st.lines.length) {
      const lt = t - st.lyricOffset;
      const li = window.Lyrics.lineAt(st.lines, lt);
      const L = st.lines;
      if (li !== st.lineIdx) {
        st.lineIdx = li; st.wordIdx = -2;
        setLyricText(li > 0 ? L[li - 1].text : '', li >= 0 ? L[li].text || '♪' : '', L[li + 1] ? L[li + 1].text : '',
          li >= 0 ? L[li].words : null);
      }
      if (li >= 0) slideLyric(L[li], L[li + 1], lt);
      if (li >= 0 && L[li].words) {
        const words = L[li].words;
        let wi = -1;
        while (wi + 1 < words.length && words[wi + 1].t <= lt) wi++;
        if (wi !== st.wordIdx) {
          st.wordIdx = wi;
          const run = $('lyNow').firstElementChild;
          if (run) [...run.children].forEach((el, k) => el.classList.toggle('sung', k <= wi));
        }
      }
    }
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- loop between two beats
  function updateLoopUi() {
    $('loopBtn').setAttribute('aria-pressed', String(!!(st.loop || st.loopSetup)));
    $('grid').classList.toggle('loop-setup', !!st.loopSetup);
    markLoop();
  }

  function markLoop() {
    const grid = $('grid');
    grid.querySelectorAll('.loop-start, .in-loop').forEach((c) => c.classList.remove('loop-start', 'in-loop'));
    if (st.loopSetup && st.loopSetup.first != null) {
      grid.querySelector(`.beat[data-i="${st.loopSetup.first}"]`)?.classList.add('loop-start');
    }
    if (st.loop) {
      for (let i = st.loop.a; i <= st.loop.b; i++) grid.querySelector(`.beat[data-i="${i}"]`)?.classList.add('in-loop');
    }
  }

  function seekTo(t) {
    st.pendingSeek = { t, at: performance.now(), tries: 0 };
    player.seekTo(t, true);
    player.playVideo();
    st.userScrollUntil = 0;
  }

  function onLoopButton(btn) {
    if (st.loop || st.loopSetup) {
      st.loop = null; st.loopSetup = null; updateLoopUi();
      window.BriefMessage.show('Loop off', btn);
      return;
    }
    if (!st.song) { window.BriefMessage.show('Loop needs an analysed song', btn); return; }
    st.loopSetup = { first: null }; updateLoopUi();
    window.BriefMessage.show('Tap the first beat', btn, { durationMs: 1500 });
  }

  /** Grid tap while picking the loop: first tap marks one end, second sets the loop and starts it. */
  function pickLoopBeat(i, cell) {
    if (st.loopSetup.first == null) {
      st.loopSetup.first = i; markLoop();
      window.BriefMessage.show('Now tap the last beat', cell, { durationMs: 1500 });
      return;
    }
    const a = Math.min(st.loopSetup.first, i), b = Math.max(st.loopSetup.first, i);
    const beats = st.song.beats;
    // Play through the whole of the last beat: stop where the next beat would start.
    const end = b + 1 < beats.length ? beats[b + 1]
      : (st.song.duration || beats[b] + (beats[b] - (beats[b - 1] ?? beats[b] - 0.5)));
    st.loop = { a, b, start: beats[a], end };
    st.loopSetup = null; updateLoopUi();
    window.BriefMessage.show(`Looping ${b - a + 1} beats`, cell);
    seekTo(st.loop.start);
  }

  /** Called every frame: jump back to the loop start as soon as playback reaches the loop end. */
  function keepLooping(t) {
    const L = st.loop;
    if (!L || !playerReady || st.inAd || player.getPlayerState() !== YT.PlayerState.PLAYING) return;
    if (performance.now() - st.loopSeekAt < 400) return; // let the last jump land first
    if (t >= L.end - 0.04) { // a few ms early, to cover the seek delay
      st.loopSeekAt = performance.now();
      st.pendingSeek = null;
      shown = 0; lastRaw = -1; // don't let the flicker guard hold the clock at the loop end
      player.seekTo(L.start, true);
    }
  }

  // ---------------------------------------------------------------- tap hint (fix the beat)
  function closeTapHint() {
    if (window.TapHint.isOpen()) window.TapHint.close();
    $('tapBtn').setAttribute('aria-pressed', 'false');
  }

  function onTapButton(btn) {
    if (window.TapHint.isOpen()) { closeTapHint(); return; }
    if (!st.song) { brief('Fixing the beat needs an analysed song', btn); return; }
    if (!window.Account.isSignedIn()) { brief('Log in to help fix the beat', btn); return; }
    const playing = () => playerReady && !st.inAd && player.getPlayerState() === YT.PlayerState.PLAYING;
    window.TapHint.open({
      time: () => (playing() ? now() : null),
      position: () => (playerReady ? now() : 0),
      analysis: (t) => (st.song && st.song.beats.length ? reading(Math.max(0, beatAt(t))) : null),
      send: sendTapHint,
    });
    btn.setAttribute('aria-pressed', 'true');
    $('tapPanel').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); // short screens: bring it into view
  }

  /** Send the hint; the song is queued to be analysed again with it, combined with earlier hints
   *  unless reset (Clear was pressed). Resolves true when sent. */
  async function sendTapHint(hint, reset) {
    try {
      await window.Account.call('sendHint', { id: st.id, hint, reset: !!reset });
      $('tapBtn').setAttribute('aria-pressed', 'false');
      brief('Thanks! The song is queued to be analysed again with your taps', $('tapBtn'));
      return true;
    } catch (err) {
      if (err.status !== 401) brief(err.message || 'Could not send the taps', $('tapSend'));
      return false;
    }
  }

  // ---------------------------------------------------------------- song library + add dialogs
  function showNowTitle() {
    const s = st.song || library.find((x) => x.id === st.id);
    const q = queued.get(st.id);
    $('nowTitle').textContent = s ? s.title + ' – ' + s.artist
      : q && q.title ? q.title + (q.artist ? ' – ' + q.artist : '')
      : (st.id ? 'Not analysed yet' : 'Choose a song from the Song Library');
  }

  function setQueued(list) {
    queued = new Map((list || []).map((q) => [q.id, q]));
  }

  /** Banner for a song without chords: queued, failed, or not yet queued (with a way to queue it). */
  function showBanner() {
    const show = !!st.id && !st.song;
    $('notAnalysed').hidden = !show;
    if (!show) return;
    const q = queued.get(st.id);
    const signedIn = window.Account.isSignedIn();
    const connect = (what) => ' <button type="button" class="link-btn" data-connect>Register and connect</button> ' + what;
    let text, btn = '';
    if (q && q.status === 'queued') {
      text = 'This song is queued for the analyzer. Play it with lyrics now and check back later for chords.';
    } else if (q && q.status === 'failed') {
      text = "The analyzer couldn't process this song. You can still play it with lyrics.";
      if (signedIn) btn = 'Try again'; else text += connect('to queue it again.');
    } else {
      text = "This song hasn't been analysed yet. Play it with lyrics now.";
      if (signedIn) btn = 'Queue for chords'; else text += connect('to queue it for chords.');
    }
    $('naText').innerHTML = text;
    $('naActions').hidden = !btn;
    $('queueBtn').textContent = btn;
  }

  /** Ask the analyzer for chords (connected users). The title and artist are only for the queue list;
   *  the analyzer works out its own. */
  /** info: { title, channel } when the caller already has them (search results); otherwise oEmbed.
   *  Returns the new status ('queued' | 'analysed'), or null if nothing was queued. */
  async function queueSong(id, anchor, info) {
    if (!window.Account.isSignedIn()) {
      brief('Register and connect to add songs to Stomper', anchor);
      return null;
    }
    const btn = $('queueBtn');
    btn.disabled = true;
    try {
      if (!info) {
        const o = await window.Lyrics.videoInfo(id);
        info = { title: o ? o.title : '', channel: o ? o.author : '' };
      }
      const title = info.title || '', artist = window.Lyrics.cleanAuthor(info.channel || '');
      const r = await window.Account.call('requestSong', { id, title, artist });
      if (r.status === 'analysed') { // analysed since the library was loaded
        await reloadLibrary();
        if (st.id === id) openSong(id);
        brief('Already in Stomper with chords', anchor);
        return 'analysed';
      }
      queued.set(id, { id, title, artist, status: 'queued' });
      if (st.id === id) { showNowTitle(); showBanner(); }
      brief('Queued for chords', anchor);
      return 'queued';
    } catch (err) {
      if (err.status !== 401) brief(err.message || 'Could not queue the song', anchor);
      return null;
    } finally { btn.disabled = false; }
  }

  /** Brief message next to el. The shared helper appends to <body>, under an open modal's top layer,
   *  so move it into the dialog when el is inside one. */
  function brief(text, el) {
    window.BriefMessage.show(text, el);
    const dlg = el && el.closest && el.closest('dialog[open]');
    const msgs = document.body.querySelectorAll(':scope > .brief-message');
    if (dlg && msgs.length) dlg.appendChild(msgs[msgs.length - 1]);
  }

  // ---------------------------------------------------------------- YouTube search (Add New Song)
  let searchSeq = 0, searchHits = [];
  const fmtLen = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

  async function runSearch() {
    const text = $('searchInput').value.trim();
    const pasted = videoIdFrom(text);
    if (pasted && /[/=]/.test(text)) { // a link pasted into the search box: same as the link row
      $('addDlg').close();
      openSong(pasted, { auto: true });
      return;
    }
    if (text.length < 2) { $('searchInput').focus(); return; }
    const seq = ++searchSeq;
    const list = $('searchResults');
    list.hidden = false;
    list.innerHTML = '<li class="empty">Searching…</li>';
    try {
      const r = await window.StomperApi.post('searchSongs', { q: text });
      if (seq !== searchSeq) return;
      searchHits = r.results;
      renderSearch();
    } catch (err) {
      if (seq !== searchSeq) return;
      list.innerHTML = `<li class="empty">${esc(err.message || 'Search failed. Try again, or paste a link.')}</li>`;
    }
  }

  function renderSearch() {
    const badge = (h) => {
      const s = library.some((x) => x.id === h.id) ? 'analysed' : queued.get(h.id)?.status === 'queued' ? 'queued' : h.status;
      if (s === 'analysed') return '<span class="badge done" title="In Stomper with chords" aria-label="In Stomper with chords">✓</span>';
      if (s === 'queued') return '<span class="badge queued" data-help="add.queued" title="Queued for chords" aria-label="Queued for chords">'
        + '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"'
        + ' stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>';
      return `<button type="button" class="badge" data-add="${esc(h.id)}" data-help="add.queue" title="Add to Stomper (queue for chords)" aria-label="Add to Stomper">+</button>`;
    };
    $('searchResults').innerHTML = searchHits.length ? searchHits.map((h) => `<li>
        <button type="button" class="result" data-play="${esc(h.id)}">
          <img src="${esc(h.thumb)}" alt="" loading="lazy">
          <span class="txt"><span class="main">${esc(h.title)}</span>
            <span class="sub">${esc(h.channel)} · ${fmtLen(h.duration)}</span></span>
        </button>${badge(h)}</li>`).join('')
      : '<li class="empty">No playable results. Try other words, or paste a link.</li>';
  }

  function wireSearch() {
    $('searchForm').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
    $('searchResults').addEventListener('click', async (e) => {
      const add = e.target.closest('[data-add]');
      if (add) {
        const h = searchHits.find((x) => x.id === add.dataset.add);
        add.disabled = true;
        const status = await queueSong(h.id, add, { title: h.title, channel: h.channel });
        if (status) h.status = status;
        renderSearch();
        return;
      }
      const play = e.target.closest('[data-play]');
      if (!play) return;
      $('addDlg').close();
      openSong(play.dataset.play);
    });
  }

  async function reloadLibrary() {
    const r = await api({ action: 'list' });
    library = r.songs;
    setQueued(r.queued);
  }

  function renderLibrary() {
    const by = lib.sort, other = by === 'title' ? 'artist' : 'title';
    $('sortBtn').textContent = 'Sort: ' + (by === 'title' ? 'Title' : 'Artist');
    const q = $('filterInput').hidden ? '' : $('filterInput').value.trim().toLowerCase();
    const favsOnly = lib.favsOnly && window.Account.isSignedIn();
    $('favFilterBtn').setAttribute('aria-pressed', String(favsOnly));
    // Queued songs are listed too, tagged, so they can be found and played while they wait.
    const known = new Set(library.map((s) => s.id));
    const waiting = [...queued.values()].filter((q) => !known.has(q.id)).map((q) => ({
      id: q.id, title: q.title || 'Untitled video', artist: q.artist || 'Unknown artist',
      pending: q.status === 'failed' ? 'chords failed' : 'chords pending',
    }));
    const tag = (s) => (s.pending ? ` <span class="pending-tag">${esc(s.pending)}</span>` : '');
    const rows = library.concat(waiting)
      .filter((s) => !favsOnly || favourites.has(s.id))
      .filter((s) => !q || s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q))
      .sort((a, b) => a[by].localeCompare(b[by], undefined, { sensitivity: 'base' })
        || a[other].localeCompare(b[other], undefined, { sensitivity: 'base' }));
    const cur = (s) => (s.id === st.id ? ' current' : '');
    let html, lastArtist = null;
    if (by === 'artist') {
      // Artist header, then that artist's songs (titles only), indented beneath it.
      html = rows.map((s) => {
        const key = s.artist.toLowerCase();
        const head = key === lastArtist ? '' : `<li class="artist-head">${esc(s.artist)}</li>`;
        lastArtist = key;
        return head + `<li><button type="button" class="in-group${cur(s)}" data-id="${esc(s.id)}">`
          + `<span class="main">${esc(s.title)}${tag(s)}</span></button></li>`;
      }).join('');
    } else {
      html = rows.map((s) => `<li><button type="button" class="${cur(s).trim()}" data-id="${esc(s.id)}">`
        + `<span class="main">${esc(s.title)}${tag(s)}</span><span class="sub">${esc(s.artist)}</span></button></li>`).join('');
    }
    $('songList').innerHTML = rows.length
      ? html : `<li class="empty">${!library.length ? 'No songs yet'
        : favsOnly && !q ? 'No favourites yet' : 'No songs match'}</li>`;
  }

  /** A modal dialog is centred vertically, so a shorter or longer list moves its top. Fix the top
   *  where it is now, so the header (and the button just tapped) stays put as the list changes. */
  function pinTop(dlg) {
    const top = dlg.getBoundingClientRect().top;
    dlg.style.margin = `${top}px auto auto`;
    dlg.style.maxHeight = `min(80dvh, 640px, calc(100dvh - ${top + 12}px))`; // don't run off the bottom
  }

  function openLibrary() {
    // Always start on the full list: clear and hide any filter left from last time.
    $('filterInput').value = '';
    $('filterInput').hidden = true;
    $('filterBtn').setAttribute('aria-pressed', 'false');
    lib.favsOnly = false;
    // Back to the browser's default vertical centring (pinTop may have fixed the top last time).
    $('libraryDlg').style.margin = ''; $('libraryDlg').style.maxHeight = '';
    renderLibrary();
    $('libraryDlg').showModal();
    const cur = $('songList').querySelector('.current');
    if (cur) cur.scrollIntoView({ block: 'center' });
  }

  function wireDialogs() {
    try { if (localStorage.getItem('stomper:sort') === 'artist') lib.sort = 'artist'; } catch { /* default title */ }
    $('libraryBtn').addEventListener('click', openLibrary);
    $('sortBtn').addEventListener('click', () => {
      lib.sort = lib.sort === 'title' ? 'artist' : 'title';
      try { localStorage.setItem('stomper:sort', lib.sort); } catch { /* not persisted */ }
      renderLibrary();
    });
    $('filterBtn').addEventListener('click', () => {
      const on = $('filterInput').hidden;
      $('filterInput').hidden = !on;
      $('filterBtn').setAttribute('aria-pressed', String(on));
      if (on) $('filterInput').focus(); else $('filterInput').value = '';
      renderLibrary();
    });
    $('filterInput').addEventListener('input', renderLibrary);
    $('favFilterBtn').addEventListener('click', (e) => {
      if (!window.Account.isSignedIn()) {
        window.BriefMessage.show('Log in to use the Favourite function', e.currentTarget);
        // The shared helper appends to <body>, under the modal's top layer: move it into the dialog.
        const msgs = document.body.querySelectorAll(':scope > .brief-message');
        if (msgs.length) $('libraryDlg').appendChild(msgs[msgs.length - 1]);
        return;
      }
      lib.favsOnly = !lib.favsOnly;
      pinTop($('libraryDlg'));
      renderLibrary();
    });
    $('songList').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-id]');
      if (!b) return;
      $('libraryDlg').close();
      openSong(b.dataset.id);
    });
    $('addBtn').addEventListener('click', () => {
      $('libraryDlg').close();
      $('addInput').value = ''; $('addInput').setCustomValidity('');
      $('searchInput').value = ''; searchSeq++; searchHits = [];
      $('searchResults').hidden = true; $('searchResults').innerHTML = '';
      $('addDlg').showModal();
      $('searchInput').focus();
    });
    $('addForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const id = videoIdFrom($('addInput').value);
      if (!id) { $('addInput').setCustomValidity('Paste a YouTube link'); $('addInput').reportValidity(); return; }
      $('addDlg').close();
      openSong(id, { auto: true });
    });
    $('addInput').addEventListener('input', (e) => e.target.setCustomValidity(''));
    wireSearch();
    for (const dlg of [$('libraryDlg'), $('addDlg')]) {
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); // backdrop or ✕
      });
    }
  }

  // ---------------------------------------------------------------- favourites (per connected user)
  function updateFavBtn() {
    const on = window.Account.isSignedIn() && !!st.id && favourites.has(st.id);
    $('favBtn').setAttribute('aria-pressed', String(on));
    $('favBtn').title = on ? 'Favourite: tap to remove' : 'Favourite';
  }

  async function loadFavourites() {
    favourites = new Set();
    updateFavBtn();
    if (!window.Account.isSignedIn()) return;
    try {
      favourites = new Set((await window.Account.call('listFavourites')).favourites);
    } catch { /* offline or session gone: no favourites shown */ }
    updateFavBtn();
  }

  async function toggleFavourite(btn) {
    if (!window.Account.isSignedIn()) { window.BriefMessage.show('Log in to use the Favourite function', btn); return; }
    if (!st.id) return;
    const id = st.id, on = !favourites.has(id);
    if (on) favourites.add(id); else favourites.delete(id);
    updateFavBtn();
    try {
      await window.Account.call('setFavourite', { songId: id, on });
      window.BriefMessage.show(on ? 'Added to favourites' : 'Removed from favourites', btn);
    } catch (err) {
      if (on) favourites.delete(id); else favourites.add(id);
      updateFavBtn();
      if (err.status !== 401) window.BriefMessage.show(err.message || 'Could not save the favourite', btn);
    }
  }

  // ---------------------------------------------------------------- controls
  function videoIdFrom(text) {
    const m = /(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/.exec(text);
    if (m) return m[1];
    return /^[A-Za-z0-9_-]{11}$/.test(text.trim()) ? text.trim() : null;
  }

  function wire() {
    wireDialogs();
    $('capoDown').addEventListener('click', () => { st.capo = Math.max(0, st.capo - 1); refreshChords(); });
    $('capoUp').addEventListener('click', () => { st.capo = Math.min(11, st.capo + 1); refreshChords(); });
    $('bestBtn').addEventListener('click', () => {
      st.capo = window.Music.bestCapo(st.song ? st.song.chords : [], st.simple).capo; refreshChords();
    });
    // Chord strip: tap to pause. Lyrics: tap to pause or play (the play button shows over them).
    for (const [elId, onTap] of [['chordStrip', onStripTap], ['lyrics', togglePlay]]) {
      $(elId).addEventListener('click', onTap);
      $(elId).addEventListener('keydown', (e) => {
        if (e.target !== e.currentTarget) return; // the previous / next buttons handle their own keys
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onTap(e); }
      });
    }
    for (const [btnId, delta] of [['prevSong', -1], ['nextSong', 1]]) {
      $(btnId).addEventListener('click', (e) => { e.stopPropagation(); stepSong(delta); });
    }
    $('simpleBtn').addEventListener('click', (e) => {
      st.simple = !st.simple; refreshChords();
      window.BriefMessage.show('Simplify chords ' + (st.simple ? 'ON' : 'OFF'), e.currentTarget);
    });
    const nudgeLyrics = (delta, btn) => {
      st.lyricOffset = Math.round((st.lyricOffset + delta) * 100) / 100;
      st.lineIdx = -2; refreshChords();
      window.BriefMessage.show((st.lyricOffset > 0 ? '+' : '') + st.lyricOffset.toFixed(2) + 's', btn);
    };
    $('offDown').addEventListener('click', (e) => nudgeLyrics(-0.25, e.currentTarget));
    $('offUp').addEventListener('click', (e) => nudgeLyrics(0.25, e.currentTarget));
    $('grid').addEventListener('click', (e) => {
      const cell = e.target.closest('.beat');
      if (!cell || !playerReady) return;
      const i = +cell.dataset.i;
      if (st.loopSetup) { pickLoopBeat(i, cell); return; }
      if (st.loop && (i < st.loop.a || i > st.loop.b)) { // tapping outside the loop ends it
        st.loop = null; updateLoopUi();
        window.BriefMessage.show('Loop off', cell);
      }
      seekTo(st.song.beats[i]);
    });
    $('loopBtn').addEventListener('click', (e) => onLoopButton(e.currentTarget));
    $('tapBtn').addEventListener('click', (e) => onTapButton(e.currentTarget));
    $('favBtn').addEventListener('click', (e) => toggleFavourite(e.currentTarget));
    window.addEventListener(window.Account.EVENT, () => { loadFavourites(); showBanner(); });
    $('queueBtn').addEventListener('click', (e) => { if (st.id) queueSong(st.id, e.currentTarget); });
    $('naText').addEventListener('click', (e) => { if (e.target.closest('[data-connect]')) window.Account.openConnect(); });
    const pauseAutoScroll = () => { st.userScrollUntil = performance.now() + 4000; };
    $('grid').addEventListener('touchstart', pauseAutoScroll, { passive: true });
    $('grid').addEventListener('wheel', pauseAutoScroll, { passive: true });
    window.addEventListener('hashchange', () => {
      const id = (location.hash.match(/v=([A-Za-z0-9_-]{11})/) || [])[1];
      if (id && id !== st.id) openSong(id);
    });
  }

  async function init() {
    try { st.simple = localStorage.getItem('stomper:simple') !== '0'; } catch { /* default on */ }
    strip = new window.ChordStrip($('chordStrip'));
    wire();
    // The current lyric line's overflow depends on the width and the font: measure again when they change.
    window.addEventListener('resize', measureLyric);
    if (document.fonts) document.fonts.ready.then(measureLyric);
    loadFavourites();
    try { await reloadLibrary(); } catch { /* offline with nothing cached */ }
    // Shared to Stomper from another app (Android share menu, manifest share_target): ?url= / ?text=.
    // It opens like a pasted link (queued for chords if connected). Drop the query so a reload doesn't redo it.
    const q = new URLSearchParams(location.search);
    const sharedText = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
    let shared = null;
    if (sharedText) {
      const m = /(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/.exec(sharedText);
      shared = m && m[1];
      history.replaceState(null, '', location.pathname + location.hash);
      if (!shared) window.BriefMessage.show('That wasn\'t a YouTube link', $('libraryBtn'));
    }
    // Then a song link (#v=<id>); otherwise reopen the song open last time; otherwise open none.
    const fromHash = (location.hash.match(/v=([A-Za-z0-9_-]{11})/) || [])[1];
    let last = null;
    try { last = localStorage.getItem(LAST_KEY); } catch { /* storage unavailable */ }
    const first = shared || fromHash || (/^[A-Za-z0-9_-]{11}$/.test(last || '') ? last : null);
    if (first) openSong(first, shared ? { auto: true } : undefined);
    else showNowTitle();
    requestAnimationFrame(frame);
  }

  window.PlayerPage = { init };
  // Console/debug helper: StomperDebug()
  window.StomperDebug = () => playerReady && ({
    state: player.getPlayerState(), time: player.getCurrentTime(), duration: player.getDuration(),
    video: player.getVideoData() || {}, songDuration: st.song && st.song.duration, pendingSeek: st.pendingSeek,
  });
})();
