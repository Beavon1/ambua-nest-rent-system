/**
 * Client-side photo compression for portal submissions.
 *
 * Caretakers and tenants are on phones with limited data, and the database
 * stores images in text columns, so a raw phone photo (3–6 MB) can never be
 * uploaded. Every photo is down-scaled to a 1280px long edge, re-encoded as
 * JPEG targeting ~500 KB (the server hard limit), and checked against that
 * limit before it is sent.
 *
 * Privacy: re-encoding through a <canvas> drops ALL source metadata —
 * including EXIF GPS coordinates and device info — so nothing location-bearing
 * ever leaves the phone. The server additionally verifies the file header
 * (magic bytes) and size on arrival (`validatePhotos`).
 */
import { MAX_PHOTOS, MAX_PHOTO_CHARS } from "./submission-meta";

export interface CompressedPhoto {
  id: string;
  dataUrl: string;
  name: string;
  kb: number;
}

/** Longest edge (px) any compressed photo may have. */
const MAX_EDGE = 1280;
/** Comfortable ceiling: stay under the server limit with headroom. */
const TARGET_CHARS = Math.floor(MAX_PHOTO_CHARS * 0.92);

function approxKb(dataUrl: string): number {
  return Math.round((dataUrl.length * 3) / 4 / 1024);
}

/** Compresses one File/Blob to a JPEG data URL under the server limit. */
export async function compressPhoto(file: File): Promise<CompressedPhoto> {
  const bitmap = await createImageBitmap(file).catch(async () => {
    // Safari fallback: decode through an <img> element.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
    }
  });

  const sourceWidth = "width" in bitmap ? bitmap.width : 0;
  const sourceHeight = "height" in bitmap ? bitmap.height : 0;
  let scale = Math.min(1, MAX_EDGE / Math.max(sourceWidth || 1, sourceHeight || 1));

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot compress photos.");

  let dataUrl = "";
  // Quality steps first, then shrink the canvas — a photo-heavy WebP can stay
  // large at quality 0.3, so the edge itself must come down as a last resort.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const width = Math.max(1, Math.round((sourceWidth || MAX_EDGE) * scale));
    const height = Math.max(1, Math.round((sourceHeight || MAX_EDGE) * scale));
    canvas.width = width;
    canvas.height = height;
    context.drawImage(bitmap as CanvasImageSource, 0, 0, width, height);

    let quality = 0.72;
    dataUrl = canvas.toDataURL("image/jpeg", quality);
    while (dataUrl.length > TARGET_CHARS && quality > 0.32) {
      quality -= 0.1;
      dataUrl = canvas.toDataURL("image/jpeg", quality);
    }
    if (dataUrl.length <= TARGET_CHARS) break;
    scale *= 0.75;
  }

  if (!dataUrl || dataUrl.length > MAX_PHOTO_CHARS) {
    throw new Error("That photo is still too large after compression — try another.");
  }

  return {
    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    dataUrl,
    name: file.name.slice(0, 60),
    kb: approxKb(dataUrl),
  };
}

/** Compresses a selection of files, enforcing the per-submission limit. */
export async function compressPhotos(files: File[]): Promise<CompressedPhoto[]> {
  const chosen = files.slice(0, MAX_PHOTOS);
  const out: CompressedPhoto[] = [];
  for (const file of chosen) {
    if (!file.type.startsWith("image/")) continue;
    out.push(await compressPhoto(file));
  }
  return out;
}
