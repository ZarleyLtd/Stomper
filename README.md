# Stomper

A bare-bones Chordify-style demo: a YouTube player, chords on a beat grid, synced lyrics, and a capo setting.

## How it works

- **Phone/web page** (`index.html`): static HTML, CSS and JS with no build step. It plays the song in the YouTube IFrame player and polls the playback time to highlight the current beat, chord and lyric line.
- **Analyser** (`analyzer/analyze.py`, runs on the PC): downloads the audio once with yt-dlp into a temp folder, then runs:
  - **Beat This!** (JKU, ISMIR 2024) for beats and downbeats
  - **BTC** (ISMIR 2019, large vocabulary) for chords, snapped to beats; close-call changes are put on the right beat using when the new chord's root enters the bass, or the song's own repeated bars (4/4 only; `chord_timing` in `analyze.py`)

  It then saves the song to the library and deletes the audio. Lyrics are **not** stored. The page fetches synced lyrics live from **LRCLIB**.
- **Song library** (Supabase): songs live in the `stomper.songs` table on the shared CursorSites **Apps** project. The page reads them through the `stomper-api` Edge Function (`?action=list`, `?action=song&id=`), and the analyser writes through the same function with a write key. Adding a song is just adding data: no commit or push.
- Songs that haven't been analysed still play, with lyrics only. The page looks the lyrics up on LRCLIB from the video title.
- **Song search:** Add New Song can search YouTube (`searchSongs` in `stomper-api`, using the YouTube Data API key in the `YOUTUBE_API_KEY` secret). The free quota allows about 100 searches a day, and identical searches are cached for an hour.
- **Analyzer queue:** connected users queue songs for chords from the app (pasting a link queues it automatically; so does the + next to a search result).
- **Time signature and tempo by section:** the analyser splits a song where its tempo changes and gives each section its own time signature and tempo (`sections` in the song). The line under the controls shows those of the part playing, with a **?** where the analyser was unsure.
- **Fix the beat (tap hint):** the metronome button (left of Loop) opens a panel where a connected user taps along (**Beat** on each counted beat, **1** on each bar's first beat) and picks the time signature, changing it where the song changes. **Send** stores the taps in `stomper.hints` and queues the song again. A song's hints are combined (newer taps win where they overlap; **Clear** starts over). Every later analysis of the song uses them to choose the beat speed, the time signature of each section and where the bars start. See [docs/ADDING_SONGS.md](docs/ADDING_SONGS.md).
- **Android Share menu:** the installed app is a share target (`share_target` in `manifest.json`). Sharing a song from the YouTube or YouTube Music app to Stomper opens it like a pasted link. After this was added, reinstall the app once so Android picks it up. The queue is the `stomper.requests` table, and every run of `analyze.bat` works through it. Admins see it in the account modal.

- **Feedback reports:** admins have a report button (bottom left) that sends a bug or idea with a screenshot and what was on screen. Reports, with their status and replies, are under Account → Reports. Details: [CLAUDE.md](CLAUDE.md).

## Use it

- **Live site:** https://zarleyltd.github.io/Stomper/ (GitHub Pages from `main`).
- **Add a song (on the PC):**
  ```
  analyzer\analyze.bat https://www.youtube.com/watch?v=XXXXXXXXXXX
  ```
  This analyses the song and saves it to the library, then works through the songs queued from the app. Reload the app to see them. Run `analyzer\analyze.bat` with no link to do just the queue, or add `--no-queue` to skip it. Add `--title "…" --artist "…"` to override what YouTube reports, or `--file` to write `songs/<id>.json` locally instead (for testing).
- **Fix or remove a song:** `analyzer\.venv\Scripts\python.exe analyzer\stomper_api.py rename <id> --title "…" --artist "…"`, `… delete <id>`, or `… list`.
- **Add a list of songs:** `analyzer\.venv\Scripts\python.exe analyzer\batch_add.py analyzer\batch\<list>.tsv`. Full guide, options and troubleshooting: [docs/ADDING_SONGS.md](docs/ADDING_SONGS.md).
- **Write key:** `analyzer/.env` (git-ignored) holds `STOMPER_API` and `STOMPER_WRITE_KEY`. The same key is the `STOMPER_WRITE_KEY` secret on the Edge Function. Copy this file to any other PC that runs the analyser.
- **Local testing:** run `start-demo.bat`, then open http://localhost:3000. Open it in a real browser, not an editor preview, or YouTube refuses to play.

## User accounts

Connect-style accounts (the shared `jp-user-account` pattern): a nickname (`handle` in the code and API) and password that work on any device. Guests can still use the whole player.

- **Profile button** (top right): **Connect** for a guest. When connected, it turns amber and opens the account panel (nickname, User/Admin badge, Switch account, Sign out).
- **Account types:** **User** or **Admin**. Admins see extra sections in the account panel:
  - **Invite a new user:** issue a one-time invite code (valid 30 days) for a User or Admin account. It is shown once in a code dialog: **Share invite** sends one message with the link (`index.html?invite=<code>`, which opens Register with the code filled in and says what the invite is for), the code and the steps; **Copy message** where there is no share sheet; **Copy code**; **Copy link**.
  - **Users:** change any other account between User and Admin (not your own, so there is always an admin), and issue a one-time **Reset code** (valid 24 hours) for a forgotten password, after a confirm. The code dialog's **Share code** message links to `index.html?reset=<code>&handle=<nickname>`, which opens Reset password filled in; after **Update password** the person is connected and their other sessions end. If someone else is connected on the phone, both forms say so.
  - **Unused codes:** pending invite and reset codes, with Revoke.
- **Favourites:** the star button (right of Simplify chords) marks the current song as a favourite for the connected user (`stomper.favourites`). The star in the Song Library header shows favourites only. Guests get a brief "Log in to use the Favourite function" from either star.
- **Register:** Connect → "Register with an invite code" → code, nickname (3–20 letters or digits), password.
- **First admin:** issue an admin invite from the PC with the write key, then register with it in the app:
  ```
  analyzer\.venv\Scripts\python.exe analyzer\stomper_api.py invite --admin --label "Me"
  ```
- **Backend:** tables `stomper.accounts`, `stomper.invites`, `stomper.sessions`, `stomper.favourites`; logic in `supabase/functions/stomper-api/accounts.ts`. Passwords are bcrypt; codes and session tokens are stored only as SHA-256 hashes. Client: `assets/js/components/account.js` (session in `localStorage` keys `stomper:sessionToken` and `stomper:account`, `stomper-session-changed` event on change).

## Contextual help

The shared click-to-target help pattern: tap **?** (in the top bar and in every dialog header), then tap any control, and a popover explains what it does. The tap doesn't run the control. Text lives in `assets/js/utils/help-catalog.js`, keyed by the `data-help` attribute on each control. See [docs/UI_CONTEXTUAL_HELP.md](docs/UI_CONTEXTUAL_HELP.md).

## Installable app

This uses the Edison-style installable app pattern: `manifest.json`, `sw.js` (network-first, so the cache is only the offline fallback), and icons in `assets/icons/`. Whenever you add a JS or CSS file to the page, add it to `SHELL` in `sw.js` and bump `CACHE` (for example `stomper-shell-v2`).

## Backend (Supabase)

- Schema migration: `supabase/migrations/`. Apply new ones with the shared-supabase process (never `supabase db push`).
- Edge Function: `supabase/functions/stomper-api/`. Deploy with `supabase functions deploy stomper-api --no-verify-jwt`.
- The schema isn't exposed to PostgREST; only the Edge Function reads and writes it.

## YouTube ads

During an ad, the IFrame player reports `UNSTARTED` (-1) while `getCurrentTime()` runs on the ad's clock. The page treats that as "ad playing": it freezes the chords and lyrics, and it keeps any tapped seek until the song starts. Ads in the middle of a song haven't been tested yet. `StomperDebug()` in the browser console shows the player state.

## First-time analyser setup

The setup is already done on this PC. To set it up again:

```
cd analyzer
python -m venv .venv
.venv\Scripts\pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
.venv\Scripts\pip install beat-this "yt-dlp[default]" librosa imageio-ffmpeg requests pyyaml mir_eval truststore
git clone --depth 1 https://github.com/jayg996/BTC-ISMIR19 vendor/BTC
```

Behind Avast HTTPS scanning, add `--cert "C:\ProgramData\Avast Software\Avast\wscert.pem"` to the pip commands.

## Notes

- Downloading YouTube audio is against YouTube's terms of service. This demo is for personal use only.
- Chord accuracy is roughly Chordify-level: usually right on major and minor chords, weaker on 7ths and extended chords. "Simple chords" reduces every chord to major or minor.
- Settings (capo, lyric offset) are saved per song in the browser.
