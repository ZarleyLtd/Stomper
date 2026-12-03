# Adding and managing songs

Songs live in Supabase (the `stomper.songs` table on the shared Apps project). Adding a song only adds data: there's no commit or push. Reload the app afterwards and the song appears in the Song Library.

Run every command below from the `Stomper` folder on the PC where the analyser is set up. See "First-time analyser setup" in the [README](../README.md).

## Analyse the queue

Connected users queue songs for chords in the app: pasting a link in Add New Song queues it, and the "Queue for chords" button does the same for any song without chords. To analyse everything waiting:

```
analyzer\analyze.bat
```

Every run of `analyze.bat` works through the queue, including runs that name songs (those go first). The queue is re-read after each song, so songs queued during a long run are picked up too. If a song can't be analysed (the download is blocked, the video is gone, and so on), it's marked **failed** with the reason and the run carries on. Admins see failed songs in the account modal and can retry or remove them. To see what's waiting from the PC:

```
analyzer\.venv\Scripts\python.exe analyzer\stomper_api.py queue
```

## Add one song

```
analyzer\analyze.bat https://www.youtube.com/watch?v=XXXXXXXXXXX
```

This downloads the audio to a temp folder, then detects the beats, bars, chords and bass notes. It checks LRCLIB for synced lyrics, deletes the audio and saves the song to the library. It takes about 25 seconds on this PC. Then it works through the queue.

Options:

| Option | What it does |
|---|---|
| `--title "Wicked Game" --artist "Chris Isaak"` | Uses these names instead of YouTube's. Use it when the video title is messy, because the lyrics lookup depends on the right names. Works with one song only. |
| `--no-queue` | Analyses only the songs named, and leaves the queue for next time. |
| `--file` | Writes `songs\<id>.json` locally instead of saving it to the library. This is for testing. It never touches the queue. |

You can pass several links at once (`analyze.bat <link1> <link2> …`). They're analysed one after another, using YouTube's names.

**Choosing a video:** pick one that allows embedding, or it won't play in the app. Official audio or "Topic" uploads usually work best. Avoid live, cover and lyric-edit versions, because their timing differs from the analysed audio.

The `<id>` used in the commands below is the 11-character code at the end of the YouTube link (`watch?v=<id>`).

## Fix, remove or list songs

```
analyzer\.venv\Scripts\python.exe analyzer\stomper_api.py list
analyzer\.venv\Scripts\python.exe analyzer\stomper_api.py rename <id> --title "…" --artist "…"
analyzer\.venv\Scripts\python.exe analyzer\stomper_api.py delete <id>
analyzer\.venv\Scripts\python.exe analyzer\stomper_api.py import <song.json> [...]
```

- **rename** changes the name shown in the library and used for the lyrics lookup. Give either or both options.
- **To replace a bad recording:** `delete` it, then run `analyze.bat` with a better link and the `--title`/`--artist` you want.
- **import** saves song files made with `--file`.

## Re-analyse songs after the analyser improves

```
analyzer\.venv\Scripts\python.exe analyzer\reanalyse.py <id> [...]
analyzer\.venv\Scripts\python.exe analyzer\reanalyse.py --all
```

This re-runs the analysis and keeps each song's stored title and artist, and favourites are unaffected. `--all` goes through the whole library at about 40 seconds a song, including the pause between YouTube downloads. It can be resumed: finished songs are listed in `analyzer\batch\reanalyse.done` and skipped next time. Delete that file to start a fresh pass.

## Check tempo and time signature against hand-checked songs

Every analysis saves the models' raw output to `analyzer\cache\<id>.json` (git-ignored). `evaluate.py` re-runs only the beat-grid step on that output, which takes seconds instead of minutes per song, so you can change `beat_grid` in `analyze.py` and see straight away which songs it fixes or breaks.

```
analyzer\.venv\Scripts\python.exe analyzer\evaluate.py             score the songs filled in below
analyzer\.venv\Scripts\python.exe analyzer\evaluate.py --fetch     run the models for checked songs not cached yet, then score
analyzer\.venv\Scripts\python.exe analyzer\evaluate.py --doubts    list cached songs the analyser is unsure about
analyzer\.venv\Scripts\python.exe analyzer\evaluate.py --template  add new library songs to the answers file
analyzer\.venv\Scripts\python.exe analyzer\evaluate.py --import-hints  fill blank rows from tap hints sent in the app
```

The scores are for the analyser on its own: tap hints are never used when scoring, so a song someone has fixed with a hint still shows what the analyser would get without it.

The answers are in `analyzer\eval\truth.tsv`, which has one row per library song. Fill in `bpm` and `timeSig` (when the time signature changes, give each change with its time in the video, for example `6/8 4/4@1:26`), and optionally the times in seconds of a few bars' first beat (`downbeats`), from a source a person has checked: the free first page of the sheet music on Musicnotes or Sheet Music Direct, Songsterr or Hooktheory. Don't use BPM databases such as Tunebat or SongBPM, because they make the same double-or-half-tempo and 6/8 mistakes as the analyser. Write the tempo the way a player counts it: quarter notes in 4/4 and 3/4, dotted quarters in 6/8 and 12/8. Each run is compared with the previous one, and songs that changed are marked `FIXED` or `BROKEN`.

Each analysed song also stores its `timeSig` and a `gridCheck` saying how sure the beat grid is. When a value is below one of the limits defined just above `beat_grid` in `analyze.py`, the song gets a "doubt", and the app shows a **?** after the tempo or the time signature. The limits are first guesses. Use the `Doubts:` line of the evaluation to tune them: ideally every wrong song is flagged and few right songs are. Songs analysed before this change have no cache and no `gridCheck`. `reanalyse.py --all` fills in both.

## Sections and tap hints

The analyser splits a song into sections where its tempo changes for good, and gives each section its own time signature and tempo (`sections` in the song: the beat where each starts, its `timeSig` and `bpm`). The song's top-level `timeSig` and `bpm` are those of the longest section.

From beat timing alone, the analyser can't always tell 6/8 from 2/4, or a swung 4/4 from 6/8 or 12/8. Every split of the beat into threes is therefore flagged as a doubt (**?** in the app). The fix is a tap hint: in the app, a connected user taps the metronome button (left of Loop), plays the song, picks the time signature (and picks again where it changes), and taps **Beat** on each counted beat and **1** on each bar's first beat. **Send** saves the hint (`stomper.hints`) and queues the song again, so the next `analyze.bat` run re-analyses it. A song's hints are combined, oldest first: each newer hint replaces older taps over the stretches it tapped, and older time-signature picks within its span, so different parts can be tapped at different times. Pressing **Clear** in the panel makes the next Send start over, so hints before it are no longer used. Every analysis (`reanalyse.py` included) uses the combined hint:

- the tap speed sets the beat speed of the sections it covers (in 6/8 and 12/8 the taps are dotted quarters, so the grid is a third of that);
- a picked time signature sets the bar length of its section, and the first one also covers the start of its section. A change is moved to a tempo change within 8 seconds, otherwise it starts a new section there;
- each tapped **1** strongly pulls a bar line onto the nearest beat.

The beats themselves still come from the model, so small slips in the taps don't move them.

While tapping, the panel shows what your taps say (tempo, beats from one **1** to the next with the time signatures that fit, and how steady you are) and the analyser's current reading for the part playing. Missed beats and pauses are left out of the tempo. Going back and tapping a part again replaces your earlier taps over the stretch you re-tap, so the two sets don't mix.

## Add a list of songs (batch)

```
analyzer\.venv\Scripts\python.exe analyzer\batch_add.py analyzer\batch\<list>.tsv
```

The list is a tab-separated file with a header row `Artist<TAB>Title`. Keep lists in `analyzer\batch\`, which git ignores. For each song, the script:

1. Skips the song if the library already has the same artist and title.
2. Searches YouTube for "artist title official audio". It takes the first result that:
   - can be embedded
   - is 1–15 minutes long
   - isn't labelled live, cover, karaoke, lesson or remix
   - includes the song title in the video title
   - names the artist in the title, channel or description
3. Analyses that video using the list's clean title and artist, and saves it to the library.
4. Records the outcome in `<list>.log.tsv`: `added` with the video used, `already in library`, `no suitable video`, or `failed: …` with the reason.

Each song takes about a minute, which includes a 15-second pause between YouTube downloads. Add `--limit N` to stop after N new songs.

The run can be resumed: songs already in the log are skipped. **To retry failures**, delete their lines from the log and run the same command again. For songs logged as `no suitable video`, find a link yourself and add the song with `analyze.bat <link> --title "…" --artist "…"`.

`analyzer\batch\ug-songs.tsv` is the cleaned list of songs from the UG account (373 songs).

## Write key

`analyzer\.env` (git-ignored) holds:

```
STOMPER_API=https://yzyipxvlsoxfphwobfkb.supabase.co/functions/v1/stomper-api
STOMPER_WRITE_KEY=…
```

The key must match the `STOMPER_WRITE_KEY` secret on the `stomper-api` Edge Function, which rejects writes without it. To run the analyser on another PC, copy this file there. Never commit it, because the repo is public.

To change the key, generate a new one, put it in `analyzer\.env`, then run `supabase secrets set --env-file analyzer\.env` from the `Stomper` folder.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `HTTP Error 403: Forbidden` while downloading | YouTube is refusing downloads for a while. Wait and retry. Updating yt-dlp often helps: `analyzer\.venv\Scripts\pip install -U "yt-dlp[default]"`. |
| `Failed to resolve …googlevideo.com` | A network blip. Retry. |
| `stomper-api save: 403 Not allowed` | `analyzer\.env` is missing, or its key doesn't match the function secret. |
| The song is saved but won't play in the app | The video doesn't allow embedding. Delete the song and use another upload. |
| Lyrics show "No synced lyrics found" | LRCLIB has no synced lyrics under that artist and title. Try `rename` with the official names. |
| Chords drift out of time | The video is a different recording (live, remaster, or a different edit). Replace it. |
