"""Score the beat grid against hand-checked songs, without re-running the models.

Usage:  .venv\\Scripts\\python.exe evaluate.py             score the songs in eval\\truth.tsv
        .venv\\Scripts\\python.exe evaluate.py --fetch     first run the models for truth songs not cached yet
        .venv\\Scripts\\python.exe evaluate.py --doubts    list every cached song the grid is unsure about
        .venv\\Scripts\\python.exe evaluate.py --template  add library songs missing from truth.tsv (blank)
        .venv\\Scripts\\python.exe evaluate.py --import-hints  fill blank rows from tap hints sent in the app

Scores are for the analyser on its own: tap hints are not used when scoring.

The models' raw output for each song is cached in cache\\<videoId>.json (git-ignored) whenever a song
is analysed, so changing beat_grid in analyze.py and re-scoring takes seconds. Each run is compared
with the previous one (eval\\last-run.json, git-ignored), so a change that breaks a song shows up.

eval\\truth.tsv: one song per line, tab-separated, '#' lines are comments. Fill bpm and timeSig from
a human source (sheet music first page, Songsterr, Hooktheory), not from BPM databases, which have
the same double/half-tempo and 6/8 mistakes as the analyser. Blank values are not scored.
  bpm        as a player counts it: quarter notes in x/4, dotted quarters in 6/8 and 12/8
  timeSig    4/4, 3/4, 6/8, 12/8 ... When it changes, list each change with its time in the YouTube
             video: "6/8 4/4@1:26" = 6/8 from the start, 4/4 from 1:26. Each section is scored on
             the bar length the grid uses there.
  downbeats  optional: times (s, space-separated) of a few bars' "1" in the YouTube video
"""
import argparse
import csv
import json
import math
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import analyze  # noqa: E402

TRUTH = HERE / "eval" / "truth.tsv"
LAST = HERE / "eval" / "last-run.json"
COLS = ["id", "artist", "title", "bpm", "timeSig", "downbeats", "source", "note"]
BPM_TOL = 0.04  # within 4% counts as right
RATIOS = {2: "x2", 0.5: "x1/2", 1.5: "x3/2", 2 / 3: "x2/3", 3: "x3", 1 / 3: "x1/3", 4 / 3: "x4/3", 0.75: "x3/4"}
PAUSE_S = 15  # between YouTube downloads with --fetch


def read_truth() -> list[dict]:
    if not TRUTH.exists():
        return []
    lines = [ln for ln in TRUTH.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.startswith("#")]
    rows = list(csv.DictReader(lines, delimiter="\t"))
    return [{k: (r.get(k) or "").strip() for k in COLS} for r in rows]


def bpm_verdict(got: float | None, want: float) -> str:
    if not got:
        return "none"
    r = got / want
    if abs(math.log(r)) < math.log(1 + BPM_TOL):
        return "ok"
    for k, name in RATIOS.items():
        if abs(math.log(r / k)) < math.log(1 + BPM_TOL):
            return name
    return f"off ({r:.2f}x)"


def downbeat_hits(beats, bars: list[int], times: list[float]) -> tuple[int, int]:
    """How many of the given bar starts land on a chosen bar line (nearest grid beat within 0.3 beat)."""
    import numpy as np
    step = float(np.median(np.diff(beats)))
    bar_set, hits = set(bars), 0
    for t in times:
        i = int(np.argmin(np.abs(beats - t)))
        hits += abs(beats[i] - t) < 0.3 * step and i in bar_set  # off the grid altogether is a miss
    return hits, len(times)


def parse_secs(s: str) -> float:
    """'86' or '1:26' -> seconds."""
    m, _, sec = s.rpartition(":")
    return (int(m) * 60 if m else 0) + float(sec)


def sig_sections(spec: str) -> list[tuple[float, str]]:
    """'6/8 4/4@1:26' -> [(0, '6/8'), (86, '4/4')]: a time signature from the start, then changes."""
    out = []
    for part in spec.split():
        sig, _, at = part.partition("@")
        out.append((parse_secs(at) if at else 0.0, sig))
    return out


def section_sigs(beats, bars: list[int], sections: list[tuple[float, str]]) -> list[tuple[str, str]]:
    """Per truth section: (wanted, what the grid's bars there amount to). The grid's time signature
    in a section comes from its most common bar length there, as for the whole song (_time_sig).
    Bars that straddle a change are left out."""
    from collections import Counter
    out = []
    for k, (t0, want) in enumerate(sections):
        t1 = sections[k + 1][0] if k + 1 < len(sections) else float("inf")
        lens = [j - i for i, j in zip(bars[:-1], bars[1:]) if beats[i] >= t0 and beats[j] <= t1]
        got = analyze._time_sig(Counter(lens).most_common(1)[0][0]) if lens else "?"
        out.append((want, got))
    return out


def run_grid(vid: str) -> dict | None:
    raw = analyze.load_raw(vid)
    if not raw:
        return None
    beats, bars, _, check = analyze.grid_from_raw(raw)
    return {"beats": beats, "bars": bars, "check": check, "bpm": check["bpm"]}


def score() -> None:
    truth = checked()
    if not truth:
        raise SystemExit(f"No checked songs in {TRUTH}: fill in bpm / timeSig (see --template).")
    prev = json.loads(LAST.read_text(encoding="utf-8")) if LAST.exists() else {}
    results, missing = {}, []
    caught = missed = alarms = quiet = 0
    print(f"{'song':40} {'bpm':>14} {'time sig':>12} {'bars':>6}  doubts")
    for r in truth:
        g = run_grid(r["id"])
        name = f"{r['artist']} - {r['title']}"[:40]
        if not g:
            missing.append(r["id"])
            continue
        res = {"bpm": g["bpm"], "timeSig": g["check"]["timeSig"], "doubts": g["check"]["doubts"]}
        cells, wrong = [], False
        if r["bpm"]:
            res["bpmVerdict"] = bpm_verdict(g["bpm"], float(r["bpm"]))
            wrong |= res["bpmVerdict"] != "ok"
            cells.append(f"{g['bpm']} {res['bpmVerdict']}")
        else:
            cells.append(f"{g['bpm']} -")
        if r["timeSig"] and len(sig_sections(r["timeSig"])) > 1:  # changes during the song
            secs = section_sigs(g["beats"], g["bars"], sig_sections(r["timeSig"]))
            ok = sum(w == got for w, got in secs)
            res["timeSigOk"] = ok == len(secs)
            res["timeSigSections"] = [f"{got} (want {w})" for w, got in secs]
            wrong |= not res["timeSigOk"]
            cells.append(f"{ok}/{len(secs)} sections")
        elif r["timeSig"]:
            res["timeSigOk"] = g["check"]["timeSig"] == r["timeSig"]
            wrong |= not res["timeSigOk"]
            cells.append(f"{g['check']['timeSig']} {'ok' if res['timeSigOk'] else 'want ' + r['timeSig']}")
        else:
            cells.append(f"{g['check']['timeSig']} -")
        if r["downbeats"]:
            h, n = downbeat_hits(g["beats"], g["bars"], [float(t) for t in r["downbeats"].split()])
            res["bars"] = [h, n]
            wrong |= h < n
            cells.append(f"{h}/{n}")
        else:
            cells.append("-")
        res["wrong"] = wrong
        flagged = bool(res["doubts"])
        caught += wrong and flagged
        missed += wrong and not flagged
        alarms += flagged and not wrong
        quiet += not flagged and not wrong
        was = prev.get(r["id"])
        change = ""
        if was and was.get("wrong") != wrong:
            change = "  << FIXED" if not wrong else "  << BROKEN"
        print(f"{name:40} {cells[0]:>14} {cells[1]:>12} {cells[2]:>6}  {','.join(res['doubts']) or '-'}{change}")
        if not res.get("timeSigOk", True) and "timeSigSections" in res:
            print(f"{'':40}   sections: {', '.join(res['timeSigSections'])}")
        results[r["id"]] = res

    n = len(results)
    if n:
        bpm_ok = sum(v.get("bpmVerdict") == "ok" for v in results.values())
        bpm_n = sum("bpmVerdict" in v for v in results.values())
        ts_ok = sum(v.get("timeSigOk") is True for v in results.values())
        ts_n = sum("timeSigOk" in v for v in results.values())
        print(f"\n{n} songs scored. BPM right {bpm_ok}/{bpm_n}, time signature right {ts_ok}/{ts_n}, "
              f"all right {sum(not v['wrong'] for v in results.values())}/{n}.")
        print(f"Doubts: wrong songs flagged {caught}/{caught + missed}; "
              f"right songs flagged anyway {alarms}/{alarms + quiet}.")
        if prev:
            was_right = sum(not v["wrong"] for k, v in prev.items() if k in results)
            print(f"Previous run (same songs): all right {was_right}/{sum(k in results for k in prev)}.")
    if missing:
        print(f"\nNot cached yet ({len(missing)}): {' '.join(missing)}\n"
              f"Run evaluate.py --fetch (runs the models only) or reanalyse.py with those ids.")
    LAST.parent.mkdir(exist_ok=True)
    LAST.write_text(json.dumps(results, indent=1), encoding="utf-8")


def checked() -> list[dict]:
    """Truth rows with at least one hand-checked value."""
    return [r for r in read_truth() if r["bpm"] or r["timeSig"] or r["downbeats"]]


def fetch() -> None:
    todo = [r["id"] for r in checked() if not analyze.load_raw(r["id"])]
    print(f"{len(todo)} checked song(s) to run through the models.")
    for n, vid in enumerate(todo, 1):
        try:
            analyze.fetch_raw(vid)
        except (Exception, SystemExit) as e:  # keep going
            print(f"[{vid}] FAILED: {analyze._why(e)}")
        if n < len(todo):
            time.sleep(PAUSE_S)


def library_names() -> dict[str, dict]:
    from stomper_api import list_songs
    try:
        return {s["id"]: s for s in list_songs()}
    except Exception as e:  # noqa: BLE001 - names are only for display
        print(f"(library list failed: {e})")
        return {}


def doubts() -> None:
    names = library_names()
    rows = []
    for p in sorted(analyze.CACHE_DIR.glob("*.json")):
        g = run_grid(p.stem)
        c = g["check"]
        if c["doubts"]:
            s = names.get(p.stem, {})
            rows.append((len(c["doubts"]), p.stem, f"{s.get('artist', '?')} - {s.get('title', '?')}"[:40], g["bpm"], c))
    rows.sort(key=lambda x: -x[0])
    for _, vid, name, bpm, c in rows:
        print(f"{vid}  {name:40} {bpm:>6} {c['timeSig']:>5}  steady {c['steady']:.2f} level {c['levelShare']:.2f} "
              f"meter {c['meterAgree']:.2f} bars {c['barFit']:.2f}  {','.join(c['doubts'])}")
    print(f"\n{len(rows)} cached song(s) with doubts. Checking these by hand and adding them to "
          f"eval/truth.tsv is the quickest way to tune the limits in analyze.py.")


def fmt_secs(t: float) -> str:
    s = max(0, round(t))
    return f"{s // 60}:{s % 60:02d}"


def import_hints() -> None:
    """Tap hints people sent in the app are hand-checked answers too: fill in the time signature
    (and the tempo, from the taps, when the time signature doesn't change) of rows still blank."""
    from stomper_api import all_hints
    hints: dict[str, dict] = {}
    for r in all_hints():  # oldest first: combine each song's hints; the newest gives the source
        hints.setdefault(r["id"], {"rows": []})["rows"].append(r)
    for vid, h in hints.items():
        h.update(h["rows"][-1], hint=analyze.merge_hints([r["hint"] for r in h["rows"]]) or {})
    lines = TRUTH.read_text(encoding="utf-8").splitlines()
    n = 0
    for k, ln in enumerate(lines):
        if ln.startswith("#") or not ln.strip():
            continue
        f = (ln.split("\t") + [""] * len(COLS))[:len(COLS)]
        h = hints.get(f[0])
        if not h or f[3] or f[4]:
            continue
        sigs: list[tuple[float, str]] = []
        for t, sig in sorted(h["hint"].get("sigs") or []):
            if not sigs or sig != sigs[-1][1]:
                sigs.append((t, sig))
        if sigs:
            f[4] = " ".join([sigs[0][1]] + [f"{sig}@{fmt_secs(t)}" for t, sig in sigs[1:]])
        taps = sorted(h["hint"].get("taps") or [])
        if len(taps) >= 8 and len(sigs) <= 1:
            gaps = [b - a for a, b in zip(taps, taps[1:])]
            g = sorted(gaps)[len(gaps) // 2]
            good = [x for x in gaps if abs(math.log(x / g)) < 0.4]
            f[3] = f"{60 / (sum(good) / len(good)):.1f}"
        if f[3] or f[4]:
            f[6] = f"tap hint ({h.get('handle') or '?'}, {str(h.get('created_at'))[:10]})"
            lines[k] = "\t".join(f)
            n += 1
    TRUTH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Filled {n} row(s) from {len(hints)} tap hint(s).")


def template() -> None:
    have = {r["id"] for r in read_truth()}
    new = [s for s in library_names().values() if s["id"] not in have]
    TRUTH.parent.mkdir(exist_ok=True)
    fresh = not TRUTH.exists()
    with TRUTH.open("a", encoding="utf-8", newline="") as f:
        if fresh:
            f.write("# Hand-checked tempo and meter (see evaluate.py). Tab-separated; blank = not checked.\n")
            f.write("\t".join(COLS) + "\n")
        for s in new:
            f.write("\t".join([s["id"], s["artist"], s["title"], "", "", "", "", ""]) + "\n")
    print(f"Added {len(new)} song(s) to {TRUTH}.")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--fetch", action="store_true", help="run the models for truth songs not cached, then score")
    g.add_argument("--doubts", action="store_true", help="list cached songs the grid is unsure about")
    g.add_argument("--template", action="store_true", help="add library songs missing from truth.tsv")
    g.add_argument("--import-hints", action="store_true", help="fill blank truth rows from tap hints")
    a = ap.parse_args()
    if a.doubts:
        doubts()
    elif a.template:
        template()
    elif a.import_hints:
        import_hints()
    else:
        if a.fetch:
            fetch()
        score()
