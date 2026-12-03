// The analyzer queue (stomper.requests): connected users queue songs for chords, every run of the
// analyzer on the home PC works through it, and saving an analysed song removes its entry.

import { ApiError, requireAdmin, requireSession } from "./accounts.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

function songId(v: unknown) {
  const id = String(v ?? "");
  if (!ID_RE.test(id)) throw new ApiError("Bad song id");
  return id;
}

/** Queued and failed songs, for the public library list (no requester details). */
export async function publicQueue(sql: Sql) {
  return await sql`select song_id as id, title, artist, status from stomper.requests order by requested_at`;
}

/** Connected users: queue a song. Already analysed -> nothing to do; failed -> queued again. */
export async function requestSong(sql: Sql, b: Record<string, unknown>) {
  const me = await requireSession(sql, b.token);
  const id = songId(b.id);
  const done = await sql`select 1 from stomper.songs where id = ${id}`;
  if (done.length) return { status: "analysed" };
  const title = str(b.title, 200), artist = str(b.artist, 200);
  await sql`
    insert into stomper.requests (song_id, title, artist, requested_by)
    values (${id}, ${title}, ${artist}, ${me.accountId}::uuid)
    on conflict (song_id) do update set
      status = 'queued', error = null,
      title = coalesce(nullif(excluded.title, ''), stomper.requests.title),
      artist = coalesce(nullif(excluded.artist, ''), stomper.requests.artist)`;
  return { status: "queued" };
}

/** Admins: the whole queue with who asked. */
export async function listQueue(sql: Sql, b: Record<string, unknown>) {
  await requireAdmin(sql, b.token);
  const rows = await sql`
    select r.song_id, r.title, r.artist, r.requested_at, r.status, r.error, r.attempts, a.handle
    from stomper.requests r left join stomper.accounts a on a.id = r.requested_by
    order by r.requested_at`;
  return {
    queue: rows.map((r: Record<string, unknown>) => ({
      id: r.song_id, title: r.title, artist: r.artist, requestedAt: r.requested_at, status: r.status,
      error: r.error, attempts: r.attempts, handle: r.handle,
    })),
  };
}

/** Admins: drop an entry. */
export async function removeRequest(sql: Sql, b: Record<string, unknown>) {
  await requireAdmin(sql, b.token);
  await sql`delete from stomper.requests where song_id = ${songId(b.id)}`;
  return { ok: true };
}

/** Admins: put a failed entry back in the queue. */
export async function retryRequest(sql: Sql, b: Record<string, unknown>) {
  await requireAdmin(sql, b.token);
  const rows = await sql`
    update stomper.requests set status = 'queued', error = null where song_id = ${songId(b.id)} returning song_id`;
  if (!rows.length) throw new ApiError("Not in the queue", 404);
  return { ok: true };
}

/** Analyzer (write key): songs waiting, oldest first. `analysed` = already in the library (queued
 *  again by a tap hint): the analyzer keeps its stored title and artist. */
export async function pending(sql: Sql) {
  const rows = await sql`
    select r.song_id as id, coalesce(s.title, r.title) as title, coalesce(s.artist, r.artist) as artist,
           (s.id is not null) as analysed
    from stomper.requests r left join stomper.songs s on s.id = r.song_id
    where r.status = 'queued' order by r.requested_at`;
  return { queue: rows };
}

/** Analyzer (write key): the song couldn't be analysed. */
export async function markFailed(sql: Sql, b: Record<string, unknown>) {
  await sql`
    update stomper.requests set status = 'failed', error = ${str(b.error, 500)}, attempts = attempts + 1
    where song_id = ${songId(b.id)}`;
  return { ok: true };
}

// ---------------------------------------------------------------- tap hints (stomper.hints)
const SIGS = new Set(["2/4", "3/4", "4/4", "6/8", "9/8", "12/8"]);

function times(v: unknown, max: number, limit: number): number[] {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > max) throw new ApiError("Bad hint");
  return v.map((t) => {
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0 || n > limit) throw new ApiError("Bad hint");
    return Math.round(n * 1000) / 1000;
  });
}

/** Connected users: a tap hint for an analysed song ({ taps, ones, sigs } in the video's seconds).
 *  Saved, and the song is queued for re-analysis with its stored title and artist. A song's hints are
 *  combined; reset (the user pressed Clear) starts over, so earlier hints are no longer used. */
export async function sendHint(sql: Sql, b: Record<string, unknown>) {
  const me = await requireSession(sql, b.token);
  const id = songId(b.id);
  const [song] = await sql`select title, artist, duration from stomper.songs where id = ${id}`;
  if (!song) throw new ApiError("Song not analysed yet", 404);
  const h = (b.hint ?? {}) as Record<string, unknown>;
  const limit = (Number(song.duration) || 3600) + 5;
  const taps = times(h.taps, 4000, limit), ones = times(h.ones, 1000, limit);
  if (!Array.isArray(h.sigs ?? []) || ((h.sigs as unknown[]) ?? []).length > 50) throw new ApiError("Bad hint");
  const sigs = ((h.sigs as unknown[]) ?? []).map((s) => {
    if (!Array.isArray(s) || !SIGS.has(String(s[1]))) throw new ApiError("Bad hint");
    return [times([s[0]], 1, limit)[0], String(s[1])];
  });
  if (taps.length < 6 && !sigs.length) throw new ApiError("Tap along for a few bars, or choose a time signature");
  await sql.begin(async (tx: Sql) => {
    await tx`insert into stomper.hints (song_id, account_id, hint, reset)
             values (${id}, ${me.accountId}::uuid, ${tx.json({ taps, ones, sigs })}, ${b.reset === true})`;
    await tx`
      insert into stomper.requests (song_id, title, artist, requested_by)
      values (${id}, ${song.title}, ${song.artist}, ${me.accountId}::uuid)
      on conflict (song_id) do update set status = 'queued', error = null, requested_at = now()`;
  });
  return { status: "queued" };
}

/** Analyzer (write key): the hints in use, oldest first (from the latest reset on), for one song
 *  ({ hints: [hint] }) or for every song with any ({ hints: [{ id, hint, created_at, handle }] }). */
export async function hints(sql: Sql, b: Record<string, unknown>) {
  const rows = await sql`
    select h.song_id as id, h.hint, h.created_at, a.handle
    from stomper.hints h left join stomper.accounts a on a.id = h.account_id
    where (${b.id == null} or h.song_id = ${b.id == null ? "" : songId(b.id)})
      and h.created_at >= coalesce((select max(r.created_at) from stomper.hints r
                                    where r.song_id = h.song_id and r.reset), '-infinity')
    order by h.song_id, h.created_at, h.id`;
  return { hints: b.id != null ? rows.map((r: Record<string, unknown>) => r.hint) : rows };
}
