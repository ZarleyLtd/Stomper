// Song search for the Add New Song box: YouTube Data API v3 (secret YOUTUBE_API_KEY).
// Quota: search.list costs 100 units and videos.list 1, out of 10,000 a day (about 100 searches),
// so identical queries are cached for an hour and each address is rate-limited.

import { ApiError } from "./accounts.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;

const REGION = "IE"; // drop videos that can't play here
const MAX_RESULTS = 12;
const CACHE_MS = 60 * 60 * 1000;
const API = "https://www.googleapis.com/youtube/v3/";

type Result = { id: string; title: string; channel: string; duration: number; thumb: string };

const cache = new Map<string, { at: number; results: Result[] }>();
const hits = new Map<string, { n: number; reset: number }>();

function rateLimit(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  const now = Date.now();
  const b = hits.get(ip);
  if (!b || now > b.reset) { hits.set(ip, { n: 1, reset: now + 15 * 60 * 1000 }); return; }
  if (++b.n > 30) throw new ApiError("Too many searches. Try again in a few minutes.", 429);
}

const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|#x27|apos);/g, (_, e) =>
  ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'", apos: "'" } as Record<string, string>)[e]);

/** ISO 8601 duration ("PT3M21S") -> seconds. */
function seconds(iso: string) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || "");
  return m ? ((+(m[1] || 0) * 24 + +(m[2] || 0)) * 60 + +(m[3] || 0)) * 60 + +(m[4] || 0) : 0;
}

async function yt(path: string, params: Record<string, string>) {
  const key = Deno.env.get("YOUTUBE_API_KEY");
  if (!key) throw new ApiError("Search isn't set up yet. Paste a link instead.", 503);
  const res = await fetch(API + path + "?" + new URLSearchParams({ ...params, key }));
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = body?.error?.errors?.[0]?.reason || "";
    if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
      throw new ApiError("Search is resting until tomorrow. Paste a link instead.", 429);
    }
    console.error("YouTube API", res.status, JSON.stringify(body?.error ?? body));
    throw new ApiError("YouTube search failed. Try again, or paste a link.", 502);
  }
  return body;
}

async function youtubeSearch(q: string): Promise<Result[]> {
  const found = await yt("search", {
    part: "snippet", type: "video", videoCategoryId: "10", videoEmbeddable: "true",
    regionCode: REGION, maxResults: String(MAX_RESULTS), q,
  });
  // deno-lint-ignore no-explicit-any
  const items = (found.items || []).filter((i: any) => i?.id?.videoId);
  if (!items.length) return [];
  const details = await yt("videos", { part: "contentDetails,status", id: items.map((i: any) => i.id.videoId).join(",") });
  // deno-lint-ignore no-explicit-any
  const byId = new Map<string, any>((details.items || []).map((v: any) => [v.id, v]));
  const out: Result[] = [];
  for (const i of items) {
    const v = byId.get(i.id.videoId);
    if (!v || v.status?.embeddable === false) continue;
    const rr = v.contentDetails?.regionRestriction;
    if (rr?.blocked?.includes(REGION) || (rr?.allowed && !rr.allowed.includes(REGION))) continue;
    const duration = seconds(v.contentDetails?.duration);
    if (!duration) continue; // live streams and premieres
    const t = i.snippet?.thumbnails || {};
    out.push({
      id: i.id.videoId,
      title: decode(i.snippet?.title || ""),
      channel: decode(i.snippet?.channelTitle || ""),
      duration,
      thumb: (t.default || t.medium || {}).url || "",
    });
  }
  return out;
}

/** Anyone: search YouTube for songs. Each result says whether Stomper has it analysed or queued. */
export async function searchSongs(sql: Sql, req: Request, b: Record<string, unknown>) {
  const q = String(b.q ?? "").trim().replace(/\s+/g, " ");
  if (q.length < 2) throw new ApiError("Type at least 2 characters.");
  if (q.length > 100) throw new ApiError("That search is too long.");
  const key = q.toLowerCase();
  let hit = cache.get(key);
  if (!hit || Date.now() - hit.at > CACHE_MS) {
    rateLimit(req);
    hit = { at: Date.now(), results: await youtubeSearch(q) };
    cache.set(key, hit);
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
  }
  const ids = hit.results.map((r) => r.id);
  const status = new Map<string, string>();
  if (ids.length) {
    for (const r of await sql`select id from stomper.songs where id in ${sql(ids)}`) status.set(r.id, "analysed");
    for (const r of await sql`select song_id, status from stomper.requests where song_id in ${sql(ids)}`) {
      if (!status.has(r.song_id)) status.set(r.song_id, r.status);
    }
  }
  // Keep YouTube's order, but put songs Stomper already has first, then "Artist - Topic" audio tracks
  // (the audio-only uploads YouTube Music plays, which suit the analyzer best).
  const rank = (r: Result) => (status.get(r.id) === "analysed" ? 0 : status.has(r.id) ? 1 : / - Topic$/.test(r.channel) ? 2 : 3);
  const results = hit.results.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i)
    .map(({ r }) => ({ ...r, status: status.get(r.id) ?? null }));
  return { results };
}
