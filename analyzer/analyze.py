"""Analyse a YouTube song for Stomper: beats, chords and synced lyrics.

Usage:  analyze.bat                                   (the songs queued from the app)
        analyze.bat <youtube-url-or-id> [more ...]   (these first, then the queue)
        analyze.bat <youtube-url-or-id> --title "Title" --artist "Artist"

Saves the song to Supabase (stomper.songs, through the stomper-api Edge Function),
so it appears in the app's Song Library on the next reload. No commit or push needed.
Every run also works through the queue (songs connected users queued in the app);
a song that fails is marked failed with the error and the run moves on.
A tap hint sent from the app (Fix the beat) queues an analysed song again; every analysis of a
song uses its hints, combined (see merge_hints, beat_grid).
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


def audio_features(wav: Path) -> dict:
    """What the bass and chord-timing checks hear, in ~12 ms frames, tuned to the recording:
    pcs = energy of each pitch class (0-11) in the bass register (E1..E3), chroma = all registers,
    times = each frame's time (s)."""
    import librosa
    y, sr = librosa.load(str(wav), sr=22050, mono=True)
    tuning = librosa.estimate_tuning(y=y, sr=sr)
    hop = 256
    cqt = np.abs(librosa.cqt(y, sr=sr, hop_length=hop, fmin=librosa.note_to_hz("E1"), n_bins=72,
                             bins_per_octave=36, tuning=tuning))  # E1..E3, 3 bins per semitone
    pcs = np.zeros((12, cqt.shape[1]))
    for k in range(cqt.shape[0]):
        pcs[(4 + (k + 1) // 3) % 12] += cqt[k]
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=hop, tuning=tuning)
    n = min(pcs.shape[1], chroma.shape[1])  # the two can differ by a frame
    return {"pcs": pcs[:, :n], "chroma": chroma[:, :n],
            "times": librosa.frames_to_time(np.arange(n), sr=sr, hop_length=hop)}


def detect_bass(feats: dict, beats: np.ndarray, chords: list[str]) -> list[int]:
    """Per beat: the bass pitch class (0-11) when the chord is clearly an inversion
    (bass = another chord tone, e.g. C/E), else -1. The chord model itself has no bass notes."""
    pcs, times = feats["pcs"], feats["times"]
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


# Chord timing. The chord model's change points are imprecise: a change on the beat is often
# reported a third to two thirds of the way into it, and chords_per_beat then shows it a beat
# late; a change on the "and" (half a beat early, e.g. the walk-up into B in Dock of the Bay)
# lands on either beat by chance. Only changes the model puts in the middle of a beat are
# reconsidered, using when the new chord's root enters the bass, else the song's own repeats.
# Tried on 40 cached 4/4 songs: ~1% of beats move. 4/4 only (the strong-beat logic assumes it).
TIMING_LO, TIMING_HI = 0.3, 0.8  # a change this far into a beat (fraction) is a close call
TIMING_BASS_OVER = 1.5           # new root at least this much louder than the old one in the bass
REPEAT_LO, REPEAT_HI = 0.40, 0.65  # the repeats only settle near-50/50 calls
REPEAT_MIN = 3                   # ... towards a bar pattern the song has at least this often
PUSH_MARGIN = 0.12               # a push: old chord fits the first half of the beat, new the second, by this much
PUSH_VOTE, PUSH_KEEP, PUSH_DROP = 3, 2 / 3, 1 / 3  # the same change 3+ times: 2/3 pushed -> all, 1/3 or less -> none


def _chord_fit(feats: dict, t0: float, t1: float, name: str) -> float:
    """How well a chord's notes match what sounds between t0 and t1 (cosine, 0..1)."""
    m = re.match(r"^([A-G]#?)(.*)$", name)
    if not m or m.group(2) not in TONES:
        return 0.0
    sel = (feats["times"] >= t0) & (feats["times"] < t1)
    if not sel.any():
        return 0.0
    v = feats["chroma"][:, sel].mean(axis=1)
    t = np.zeros(12)
    t[[(PITCH[m.group(1)] + iv) % 12 for iv in TONES[m.group(2)]]] = 1
    return float(v @ t / (np.linalg.norm(v) * np.linalg.norm(t) + 1e-9))


def chord_timing(beats: np.ndarray, downbeats: list[int], chords: list[str], segs, feats: dict,
                 time_sig: str) -> tuple[list[str], list[int], dict]:
    """Put chord changes on the beat a player changes on. Returns (chords, pushed beats, counts per
    rule); a pushed beat's chord really arrives on the "and" half a beat before it (rules 2 and 4).
    1. Bass, earlier: the new root starts in the bass right on the beat (and wasn't there just
       before it), so the chord starts on that beat, not the next.
    2. Bass, later: the change is on the "and" before a strong beat (1 or 3): the new root isn't in
       the bass at the beat and the new chord's notes aren't there before the "and", but the root
       comes in during the second half of the beat. It counts from the next (strong) beat.
    3. Repeats, earlier: no bass evidence, a near-50/50 call, and starting the chord a beat earlier
       (on beat 1 or 3) turns a one-off bar into a pattern the song plays at least REPEAT_MIN times.
    4. Pushes: any other change on the "and" (by the notes, and the song's repeats voting) also
       shows on the beat after it, marked pushed."""
    out = list(chords)
    counts = {"bass earlier": 0, "bass later": 0, "repeats": 0, "pushes": 0}
    pushed: set[int] = set()
    votes: dict[tuple, list] = {}
    if time_sig != "4/4" or len(beats) < 8:
        return out, [], counts
    pcs, times = feats["pcs"], feats["times"]
    pos, bar_of = {}, {}
    for k, d in enumerate(downbeats):
        e = downbeats[k + 1] if k + 1 < len(downbeats) else len(beats)
        for i in range(d, e):
            pos[i], bar_of[i] = i - d, (d, e)

    def strong(i: int) -> bool:
        return pos.get(i) in (0, 2)

    def bass(j: int, a: float, b: float) -> np.ndarray:  # bass energy over part (a..b) of beat j
        st = beats[j + 1] - beats[j]
        sel = (times >= beats[j] + a * st) & (times < beats[j] + b * st)
        return pcs[:, sel].mean(axis=1) if sel.any() else np.zeros(12)

    def root(name: str) -> int | None:
        m = re.match(r"^([A-G]#?)", name)
        return PITCH[m.group(1)] if m else None

    def changes():  # (beat the model's change falls in, fraction into it, new chord)
        for s0, _, lab in segs[1:]:
            j = int(np.searchsorted(beats, s0)) - 1
            if 2 <= j < len(beats) - 2:
                yield j, (s0 - beats[j]) / (beats[j + 1] - beats[j]), display_name(lab)

    locked = set()
    for j, f, new in changes():
        if not (TIMING_LO <= f < TIMING_HI) or out[j + 1] != new:
            continue
        if out[j] != new and out[j] != out[j - 1]:
            continue  # the beat must still show the chord before the change
        old = out[j] if out[j] != new else out[j - 1]
        rn, ro = root(new), root(old)
        if "N" in (new, old) or rn is None or ro is None or rn == ro:
            continue
        start, early, before = bass(j, 0, 0.25), bass(j, 0, 0.4), bass(j - 1, 0.75, 1.0)
        st = beats[j + 1] - beats[j]
        if (out[j] != new and int(start.argmax()) == rn and early[rn] >= TIMING_BASS_OVER * early[ro]
                and int(before.argmax()) != rn):
            out[j] = new
            counts["bass earlier"] += 1
            locked.add(j)
        elif (out[j] == new and not strong(j) and strong(j + 1) and int(start.argmax()) != rn
              and _chord_fit(feats, beats[j], beats[j] + 0.4 * st, new)
              < _chord_fit(feats, beats[j], beats[j] + 0.4 * st, old)
              and (int(bass(j, 0.5, 1.0).argmax()) == rn or int(bass(j + 1, 0, 0.25).argmax()) == rn)):
            out[j] = old
            counts["bass later"] += 1
            locked.add(j)
            pushed.add(j + 1)

    bars = {}
    for k in range(len(downbeats) - 1):
        key = tuple(out[downbeats[k]:downbeats[k + 1]])
        bars[key] = bars.get(key, 0) + 1
    for j, f, new in changes():
        if not (REPEAT_LO <= f < REPEAT_HI) or j in locked or j not in bar_of or not strong(j):
            continue
        if out[j + 1] != new or out[j] == new or "N" in (new, out[j]):
            continue
        d, e = bar_of[j]
        alt = out[d:e]
        alt[j - d] = new
        if bars.get(tuple(out[d:e]), 0) <= 1 and bars.get(tuple(alt), 0) >= REPEAT_MIN:
            out[j] = new
            counts["repeats"] += 1

    # 4. Pushes. Play along: a chord that arrives on the "and" shows on the beat after it, marked
    #    as pushed (the app draws ↶). A change is a push when the old chord holds the first half of
    #    the beat before and the new one clearly sounds in its second half (and the new root isn't
    #    already in the bass on that beat). The same change at the same place in the bar votes, so a
    #    riff reads the same every time. Changes moved by rule 2 are pushes by definition.
    for c in range(2, len(out) - 2):
        old, new = out[c - 1], out[c]
        if (c in pushed or old == new or "N" in (old, new) or root(old) is None or root(new) is None
                or root(old) == root(new)):
            continue
        model = [s0 for s0, _, lab in segs[1:] if display_name(lab) == new
                 and beats[c - 1] <= s0 < beats[c] + 0.5 * (beats[c + 1] - beats[c])]
        in_before = any(s0 >= beats[c - 1] + 0.25 * (beats[c] - beats[c - 1]) and s0 < beats[c] for s0 in model)
        in_first_half = any(s0 >= beats[c] for s0 in model)
        res = None
        if in_before and _push_halves(beats, feats, c - 1, old, new, root(new)):
            res = c                                  # on the "and" before beat c
        elif out[c + 1] == new and _push_halves(beats, feats, c, old, new, root(new)):
            res = c + 1                              # shown on c, but really on the "and" after it
        would = c + 1 if in_first_half and not in_before else c
        votes.setdefault((old, new, pos.get(res or would, -1)), []).append((c, res, res or would))
    for c in sorted(pushed):  # rule 2's pushes vote too
        votes.setdefault((out[c - 1], out[c], pos.get(c, -1)), []).append((c, c, c))
    rule2 = set(pushed)
    for items in votes.values():
        share = sum(1 for _, r, _ in items if r) / len(items)
        for c, r, shown in items:
            if c in rule2:
                continue
            if len(items) >= PUSH_VOTE and share <= PUSH_DROP:
                r = None                             # a lone push among many plain ones
            elif r is None and len(items) >= PUSH_VOTE and share >= PUSH_KEEP:
                r = shown                            # a plain one among pushes
            if r:
                if r > c:
                    out[c] = out[c - 1]
                pushed.add(r)
                counts["pushes"] += 1
    return out, sorted(pushed), counts


def _push_halves(beats: np.ndarray, feats: dict, j: int, old: str, new: str, new_root: int) -> bool:
    """Beat j sounds like the old chord in its first half and the new one in its second half."""
    a, b = beats[j], beats[j + 1]
    h = (a + b) / 2
    if (_chord_fit(feats, a, h, old) - _chord_fit(feats, a, h, new) < PUSH_MARGIN
            or _chord_fit(feats, h, b, new) - _chord_fit(feats, h, b, old) < PUSH_MARGIN):
        return False
    sel = (feats["times"] >= a) & (feats["times"] < h)
    return not sel.any() or int(feats["pcs"][:, sel].mean(axis=1).argmax()) != new_root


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


def _bar_lines(grid: np.ndarray, downs: np.ndarray, chords: list[str], meters: np.ndarray,
               extra: np.ndarray | None = None) -> list[int]:
    """Choose the downbeats on a regular beat grid (dynamic programming over the position in the bar).
    meters[i] is the bar length (in grid beats) at beat i; it changes only between sections, where
    a new bar may start from any position at no cost. Bars advance one beat at a time; a bar may
    end a beat or more early, or run one beat long, but only at a cost that a single stray downbeat
    can't pay for, so the phase only moves when several bars of evidence (detected downbeats, chord
    changes, tapped "1"s in `extra`) agree."""
    n = len(grid)
    meters = np.asarray(meters, int)
    step = float(np.median(np.diff(grid)))
    reward = np.zeros(n)
    for d in downs:
        i = int(np.argmin(np.abs(grid - d)))
        if abs(grid[i] - d) < 0.3 * step:
            reward[i] += 1.0
    for i in range(1, n):
        if chords[i] != chords[i - 1]:
            reward[i] += 0.5
    if extra is not None:
        reward += extra
    JUMP = 3.0
    E = int(meters.max())  # positions 0..M-1 of the current meter, plus E = an extra (5th in 4/4) beat
    S = E + 1
    score = np.full((n, S), -np.inf)
    back = np.zeros((n, S), int)
    score[0, :meters[0]] = 0.0
    score[0, 0] = reward[0]
    for i in range(1, n):
        prev, M = score[i - 1], int(meters[i])
        boundary = M != meters[i - 1]
        for pos in range(S):
            cands = [(-np.inf, 0)]
            if pos == 0:
                if boundary:
                    cands += [(prev[q], q) for q in range(S)]        # the new section's first bar
                else:
                    cands.append((prev[M - 1], M - 1))           # normal bar
                    cands.append((prev[E], E))                   # after a long bar
                    cands += [(prev[q] - JUMP, q) for q in range(M - 1)]  # a short bar
            elif pos == E:
                if not boundary:
                    cands.append((prev[M - 1] - JUMP, M - 1))    # a long bar
            elif pos < M:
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


SIG_METER = {"2/4": 2, "3/4": 3, "4/4": 4, "6/8": 6, "9/8": 9, "12/8": 12}
COMPOUND = {"6/8", "9/8", "12/8"}  # grid beats are eighth notes, counted in dotted quarters (3 each)


def _time_sig(meter: int) -> str:
    """Grid beats per bar -> time signature. 6 grid beats are eighth notes (two dotted-quarter beats)."""
    return {v: k for k, v in SIG_METER.items()}.get(meter, f"{meter}/4")


TEMPO_CUT = 0.15         # a lasting tempo change of about 16% or more starts a new section
MIN_SECTION_BEATS = 16   # ... and sections are at least this long
SNAP_HINT_S = 8.0        # a hinted time-signature change this close to a tempo change is put there
HINT_DOWNBEAT = 4.0      # bar-line reward for each tapped "1" (a detected downbeat is worth 1)


def _tempo_cuts(grid: np.ndarray) -> list[float]:
    """Times where the grid's tempo changes for good (the median spacing of the 8 beats after
    differs from the 8 before by TEMPO_CUT or more), at least MIN_SECTION_BEATS apart."""
    iv = np.diff(grid)
    n, W = len(iv), 8
    if n < 2 * MIN_SECTION_BEATS:
        return []
    s = np.zeros(n)
    for i in range(W, n - W + 1):
        s[i] = abs(np.log(np.median(iv[i:i + W]) / np.median(iv[i - W:i])))
    cuts: list[int] = []
    for i in np.argsort(-s):
        if s[i] < TEMPO_CUT:
            break
        if (MIN_SECTION_BEATS <= i <= n - MIN_SECTION_BEATS
                and all(abs(int(i) - c) >= MIN_SECTION_BEATS for c in cuts)):
            cuts.append(int(i))
    return sorted(float(grid[c]) for c in cuts)


def _hint_taps(times, t0: float, t1: float) -> float | None:
    """Median spacing of the taps between t0 and t1 (gaps far from the typical one are dropped),
    or None with fewer than 5 usable gaps."""
    t = np.sort(np.asarray([x for x in times if t0 <= x < t1], float))
    if len(t) < 6:
        return None
    g = np.diff(t)
    g = g[np.abs(np.log(g / np.median(g))) < 0.4]
    return float(np.median(g)) if len(g) >= 5 else None


# Confidence limits: below these, the matching doubt is reported (shown as "?" in the app).
# First guesses; tune them with evaluate.py against the hand-checked songs in eval/truth.tsv.
MIN_STEADY = 0.5        # share of the song where the model's beats are evenly spaced
MIN_LEVEL_SHARE = 0.6   # share of the steady part that is at the chosen beat level (else maybe half/double)
MIN_SPLIT_EVIDENCE = 0.05  # share of the song where the model's faster beats show 2 vs 3 subdivisions
MAX_SPLIT_RATIO = 0.6   # (splits into 3 are always flagged) runner-up / winner of those two; near 1 = coin flip between 4/4 and 6/8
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
              segs: list, hint: dict | None = None) -> tuple[np.ndarray, list[int], dict]:
    """Turn the model's beats and downbeats into a regular grid: (beat times, downbeat indices, check),
    where check holds the time signature and tempo of each section and how sure each guess was.

    The beat model (without its DBN smoothing) flips between the real beat and half, double or
    triple speed for whole sections, and adds the odd stray beat; its downbeats can be steady
    (4 Non Blondes) or very noisy (AC/DC). So: (1) the beat level is the one covering most of
    the song's time, and sections at a multiple of it are folded onto it, while a real tempo
    change is kept and starts a new section; (2) each section's meter comes from the detected
    downbeats in it; (3) bar lines are chosen on that grid by _bar_lines. Beats before `start`
    (e.g. a click before the song) are dropped.

    hint (optional, from a person tapping along in the app; times in the video's seconds):
      taps: times of the beat as they count it (dotted quarters in 6/8), giving the beat level;
      ones: times of bar starts ("1"), strong evidence for the bar lines;
      sigs: [[time, "6/8"], ...] time signatures from that time on (the first one also covers the
            start of its section); a change is put at the nearest tempo change when one is close."""
    beats = np.sort(np.asarray(beats, float))
    beats = beats[(beats >= start - 0.1) & (beats <= end + 0.1)]
    downs = np.sort(np.asarray(downbeats, float))
    downs = downs[(downs >= start - 0.1) & (downs <= end + 0.1)]
    if len(beats) < 8:
        idx = [int(np.argmin(np.abs(beats - d))) for d in downs] if len(beats) else []
        return beats, idx, {"timeSig": "4/4", "bpm": song_bpm(beats, "4/4"),
                            "sections": [{"beat": 0, "timeSig": "4/4", "bpm": song_bpm(beats, "4/4")}],
                            "doubts": ["unsteady"]}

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

    def build(levels: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Grid with each window's beats folded (x1/3 .. x3) onto that window's target level."""
        fold = np.array([min((1 / 3, 1 / 2, 1, 2, 3), key=lambda c: abs(np.log(L * c / lv)))
                         for L, lv in zip(local, levels)])
        target = local * fold
        # Unsteady windows: carry the tempo over from the steady ones on either side.
        target = np.interp(mid, mid[steady], target[steady])
        # Smooth the target a little so one odd window can't jolt the grid.
        tgt = np.array([np.median(target[np.abs(mid - t) < 4]) for t in mid])

        def period(t: float) -> float:
            return float(tgt[min(int(np.searchsorted(mid, t)), len(tgt) - 1)])
        return _track(beats, period, start, end), fold

    def per_window(cuts: list[float], lv: list[float]) -> np.ndarray:
        return np.asarray(lv, float)[np.searchsorted(cuts, mid, side="right")]

    def section_steps(grid: np.ndarray, cuts: list[float]) -> list[float]:
        k = np.searchsorted(cuts, grid[:-1], side="right")
        gi = np.diff(grid)
        return [float(np.median(gi[k == j])) if (k == j).any() else ref for j in range(len(cuts) + 1)]

    # 1. One level for the whole song; then sections where the tempo really changes.
    grid, fold = build(np.full(len(mid), ref))
    cuts = _tempo_cuts(grid)
    if cuts:
        # Each section keeps its own tempo. A section that only differs from its neighbour by the
        # fold choice (its model beats were folded x2 where x3 would match, or the other way round:
        # a 3/2 ratio) is the same music, so it takes the neighbour's level and the cut goes away.
        lv = section_steps(grid, cuts)
        wsec = np.searchsorted(cuts, mid, side="right")
        for j in range(len(lv)):
            if not (wsec == j).any() or np.median(fold[wsec == j]) == 1:
                continue
            for nb in (j - 1, j + 1):
                if 0 <= nb < len(lv) and min(abs(np.log(lv[j] / lv[nb] / r)) for r in (1.5, 2 / 3)) < 0.06:
                    lv[j] = lv[nb]
                    break
        grid, fold = build(per_window(cuts, lv))
        cuts = _tempo_cuts(grid)

    # 2. The hint's time-signature changes become section cuts too (snapped to a nearby tempo change).
    hint = hint or {}
    marks: list[list] = []  # [time from which it applies, sig]
    for t, sig in sorted((float(t), s) for t, s in hint.get("sigs") or [] if s in SIG_METER):
        if marks and sig == marks[-1][1]:
            continue
        if not marks:  # the first one also covers the start of its section
            marks.append([max([-np.inf] + [c for c in cuts if c <= t]), sig])
            continue
        near = [c for c in cuts if abs(c - t) <= SNAP_HINT_S]
        at = min(near, key=lambda c: abs(c - t)) if near else t
        if not near:
            cuts = sorted(cuts + [at])
        marks.append([at, sig])

    bounds = [-np.inf] + cuts + [np.inf]
    nsec = len(cuts) + 1
    steps = section_steps(grid, cuts)
    taps = hint.get("taps") or []
    lv = list(steps) if len(cuts) else [ref]
    base = list(lv)  # level before any split, for the level-share check
    hinted: list[str | None] = []
    meters: list[int] = []
    agrees: list[float] = []
    splits: list[dict | None] = []
    for j in range(nsec):
        t0, t1 = bounds[j], bounds[j + 1]
        sig = None
        for at, s in marks:
            if at <= (max(t0, grid[0]) + min(t1, grid[-1])) / 2:
                sig = s
        hinted.append(sig)
        tap = _hint_taps(taps, t0, t1)
        if sig or tap:
            # The person's count: taps are the counted beat (a dotted quarter in compound time).
            if tap:
                lv[j] = tap / 3 if sig in COMPOUND else tap
            elif sig in COMPOUND and steps[j] > 0.3:
                lv[j] = steps[j] / 3  # the grid is at the dotted-quarter level; go to eighths
            base[j] = lv[j]
        meters.append(0)
        agrees.append(1.0)
        splits.append(None)
        if sig:
            continue
        sel = (grid >= t0) & (grid < t1)
        if sel.sum() < 8:
            continue
        step = float(np.median(np.diff(grid[sel])))
        m, _ = _meter(grid[sel], downs[(downs >= t0) & (downs < t1)], step)
        if m == 2 and step > 0.6 and not tap:
            # 2 slow beats a bar: the real beat is faster. Split each beat in two (2/4, 4/4), or in
            # three when the music is compound (6/8, e.g. a slow doo-wop or waltz feel). The model's
            # own faster sections tell which: it plays beats at a third or a half of the slow one.
            insec = steady & (mid >= t0) & (mid < t1)

            def share(div: int) -> float:
                return float(iv[insec & (np.abs(np.log(local * div / lv[j])) < 0.15)].sum())
            s2, s3 = share(2), share(3)
            by = 3 if s3 > s2 else 2
            span = float(iv[(mid >= t0) & (mid < t1)].sum())
            splits[j] = {"by": by, "share2": round(s2 / span, 3), "share3": round(s3 / span, 3)}
            lv[j] /= by

    if lv != steps or not cuts:
        grid, _ = build(per_window(cuts, lv))

    # 3. Each section's meter on the final grid.
    sec_of_beat = np.searchsorted(cuts, grid, side="right")
    for j in range(nsec):
        if hinted[j]:
            meters[j] = SIG_METER[hinted[j]]
            continue
        sel = sec_of_beat == j
        if sel.sum() < 8:
            meters[j] = 4
            continue
        t0, t1 = bounds[j], bounds[j + 1]
        step = float(np.median(np.diff(grid[sel])))
        m, agrees[j] = _meter(grid[sel], downs[(downs >= t0) & (downs < t1)], step)
        while m >= 8 and m % 2 == 0:
            m //= 2
        meters[j] = 4 if m < 3 else m

    chords = chords_per_beat(grid, segs, end)
    step = float(np.median(np.diff(grid)))
    extra = np.zeros(len(grid))
    for t in hint.get("ones") or []:
        i = int(np.argmin(np.abs(grid - float(t))))
        if abs(grid[i] - float(t)) < 0.35 * step:
            extra[i] += HINT_DOWNBEAT
    bars = _bar_lines(grid, downs, chords, np.asarray(meters)[sec_of_beat],
                      extra if extra.any() else None)

    # Sections for the app: where each starts (its first bar line), its time signature and tempo.
    sections = []
    for j in range(nsec):
        idx = np.flatnonzero(sec_of_beat == j)
        if len(idx) < 2:
            continue
        first = next((b for b in bars if b >= idx[0]), int(idx[0])) if j else 0
        sig = _time_sig(meters[j])
        bpm = song_bpm(grid[idx], sig)
        secs = float(grid[idx[-1]] - grid[idx[0]])
        if sections and sections[-1]["timeSig"] == sig and abs(np.log(bpm / sections[-1]["bpm"])) < 0.08:
            sections[-1]["_secs"] += secs  # same as the one before: no visible change, so merge
            continue
        sections.append({"beat": int(first), "timeSig": sig, "bpm": bpm, "hint": bool(hinted[j]), "_secs": secs})
    main = max(sections, key=lambda s: s["_secs"])  # the song's headline time signature and tempo
    for s in sections:
        s.pop("_secs")
        if not s["hint"]:
            s.pop("hint")

    # Share of the model's downbeats (those near a grid beat) that the chosen bar lines kept.
    near = [int(np.argmin(np.abs(grid - d))) for d in downs if np.abs(grid - d).min() < 0.3 * step]
    bar_set = set(bars)
    bar_fit = sum(i in bar_set for i in near) / len(near) if near else 0.0

    # How much of the steady, un-hinted part is at its section's chosen level. Low when the model
    # spends long stretches at double or half speed, so the level choice could have gone the other way.
    wsec = np.searchsorted(cuts, mid, side="right")
    free = steady & np.array([not hinted[j] for j in wsec])
    wbase = np.asarray(base)[wsec]
    level_share = float(iv[free & (np.abs(np.log(local / wbase)) < 0.15)].sum() / iv[free].sum()) if free.any() else 1.0
    span = np.array([float(iv[wsec == j].sum()) for j in range(nsec)])
    unhinted = np.array([not h for h in hinted])
    meter_agree = float((np.asarray(agrees) * span)[unhinted].sum() / span[unhinted].sum()) if unhinted.any() else 1.0

    doubts = []
    if steady_share < MIN_STEADY:
        doubts.append("unsteady")
    if level_share < MIN_LEVEL_SHARE:
        doubts.append("level")
    for j, sp in enumerate(splits):
        hi, lo = (max(sp["share2"], sp["share3"]), min(sp["share2"], sp["share3"])) if sp else (0, 0)
        # Splitting into 3 is always doubtful: a swung or shuffled 4/4 has the same triplet
        # subdivisions as 6/8, and only the bar length (which the model often halves) tells them apart.
        if sp and span[j] >= 0.25 * span.sum() and (sp["by"] == 3 or hi < MIN_SPLIT_EVIDENCE
                                                     or lo > MAX_SPLIT_RATIO * hi):
            doubts.append("split")
            break
    if meter_agree < MIN_METER_AGREE:
        doubts.append("meter")
    if bar_fit < MIN_BAR_FIT:
        doubts.append("bars")
    check = {
        "timeSig": main["timeSig"],
        "bpm": main["bpm"],
        "sections": sections,
        "steady": round(steady_share, 3),
        "levelShare": round(level_share, 3),
        "meterAgree": round(meter_agree, 3),
        "barFit": round(bar_fit, 3),
        "split": next((s for s in splits if s), None),
        "hinted": bool(marks or taps or hint.get("ones")),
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


def grid_from_raw(raw: dict, hint: dict | None = None) -> tuple[np.ndarray, list[int], list[str], dict]:
    """The grid steps after the models: (beat times, downbeat indices, chord per beat, check)."""
    segs = [tuple(s) for s in raw["segs"]]
    beats, down_idx, check = beat_grid(np.array(raw["beats"]), np.array(raw["downbeats"]),
                                       raw["start"], raw["end"], segs, hint)
    chords = chords_per_beat(beats, segs, raw["duration"] or segs[-1][1])
    return beats, down_idx, chords, check


HINT_BREAK_S = 2.5  # taps further apart than this are separate stretches (as in the app's tap panel)


def merge_hints(hints: list[dict]) -> dict | None:
    """Combine a song's tap hints, oldest first, into one (see beat_grid). Each newer hint replaces
    the older taps and 1s over the stretches it tapped (runs of taps without a break), and the older
    time-signature picks within its span (first to last tap or pick, picks 3 s early included);
    everything outside is kept. None when there is nothing."""
    taps: list[float] = []
    ones: list[float] = []
    sigs: list[list] = []
    for h in hints:
        ht = sorted(float(t) for t in h.get("taps") or [])
        ho = sorted(float(t) for t in h.get("ones") or [])
        hs = sorted([float(t), s] for t, s in h.get("sigs") or [])
        runs: list[list[float]] = []
        for t in sorted(ht + ho):
            if runs and t - runs[-1][1] <= HINT_BREAK_S:
                runs[-1][1] = t
            else:
                runs.append([t, t])

        def tapped(t: float) -> bool:
            return any(a - 0.1 <= t <= b + 0.3 for a, b in runs)
        taps = [t for t in taps if not tapped(t)] + ht
        ones = [t for t in ones if not tapped(t)] + ho
        times = ht + ho + [t for t, _ in hs]
        if hs:
            lo, hi = min(times), max(times)
            sigs = [m for m in sigs if not lo - 3 <= m[0] <= hi] + hs
    if not (taps or ones or sigs):
        return None
    return {"taps": sorted(taps), "ones": sorted(ones), "sigs": sorted(sigs)}


def song_hint(vid: str) -> dict | None:
    """The song's tap hints sent from the app, combined (see merge_hints, beat_grid), or None."""
    from stomper_api import get_hints
    try:
        return merge_hints(get_hints(vid))
    except (Exception, SystemExit) as e:  # no hint is fine: analyse without one
        print(f"[{vid}] hint lookup failed: {_why(e)}")
        return None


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
        hint = song_hint(vid)
        beats, down_idx, chords, check = grid_from_raw(raw, hint)
        doubts = ", ".join(DOUBT_TEXT[d] for d in check["doubts"]) or "none"
        parts = " | ".join(f"{s['timeSig']} {s['bpm']} bpm from {beats[s['beat']]:.0f}s" for s in check["sections"])
        print(f"[{vid}] {len(beats)} beats, {len(down_idx)} bars (music {raw['start']:.1f}-{raw['end']:.1f}s); "
              f"{parts}{' (tap hint used)' if hint else ''}; doubts: {doubts}")
        print(f"[{vid}] timing chord changes and detecting bass notes ...")
        feats = audio_features(wav)
        all_44 = all(s["timeSig"] == "4/4" for s in check["sections"])
        chords, pushed, moved = chord_timing(beats, down_idx, chords, raw["segs"], feats, "4/4" if all_44 else "other")
        print(f"[{vid}] chord timing: " + (", ".join(f"{n} {k}" for k, n in moved.items() if n) or "no changes")
              + ("" if all_44 else " (not 4/4: left as detected)"))
        bass = detect_bass(feats, beats, chords)
    finally:
        shutil.rmtree(work, ignore_errors=True)

    bpm = check["bpm"]
    lyr = fetch_lyrics(artist, track, duration)
    print(f"[{vid}] lyrics: {'found' if lyr else 'not found'}")

    song = {
        "id": vid, "title": track, "artist": artist, "duration": duration, "bpm": bpm,
        "beats": [round(float(b), 3) for b in beats],
        "downbeats": down_idx,
        "timeSig": check["timeSig"],  # and bpm: those of the longest section
        # Where the time signature or tempo changes: [{beat (index of its first bar line), timeSig, bpm, hint?}]
        "sections": check["sections"],
        # How sure the beat grid is; "doubts" lists what may be wrong (see DOUBT_TEXT, evaluate.py)
        "gridCheck": {k: v for k, v in check.items() if k not in ("timeSig", "bpm", "sections")},
        "chords": chords,
        # Beats whose chord really arrives on the "and" half a beat before (the app marks them ↶)
        "pushed": pushed,
        # bass pitch class (0=C .. 11=B) per beat when the chord is an inversion (e.g. C/E), else -1
        "bass": bass,
        # Lyrics are not stored (the repo is public); the page fetches them live from LRCLIB.
        "lyricsFound": bool(lyr),
        "analysedAt": time.strftime("%Y-%m-%d %H:%M"),
        "models": {"beats": "Beat This! final0", "chords": "BTC large-vocabulary + play-along timing", "bass": "bass-register CQT"},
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
            if s.get("analysed"):  # queued again by a tap hint: keep the library's title and artist
                analyse(s["id"], s.get("title") or None, s.get("artist") or None)
            else:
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
