/**
 * TikTok → native MP4 import — unit tests (no database, no network).
 *
 * Covers:
 *   - the extractor payload shapes (TikWM / Douyin / custom), the watermarked
 *     stream being ignored, slideshows and private posts;
 *   - the download guards (host allowlist, https only, redirect re-validation,
 *     `video/mp4` content type, Content-Length + streaming size caps);
 *   - the storage upload (same bucket/key shape/MIME allowlist as presign);
 *   - typed failures that let the forms offer the manual "Upload video" path;
 *   - the import-aware media planner and listing payload field;
 *   - both listing forms, both routes, the edge scope and the public player
 *     precedence (native MP4 first, TikTok iframe only for link-only listings);
 *   - the guardrails: single-room rejection, no auto-filled viewing fee, no
 *     M-Pesa Till / personal payment details, agency desk line preserved.
 *
 * Run: npm run test:tiktok-import
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_TIKTOK_EXTRACTOR_URL,
  TikTokImportError,
  detectImageMagic,
  downloadTikTokAsset,
  importTikTokVideo,
  isAllowedTikTokMediaHost,
  parseTikTokExtractorPayload,
  tikTokImportResponse,
  tiktokExtractorEndpoint,
} from "../src/lib/marketplace/tiktok-import";
import { putR2Object, getR2Config, type R2Config } from "../src/lib/marketplace/r2";
import { planListingMedia } from "../src/lib/marketplace/listing-media";
import { listingInputSchema, listingPatchSchema } from "../src/lib/marketplace/listing-input";
import { validateUnitType } from "../src/lib/marketplace/policy";
import {
  TIKTOK_IMPORT_BUTTON,
  TIKTOK_IMPORT_ENDPOINTS,
  TIKTOK_IMPORT_FEE_NOTE,
  TIKTOK_IMPORT_PROGRESS,
} from "../src/lib/marketplace/tiktok-import-contract";
import { CAPTION_AUTOFILL_BUTTON } from "../src/lib/marketplace/caption-parser";

const ROOT = path.resolve(__dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** `new Response(bytes)` loses the ArrayBuffer view type; keep the tests terse. */
const body = (bytes: Uint8Array) => bytes as unknown as BodyInit;

const VIDEO_ID = "7312345678901234567";
const VIDEO_URL = `https://www.tiktok.com/@ambuanestrealty/video/${VIDEO_ID}`;

/** Minimal real MP4 header (`ftyp` box at offset 4, brand `isom`). */
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
  0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]);
/** JPEG magic bytes. */
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
/** PNG magic bytes — not storable in the media bucket. */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const CONFIG: R2Config = {
  accountId: "acct123",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "secret",
  bucket: "ambua-media",
  publicUrl: "https://media.ambuanestrealty.co.ke",
  configured: true,
};

const CLEAN_MP4_URL = "https://v16-webapp.tiktokcdn.com/video/clean-nowm.mp4";
const WATERMARKED_URL = "https://v16-webapp.tiktokcdn.com/video/with-watermark.mp4";
const COVER_URL = "https://p16-sign.tiktokcdn.com/cover.jpg";

// ---------------------------------------------------------------------------
// Extractor endpoint
// ---------------------------------------------------------------------------

test("extractor endpoint defaults to TikWM, honours an env override and rejects http", () => {
  assert.equal(tiktokExtractorEndpoint(VIDEO_URL, {}), `${DEFAULT_TIKTOK_EXTRACTOR_URL}?url=${encodeURIComponent(VIDEO_URL)}`);
  assert.equal(
    tiktokExtractorEndpoint(VIDEO_URL, { TIKTOK_EXTRACTOR_API_URL: "https://extract.example.com/api?key=1" }),
    `https://extract.example.com/api?key=1&url=${encodeURIComponent(VIDEO_URL)}`
  );
  assert.equal(
    tiktokExtractorEndpoint(VIDEO_URL, { TIKTOK_EXTRACTOR_API_URL: "https://extract.example.com/resolve/{url}" }),
    `https://extract.example.com/resolve/${encodeURIComponent(VIDEO_URL)}`
  );
  assert.throws(
    () => tiktokExtractorEndpoint(VIDEO_URL, { TIKTOK_EXTRACTOR_API_URL: "http://extract.example.com/api" }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_EXTRACTOR_UNREACHABLE"
  );
});

// ---------------------------------------------------------------------------
// Extractor payloads
// ---------------------------------------------------------------------------

test("TikWM payload: clean play/hdplay stream chosen, watermark stream ignored, cover + caption parsed", () => {
  const parsed = parseTikTokExtractorPayload(
    {
      code: 0,
      msg: "success",
      data: {
        play: CLEAN_MP4_URL,
        hdplay: "https://v16-webapp.tiktokcdn.com/video/hd.mp4",
        wmplay: WATERMARKED_URL,
        cover: COVER_URL,
        duration: 42,
        title: "1 bedroom to let along kisumu road near tamasha 15k viewing fee 500",
      },
    },
    DEFAULT_TIKTOK_EXTRACTOR_URL
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.videoUrl, CLEAN_MP4_URL, "the watermark-free stream wins");
  assert.notEqual(parsed.videoUrl, WATERMARKED_URL);
  assert.equal(parsed.coverUrl, COVER_URL);
  assert.equal(parsed.durationSeconds, 42);
  assert.match(parsed.caption, /kisumu road/i);

  // Watermarked-only response is not a usable import.
  const watermarkedOnly = parseTikTokExtractorPayload({ code: 0, data: { wmplay: WATERMARKED_URL, cover: COVER_URL } });
  assert.equal(watermarkedOnly.ok, false);
  if (!watermarkedOnly.ok) assert.equal(watermarkedOnly.code, "TIKTOK_NO_VIDEO");
});

test("relative extractor paths resolve against the extractor origin; generic + Douyin shapes are supported", () => {
  const relative = parseTikTokExtractorPayload(
    { code: 0, data: { play: "/video/media/play/clean.mp4", cover: "/cover/1.jpg", title: "bedsitter kapsoya 6500" } },
    "https://www.tikwm.com/api/?url=x"
  );
  assert.equal(relative.ok, true);
  if (relative.ok) {
    assert.equal(relative.videoUrl, "https://www.tikwm.com/video/media/play/clean.mp4");
    assert.equal(relative.coverUrl, "https://www.tikwm.com/cover/1.jpg");
  }

  const generic = parseTikTokExtractorPayload({
    videoUrl: CLEAN_MP4_URL,
    coverUrl: COVER_URL,
    caption: "2 bedroom langas 18k",
    duration: "37",
  });
  assert.equal(generic.ok, true);
  if (generic.ok) {
    assert.equal(generic.videoUrl, CLEAN_MP4_URL);
    assert.equal(generic.caption, "2 bedroom langas 18k");
    assert.equal(generic.durationSeconds, 37);
  }

  const douyin = parseTikTokExtractorPayload({
    data: {
      desc: "bedsitter pioneer 8k",
      video: {
        play_addr: { url_list: ["https://v16-webapp.tiktokcdn.com/video/play.mp4"] },
        cover: { url_list: ["https://p16-sign.tiktokcdn.com/cover2.jpg"] },
        duration: 21000,
      },
    },
  });
  assert.equal(douyin.ok, true);
  if (douyin.ok) {
    assert.equal(douyin.videoUrl, "https://v16-webapp.tiktokcdn.com/video/play.mp4");
    assert.equal(douyin.coverUrl, "https://p16-sign.tiktokcdn.com/cover2.jpg");
    assert.equal(douyin.caption, "bedsitter pioneer 8k");
  }
});

test("slideshow and private posts fail with actionable, non-retryable codes", () => {
  const slideshow = parseTikTokExtractorPayload({
    code: 0,
    data: { images: ["https://p16-sign.tiktokcdn.com/1.jpg", "https://p16-sign.tiktokcdn.com/2.jpg"], title: "photos" },
  });
  assert.equal(slideshow.ok, false);
  if (!slideshow.ok) {
    assert.equal(slideshow.code, "TIKTOK_SLIDESHOW");
    assert.match(slideshow.message, /slideshow/i);
    assert.match(slideshow.message, /Upload video/);
  }

  const privatePost = parseTikTokExtractorPayload({ code: -1, msg: "This video is private", data: {} });
  assert.equal(privatePost.ok, false);
  if (!privatePost.ok) {
    assert.equal(privatePost.code, "TIKTOK_PRIVATE");
    assert.match(privatePost.message, /private/i);
  }

  const broken = parseTikTokExtractorPayload({ code: 400, msg: "Url parsing is failed", data: {} });
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.equal(broken.code, "TIKTOK_NO_VIDEO");

  const notJsonObject = parseTikTokExtractorPayload("nope");
  assert.equal(notJsonObject.ok, false);
});

// ---------------------------------------------------------------------------
// Download guards
// ---------------------------------------------------------------------------

test("media host allowlist accepts TikTok CDNs + the extractor and rejects everything else", () => {
  for (const host of ["v16-webapp.tiktokcdn.com", "p16-sign.tiktokcdn.com", "v19.tiktokcdn-us.com", "www.tikwm.com", "v3.tiktokv.com", "p26.ibytedtos.com"]) {
    assert.equal(isAllowedTikTokMediaHost(host), true, host);
  }
  for (const host of ["169.254.169.254", "localhost", "tiktokcdn.com.evil.example", "evil-tiktok.com", "example.com", ""]) {
    assert.equal(isAllowedTikTokMediaHost(host), false, host);
  }
  assert.equal(isAllowedTikTokMediaHost("media.extract.example.com", ["extract.example.com"]), true);
});

function envFetch(routes: Record<string, () => Response>): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!key) throw new Error(`unexpected fetch: ${url}`);
    return routes[key]();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test("download: MP4 content type + bytes kept; html, oversize and off-allowlist responses refused", async () => {
  const ok = envFetch({ [CLEAN_MP4_URL]: () => new Response(body(MP4_BYTES), { headers: { "content-type": "video/mp4" } }) });
  const asset = await downloadTikTokAsset(CLEAN_MP4_URL, { fetchImpl: ok.fetchImpl, expected: "video" });
  assert.equal(asset.bytes.byteLength, MP4_BYTES.byteLength);
  assert.equal(asset.contentType, "video/mp4");

  const html = envFetch({ [CLEAN_MP4_URL]: () => new Response("<html>login</html>", { headers: { "content-type": "text/html" } }) });
  await assert.rejects(
    () => downloadTikTokAsset(CLEAN_MP4_URL, { fetchImpl: html.fetchImpl, expected: "video" }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_VIDEO_NOT_MP4"
  );

  const tooBig = envFetch({
    [CLEAN_MP4_URL]: () => new Response(body(MP4_BYTES), { headers: { "content-type": "video/mp4", "content-length": String(512 * 1024 * 1024) } }),
  });
  await assert.rejects(
    () => downloadTikTokAsset(CLEAN_MP4_URL, { fetchImpl: tooBig.fetchImpl, expected: "video" }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_VIDEO_TOO_LARGE"
  );

  // Streaming cap: the declared length is fine but the body is bigger than maxBytes.
  const sneaky = envFetch({ [CLEAN_MP4_URL]: () => new Response(body(new Uint8Array(64)), { headers: { "content-type": "video/mp4" } }) });
  await assert.rejects(
    () => downloadTikTokAsset(CLEAN_MP4_URL, { fetchImpl: sneaky.fetchImpl, expected: "video", maxBytes: 16 }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_VIDEO_TOO_LARGE"
  );

  // Off-allowlist host never gets a request.
  let requested = false;
  const hostile = (async (input: string | URL | Request) => {
    requested = true;
    return new Response(body(MP4_BYTES), { headers: { "content-type": "video/mp4" } });
  }) as unknown as typeof fetch;
  await assert.rejects(
    () => downloadTikTokAsset("https://169.254.169.254/latest/meta-data", { fetchImpl: hostile, expected: "video" }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_NO_VIDEO"
  );
  assert.equal(requested, false, "no SSRF pivot through a hostile media URL");
});

test("download: every redirect hop is re-validated against the allowlist", async () => {
  const good = envFetch({
    "https://v16-webapp.tiktokcdn.com/short.mp4": () => new Response(null, { status: 302, headers: { location: CLEAN_MP4_URL } }),
    [CLEAN_MP4_URL]: () => new Response(body(MP4_BYTES), { headers: { "content-type": "video/mp4" } }),
  });
  const hopped = await downloadTikTokAsset("https://v16-webapp.tiktokcdn.com/short.mp4", { fetchImpl: good.fetchImpl, expected: "video" });
  assert.equal(hopped.bytes.byteLength, MP4_BYTES.byteLength);

  const evil = envFetch({
    "https://v16-webapp.tiktokcdn.com/short.mp4": () => new Response(null, { status: 302, headers: { location: "https://evil.example.com/video.mp4" } }),
  });
  await assert.rejects(
    () => downloadTikTokAsset("https://v16-webapp.tiktokcdn.com/short.mp4", { fetchImpl: evil.fetchImpl, expected: "video" }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_NO_VIDEO"
  );

  const gone = envFetch({ [CLEAN_MP4_URL]: () => new Response("nope", { status: 404 }) });
  await assert.rejects(
    () => downloadTikTokAsset(CLEAN_MP4_URL, { fetchImpl: gone.fetchImpl, expected: "video" }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_MEDIA_UNREACHABLE"
  );
});

test("cover detection: JPEG/WebP stored, PNG (or anything else) skipped", () => {
  assert.equal(detectImageMagic(JPEG_BYTES), "jpeg");
  assert.equal(detectImageMagic(PNG_BYTES), null);
  assert.equal(detectImageMagic(new Uint8Array(0)), null);
});

// ---------------------------------------------------------------------------
// Storage upload
// ---------------------------------------------------------------------------

test("putR2Object signs a PUT with the bucket MIME allowlist and returns the public URL", async () => {
  const calls: Array<{ url: string; body: Uint8Array; contentType: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: init?.body as Uint8Array,
      contentType: String((init?.headers as Record<string, string>)["Content-Type"]),
    });
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;

  const stored = await putR2Object(CONFIG, "listings/agent-1/2026/12/video-abc.mp4", MP4_BYTES, "video/mp4", "video", fetchImpl);
  assert.equal(stored.ok, true);
  assert.equal(stored.publicUrl, "https://media.ambuanestrealty.co.ke/listings/agent-1/2026/12/video-abc.mp4");
  assert.match(calls[0].url, /X-Amz-Signature=/);
  assert.equal(calls[0].contentType, "video/mp4");
  assert.equal(calls[0].body.byteLength, MP4_BYTES.byteLength);

  const rejected = await putR2Object(CONFIG, "listings/agent-1/2026/12/video-abc.mp4", MP4_BYTES, "text/html", "video", fetchImpl);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error ?? "", /Unsupported video type/);

  const unconfigured = await putR2Object({ ...CONFIG, configured: false }, "k", MP4_BYTES, "video/mp4", "video", fetchImpl);
  assert.equal(unconfigured.ok, false);
});

test("getR2Config stays fail-closed until every storage env var is present", () => {
  assert.equal(getR2Config({}).configured, false);
  const partial = getR2Config({ R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_BUCKET_NAME: "d" });
  assert.equal(partial.configured, false);
  assert.equal(getR2Config({
    R2_ACCOUNT_ID: "a",
    R2_ACCESS_KEY_ID: "b",
    R2_SECRET_ACCESS_KEY: "c",
    R2_BUCKET_NAME: "d",
    R2_PUBLIC_URL: "https://media.example/",
  }).configured, true);
});

// ---------------------------------------------------------------------------
// End-to-end import
// ---------------------------------------------------------------------------

function importHarness(options: { cover?: Uint8Array | null; coverType?: string; video?: Uint8Array; uploadOk?: boolean } = {}) {
  const uploads: Array<{ key: string; contentType: string; kind: string; bytes: number }> = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith(DEFAULT_TIKTOK_EXTRACTOR_URL)) {
      return Response.json({
        code: 0,
        data: {
          play: CLEAN_MP4_URL,
          wmplay: WATERMARKED_URL,
          cover: COVER_URL,
          duration: 61,
          title: "1 bedroom to let along kisumu road near tamasha 15k viewing fee 500",
        },
      });
    }
    if (url === CLEAN_MP4_URL) {
      return new Response(body(options.video ?? MP4_BYTES), { headers: { "content-type": "video/mp4" } });
    }
    if (url === COVER_URL) {
      if (options.cover === null) return new Response("nope", { status: 404 });
      return new Response(body(options.cover ?? JPEG_BYTES), { headers: { "content-type": options.coverType ?? "image/jpeg" } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  const uploadObject = (async (
    _config: R2Config,
    key: string,
    body: Uint8Array,
    contentType: string,
    kind: "video" | "image"
  ) => {
    uploads.push({ key, contentType, kind, bytes: body.byteLength });
    if (options.uploadOk === false) return { ok: false, key, publicUrl: "", error: "Storage answered HTTP 500." };
    return { ok: true, key, publicUrl: `${CONFIG.publicUrl}/${key}` };
  }) as unknown as Parameters<typeof importTikTokVideo>[1] extends { uploadObject?: infer T } ? T : never;
  return { fetchImpl, uploadObject, uploads };
}

test("import: resolves the post, stores the clean MP4 + cover and parses the caption", async () => {
  const harness = importHarness();
  const imported = await importTikTokVideo(
    { tiktokUrl: VIDEO_URL, agentId: "scout_1" },
    { fetchImpl: harness.fetchImpl, config: CONFIG, env: {}, uploadObject: harness.uploadObject, now: new Date("2026-12-27T00:00:00Z") }
  );

  assert.equal(imported.tiktokVideoId, VIDEO_ID);
  assert.equal(imported.tiktokVideoUrl, VIDEO_URL);
  assert.match(imported.videoKey, /^listings\/scout_1\/2026\/12\/video-[a-f0-9]+\.mp4$/);
  assert.equal(imported.videoUrl, `${CONFIG.publicUrl}/${imported.videoKey}`);
  assert.equal(imported.videoBytes, MP4_BYTES.byteLength);
  assert.equal(imported.durationSeconds, 61);
  assert.match(imported.coverKey, /^listings\/scout_1\/2026\/12\/image-[a-f0-9]+\.jpg$/);
  assert.equal(imported.coverUrl, `${CONFIG.publicUrl}/${imported.coverKey}`);
  assert.equal(imported.parsed.monthlyRentKes, 15000);
  assert.equal(imported.parsed.unitType, "1br");
  assert.equal(imported.parsed.landmark, "near Tamasha");

  // Exactly one video upload + one cover upload, both with the bucket's MIME types.
  assert.deepEqual(harness.uploads.map((upload) => upload.kind), ["video", "image"]);
  assert.equal(harness.uploads[0].contentType, "video/mp4");
  assert.equal(harness.uploads[1].contentType, "image/jpeg");
});

test("import response never auto-fills a viewing fee and carries the fee guardrail note", async () => {
  const harness = importHarness();
  const imported = await importTikTokVideo(
    { tiktokUrl: VIDEO_URL, agentId: "agent-1" },
    { fetchImpl: harness.fetchImpl, config: CONFIG, env: {}, uploadObject: harness.uploadObject }
  );
  assert.equal(imported.parsed.viewingFeeKes, 500, "the caption itself still parsed a figure");

  const response = tikTokImportResponse(imported);
  assert.equal(response.viewingFeeKes, null);
  assert.equal(response.fields.viewingFeeKes, null);
  assert.equal(response.parsed.viewingFeeKes, null);
  assert.ok(response.warnings.includes(TIKTOK_IMPORT_FEE_NOTE));
  assert.match(response.message, /Extracting and importing video/);
  assert.equal(response.videoUrl, imported.videoUrl);
});

test("import: a PNG cover is skipped with a warning, a dead cover never blocks the video", async () => {
  const pngHarness = importHarness({ cover: PNG_BYTES, coverType: "image/png" });
  const withPng = await importTikTokVideo(
    { tiktokUrl: VIDEO_URL, agentId: "agent-1" },
    { fetchImpl: pngHarness.fetchImpl, config: CONFIG, env: {}, uploadObject: pngHarness.uploadObject }
  );
  assert.equal(withPng.coverUrl, "");
  assert.equal(withPng.videoUrl.length > 0, true);
  assert.ok(withPng.warnings.some((warning) => /cover/i.test(warning)));

  const deadCover = importHarness({ cover: null });
  const withDeadCover = await importTikTokVideo(
    { tiktokUrl: VIDEO_URL, agentId: "agent-1" },
    { fetchImpl: deadCover.fetchImpl, config: CONFIG, env: {}, uploadObject: deadCover.uploadObject }
  );
  assert.equal(withDeadCover.coverUrl, "");
  assert.ok(withDeadCover.warnings.some((warning) => /cover/i.test(warning)));
});

test("import: slideshow, private, unconfigured storage and upload failure are typed + helpful", async () => {
  const slideshowFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith(DEFAULT_TIKTOK_EXTRACTOR_URL)) {
      return Response.json({ code: 0, data: { images: ["https://p16-sign.tiktokcdn.com/a.jpg"], title: "photo dump" } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  await assert.rejects(
    () => importTikTokVideo({ tiktokUrl: VIDEO_URL, agentId: "a" }, { fetchImpl: slideshowFetch, config: CONFIG, env: {} }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_SLIDESHOW" && error.status === 422
  );

  const privateFetch = (async () => Response.json({ code: -1, msg: "This video is private" })) as typeof fetch;
  await assert.rejects(
    () => importTikTokVideo({ tiktokUrl: VIDEO_URL, agentId: "a" }, { fetchImpl: privateFetch, config: CONFIG, env: {} }),
    (error: unknown) =>
      error instanceof TikTokImportError &&
      error.code === "TIKTOK_PRIVATE" &&
      /Upload video/.test(error.message)
  );

  const harness = importHarness();
  await assert.rejects(
    () => importTikTokVideo({ tiktokUrl: VIDEO_URL, agentId: "a" }, { fetchImpl: harness.fetchImpl, config: { ...CONFIG, configured: false }, env: {} }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "STORAGE_NOT_CONFIGURED" && error.status === 503
  );

  const failing = importHarness({ uploadOk: false });
  await assert.rejects(
    () => importTikTokVideo({ tiktokUrl: VIDEO_URL, agentId: "a" }, { fetchImpl: failing.fetchImpl, config: CONFIG, env: {}, uploadObject: failing.uploadObject }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_UPLOAD_FAILED"
  );

  await assert.rejects(
    () => importTikTokVideo({ tiktokUrl: "", agentId: "a" }, { fetchImpl: harness.fetchImpl, config: CONFIG, env: {} }),
    (error: unknown) => error instanceof TikTokImportError && error.code === "TIKTOK_URL_REQUIRED" && error.status === 400
  );
});

test("import accepts vm./vt. short links and extracts a link from shared text", async () => {
  const shortFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://vm.tiktok.com/ZMabc123/") {
      return new Response(null, { status: 302, headers: { location: VIDEO_URL } });
    }
    if (url.startsWith(DEFAULT_TIKTOK_EXTRACTOR_URL)) {
      return Response.json({ code: 0, data: { play: CLEAN_MP4_URL, cover: COVER_URL, title: "bedsitter kapsoya 6500" } });
    }
    if (url === CLEAN_MP4_URL) return new Response(body(MP4_BYTES), { headers: { "content-type": "video/mp4" } });
    if (url === COVER_URL) return new Response(body(JPEG_BYTES), { headers: { "content-type": "image/jpeg" } });
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  const uploads: string[] = [];
  const uploadObject = (async (_c: R2Config, key: string) => {
    uploads.push(key);
    return { ok: true, key, publicUrl: `${CONFIG.publicUrl}/${key}` };
  }) as unknown as Parameters<typeof importTikTokVideo>[1] extends { uploadObject?: infer T } ? T : never;

  const imported = await importTikTokVideo(
    { text: `Check this out https://vm.tiktok.com/ZMabc123/ bedsitter kapsoya`, agentId: "agent-2" },
    { fetchImpl: shortFetch, config: CONFIG, env: {}, uploadObject }
  );
  assert.equal(imported.tiktokVideoId, VIDEO_ID);
  assert.equal(imported.parsed.monthlyRentKes, 6500);
  assert.equal(uploads.length, 2);
});

// ---------------------------------------------------------------------------
// Listing payload + media planner
// ---------------------------------------------------------------------------

test("listing payload accepts the import marker on create and edit", () => {
  const base = {
    title: "1 bedroom to let along Kisumu Road near Tamasha",
    unitType: "1br",
    eldoretArea: "Kisumu Road",
    monthlyRentKes: 15000,
  };
  assert.equal(listingInputSchema.parse({ ...base, tiktokImport: true }).tiktokImport, true);
  assert.equal(listingInputSchema.parse(base).tiktokImport, undefined);
  assert.equal("tiktokImport" in listingPatchSchema.parse({}), false, "an omitted edit key is not a CREATE default");
});

test("media planner: an imported walkthrough keeps the stored MP4 *and* the TikTok link", async () => {
  const none = { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null };
  const imported = "https://media.ambuanestrealty.co.ke/listings/agent-1/2026/12/video-abc.mp4";

  const allowed = await planListingMedia(
    none,
    { videoUrl: imported, tiktokVideoUrl: VIDEO_URL },
    fetch,
    { platformImportedVideo: true }
  );
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.equal(allowed.patch.videoUrl, imported, "the native MP4 is what the public player streams");
    assert.equal(allowed.patch.tiktokVideoId, VIDEO_ID, "the canonical link is kept for attribution + audit");
    assert.equal(allowed.patch.tiktokVideoUrl, VIDEO_URL);
  }

  // Without the verified-import flag the old one-or-the-other rule still holds.
  const conflict = await planListingMedia(none, { videoUrl: imported, tiktokVideoUrl: VIDEO_URL });
  assert.equal(conflict.ok, false);
  if (!conflict.ok) assert.equal(conflict.code, "MEDIA_CONFLICT");

  // scout_only may publish an imported walkthrough, but still no arbitrary R2 media.
  const scoutImported = await planListingMedia(
    none,
    { videoUrl: imported, tiktokVideoUrl: VIDEO_URL },
    fetch,
    { tiktokOnly: true, platformImportedVideo: true }
  );
  assert.equal(scoutImported.ok, true);
  const scoutArbitrary = await planListingMedia(none, { videoUrl: "https://cdn.example.com/walk.mp4" }, fetch, { tiktokOnly: true });
  assert.equal(scoutArbitrary.ok, false);
  if (!scoutArbitrary.ok) assert.equal(scoutArbitrary.code, "SCOUT_R2_UPLOADS_DISABLED");

  // Direct TikTok publishing: a TikTok link alone satisfies the gate for
  // every account (no MP4 uploaded, no R2 required), keeping `videoUrl`
  // empty and `tiktokVideoId` populated for the single-media constraint.
  const linkOnly = await planListingMedia(none, { videoUrl: "", tiktokVideoUrl: VIDEO_URL }, fetch, { requireUploadedVideo: true });
  assert.equal(linkOnly.ok, true);
  if (linkOnly.ok) {
    assert.equal(linkOnly.patch.videoUrl, "");
    assert.equal(linkOnly.patch.tiktokVideoId, VIDEO_ID);
    assert.equal(linkOnly.patch.tiktokVideoUrl, VIDEO_URL);
  }
});

// ---------------------------------------------------------------------------
// Wiring: routes, forms, edge scope, public player
// ---------------------------------------------------------------------------

test("both import routes exist and share the authenticated, save-free handler", () => {
  assert.equal(existsSync(path.join(ROOT, "src/app/api/marketplace/import-tiktok/route.ts")), true);
  assert.equal(existsSync(path.join(ROOT, "src/app/api/scout/import-tiktok/route.ts")), true);
  for (const file of ["src/app/api/marketplace/import-tiktok/route.ts", "src/app/api/scout/import-tiktok/route.ts"]) {
    const route = read(file);
    assert.match(route, /handleImportTikTok/, file);
    assert.match(route, /export const dynamic = "force-dynamic"/, file);
  }

  const handler = read("src/lib/marketplace/import-tiktok-server.ts");
  assert.match(handler, /requireRoles\(actor, \["admin", "scout_only"\]/);
  assert.match(handler, /resolveMarketplaceActor/);
  assert.match(handler, /NO_AGENT_PROFILE/);
  assert.match(handler, /AGENT_SUSPENDED/);
  assert.match(handler, /SCOUT_PROFILE_REQUIRED/, "scout_only isolation is preserved");
  assert.match(handler, /checkRateLimit/, "importing bytes is rate limited");
  assert.match(handler, /importTikTokVideo/);
  assert.equal(/db\.insert|insert\(propertyListings\)/.test(handler), false, "import never saves a listing");

  // The caption-only preview endpoints stay in place (share-target text flows).
  assert.match(read("src/app/api/scout/parse-tiktok/route.ts"), /handleParseTikTok/);
  assert.match(read("src/app/api/marketplace/parse-tiktok/route.ts"), /handleParseTikTok/);
});

test("scout form imports the MP4; agent form auto-fills from the caption and publishes the TikTok link directly", () => {
  assert.equal(TIKTOK_IMPORT_BUTTON, "Auto-fill & import video");
  assert.equal(TIKTOK_IMPORT_PROGRESS, "Extracting and importing video...");
  assert.equal(CAPTION_AUTOFILL_BUTTON, TIKTOK_IMPORT_BUTTON, "one label for one button");

  const hook = read("src/components/marketplace/TikTokAutoFill.tsx");
  assert.match(hook, /importEndpoint/);
  assert.match(hook, /TIKTOK_IMPORT_PROGRESS/, "progress state while extracting");
  assert.match(hook, /onVideoImported/, "the stored MP4 is attached to the scout form");
  assert.match(hook, /withoutViewingFee/, "viewing fees are never auto-filled from TikTok");

  const scout = read("src/components/scout/ScoutPortal.tsx");
  assert.match(scout, /TIKTOK_IMPORT_ENDPOINTS\.scout/);
  assert.match(scout, /\/api\/scout\/parse-tiktok/, "the caption preview endpoint stays wired");
  assert.match(scout, /videoUrl: tiktokUrl\.trim\(\) \? videoUrl : ""/);
  assert.match(scout, /tiktokImport: Boolean\(videoUrl && tiktokUrl\.trim\(\)\)/);
  assert.match(scout, /onVideoImported/);

  // Agent Workspace (manager/admin included): caption auto-fill only — no
  // import endpoint, no stored MP4, no R2-configured blocker, and the
  // TikTok link publishes directly with `videoUrl` left empty.
  const agent = read("src/components/marketplace/AgentWorkspace.tsx");
  assert.equal(/TIKTOK_IMPORT_ENDPOINTS\.marketplace|import-tiktok/.test(agent), false, "agent form never calls the MP4 import");
  assert.match(agent, /\/api\/marketplace\/parse-tiktok/, "the caption preview endpoint drives auto-fill");
  assert.match(agent, /Auto-fill from TikTok caption/);
  assert.match(agent, /videoUrl: "", tiktokVideoUrl: tiktokUrl\.trim\(\)/);
  assert.equal(/importedVideo|importPending|tiktokImport/.test(agent), false, "no imported-MP4 state gates publishing");
  assert.equal(/Media storage is not configured|Video storage \(R2\) is not configured/.test(agent), false, "no storage-configured blocker");
});

test("listing routes re-verify imported media before unlocking the flag", () => {
  const create = read("src/app/api/marketplace/listings/route.ts");
  assert.match(create, /verifyPlatformImportedMedia/, "the video is re-HEADed and ownership-checked");
  assert.match(create, /platformImportedVideo/);
  assert.match(create, /SCOUT_R2_UPLOADS_DISABLED/, "scouts still cannot use arbitrary R2 media");
  assert.match(create, /SCOUT_MEDIA_REJECTED/);
  assert.equal(/requireUploadedVideo/.test(create), false, "direct TikTok publishing needs no uploaded video");
  assert.match(create, /validateUnitType\(data\.unitType\)/, "single-room rejection stays in the create path");

  const edit = read("src/app/api/marketplace/listings/[id]/route.ts");
  assert.match(edit, /verifyPlatformImportedMedia/);
  assert.match(edit, /platformImportedVideo/);
  assert.match(edit, /SCOUT_R2_UPLOADS_DISABLED/);
  assert.equal(/requireUploadedVideo/.test(edit), false, "direct TikTok editing needs no uploaded video");
  assert.match(edit, /validateUnitType\(data\.unitType\)/, "single-room rejection stays in the edit path");
});

test("edge scope: scouts can import through /api/scout, never through /api/marketplace", async () => {
  const { NextRequest } = await import("next/server");
  const { middleware } = await import("../src/middleware");
  const scoutReq = (pathname: string) =>
    new NextRequest(`https://portal.ambuanestrealty.co.ke${pathname}`, { headers: { cookie: "ambua_scout_only=1" } });
  assert.notEqual(middleware(scoutReq("/api/scout/import-tiktok")).status, 403);
  assert.equal(middleware(scoutReq("/api/marketplace/import-tiktok")).status, 403);
});

test("public surfaces play the stored MP4 natively and only embed TikTok when there is no video", () => {
  const feed = read("src/components/marketplace/HouseFeed.tsx");
  // `videoUrl && !mediaFailed` must be resolved before the tiktokEmbedUrl branch.
  const videoBranch = feed.indexOf("listing.videoUrl && !mediaFailed ? (");
  const embedBranch = feed.indexOf(") : listing.tiktokEmbedUrl ? (");
  assert.ok(videoBranch > -1 && embedBranch > videoBranch, "the native player wins whenever videoUrl is set");
  assert.match(feed, /data-feed-tiktok=\{listing\.tiktokEmbedUrl && !listing\.videoUrl \? "" : undefined\}/);

  const bundle = read("www-site/houses/index.html");
  const bundleVideo = bundle.indexOf("if (l.videoUrl) media =");
  const bundleEmbed = bundle.indexOf("else if (l.tiktokEmbedUrl) media =");
  assert.ok(bundleVideo > -1, "the static bundle renders the stored MP4");
  assert.ok(bundleEmbed > bundleVideo, "the static public bundle prefers the native MP4 too");
  assert.match(bundle, /data-tiktok data-code=/, "only the no-video cards are marked as TikTok");

  const dto = read("src/lib/marketplace/server.ts");
  assert.match(dto, /videoUrl: listing\.videoUrl/);
  assert.match(dto, /tiktokEmbedUrl: tiktokVideoId \? tiktokEmbedUrl\(tiktokVideoId\) : null/);
});

// ---------------------------------------------------------------------------
// Guardrails
// ---------------------------------------------------------------------------

test("guardrails: single rooms rejected, no auto fee, no Till/personal payment details, desk line kept", () => {
  const single = validateUnitType("single_room");
  assert.equal(single.ok, false, "single rooms stay rejected");

  for (const file of [
    "src/lib/marketplace/tiktok-import.ts",
    "src/lib/marketplace/tiktok-import-contract.ts",
    "src/lib/marketplace/import-tiktok-server.ts",
    "src/app/api/marketplace/import-tiktok/route.ts",
    "src/app/api/scout/import-tiktok/route.ts",
    "src/components/marketplace/TikTokAutoFill.tsx",
    "src/components/marketplace/AgentWorkspace.tsx",
    "src/components/scout/ScoutPortal.tsx",
    "src/components/marketplace/HouseFeed.tsx",
    "www-site/houses/index.html",
  ]) {
    const source = read(file);
    assert.equal(/9597373/.test(source), false, `${file} must never expose the platform Till`);
    assert.equal(/M-Pesa Till|Till\s*9597373/i.test(source), false, `${file} must never carry Till payment copy`);
  }
  // The import endpoints never touch payment detail: no Till, no owner name.
  for (const file of [
    "src/lib/marketplace/tiktok-import.ts",
    "src/lib/marketplace/tiktok-import-contract.ts",
    "src/lib/marketplace/import-tiktok-server.ts",
  ]) {
    const source = read(file);
    assert.equal(/Beavon Atambo/i.test(source), false, `${file} must not name the platform owner`);
    assert.equal(/mpesa|m-pesa/i.test(source), false, `${file} must not carry payment rails`);
  }

  assert.equal(read("src/lib/marketplace/scout-desk.ts").includes('"0722712935"'), true, "agency desk line preserved");
  assert.match(TIKTOK_IMPORT_FEE_NOTE, /never auto-filled/i);
  // The import response carries no payment/fee figure.
  assert.equal(/viewingFeeKes: null/.test(read("src/lib/marketplace/tiktok-import.ts")), true);
});

test("docs + env reference document the import flow and its extractor variable", () => {
  const docs = read("docs/video-marketplace.md");
  assert.match(docs, /TikTok → native MP4 import/);
  assert.match(docs, /TIKTOK_EXTRACTOR_API_URL/);
  assert.match(docs, /MEDIA_CONFLICT/);
  assert.match(docs, /scout_only/);

  const readme = read("README.md");
  assert.match(readme, /TIKTOK_EXTRACTOR_API_URL/);
  assert.match(readme, /api\/scout\/import-tiktok/);
});
