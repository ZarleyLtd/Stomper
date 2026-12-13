/**
 * Stomper API — Supabase Edge Function (shared "Apps" project, schema `stomper`).
 *
 * Public reads (the web app):
 *   GET  ?action=list            -> { songs: [{ id, title, artist }], queued: [{ id, title, artist, status }] }
 *   GET  ?action=song&id=<vid>   -> { song: { id, title, artist, duration, bpm, beats, downbeats, chords, bass, ... } }
 * Writes (the analyser on the home PC), need the STOMPER_WRITE_KEY secret:
 *   POST { action: "save",   key, song }              (also removes the song from the queue)
 *   POST { action: "update", key, id, title?, artist? }
 *   POST { action: "delete", key, id }
 *   POST { action: "invite", key, isAdmin?, label? }   -> { code }  (bootstraps the first admin)
 *   POST { action: "queue",  key }                     -> { queue: [{ id, title, artist }] }  (songs waiting)
 *   POST { action: "queueFailed", key, id, error }
 *   POST { action: "hints",  key, id? }                -> { hints: [hint] } for one song, or { hints: [{ id, hint, ... }] }
 *                                                        (the hints in use: from the latest reset on, oldest first)
 *
 * Search (see search.ts, anyone): searchSongs { q } -> { results: [{ id, title, channel, duration, thumb, status }] }
 * Analyzer queue (see queue.ts): requestSong { token, id, title?, artist? } -> { status } (any signed-in account);
 *   admins: listQueue, removeRequest { id }, retryRequest { id }
 * Tap hints (see queue.ts): sendHint { token, id, hint: { taps, ones, sigs }, reset? } -> { status } (any signed-in
 *   account; the song must be analysed; it is queued again for re-analysis with the hint)
 *
 * User accounts (Connect-style, see accounts.ts). The browser POSTs a JSON string as text/plain:
 *   register { inviteCode, handle, password }  -> { sessionToken, account }
 *   previewInvite { inviteCode }               -> { isAdmin, expiresAt } (no sign-in; rate-limited)
 *   connect  { handle, password }              -> { sessionToken, account }
 *   resetPassword { handle, resetCode, newPassword }
 *   whoAmI / signOut { token }
 * Signed in ({ token }): listFavourites -> { favourites: [videoId] }, setFavourite { songId, on }
 * Admin only ({ token } of an admin account):
 *   listAccounts, setAccountType { accountId, isAdmin },
 *   listInvites, issueInvite { purpose: register|reset, isAdmin?, label?, accountId? }, revokeInvite { inviteId }
 *
 * Feedback reports (see feedback.ts; spec cursor-sites-shared/feedback/FEEDBACK_REPORT.md), all with { token }:
 *   submitFeedback { kind, description, page, url, appVersion, context, pageText, images[]: { base64, mimeType } }
 *     -> { id } (admins for now: mayReport)
 *   listFeedback { status?, before?, limit?, mine? } -> { reports, counts, nextBefore, canReport, canReview }
 *     (own reports; admins see all)
 *   getFeedback { id } -> { report } with context, pageText and images[]: { url } (the reporter or an admin)
 *   setFeedbackStatus { id, status, reviewNote?, planRef?, duplicateOf? } (admins)
 *   editFeedback { id, kind?, description?, images[]?: { index, base64, mimeType }, addImages[]?: { base64, mimeType } }
 *     -> { report } as getFeedback (admins; the reporter while the report is new)
 *   deleteFeedback { id } (admins; the reporter while the report is new)
 *
 * Secrets: SUPABASE_DB_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (provided by Supabase), STOMPER_WRITE_KEY, YOUTUBE_API_KEY (YouTube Data API v3).
 * Deploy:  supabase functions deploy stomper-api --no-verify-jwt
 */
import postgres from "https://deno.land/x/postgresjs@v3.4.4/mod.js";
import * as accounts from "./accounts.ts";
import * as feedback from "./feedback.ts";
import * as queue from "./queue.ts";
import { searchSongs } from "./search.ts";

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const cors: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-cache" },
  });
}

let _sql: ReturnType<typeof postgres> | null = null;
function db() {
  if (_sql) return _sql;
  const url = Deno.env.get("SUPABASE_DB_URL");
  if (!url) throw new Error("Missing SUPABASE_DB_URL");
  _sql = postgres(url, { max: 4, idle_timeout: 20, connect_timeout: 10, prepare: false });
  return _sql;
}

function requireKey(key: unknown) {
  const want = Deno.env.get("STOMPER_WRITE_KEY") ?? "";
  if (!want || key !== want) throw Object.assign(new Error("Not allowed"), { status: 403 });
}

function requireId(id: unknown): string {
  if (typeof id !== "string" || !ID_RE.test(id)) throw Object.assign(new Error("Bad song id"), { status: 400 });
  return id;
}

async function list() {
  const rows = await db()`select id, title, artist from stomper.songs order by lower(artist), lower(title)`;
  return { songs: rows, queued: await queue.publicQueue(db()) };
}

async function song(id: string) {
  const [r] = await db()`select id, title, artist, duration, bpm, data, analysed_at from stomper.songs where id = ${id}`;
  if (!r) throw Object.assign(new Error("Song not found"), { status: 404 });
  return {
    song: {
      ...r.data, id: r.id, title: r.title, artist: r.artist, duration: r.duration, bpm: r.bpm,
      analysedAt: r.analysed_at,
    },
  };
}

async function save(s: Record<string, unknown>) {
  const id = requireId(s?.id);
  const title = String(s.title ?? "").trim(), artist = String(s.artist ?? "").trim();
  if (!title || !artist) throw Object.assign(new Error("Title and artist are required"), { status: 400 });
  if (!Array.isArray(s.beats) || !Array.isArray(s.chords)) {
    throw Object.assign(new Error("beats and chords are required"), { status: 400 });
  }
  const { id: _i, title: _t, artist: _a, duration, bpm, analysedAt, ...data } = s;
  const when = new Date(String(analysedAt ?? ""));
  const analysed = isNaN(when.getTime()) ? new Date() : when;
  // deno-lint-ignore no-explicit-any
  await db().begin(async (tx: any) => {
    await tx`
      insert into stomper.songs (id, title, artist, duration, bpm, data, analysed_at, updated_at)
      values (${id}, ${title}, ${artist}, ${(duration ?? null) as number | null}, ${(bpm ?? null) as number | null},
              ${tx.json(data as never)}, ${analysed}, now())
      on conflict (id) do update set title = excluded.title, artist = excluded.artist, duration = excluded.duration,
        bpm = excluded.bpm, data = excluded.data, analysed_at = excluded.analysed_at, updated_at = now()`;
    await tx`delete from stomper.requests where song_id = ${id}`; // analysed: no longer queued
  });
  return { ok: true, id };
}

async function update(b: Record<string, unknown>) {
  const id = requireId(b.id);
  const title = b.title == null ? null : String(b.title).trim();
  const artist = b.artist == null ? null : String(b.artist).trim();
  const rows = await db()`
    update stomper.songs set title = coalesce(nullif(${title}, ''), title),
      artist = coalesce(nullif(${artist}, ''), artist), updated_at = now()
    where id = ${id} returning id`;
  if (!rows.length) throw Object.assign(new Error("Song not found"), { status: 404 });
  return { ok: true, id };
}

async function remove(id: string) {
  await db()`delete from stomper.songs where id = ${id}`;
  return { ok: true, id };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method === "GET") {
      const u = new URL(req.url);
      const action = u.searchParams.get("action") || "list";
      if (action === "list") return json(await list());
      if (action === "song") return json(await song(requireId(u.searchParams.get("id"))));
      return json({ error: "Unknown action" }, 400);
    }
    if (req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const sql = db();
      switch (b.action) {
        case "register": return json(await accounts.register(sql, req, b));
        case "previewInvite": return json(await accounts.previewInvite(sql, req, b));
        case "connect": return json(await accounts.connect(sql, req, b));
        case "resetPassword": return json(await accounts.resetPassword(sql, req, b));
        case "signOut": return json(await accounts.signOut(sql, b.token));
        case "whoAmI": return json(await accounts.whoAmI(sql, b.token));
        case "listAccounts": return json(await accounts.listAccounts(sql, b));
        case "setAccountType": return json(await accounts.setAccountType(sql, b));
        case "listInvites": return json(await accounts.listInvites(sql, b));
        case "issueInvite": return json(await accounts.issueInvite(sql, b));
        case "revokeInvite": return json(await accounts.revokeInvite(sql, b));
        case "listFavourites": return json(await accounts.listFavourites(sql, b));
        case "setFavourite": return json(await accounts.setFavourite(sql, b));
        case "searchSongs": return json(await searchSongs(sql, req, b));
        case "requestSong": return json(await queue.requestSong(sql, b));
        case "listQueue": return json(await queue.listQueue(sql, b));
        case "removeRequest": return json(await queue.removeRequest(sql, b));
        case "retryRequest": return json(await queue.retryRequest(sql, b));
        case "sendHint": return json(await queue.sendHint(sql, b));
        case "submitFeedback": return json(await feedback.submitFeedback(sql, b));
        case "listFeedback": return json(await feedback.listFeedback(sql, b));
        case "getFeedback": return json(await feedback.getFeedback(sql, b));
        case "setFeedbackStatus": return json(await feedback.setFeedbackStatus(sql, b));
        case "editFeedback": return json(await feedback.editFeedback(sql, b));
        case "deleteFeedback": return json(await feedback.deleteFeedback(sql, b));
      }
      requireKey(b.key);
      if (b.action === "invite") return json(await accounts.createInvite(sql, { ...b, purpose: "register" }, null));
      if (b.action === "save") return json(await save(b.song));
      if (b.action === "update") return json(await update(b));
      if (b.action === "delete") return json(await remove(requireId(b.id)));
      if (b.action === "queue") return json(await queue.pending(sql));
      if (b.action === "queueFailed") return json(await queue.markFailed(sql, b));
      if (b.action === "hints") return json(await queue.hints(sql, b));
      return json({ error: "Unknown action" }, 400);
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500;
    if (status === 500) console.error(e);
    return json({ error: (e as Error).message }, status);
  }
});
