// Supabase Storage helpers (supabase-js is used only here, for Storage).
//   stomper-feedback  private bucket: feedback report screenshots and pictures, served via signed URLs

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { ApiError } from "./accounts.ts";

export const FEEDBACK_BUCKET = "stomper-feedback";
const SIGNED_URL_TTL = 3600;
const MAX_IMAGE_BYTES = 1_000_000;
const MIME_OK = new Set(["image/jpeg", "image/png", "image/webp"]);

// deno-lint-ignore no-explicit-any
let _client: any = null;

function client() {
  if (_client) return _client;
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Storage is not configured");
  _client = createClient(url, key, { auth: { persistSession: false } });
  return _client;
}

/** Decode a base64 image (optionally a data: URL). Throws on bad or oversized input. */
export function decodeImage(raw: unknown, mimeRaw: unknown): { bytes: Uint8Array; mime: string } {
  let b64 = String(raw ?? "").trim();
  let mime = String(mimeRaw ?? "").trim().toLowerCase();
  const m = b64.match(/^data:([^;,]+);base64,(.*)$/s);
  if (m) {
    mime = mime || m[1]!.toLowerCase();
    b64 = m[2]!;
  }
  if (!b64) throw new ApiError("Image is required");
  if (!mime) mime = "image/jpeg";
  if (!MIME_OK.has(mime)) throw new ApiError("Image must be a JPEG, PNG or WebP");
  let bytes: Uint8Array;
  try {
    const bin = atob(b64.replace(/\s+/g, ""));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    throw new ApiError("Image could not be read");
  }
  if (!bytes.length) throw new ApiError("Image is empty");
  if (bytes.length > MAX_IMAGE_BYTES) throw new ApiError("Image is too large (1 MB at most)");
  return { bytes, mime };
}

export function extFor(mime: string) {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}

export async function upload(bucket: string, path: string, bytes: Uint8Array, mime: string) {
  const { error } = await client().storage.from(bucket).upload(path, bytes, {
    contentType: mime, upsert: true, cacheControl: "0",
  });
  if (error) throw new Error(`Storage upload failed: ${error.message}`);
}

export async function remove(bucket: string, paths: (string | null | undefined)[]) {
  const list = [...new Set(paths.filter((p): p is string => !!p))];
  if (!list.length) return;
  await client().storage.from(bucket).remove(list);
}

/** A signed URL (1 hour) for an object in a private bucket, or null. */
export async function signedUrl(bucket: string, path: string): Promise<string | null> {
  const { data, error } = await client().storage.from(bucket).createSignedUrl(path, SIGNED_URL_TTL);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl as string;
}
