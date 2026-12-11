// Feedback reports: bugs and ideas sent from inside the app with the report button, with what the
// reporter was looking at. Shared CursorSites pattern (spec: cursor-sites-shared/feedback/FEEDBACK_REPORT.md,
// ported from Alex's feedback.ts). The feedback-review skill reviews new reports and sets their status;
// the Reports dialog lists them.
//
// Who may send: mayReport() (admins for now; widen it here and in assets/js/config/feedback-config.js).
// Who may see: the reporter sees their own reports, admins see all of them and review them.
// Images: private bucket stomper-feedback, <reportId>/<n>.<ext>, served through signed URLs.

import { type Actor, ApiError, requireAdmin, requireSession } from "./accounts.ts";
import { FEEDBACK_BUCKET, decodeImage, extFor, remove, signedUrl, upload } from "./storage.ts";

// deno-lint-ignore no-explicit-any
type Sql = any;
type Data = Record<string, unknown>;

const KINDS = ["bug", "idea"] as const;
const STATUSES = ["new", "planned", "done", "declined", "duplicate"] as const;
const MAX_DESCRIPTION = 5000;
const MAX_PAGE_TEXT = 60_000;
const MAX_CONTEXT = 30_000;
const MAX_IMAGES = 3;
const MAX_PER_HOUR = 30;
/** Query parameters that may carry secrets; removed from the recorded URL. */
const SECRET_PARAMS = ["invite", "code", "token", "reset", "sessiontoken", "password"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ReportRow = {
  id: string;
  account_id: string | null;
  reporter_handle: string;
  reporter_role: string;
  kind: string;
  description: string;
  page: string | null;
  url: string | null;
  app_version: string | null;
  context: Record<string, unknown>;
  page_text: string | null;
  image_paths: string[];
  status: string;
  review_note: string | null;
  plan_ref: string | null;
  duplicate_of: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

/** Who may send a report. Admins for now. */
export function mayReport(actor: Actor | null): boolean {
  return !!actor?.isAdmin;
}

const str = (v: unknown) => String(v ?? "").trim();
function optText(v: unknown, max: number): string | null {
  const s = str(v);
  return s ? s.slice(0, max) : null;
}
function iso(v: unknown): string | null {
  if (v == null || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return isNaN(d.getTime()) ? null : d.toISOString();
}
function uuidField(v: unknown, what: string): string {
  const s = str(v);
  if (!UUID_RE.test(s)) throw new ApiError(`${what} id is required`);
  return s;
}
function optUuid(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  if (!UUID_RE.test(s)) throw new ApiError("Report id is not valid");
  return s;
}

function cleanUrl(raw: unknown): string | null {
  const s = str(raw).slice(0, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    for (const key of [...u.searchParams.keys()]) {
      if (SECRET_PARAMS.includes(key.toLowerCase())) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return null;
  }
}

function oneOf<T extends string>(v: unknown, list: readonly T[], label: string): T {
  const s = str(v).toLowerCase();
  if ((list as readonly string[]).includes(s)) return s as T;
  throw new ApiError(`${label} is not valid`);
}

function toReport(r: ReportRow, full: boolean) {
  const out: Record<string, unknown> = {
    id: r.id,
    reporterHandle: r.reporter_handle,
    reporterRole: r.reporter_role,
    kind: r.kind,
    description: r.description,
    page: r.page,
    url: r.url,
    appVersion: r.app_version,
    imageCount: r.image_paths.length,
    status: r.status,
    reviewNote: r.review_note,
    planRef: r.plan_ref,
    duplicateOf: r.duplicate_of,
    reviewedAt: iso(r.reviewed_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
  if (full) {
    out.context = r.context || {};
    out.pageText = r.page_text;
  }
  return out;
}

async function loadReport(sql: Sql, id: string): Promise<ReportRow> {
  const rows = await sql`select * from stomper.feedback_reports where id = ${id}::uuid`;
  if (!rows[0]) throw new ApiError("Report not found", 404);
  return rows[0] as ReportRow;
}

/** The reporter of this report, or an admin. */
async function requireReader(sql: Sql, token: unknown, r: ReportRow): Promise<Actor> {
  const a = await requireSession(sql, token);
  if (a.isAdmin || (r.account_id && r.account_id === a.accountId)) return a;
  throw new ApiError("Report not found", 404);
}

/* ---------- send ---------- */

export async function submitFeedback(sql: Sql, b: Data) {
  const a = await requireSession(sql, b.token);
  if (!mayReport(a)) throw new ApiError("Only admins can send reports for now.", 403);

  const kind = oneOf(b.kind, KINDS, "Kind");
  const description = str(b.description);
  if (!description) throw new ApiError("Describe the bug or idea");
  if (description.length > MAX_DESCRIPTION) {
    throw new ApiError(`The description is too long (${MAX_DESCRIPTION} characters at most)`);
  }

  const context = b.context && typeof b.context === "object" && !Array.isArray(b.context)
    ? { ...(b.context as Record<string, unknown>) }
    : {};
  if (JSON.stringify(context).length > MAX_CONTEXT) throw new ApiError("The captured details are too large");

  const imagesIn = Array.isArray(b.images) ? b.images : [];
  if (imagesIn.length > MAX_IMAGES) throw new ApiError(`${MAX_IMAGES} pictures at most`);
  const images = imagesIn.map((img) => {
    const o = (img && typeof img === "object" ? img : {}) as Data;
    return decodeImage(o.base64 ?? o.data, o.mimeType ?? o.mime);
  });

  const [recent] = await sql`
    select count(*)::int as n from stomper.feedback_reports
     where account_id = ${a.accountId}::uuid and created_at > now() - interval '1 hour'`;
  if ((recent?.n ?? 0) >= MAX_PER_HOUR) {
    throw new ApiError("Too many reports in the last hour. Try again later.", 429);
  }

  const id = crypto.randomUUID();
  const paths: string[] = [];
  try {
    for (let i = 0; i < images.length; i++) {
      const path = `${id}/${i + 1}.${extFor(images[i]!.mime)}`;
      await upload(FEEDBACK_BUCKET, path, images[i]!.bytes, images[i]!.mime);
      paths.push(path);
    }
    // Pass the object itself: postgres.js JSON-encodes jsonb parameters (a string would be stored as a string).
    await sql`
      insert into stomper.feedback_reports
        (id, account_id, reporter_handle, reporter_role, kind, description,
         page, url, app_version, context, page_text, image_paths)
      values
        (${id}::uuid, ${a.accountId}::uuid, ${a.handle}, ${a.isAdmin ? "admin" : "user"}, ${kind}, ${description},
         ${optText(b.page, 60)}, ${cleanUrl(b.url)}, ${optText(b.appVersion, 60)},
         ${sql.json(context as never)}, ${optText(b.pageText, MAX_PAGE_TEXT)}, ${paths}::text[])`;
  } catch (err) {
    await remove(FEEDBACK_BUCKET, paths).catch(() => {});
    throw err;
  }
  return { success: true, id };
}

/* ---------- read ---------- */

export async function listFeedback(sql: Sql, b: Data) {
  const a = await requireSession(sql, b.token);
  const all = a.isAdmin && !b.mine;
  const statusRaw = str(b.status).toLowerCase();
  const status = !statusRaw || statusRaw === "all" ? null : oneOf(statusRaw, STATUSES, "Status");
  const before = iso(b.before);
  const limitN = Math.min(Math.max(Number(b.limit) || 50, 1), 100);

  const mineOnly = all ? sql`true` : sql`f.account_id = ${a.accountId}::uuid`;
  const rows = await sql`
    select f.id, f.account_id, f.reporter_handle, f.reporter_role, f.kind, f.description,
           f.page, f.url, f.app_version, f.context, f.image_paths, f.status, f.review_note,
           f.plan_ref, f.duplicate_of, f.reviewed_at, f.created_at, f.updated_at
      from stomper.feedback_reports f
     where ${mineOnly}
       ${status ? sql`and f.status = ${status}` : sql``}
       ${before ? sql`and f.created_at < ${before}` : sql``}
     order by f.created_at desc
     limit ${limitN + 1}`;
  const counts = await sql`
    select f.status, count(*)::int as n from stomper.feedback_reports f where ${mineOnly} group by f.status`;

  const page = (rows as ReportRow[]).slice(0, limitN);
  return {
    success: true,
    reports: page.map((r) => toReport(r, false)),
    counts: Object.fromEntries(
      STATUSES.map((s) => [s, (counts as { status: string; n: number }[]).find((c) => c.status === s)?.n ?? 0]),
    ),
    nextBefore: rows.length > limitN ? iso(page[page.length - 1]!.created_at) : null,
    canReport: mayReport(a),
    canReview: a.isAdmin,
  };
}

export async function getFeedback(sql: Sql, b: Data) {
  const r = await loadReport(sql, uuidField(b.id, "Report"));
  await requireReader(sql, b.token, r);
  const images = await Promise.all(r.image_paths.map(async (p) => ({ url: await signedUrl(FEEDBACK_BUCKET, p) })));
  return { success: true, report: { ...toReport(r, true), images } };
}

/* ---------- review ---------- */

export async function setFeedbackStatus(sql: Sql, b: Data) {
  await requireAdmin(sql, b.token);
  const id = uuidField(b.id, "Report");
  const r = await loadReport(sql, id);
  const status = oneOf(b.status ?? r.status, STATUSES, "Status");
  const reviewNote = "reviewNote" in b ? optText(b.reviewNote, 2000) : r.review_note;
  const planRef = "planRef" in b ? optText(b.planRef, 300) : r.plan_ref;
  let duplicateOf = "duplicateOf" in b ? optUuid(b.duplicateOf) : r.duplicate_of;
  if (status !== "duplicate") duplicateOf = null;
  if (status === "duplicate") {
    if (!duplicateOf) throw new ApiError("Say which report this one duplicates");
    if (duplicateOf === id) throw new ApiError("A report can't duplicate itself");
    const other = await sql`select 1 from stomper.feedback_reports where id = ${duplicateOf}::uuid`;
    if (!other.length) throw new ApiError("The report it duplicates was not found", 404);
  }
  await sql`
    update stomper.feedback_reports
       set status = ${status}, review_note = ${reviewNote}, plan_ref = ${planRef},
           duplicate_of = ${duplicateOf},
           reviewed_at = ${status === "new" ? null : sql`coalesce(reviewed_at, now())`},
           updated_at = now()
     where id = ${id}::uuid`;
  return { success: true, report: toReport(await loadReport(sql, id), false) };
}

/**
 * Correct a report's kind or text, replace its pictures with marked copies, or add pictures: the
 * reporter while it is new, the reviewer at any status. images[]: { index (0-based in image_paths),
 * base64, mimeType } replaces; addImages[]: { base64, mimeType } adds, up to MAX_IMAGES in all.
 */
export async function editFeedback(sql: Sql, data: Data) {
  const r = await loadReport(sql, uuidField(data.id, "Report"));
  const a = await requireReader(sql, data.token, r);
  if (!a.isAdmin && r.status !== "new") {
    throw new ApiError("Only new reports can be edited by their reporter.", 409);
  }
  const kind = "kind" in data ? oneOf(data.kind, KINDS, "Kind") : r.kind;
  const description = "description" in data ? str(data.description) : r.description;
  if (!description) throw new ApiError("Describe the bug or idea");
  if (description.length > MAX_DESCRIPTION) {
    throw new ApiError(`The description is too long (${MAX_DESCRIPTION} characters at most)`);
  }
  const imagesIn = Array.isArray(data.images) ? data.images : [];
  const seen = new Set<number>();
  const replace = imagesIn.map((img) => {
    const o = (img && typeof img === "object" ? img : {}) as Data;
    const index = Number(o.index);
    if (!Number.isInteger(index) || index < 0 || index >= r.image_paths.length || seen.has(index)) {
      throw new ApiError("That picture is not part of this report");
    }
    seen.add(index);
    return { index, ...decodeImage(o.base64 ?? o.data, o.mimeType ?? o.mime) };
  });
  const addIn = Array.isArray(data.addImages) ? data.addImages : [];
  if (r.image_paths.length + addIn.length > MAX_IMAGES) throw new ApiError(`${MAX_IMAGES} pictures at most`);
  const add = addIn.map((img) => {
    const o = (img && typeof img === "object" ? img : {}) as Data;
    return decodeImage(o.base64 ?? o.data, o.mimeType ?? o.mime);
  });
  // A marked picture overwrites the stored one at <reportId>/<n>.<ext>; the unmarked original isn't kept.
  const paths = [...r.image_paths];
  const old: string[] = [];
  for (const img of replace) {
    const path = `${r.id}/${img.index + 1}.${extFor(img.mime)}`;
    await upload(FEEDBACK_BUCKET, path, img.bytes, img.mime);
    if (paths[img.index] !== path) {
      old.push(paths[img.index]!);
      paths[img.index] = path;
    }
  }
  for (const img of add) {
    const path = `${r.id}/${paths.length + 1}.${extFor(img.mime)}`;
    await upload(FEEDBACK_BUCKET, path, img.bytes, img.mime);
    paths.push(path);
  }
  await sql`
    update stomper.feedback_reports
       set kind = ${kind}, description = ${description}, image_paths = ${paths}::text[], updated_at = now()
     where id = ${r.id}::uuid`;
  await remove(FEEDBACK_BUCKET, old).catch(() => {});
  const images = await Promise.all(paths.map(async (p) => ({ url: await signedUrl(FEEDBACK_BUCKET, p) })));
  return { success: true, report: { ...toReport(await loadReport(sql, r.id), true), images } };
}

export async function deleteFeedback(sql: Sql, b: Data) {
  const r = await loadReport(sql, uuidField(b.id, "Report"));
  const a = await requireReader(sql, b.token, r);
  if (!a.isAdmin && r.status !== "new") {
    throw new ApiError("Only new reports can be deleted by their reporter.", 409);
  }
  await sql`delete from stomper.feedback_reports where id = ${r.id}::uuid`;
  await remove(FEEDBACK_BUCKET, r.image_paths).catch(() => {});
  return { success: true };
}

