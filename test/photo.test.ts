import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_PHOTO_H, CARD_PHOTO_W, computePhotoLayout, fitDimensions, initialPhotoPan, MAX_PHOTO_SIDE, MIN_CROP_ZOOM, minFitZoom } from "../web/src/photo-scale.ts";

test("fitDimensions scales landscape and portrait images proportionally without upscaling", () => {
  assert.deepEqual(fitDimensions(4000, 3000, 480), { width: 480, height: 360 });
  assert.deepEqual(fitDimensions(1200, 2400, 480), { width: 240, height: 480 });
  assert.deepEqual(fitDimensions(300, 200, 480), { width: 300, height: 200 });
  assert.deepEqual(fitDimensions(MAX_PHOTO_SIDE, MAX_PHOTO_SIDE), { width: MAX_PHOTO_SIDE, height: MAX_PHOTO_SIDE });
});

test("fitDimensions handles extreme aspect ratios and invalid sizes safely", () => {
  assert.deepEqual(fitDimensions(5000, 5, 480), { width: 480, height: 1 });
  assert.deepEqual(fitDimensions(0, 100), { width: 1, height: 1 });
  assert.deepEqual(fitDimensions(-10, Number.NaN), { width: 1, height: 1 });
});

test("initialPhotoPan frames the upper face area for tall portraits and clamps pan bounds", () => {
  // Tall portrait (900x1600) in wide card frame (344x180)
  const init = initialPhotoPan(900, 1600, 344, 180);
  assert.equal(init.panX, 0);
  assert.ok(init.panY > 0, "tall portrait shifts down so top/face enters the frame");

  const layout = computePhotoLayout(900, 1600, 344, 180, 1, 9999, 9999);
  assert.equal(layout.dx, 0);
  assert.equal(layout.dy, 0);
  assert.equal(layout.needsBackdrop, false);

  // Zooming out to minFitZoom fits the full portrait height with backdrop
  const mz = minFitZoom(900, 1600, 344, 180);
  assert.ok(mz < 1);
  const fit = computePhotoLayout(900, 1600, 344, 180, mz, 50, 50);
  assert.ok(Math.abs(fit.drawH - 180) < 0.01);
  assert.equal(fit.needsBackdrop, true);
  assert.equal(fit.panX, 0);
});

test("already-cropped card-aspect photos can still zoom out below 1.0", () => {
  const layout = computePhotoLayout(CARD_PHOTO_W, CARD_PHOTO_H, 344, 180, 0.5, 0, 0);
  assert.equal(layout.minZoom, MIN_CROP_ZOOM);
  assert.equal(layout.zoom, 0.5);
  assert.ok(Math.abs(layout.drawW - 172) < 0.1);
  assert.ok(Math.abs(layout.drawH - 90) < 0.1);
  assert.equal(layout.needsBackdrop, true);
});
