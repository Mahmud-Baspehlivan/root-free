// Client-side photo loading, interactive crop rendering, and compression
// so photos frame faces cleanly and stay compact in SQLite.

import {
  CARD_PHOTO_H,
  CARD_PHOTO_W,
  computePhotoLayout,
  MAX_PHOTO_INPUT_BYTES,
} from "./photo-scale.ts";

const WEBP_QUALITY = 0.82;
const JPEG_QUALITY = 0.84;

export class PhotoError extends Error {
  code: "tooBig" | "invalid";
  constructor(code: "tooBig" | "invalid") {
    super(code);
    this.code = code;
  }
}

export interface LoadedPhoto {
  url: string;
  img: HTMLImageElement;
  width: number;
  height: number;
  revoke(): void;
}

/** Validate and decode an uploaded image file for interactive framing. */
export async function loadPhotoFile(file: File): Promise<LoadedPhoto> {
  if (file.size > MAX_PHOTO_INPUT_BYTES) throw new PhotoError("tooBig");
  if (file.type && !file.type.startsWith("image/")) throw new PhotoError("invalid");
  const url = URL.createObjectURL(file);
  try {
    const img = await decodeImage(url);
    return {
      url,
      img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      revoke: () => URL.revokeObjectURL(url),
    };
  } catch {
    URL.revokeObjectURL(url);
    throw new PhotoError("invalid");
  }
}

/** Decode an existing data: URL so it can be re-framed in the crop editor. */
export async function loadPhotoDataUrl(dataUrl: string): Promise<LoadedPhoto> {
  const img = await decodeImage(dataUrl);
  return {
    url: dataUrl,
    img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    revoke: () => {},
  };
}

/** Render the framed crop region into a compact card-aspect WebP/JPEG data URL. */
export function renderCroppedPhoto(
  photo: LoadedPhoto,
  frameW: number,
  frameH: number,
  zoom: number,
  panX: number,
  panY: number,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_PHOTO_W;
  canvas.height = CARD_PHOTO_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return photo.url;

  const layout = computePhotoLayout(photo.width, photo.height, frameW, frameH, zoom, panX, panY);
  const scaleToOut = CARD_PHOTO_W / frameW;

  ctx.fillStyle = "#f0eee9";
  ctx.fillRect(0, 0, CARD_PHOTO_W, CARD_PHOTO_H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // When zoomed out to show the full portrait, fill the side margins with a soft
  // blurred backdrop from the same image so there are no harsh bars.
  if (layout.needsBackdrop) {
    const cover = computePhotoLayout(photo.width, photo.height, CARD_PHOTO_W, CARD_PHOTO_H, 1.08, 0, 0);
    ctx.save();
    ctx.filter = "blur(14px) brightness(0.92)";
    ctx.drawImage(photo.img, cover.dx, cover.dy, cover.drawW, cover.drawH);
    ctx.restore();
  }

  ctx.drawImage(
    photo.img,
    layout.dx * scaleToOut,
    layout.dy * scaleToOut,
    layout.drawW * scaleToOut,
    layout.drawH * scaleToOut,
  );

  const webp = canvas.toDataURL("image/webp", WEBP_QUALITY);
  return webp.startsWith("data:image/webp;") ? webp : canvas.toDataURL("image/jpeg", JPEG_QUALITY);
}

function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new PhotoError("invalid"));
    img.src = src;
  });
}
