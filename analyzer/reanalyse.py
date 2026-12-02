"""Re-analyse songs already in the Stomper library, keeping their stored title and artist.

Usage:  .venv\\Scripts\\python.exe reanalyse.py <videoId> [...]
        .venv\\Scripts\\python.exe reanalyse.py --all

Use it after the analyser improves (e.g. the beat grid). --all goes through the whole library and is
resumable: finished ids go to batch\\reanalyse.done (git-ignored) and are skipped next time.
Delete that file to start a fresh pass.
"""
import argparse
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import analyze  # noqa: E402
from stomper_api import list_songs  # noqa: E402

PAUSE_S = 15  # be gentle with YouTube between downloads
DONE = HERE / "batch" / "reanalyse.done"

if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ids", nargs="*", help="video ids to redo")
    ap.add_argument("--all", action="store_true", help="redo every song in the library (resumable)")
    a = ap.parse_args()
    if not a.ids and not a.all:
        ap.error("give video ids or --all")
    library = {s["id"]: s for s in list_songs()}
    done = set(DONE.read_text().split()) if a.all and DONE.exists() else set()
    todo = [i for i in library if i not in done] if a.all else a.ids
    failed = []
    for n, vid in enumerate(todo, 1):
        s = library.get(vid)
        if not s:
            print(f"[{vid}] not in the library, skipped")
            continue
        print(f"--- {n}/{len(todo)}: {s['artist']} - {s['title']}")
        try:
            analyze.analyse(vid, s["title"], s["artist"])
            if a.all:
                DONE.parent.mkdir(exist_ok=True)
                with DONE.open("a") as f:
                    f.write(vid + "\n")
        except (Exception, SystemExit) as e:  # keep going; report at the end
            print(f"[{vid}] FAILED: {e}")
            failed.append(vid)
        if n < len(todo):
            time.sleep(PAUSE_S)
    if failed:
        print("Failed:", " ".join(failed))
