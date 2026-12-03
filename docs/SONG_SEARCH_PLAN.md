# Plan: search, play and queue songs for chords

Status: **Phases 1 and 2 built** (2 Dec 2026). Phase 3 (Android Share menu) not started.

**Goal:** anyone can find a song (paste a link, or search YouTube) and play it with lyrics straight away. Connected users can queue a song for chords. Every run of the analyzer works through the queue. Admins see the queue in the account modal.

**Why not embed YouTube Music?** `music.youtube.com` and YouTube's search pages refuse to load in another site's frame, so the results list is drawn by Stomper from the YouTube Data API.

---

## Phase 1: the queue

1. **Database:** table `stomper.requests` with `song_id` (primary key), `title`, `artist`, `requested_by` (links to `stomper.accounts`), `requested_at`, `status` (`queued` or `failed`), `error`, `attempts`. RLS is on with no policies, so it's only reachable through `stomper-api`.
2. **Server (`stomper-api`):**

   | Action | Who | What |
   |---|---|---|
   | `requestSong { token, id, title?, artist? }` | connected users | Queues the song. Does nothing if it's already analysed or queued; sets a `failed` entry back to `queued`. |
   | `listQueue { token }` | admins | Queued and failed songs, with who asked and when |
   | `removeRequest { token, id }` | admins | Removes an entry |
   | `queue { key }` | analyzer | Songs waiting, oldest first |
   | `queueFailed { key, id, error }` | analyzer | Marks an entry `failed` and adds 1 to `attempts` |

   - `save` deletes the song's queue entry in the same transaction.
   - `list` also returns `queued: [{ id, title, artist, status }]`. The app uses this for the library's "chords pending" tag and for the banner, so there's no separate status call.
3. **Analyzer:** every run processes the queue.
   - `analyze.bat` with no arguments works through the queue. `analyze.bat <links>` does those songs first, then the queue.
   - `--no-queue` analyses only the songs named. `--file` mode never touches the queue.
   - If a song fails, it's marked `failed` with the error and the run moves on. A summary at the end lists done, failed and left.
4. **Player banner:** the PC command line and its Copy button go. The banner text depends on the situation:

   | Situation | Banner |
   |---|---|
   | Link pasted by a connected user | Auto-queued: "This song is queued for the analyzer. Play it with lyrics now and check back later for chords." |
   | Song already queued | The same queued message |
   | Not queued, connected user (opened from search, a shared link or a bookmark) | The not-analysed note with a **Queue for chords** button |
   | Not queued, guest | "Register and connect to queue it for chords." The words "Register and connect" open Connect. |
   | Analysis failed | "The analyzer couldn't process this song." Connected users also get a **Try again** button. |

5. **Song Library:** queued songs are listed with a "chords pending" tag (or "failed").
6. **Account modal (admins):** a **Queued songs** section above "Invite a new user". Each row shows the title and artist, then "asked by <handle> · <when>". Failed rows show the error in amber. Every row has **Remove**; failed rows also have **Retry**.

## Phase 2: search in Add New Song

7. **Google Cloud (you, once):** turn on YouTube Data API v3, create a key restricted to that API, and store it as the Supabase secret `YOUTUBE_API_KEY`.
8. **Server, `searchSongs { q }`:** open to anyone.
   - It calls `search.list` (Music category, embeddable videos only), then `videos.list` to add each song's length and drop videos that can't play in Ireland.
   - Each result is marked `analysed`, `queued` or neither.
   - Quota (about 100 searches a day for free): queries must be 2–100 characters, identical queries are cached for 1 hour, and a friendly message shows when the quota runs out.
9. **Modal UI:** the paste row stays. Below it are an "or" divider, a **Search YouTube** field and a scrolling results list. Each row shows a thumbnail, the title, the channel and the length, with a badge: ✓ analysed, ⏳ queued, **+** otherwise.
   - Tap the row: the song plays.
   - Tap **+** as a connected user: the song is queued, the badge turns to ⏳, a brief message confirms it, and the modal stays open.
   - Tap **+** as a guest: a brief message says "Register and connect to add songs to Stomper".
   - A link pasted into the search field opens the song using the paste rules.

## Phase 3: Android Share menu

10. Add `share_target` to `manifest.json`. At startup the app reads `?url=` or `?text=`, opens the song using the paste rules, then removes the query string.

## Throughout
- Help catalog entries for every new control. Remove `player.copyCmd`.
- README, ADDING_SONGS and DESKTOP_WORKER_PLAN Part 3: the queue lives in Supabase. The later desktop worker just runs `analyze.bat` on a timer.
- Test the guest and connected flows, the analyzer with an empty, mixed and failing queue, the admin controls, and a narrow phone layout.

## Assumptions
- Pasting a link auto-queues the song (connected users). Tapping a search result only plays it; **+** or the banner button queues it.
- Guests can see and play "chords pending" songs.
- There's no per-user cap on queued songs. A cap (say, 20 waiting) is easy to add.
