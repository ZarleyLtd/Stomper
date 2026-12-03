"""Analyse a YouTube song for Stomper: beats, chords and synced lyrics.

Usage:  analyze.bat                                   (the songs queued from the app)
        analyze.bat <youtube-url-or-id> [more ...]   (these first, then the queue)
        analyze.bat <youtube-url-or-id> --title "Title" --artist "Artist"

Saves the song to Supabase (stomper.songs, through the stomper-api Edge Function),
so it appears in the app's Song Library on the next reload. No commit or push needed.
Every run also works through the queue (songs connected users queued in the app);
a song that fails is marked failed with the error and the run moves on.
--no-queue analyses only the songs named.
--title / --artist override what YouTube reports (only with a single song).
--file also writes ../songs/<videoId>.json locally instead of saving (for testing); it skips the queue.
The downloaded audio is kept in a temp folder only while analysing, then deleted.
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import truststore

truststore.inject_into_ssl()  # trust the Windows certificate store (needed behind Avast HTTPS scanning)

import numpy as np
import requests
import torch

HERE = Path(__file__).resolve().parent
BTC_DIR = HERE / "vendor" / "BTC"
SONGS_DIR = HERE.parent / "songs"
CACHE_DIR = HERE / "cache"  # raw model output per song (git-ignored), for evaluate.py
sys.path.insert(0, str(BTC_DIR))

UA = "Stomper/0.1 (personal hobby project)"

QUALITY = {  # BTC quality -> display suffix
    "maj": "", "min": "m", "dim": "dim", "aug": "aug", "min6": "m6", "maj6": "6",
    "min7": "m7", "minmaj7": "mMaj7", "maj7": "maj7", "7": "7", "dim7": "dim7",
    "hdim7": "m7b5", "sus2": "sus2", "sus4": "sus4",
}


def video_id(arg: str) -> str:
    m = re.search(r"(?:v=|youtu\.be/|shorts/|embed/)([A-Za-z0-9_-]{11})", arg)
    if m:
        return m.group(1)
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", arg):
        return arg
    raise SystemExit(f"Not a YouTube link or id: {arg}")


def ffmpeg_exe() -> str:
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


# ---------------------------------------------------------------- download
def download(vid: str, workdir: Path) -> tuple[dict, Path]:
    import yt_dlp
    opts = {
        "format": "bestaudio/best",
        "outtmpl": str(workdir / "src.%(ext)s"),
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "noplaylist": True,
        "js_runtimes": {"node": {}},
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=True)
    src = next(workdir.glob("src.*"))
    wav = workdir / "audio.wav"
    subprocess.run([ffmpeg_exe(), "-y", "-loglevel", "error", "-i", str(src),
                    "-ac", "1", "-ar", "44100", str(wav)], check=True)
    return info, wav


def clean_title(t: str) -> str:
    t = re.sub(r"\s*[\(\[][^)\]]*(official|video|audio|lyric|remaster|hd|4k)[^)\]]*[\)\]]", "", t, flags=re.I)
    return re.sub(r"\s+-\s+[^-]*remaster[^-]*$", "", t, flags=re.I).strip()


def artist_and_track(info: dict) -> tuple[str, str]:
    artist = info.get("artist") or (info.get("artists") or [None])[0]
    track = info.get("track")
    if artist and track:
        return artist, clean_title(track)
    title = clean_title(info.get("title", ""))
    if " - " in title:
        a, t = title.split(" - ", 1)
        return a.strip(), t.strip()
    uploader = re.sub(r"(VEVO|\s*-\s*Topic)$", "", info.get("uploader", "")).strip()
    return uploader, title.strip()


# ---------------------------------------------------------------- beats
def detect_beats(wav: Path) -> tuple[np.ndarray, np.ndarray]:
    from beat_this.inference import File2Beats
    f2b = File2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    beats, downbeats = f2b(str(wav))
    return np.asarray(beats, float), np.asarray(downbeats, float)


# ---------------------------------------------------------------- chords (BTC, large vocabulary)
def detect_chords(wav: Path) -> list[tuple[float, float, str]]:
    for alias, typ in (("float", float), ("int", int), ("bool", bool)):  # BTC (2019) uses removed numpy aliases
        if not hasattr(np, alias):
            setattr(np, alias, typ)
    from btc_model import BTC_model
    from utils.hparams import HParams
    from utils.mir_eval_modules import audio_file_to_features, idx2voca_chord

    import yaml
    config = HParams(**yaml.safe_load((BTC_DIR / "run_config.yaml").read_text()))
    config.feature["large_voca"] = True
    config.model["num_chords"] = 170
    idx_to_chord = idx2voca_chord()
    ckpt = torch.load(BTC_DIR / "test" / "btc_model_large_voca.pt", map_location="cpu", weights_only=False)
    model = BTC_model(config=config.model)
    model.load_state_dict(ckpt["model"])
    model.eval()

    feature, time_unit, _ = audio_file_to_features(str(wav), config)
    feature = (feature.T - ckpt["mean"]) / ckpt["std"]
    n_t = config.model["timestep"]
    n_frames = feature.shape[0]
    feature = np.pad(feature, ((0, n_t - n_frames % n_t), (0, 0)))
    x = torch.tensor(feature, dtype=torch.float32).unsqueeze(0)
    preds = []
    with torch.no_grad():
        for t in range(x.shape[1] // n_t):
            out, _ = model.self_attn_layers(x[:, n_t * t:n_t * (t + 1), :])
            p, _ = model.output_layer(out)
            preds.extend(p.squeeze().tolist())
    preds = preds[:n_frames]

    segs, start = [], 0
    for i in range(1, len(preds) + 1):
        if i == len(preds) or preds[i] != preds[start]:
            segs.append((start * time_unit, i * time_unit, idx_to_chord[preds[start]]))
            start = i
    return segs


def display_name(label: str) -> str:
    if label in ("N", "X"):
        return "N"
    root, _, q = label.partition(":")
    return root + QUALITY.get(q or "maj", "")


def chords_per_beat(beats: np.ndarray, segs, end_time: float) -> list[str]:
    """Label each beat with the chord that covers most of it."""
    out = []
    bounds = list(beats) + [min(end_time, beats[-1] + (beats[-1] - beats[-2]) if len(beats) > 1 else end_time)]
    j = 0
    for b0, b1 in zip(bounds[:-1], bounds[1:]):
        while j < len(segs) and segs[j][1] <= b0:
            j += 1
        cover = {}
        k = j
        while k < len(segs) and segs[k][0] < b1:
            s0, s1, lab = segs[k]
            cover[lab] = cover.get(lab, 0) + min(s1, b1) - max(s0, b0)
            k += 1
        out.append(display_name(max(cover, key=cover.get)) if cover else "N")
    return out


PITCH = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}
TONES = {  # display suffix -> chord-tone intervals above the root
    "": (0, 4, 7), "m": (0, 3, 7), "dim": (0, 3, 6), "aug": (0, 4, 8), "m6": (0, 3, 7, 9), "6": (0, 4, 7, 9),
    "m7": (0, 3, 7, 10), "mMaj7": (0, 3, 7, 11), "maj7": (0, 4, 7, 11), "7": (0, 4, 7, 10),
    "dim7": (0, 3, 6, 9), "m7b5": (0, 3, 6, 10), "sus2": (0, 2, 7), "sus4": (0, 5, 7),
}
SLASH_MIN_SHARE = 0.15   # bass note's share of the bass-register energy on that beat
SLASH_OVER_ROOT = 1.4    # bass note must be this much stronger than the chord's root
SLASH_NEAR_TOP = 0.7     # ... and at least this fraction of the loudest bass note (which may be
                         # the previous chord's bass still ringing, e.g. F under the C/E of a walk-down)


def detect_bass(wav: Path, beats: np.ndarray, chords: list[str]) -> list[int]:
    """Per beat: the bass pitch class (0-11) when the chord is clearly an inversion
    (bass = another chord tone, e.g. C/E), else -1. The chord model itself has no bass notes."""
    import librosa
    y, sr = librosa.load(str(wav), sr=22050, mono=True)
    tuning = librosa.estimate_tuning(y=y, sr=sr)
    hop = 256
    cqt = np.abs(librosa.cqt(y, sr=sr, hop_length=hop, fmin=librosa.note_to_hz("E1"), n_bins=72,
                             bins_per_octave=36, tuning=tuning))  # E1..E3, 3 bins per semitone
    pcs = np.zeros((12, cqt.shape[1]))
    for k in range(cqt.shape[0]):
        pcs[(4 + (k + 1) // 3) % 12] += cqt[k]
    times = librosa.frames_to_time(np.arange(cqt.shape[1]), sr=sr, hop_length=hop)
    out = []
    for i, b in enumerate(beats):
        nxt = beats[i + 1] if i + 1 < len(beats) else b + 0.5
        sel = (times >= b) & (times < b + 0.6 * (nxt - b))  # the on-beat part of the beat
        name = chords[i]
        m = re.match(r"^([A-G]#?)(.*)$", name)
        if not sel.any() or not m or m.group(2) not in TONES:
            out.append(-1)
            continue
        e = pcs[:, sel].mean(axis=1)
        root = PITCH[m.group(1)]
        others = [(root + iv) % 12 for iv in TONES[m.group(2)] if iv != 0]
        bass = max(others, key=lambda k: e[k])  # loudest non-root chord tone
        share = e[bass] / (e.sum() + 1e-9)
        if (share >= SLASH_MIN_SHARE and e[bass] >= SLASH_OVER_ROOT * e[root]
                and e[bass] >= SLASH_NEAR_TOP * e.max()):
            out.append(bass)
        else:
            out.append(-1)
    return out


def audible_span(wav: Path) -> tuple[float, float]:
    """Start and end (s) of the music: where the level stays within ~26 dB of the song's typical
    level for half a second. A faint click or noise before the song starts doesn't count."""
    import soundfile as sf
    y, sr = sf.read(str(wav), dtype="float32")
    if y.ndim > 1:
        y = y.mean(axis=1)
    hop = sr // 50  # 20 ms frames
    n = len(y) // hop
    if n < 25:
        return 0.0, len(y) / sr
    rms = np.sqrt((y[:n * hop].reshape(n, hop) ** 2).mean(axis=1))
    thr = 0.05 * float(np.median(rms[rms > 0])) if (rms > 0).any() else 0.0
    held = np.flatnonzero(np.convolve(rms > thr, np.ones(25), "valid") >= 20)  # 0.4 of every 0.5 s
    if not len(held):
        return 0.0, len(y) / sr
    return held[0] / 50, (held[-1] + 25) / 50


def _track(beats: np.ndarray, period, start: float, end: float) -> np.ndarray:
    """Walk from the first beat in steps of period(t), taking the model's beat when one is near
    the expected time (within a quarter beat) and the expected time itself when none is. So a
    beat the model skipped gets filled in, and a stray or off-level beat in between is ignored."""
    out = [float(beats[0])]
    while True:
        p = period(out[-1])
        t = out[-1] + p
        if t > min(end, beats[-1] + 0.5 * p):
            break
        j = int(np.searchsorted(beats, t))
        near = [k for k in (j - 1, j) if 0 <= k < len(beats) and abs(beats[k] - t) < 0.25 * p]
        out.append(float(beats[min(near, key=lambda k: abs(beats[k] - t))]) if near else t)
    return np.array(out)


def _meter(grid: np.ndarray, downs: np.ndarray, step: float) -> tuple[int, float]:
    """Beats per bar: the bar length (in grid beats) the detected downbeats agree on most, and how
    much they agree: the share of the beats covered by gaps of 2..8 beats that fit that bar length
    (a gap of a whole number of bars, e.g. 8 in 4/4 where the model missed a downbeat, fits).
    0 = no evidence."""
    idx = sorted({int(np.argmin(np.abs(grid - d))) for d in downs if abs(grid - d).min() < 0.3 * step})
    weight: dict[int, int] = {}
    for L in np.diff(idx):
        if 2 <= L <= 8:
            weight[int(L)] = weight.get(int(L), 0) + int(L)
    if not weight:
        return 4, 0.0
    best = max(weight, key=weight.get)
    return best, sum(w for L, w in weight.items() if L % best == 0) / sum(weight.values())


def _bar_lines(grid: np.ndarray, downs: np.ndarray, chords: list[str], meter: int) -> list[int]:
    """Choose the downbeats on a regular beat grid (dynamic programming over the position in the bar).
    Bars advance one beat at a time through the meter; a bar may end a beat or more early, or run
    one beat long, but only at a cost that a single stray downbeat can't pay for, so the phase only
    moves when several bars of evidence (detected downbeats, chord changes) agree."""
    n, M = len(grid), meter
    step = float(np.median(np.diff(grid)))
    reward = np.zeros(n)
    for d in downs:
        i = int(np.argmin(np.abs(grid - d)))
        if abs(grid[i] - d) < 0.3 * step:
            reward[i] += 1.0
    for i in range(1, n):
        if chords[i] != chords[i - 1]:
            reward[i] += 0.5
    JUMP = 3.0
    S = M + 1  # positions 0..M-1, plus M = an extra (5th in 4/4) beat
    score = np.full((n, S), -np.inf)
    back = np.zeros((n, S), int)
    score[0, :M] = 0.0
    score[0, 0] = reward[0]
    for i in range(1, n):
        prev = score[i - 1]
        for pos in range(S):
            cands = []
            if pos == 0:
                cands.append((prev[M - 1], M - 1))           # normal bar
                cands.append((prev[M], M))                   # after a long bar
                cands += [(prev[q] - JUMP, q) for q in range(M - 1)]  # a short bar
            elif pos == M:
                cands.append((prev[M - 1] - JUMP, M - 1))    # a long bar
            else:
                cands.append((prev[pos - 1], pos - 1))
            v, q = max(cands)
            score[i, pos] = v + (reward[i] if pos == 0 else 0.0)
            back[i, pos] = q
    pos = int(np.argmax(score[-1]))
    states = [pos]
    for i in range(n - 1, 0, -1):
        pos = back[i, pos]
        states.append(pos)
    states.reverse()
    return [i for i, st in enumerate(states) if st == 0]


def _time_sig(meter: int) -> str:
    """Grid beats per bar -> time signature. 6 grid beats are eighth notes (two dotted-quarter beats)."""
    return {3: "3/4", 4: "4/4", 6: "6/8"}.get(meter, f"{meter}/4")


# Confidence limits: below these, the matching doubt is reported (shown as "?" in the app).
# First guesses; tune them with evaluate.py against the hand-checked songs in eval/truth.tsv.
MIN_STEADY = 0.5        # share of the song where the model's beats are evenly spaced
MIN_LEVEL_SHARE = 0.6   # share of the steady part that is at the chosen beat level (else maybe half/double)
MIN_SPLIT_EVIDENCE = 0.05  # share of the song where the model's faster beats show 2 vs 3 subdivisions
MAX_SPLIT_RATIO = 0.6   # runner-up / winner of those two; near 1 = coin flip between 4/4 and 6/8
MIN_METER_AGREE = 0.6   # share of detected downbeat gaps that agree on the bar length
MIN_BAR_FIT = 0.5       # share of detected downbeats that land on the chosen bar lines

DOUBT_TEXT = {
    "unsteady": "the beats are uneven for much of the song",
    "level": "the tempo may be double or half",
    "split": "it may be 6/8 rather than 4/4 (or the other way round)",
    "meter": "the downbeats disagree on the bar length",
    "bars": "many downbeats fall off the bar lines",
}


def beat_grid(beats: np.ndarray, downbeats: np.ndarray, start: float, end: float,
              segs: list) -> tuple[np.ndarray, list[int], dict]:
    """Turn the model's beats and downbeats into a regular grid: (beat times, downbeat indices, check),
    where check holds the time signature and how sure each guess was (see grid_check).

    The beat model (without its DBN smoothing) flips between the real beat and half, double or
    triple speed for whole sections, and adds the odd stray beat; its downbeats can be steady
    (4 Non Blondes) or very noisy (AC/DC). So: (1) the beat level is the one covering most of
    the song's time, and sections at a multiple of it are folded onto it, while a real tempo
    change is kept; (2) the meter comes from the detected downbeats; (3) bar lines are chosen
    on that grid by _bar_lines. Beats before `start` (e.g. a click before the song) are dropped."""
    beats = np.sort(np.asarray(beats, float))
    beats = beats[(beats >= start - 0.1) & (beats <= end + 0.1)]
    downs = np.sort(np.asarray(downbeats, float))
    downs = downs[(downs >= start - 0.1) & (downs <= end + 0.1)]
    if len(beats) < 8:
        idx = [int(np.argmin(np.abs(beats - d))) for d in downs] if len(beats) else []
        return beats, idx, {"timeSig": "4/4", "doubts": ["unsteady"]}

    iv = np.diff(beats)
    mid = (beats[:-1] + beats[1:]) / 2
    local = np.array([np.median(iv[np.abs(mid - t) < 6]) for t in mid])  # local beat spacing
    # A window is steady when most of its beats sit at its median spacing. Where the model flips
    # between levels (0.3 s and 0.9 s beats mixed), the median is a level that isn't in the music.
    steady = np.array([np.mean(np.abs(np.log(iv[w] / L)) < 0.12) >= 0.7
                       for w, L in ((np.abs(mid - t) < 6, L) for t, L in zip(mid, local))])
    steady_share = float(iv[steady].sum() / iv.sum())
    if steady_share < 0.25:
        steady[:] = True
    order = np.argsort(local[steady])
    cum = np.cumsum(iv[steady][order])
    ref = float(local[steady][order][np.searchsorted(cum, cum[-1] / 2)])  # time-weighted median level

    def build(level: float) -> tuple[np.ndarray, float]:
        fold = np.array([min((1 / 3, 1 / 2, 1, 2, 3), key=lambda c: abs(np.log(L * c / level))) for L in local])
        target = local * fold
        # Unsteady windows: carry the tempo over from the steady ones on either side.
        target = np.interp(mid, mid[steady], target[steady])
        # Smooth the target a little so one odd window can't jolt the grid.
        tgt = np.array([np.median(target[np.abs(mid - t) < 4]) for t in mid])

        def period(t: float) -> float:
            return float(tgt[min(int(np.searchsorted(mid, t)), len(tgt) - 1)])
        grid = _track(beats, period, start, end)
        return grid, float(np.median(np.diff(grid)))

    # How much of the steady part is at the chosen level. Low when the model spends long
    # stretches at double or half speed, so the level choice could have gone the other way.
    level_share = float(iv[steady & (np.abs(np.log(local / ref)) < 0.15)].sum() / iv[steady].sum())
    grid, step = build(ref)
    meter, meter_agree = _meter(grid, downs, step)
    split = None
    if meter == 2 and step > 0.6:
        # 2 slow beats a bar: the real beat is faster. Split each beat in two (2/4, 4/4), or in
        # three when the music is compound (6/8, e.g. a slow doo-wop or waltz feel). The model's
        # own faster sections tell which: it plays beats at a third or a half of the slow one.
        def share(div: int) -> float:
            return float(iv[steady & (np.abs(np.log(local * div / ref)) < 0.15)].sum())
        s2, s3 = share(2), share(3)
        by = 3 if s3 > s2 else 2
        split = {"by": by, "share2": round(float(s2 / iv.sum()), 3), "share3": round(float(s3 / iv.sum()), 3)}
        grid, step = build(ref / by)
        meter, meter_agree = _meter(grid, downs, step)
    while meter >= 8 and meter % 2 == 0:
        meter //= 2
    if meter < 3:
        meter = 4
    chords = chords_per_beat(grid, segs, end)
    bars = _bar_lines(grid, downs, chords, meter)

    # Share of the model's downbeats (those near a grid beat) that the chosen bar lines kept.
    near = [int(np.argmin(np.abs(grid - d))) for d in downs if np.abs(grid - d).min() < 0.3 * step]
    bar_set = set(bars)
    bar_fit = sum(i in bar_set for i in near) / len(near) if near else 0.0

    doubts = []
    if steady_share < MIN_STEADY:
        doubts.append("unsteady")
    if level_share < MIN_LEVEL_SHARE:
        doubts.append("level")
    if split:
        hi, lo = max(split["share2"], split["share3"]), min(split["share2"], split["share3"])
        if hi < MIN_SPLIT_EVIDENCE or lo > MAX_SPLIT_RATIO * hi:
            doubts.append("split")
    if meter_agree < MIN_METER_AGREE:
        doubts.append("meter")
    if bar_fit < MIN_BAR_FIT:
        doubts.append("bars")
    check = {
        "timeSig": _time_sig(meter),
        "steady": round(steady_share, 3),
        "levelShare": round(level_share, 3),
        "meterAgree": round(meter_agree, 3),
        "barFit": round(bar_fit, 3),
        "split": split,
        "doubts": doubts,
    }
    return grid, bars, check


# ---------------------------------------------------------------- lyrics (LRCLIB)
def fetch_lyrics(artist: str, track: str, duration: float) -> dict | None:
    s = requests.Session()
    s.headers["User-Agent"] = UA
    try:
        r = s.get("https://lrclib.net/api/get", timeout=15, params={
            "artist_name": artist, "track_name": track, "duration": round(duration)})
        if r.ok and r.json().get("syncedLyrics"):
            return r.json()
        r = s.get("https://lrclib.net/api/search", timeout=15,
                  params={"track_name": track, "artist_name": artist})
        hits = [h for h in (r.json() if r.ok else []) if h.get("syncedLyrics")]
        if not hits:
            r = s.get("https://lrclib.net/api/search", timeout=15, params={"q": f"{artist} {track}"})
            hits = [h for h in (r.json() if r.ok else []) if h.get("syncedLyrics")]
        if hits:
            return min(hits, key=lambda h: abs((h.get("duration") or 0) - duration))
    except requests.RequestException as e:
        print(f"  lyrics lookup failed: {e}")
    return None


def song_bpm(beats, time_sig: str) -> float | None:
    """Tempo as a player counts it. In 6/8, 9/8 and 12/8 the grid beats are eighth notes, so count
    the dotted-quarter beat (3 grid beats each)."""
    if len(beats) < 2:
        return None
    per_beat = 3 if time_sig in ("6/8", "9/8", "12/8") else 1
    return round(60 / (float(np.median(np.diff(beats))) * per_beat), 1)


# ---------------------------------------------------------------- raw model output cache
# The models (download + Beat This! + BTC) take minutes per song; the grid logic after them takes
# well under a second. Keeping the raw output lets evaluate.py re-run the grid on many songs quickly.
def save_raw(raw: dict) -> None:
    CACHE_DIR.mkdir(exist_ok=True)
    (CACHE_DIR / f"{raw['id']}.json").write_text(json.dumps(raw, separators=(",", ":")), encoding="utf-8")


def load_raw(vid: str) -> dict | None:
    p = CACHE_DIR / f"{vid}.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def detect(vid: str, work: Path) -> tuple[dict, dict, Path]:
    """Download the song and run the models: (YouTube info, raw output, wav). The raw output
    (beats, downbeats, chord segments, audible span) is also saved to the cache."""
    print(f"[{vid}] downloading audio ...")
    info, wav = download(vid, work)
    print(f"[{vid}] detecting beats ...")
    beats, downbeats = detect_beats(wav)
    print(f"[{vid}] detecting chords ...")
    segs = detect_chords(wav)
    start, end = audible_span(wav)
    raw = {
        "id": vid, "duration": float(info.get("duration") or 0), "start": start, "end": end,
        "beats": [round(float(b), 4) for b in beats], "downbeats": [round(float(d), 4) for d in downbeats],
        "segs": [[round(s0, 4), round(s1, 4), lab] for s0, s1, lab in segs],
        "models": {"beats": "Beat This! final0", "chords": "BTC large-vocabulary"},
        "detectedAt": time.strftime("%Y-%m-%d %H:%M"),
    }
    save_raw(raw)
    return info, raw, wav


def fetch_raw(vid: str) -> dict:
    """Run the models for a song only to fill the cache (nothing is saved to the library)."""
    work = Path(tempfile.mkdtemp(prefix="stomper-"))
    try:
        return detect(vid, work)[1]
    finally:
        shutil.rmtree(work, ignore_errors=True)


def grid_from_raw(raw: dict) -> tuple[np.ndarray, list[int], list[str], dict]:
    """The grid steps after the models: (beat times, downbeat indices, chord per beat, check)."""
    segs = [tuple(s) for s in raw["segs"]]
    beats, down_idx, check = beat_grid(np.array(raw["beats"]), np.array(raw["downbeats"]),
                                       raw["start"], raw["end"], segs)
    chords = chords_per_beat(beats, segs, raw["duration"] or segs[-1][1])
    return beats, down_idx, chords, check


# ---------------------------------------------------------------- main
def analyse(arg: str, title: str | None = None, artist_name: str | None = None, to_file: bool = False) -> None:
    vid = video_id(arg)
    t0 = time.time()
    work = Path(tempfile.mkdtemp(prefix="stomper-"))
    try:
        info, raw, wav = detect(vid, work)
        artist, track = artist_and_track(info)
        artist, track = artist_name or artist, title or track
        duration = raw["duration"]
        print(f"[{vid}] {artist} - {track} ({duration:.0f}s); embeddable={info.get('playable_in_embed')}")
        beats, down_idx, chords, check = grid_from_raw(raw)
        doubts = ", ".join(DOUBT_TEXT[d] for d in check["doubts"]) or "none"
        print(f"[{vid}] {len(beats)} beats, {len(down_idx)} bars, {check['timeSig']} "
              f"(music {raw['start']:.1f}-{raw['end']:.1f}s); doubts: {doubts}")
        print(f"[{vid}] detecting bass notes ...")
        bass = detect_bass(wav, beats, chords)
    finally:
        shutil.rmtree(work, ignore_errors=True)

    bpm = song_bpm(beats, check["timeSig"])
    lyr = fetch_lyrics(artist, track, duration)
    print(f"[{vid}] lyrics: {'found' if lyr else 'not found'}")

    song = {
        "id": vid, "title": track, "artist": artist, "duration": duration, "bpm": bpm,
        "beats": [round(float(b), 3) for b in beats],
        "downbeats": down_idx,
        "timeSig": check["timeSig"],
        # How sure the beat grid is; "doubts" lists what may be wrong (see DOUBT_TEXT, evaluate.py)
        "gridCheck": {k: v for k, v in check.items() if k != "timeSig"},
        "chords": chords,
        # bass pitch class (0=C .. 11=B) per beat when the chord is an inversion (e.g. C/E), else -1
        "bass": bass,
        # Lyrics are not stored (the repo is public); the page fetches them live from LRCLIB.
        "lyricsFound": bool(lyr),
        "analysedAt": time.strftime("%Y-%m-%d %H:%M"),
        "models": {"beats": "Beat This! final0", "chords": "BTC large-vocabulary", "bass": "bass-register CQT"},
    }
    if to_file:
        SONGS_DIR.mkdir(exist_ok=True)
        (SONGS_DIR / f"{vid}.json").write_text(json.dumps(song, separators=(",", ":")), encoding="utf-8")
        print(f"[{vid}] done in {time.time() - t0:.0f}s, {bpm} bpm -> songs/{vid}.json (not saved to the library)")
        return
    from stomper_api import save_song
    save_song(song)
    print(f"[{vid}] done in {time.time() - t0:.0f}s, {bpm} bpm -> saved to the library: {artist} - {track}")

def _why(e: BaseException) -> str:
    """One-line reason for a failed song (SystemExit carries its message as the code)."""
    msg = str(e.code if isinstance(e, SystemExit) else e) or type(e).__name__
    return " ".join(msg.split())


def run_queue(tried: set[str]) -> tuple[list[str], list[str]]:
    """Analyse queued songs until none are left. The queue is re-read after each song, so songs
    queued during a long run are picked up too. Returns (done, failed) video ids."""
    from stomper_api import mark_failed, queued_songs
    done, failed = [], []
    while True:
        waiting = [s for s in queued_songs() if s["id"] not in tried]
        if not waiting:
            return done, failed
        s = waiting[0]
        tried.add(s["id"])
        print(f"\n[{s['id']}] queued: {s.get('artist') or '?'} - {s.get('title') or '?'} ({len(waiting) - 1} more waiting)")
        try:
            analyse(s["id"])
            done.append(s["id"])
        except KeyboardInterrupt:
            raise
        except BaseException as e:  # noqa: BLE001 - yt-dlp, models and the API all fail differently
            why = _why(e)
            print(f"[{s['id']}] FAILED: {why}")
            mark_failed(s["id"], why)
            failed.append(s["id"])


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("songs", nargs="*", help="YouTube URL or 11-character video id (none: just the queue)")
    ap.add_argument("--title", help="song title to use instead of YouTube's (single song only)")
    ap.add_argument("--artist", help="artist to use instead of YouTube's (single song only)")
    ap.add_argument("--file", action="store_true", help="write songs/<id>.json locally instead of saving to the library")
    ap.add_argument("--no-queue", action="store_true", help="analyse only the songs named, not the queue")
    args = ap.parse_args()
    if (args.title or args.artist) and len(args.songs) != 1:
        raise SystemExit("--title/--artist only work with a single song")
    if not args.songs and (args.file or args.no_queue):
        raise SystemExit("Name at least one song with --file or --no-queue")
    tried: set[str] = set()
    for a in args.songs:
        tried.add(video_id(a))
        analyse(a, args.title, args.artist, args.file)
    if not args.file and not args.no_queue:
        done, failed = run_queue(tried)
        if done or failed:
            print(f"\nQueue: {len(done)} done, {len(failed)} failed.")
        else:
            print("\nQueue: nothing waiting.")
        if failed:
            sys.exit(1)
