/**
 * Cloudflare R2 (S3-compatible) uploads without an SDK.
 *
 * Walkthrough videos and photos go browser → R2 directly through a presigned
 * PUT URL, so the Next.js server never proxies bytes and R2's zero-egress
 * public bucket (`R2_PUBLIC_URL`) streams them to tenants.
 *
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME,
 *   R2_PUBLIC_URL (e.g. https://media.ambuanestrealty.co.ke or the r2.dev URL)
 *
 * The signing code is plain AWS Signature V4 (query-string presign for PUT,
 * header auth for HEAD) and is unit-tested against known vectors.
 */
import crypto from "crypto";

export const UPLOAD_KINDS = ["video", "image"] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];

/** Strict MIME allowlist: MP4 / WebM / MOV for video, JPG / WebP for photos. */
export const ALLOWED_UPLOAD_TYPES: Record<UploadKind, Record<string, string>> = {
  video: {
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
  },
  image: {
    "image/jpeg": "jpg",
    "image/webp": "webp",
  },
};

/** Bytes. Phones shoot ~60–90 s walkthroughs at 1080p ≈ 80–150 MB. */
export const MAX_UPLOAD_BYTES: Record<UploadKind, number> = {
  video: 200 * 1024 * 1024,
  image: 8 * 1024 * 1024,
};

export const PRESIGN_TTL_SECONDS = 15 * 60;

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicUrl: string;
  configured: boolean;
}

export function getR2Config(env: Record<string, string | undefined> = process.env): R2Config {
  const accountId = (env.R2_ACCOUNT_ID ?? "").trim();
  const accessKeyId = (env.R2_ACCESS_KEY_ID ?? "").trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY ?? "").trim();
  const bucket = (env.R2_BUCKET_NAME ?? "").trim();
  const publicUrl = (env.R2_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicUrl,
    configured: Boolean(accountId && accessKeyId && secretAccessKey && bucket && publicUrl),
  };
}

export interface UploadValidation {
  ok: boolean;
  error?: string;
  kind?: UploadKind;
  extension?: string;
}

/** Validates MIME + declared size for one upload. */
export function validateUpload(input: { kind: string; contentType: string; sizeBytes: number }): UploadValidation {
  const kind = input.kind as UploadKind;
  if (!UPLOAD_KINDS.includes(kind)) return { ok: false, error: "kind must be video or image" };
  const contentType = (input.contentType ?? "").trim().toLowerCase().split(";")[0];
  const extension = ALLOWED_UPLOAD_TYPES[kind][contentType];
  if (!extension) {
    const allowed = Object.keys(ALLOWED_UPLOAD_TYPES[kind]).join(", ");
    return { ok: false, error: `Unsupported ${kind} type "${contentType || "unknown"}". Allowed: ${allowed}.` };
  }
  const size = Number(input.sizeBytes);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: "sizeBytes must be a positive number" };
  if (size > MAX_UPLOAD_BYTES[kind]) {
    const mb = Math.round(MAX_UPLOAD_BYTES[kind] / (1024 * 1024));
    return { ok: false, error: `${kind === "video" ? "Video" : "Photo"} exceeds the ${mb} MB limit.` };
  }
  return { ok: true, kind, extension };
}

/** `listings/<agentId>/<yyyy>/<mm>/<random>.<ext>` — never user-controlled. */
export function buildObjectKey(agentId: string, kind: UploadKind, extension: string, now = new Date()): string {
  const safeAgent = agentId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "agent";
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const random = crypto.randomBytes(12).toString("hex");
  return `listings/${safeAgent}/${yyyy}/${mm}/${kind}-${random}.${extension}`;
}

// ----------------------------------------------------------------------------
// AWS Signature V4
// ----------------------------------------------------------------------------

function sha256Hex(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
  return crypto.createHmac("sha256", key).update(value).digest();
}

function signingKey(secret: string, date: string, region: string, service: string): Buffer {
  const kDate = hmac(`AWS4${secret}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

/** RFC 3986 encoding as S3 expects it (encode everything except unreserved). */
export function awsUriEncode(value: string, encodeSlash = true): string {
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return encodeSlash ? encoded : encoded.replace(/%2F/g, "/");
}

export function amzTimestamp(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export interface PresignInput {
  method: "PUT" | "GET" | "HEAD";
  host: string;
  /** Path beginning with `/`, e.g. `/bucket/key`. */
  path: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  service?: string;
  expiresSeconds: number;
  /** Extra headers to sign (lower-case names). `host` is always signed. */
  headers?: Record<string, string>;
  now?: Date;
}

/** Query-string presigned URL (UNSIGNED-PAYLOAD). */
export function presignUrl(input: PresignInput): string {
  const region = input.region ?? "auto";
  const service = input.service ?? "s3";
  const now = input.now ?? new Date();
  const { amzDate, dateStamp } = amzTimestamp(now);
  const credential = `${input.accessKeyId}/${dateStamp}/${region}/${service}/aws4_request`;

  const headers: Record<string, string> = { host: input.host, ...(input.headers ?? {}) };
  const signedHeaderNames = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name].trim().replace(/\s+/g, " ")}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");

  const query: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": credential,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(input.expiresSeconds),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((key) => `${awsUriEncode(key)}=${awsUriEncode(query[key])}`)
    .join("&");
  const canonicalPath = awsUriEncode(input.path, false);
  const canonicalRequest = [input.method, canonicalPath, canonicalQuery, canonicalHeaders, signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, `${dateStamp}/${region}/${service}/aws4_request`, sha256Hex(canonicalRequest)].join("\n");
  const signature = hmac(signingKey(input.secretAccessKey, dateStamp, region, service), stringToSign).toString("hex");
  return `https://${input.host}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** Authorization header for a server-side request (e.g. HEAD to confirm size). */
export function signHeaders(input: Omit<PresignInput, "expiresSeconds"> & { payloadHash?: string }): Record<string, string> {
  const region = input.region ?? "auto";
  const service = input.service ?? "s3";
  const now = input.now ?? new Date();
  const { amzDate, dateStamp } = amzTimestamp(now);
  const payloadHash = input.payloadHash ?? sha256Hex("");
  const headers: Record<string, string> = {
    host: input.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...(input.headers ?? {}),
  };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name].trim()}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [input.method, awsUriEncode(input.path, false), "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signature = hmac(signingKey(input.secretAccessKey, dateStamp, region, service), stringToSign).toString("hex");
  return {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function r2Host(config: R2Config): string {
  return `${config.accountId}.r2.cloudflarestorage.com`;
}

export interface PresignedUpload {
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  key: string;
  publicUrl: string;
  expiresInSeconds: number;
  maxBytes: number;
}

/** Presigned PUT for one validated object. `Content-Type` is part of the signature. */
export function presignR2Upload(config: R2Config, key: string, contentType: string, kind: UploadKind, now = new Date()): PresignedUpload {
  const uploadUrl = presignUrl({
    method: "PUT",
    host: r2Host(config),
    path: `/${config.bucket}/${key}`,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    expiresSeconds: PRESIGN_TTL_SECONDS,
    headers: { "content-type": contentType },
    now,
  });
  return {
    uploadUrl,
    method: "PUT",
    headers: { "Content-Type": contentType },
    key,
    publicUrl: `${config.publicUrl}/${key.split("/").map(encodeURIComponent).join("/")}`,
    expiresInSeconds: PRESIGN_TTL_SECONDS,
    maxBytes: MAX_UPLOAD_BYTES[kind],
  };
}

export interface PutObjectResult {
  ok: boolean;
  key: string;
  publicUrl: string;
  error?: string;
}

/**
 * Server-side PUT of one validated object (used by the TikTok importer).
 *
 * Reuses the same presigned-PUT machinery the browser uses, so the stored
 * object is byte-for-byte what a manual upload would have produced: same
 * bucket, same `listings/<agentId>/<yyyy>/<mm>/<kind>-<random>.<ext>` key
 * shape, same MIME allowlist and same size cap. Returns an error instead of
 * throwing so the route can answer with a helpful message.
 */
export async function putR2Object(
  config: R2Config,
  key: string,
  body: Uint8Array,
  contentType: string,
  kind: UploadKind,
  fetchImpl: typeof fetch = fetch,
  now = new Date()
): Promise<PutObjectResult> {
  if (!config.configured) {
    return { ok: false, key, publicUrl: "", error: "Media storage is not configured." };
  }
  const normalizedType = (contentType ?? "").trim().toLowerCase().split(";")[0];
  const validation = validateUpload({ kind, contentType: normalizedType, sizeBytes: body.byteLength });
  if (!validation.ok) {
    return { ok: false, key, publicUrl: "", error: validation.error ?? "Upload rejected." };
  }
  const presigned = presignR2Upload(config, key, normalizedType, kind, now);
  // Copy into a plain ArrayBuffer-backed view so the bytes are a valid
  // `BodyInit` for every fetch implementation (Node, undici, edge runtime).
  const payload = new Uint8Array(new ArrayBuffer(body.byteLength));
  payload.set(body);
  let response: Response;
  try {
    response = await fetchImpl(presigned.uploadUrl, {
      method: "PUT",
      headers: presigned.headers,
      body: payload,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    return {
      ok: false,
      key,
      publicUrl: "",
      error: error instanceof Error ? error.message : "Storage upload failed.",
    };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, key, publicUrl: "", error: `Storage answered HTTP ${response.status}.` };
  }
  await response.body?.cancel().catch(() => undefined);
  return { ok: true, key, publicUrl: presigned.publicUrl };
}

/** TRUE when `url` points inside our public bucket (prevents hot-linking arbitrary URLs). */
export function isOurMediaUrl(url: string, config: R2Config = getR2Config()): boolean {
  if (!url) return false;
  if (config.publicUrl && url.startsWith(`${config.publicUrl}/`)) return true;
  return false;
}

/** Object key from one of our public URLs (or "" when it is not ours). */
export function keyFromPublicUrl(url: string, config: R2Config = getR2Config()): string {
  if (!isOurMediaUrl(url, config)) return "";
  return decodeURIComponent(url.slice(config.publicUrl.length + 1).split("?")[0]);
}

export interface HeadObjectResult {
  exists: boolean;
  contentLength: number;
  contentType: string;
}

/** Server-side HEAD to confirm the browser really uploaded what it declared. */
export async function headR2Object(config: R2Config, key: string, fetchImpl: typeof fetch = fetch): Promise<HeadObjectResult> {
  const host = r2Host(config);
  const path = `/${config.bucket}/${key}`;
  const headers = signHeaders({
    method: "HEAD",
    host,
    path,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  const response = await fetchImpl(`https://${host}${awsUriEncode(path, false)}`, { method: "HEAD", headers });
  if (!response.ok) return { exists: false, contentLength: 0, contentType: "" };
  return {
    exists: true,
    contentLength: Number(response.headers.get("content-length") ?? 0),
    contentType: (response.headers.get("content-type") ?? "").toLowerCase(),
  };
}
