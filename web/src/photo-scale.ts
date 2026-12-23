// Pure dimension & crop-frame math for photo resizing and framing (no DOM imports).

export const MAX_PHOTO_INPUT_BYTES = 15 * 1024 * 1024;
export const MAX_PHOTO_SIDE = 480;
/** Matches the person card photo aspect ratio (172 x 90) at 3x sharpness. */
export const CARD_PHOTO_W = 516;
export const CARD_PHOTO_H = 270;
export const MIN_CROP_ZOOM = 0.35;
export const MAX_CROP_ZOOM = 3;

export interface PhotoLayout {
  drawW: number;
  drawH: number;
  dx: number;
  dy: number;
  panX: number;
  panY: number;
  minZoom: number;
  zoom: number;
  needsBackdrop: boolean;
}

/** Scale dimensions to fit inside a square of maxSide without upscaling. */
export function fitDimensions(
  width: number,
  height: number,
  maxSide = MAX_PHOTO_SIDE,
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width: Math.round(width), height: Math.round(height) };
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Minimum zoom relative to cover (zoom=1) so the full photo fits inside the frame. */
export function minFitZoom(imgW: number, imgH: number, frameW: number, frameH: number): number {
  if (imgW <= 0 || imgH <= 0 || frameW <= 0 || frameH <= 0) return 1;
  const cover = Math.max(frameW / imgW, frameH / imgH);
  const contain = Math.min(frameW / imgW, frameH / imgH);
  return Math.min(1, contain / cover);
}

/**
 * Default pan offset when a photo is first loaded: horizontally centered, and
 * shifted slightly downward for tall portraits so heads/faces stay in frame.
 */
export function initialPhotoPan(
  imgW: number,
  imgH: number,
  frameW: number,
  frameH: number,
): { panX: number; panY: number } {
  const layout = computePhotoLayout(imgW, imgH, frameW, frameH, 1, 0, 0);
  const excessY = Math.max(0, layout.drawH - frameH);
  return { panX: 0, panY: excessY * 0.3 };
}

/**
 * Compute clamped image draw position inside a crop frame.
 * `zoom = 1` fills the frame (`cover`); values down to `minFitZoom` show the
 * whole image (`contain`) with a soft backdrop.
 */
export function computePhotoLayout(
  imgW: number,
  imgH: number,
  frameW: number,
  frameH: number,
  zoom: number,
  panX: number,
  panY: number,
): PhotoLayout {
  const minZoom = Math.min(minFitZoom(imgW, imgH, frameW, frameH), MIN_CROP_ZOOM);
  const clampedZoom = Math.min(MAX_CROP_ZOOM, Math.max(minZoom, Number.isFinite(zoom) ? zoom : 1));
  const cover = imgW > 0 && imgH > 0 ? Math.max(frameW / imgW, frameH / imgH) : 1;
  const scale = cover * clampedZoom;
  const drawW = imgW * scale;
  const drawH = imgH * scale;

  const maxPanX = Math.max(0, (drawW - frameW) / 2);
  const maxPanY = Math.max(0, (drawH - frameH) / 2);
  const clampedPanX = Math.min(maxPanX, Math.max(-maxPanX, Number.isFinite(panX) ? panX : 0));
  const clampedPanY = Math.min(maxPanY, Math.max(-maxPanY, Number.isFinite(panY) ? panY : 0));

  return {
    drawW,
    drawH,
    dx: (frameW - drawW) / 2 + clampedPanX,
    dy: (frameH - drawH) / 2 + clampedPanY,
    panX: clampedPanX,
    panY: clampedPanY,
    minZoom,
    zoom: clampedZoom,
    needsBackdrop: drawW < frameW - 0.5 || drawH < frameH - 0.5,
  };
}
