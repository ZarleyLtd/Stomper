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

/** Analyzer (write key): songs waiting, oldest first. */
export async function pending(sql: Sql) {
  const rows = await sql`
    select song_id as id, title, artist from stomper.requests where status = 'queued' order by requested_at`;
  return { queue: rows };
}

/** Analyzer (write key): the song couldn't be analysed. */
export async function markFailed(sql: Sql, b: Record<string, unknown>) {
  await sql`
    update stomper.requests set status = 'failed', error = ${str(b.error, 500)}, attempts = attempts + 1
    where song_id = ${songId(b.id)}`;
  return { ok: true };
}
