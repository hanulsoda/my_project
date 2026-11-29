'use strict';
// The "big enough screen" rule shared by the teacher screens, the accuracy check and the child's
// reading screen. Measuring needs a viewport at least 600px wide (fill.js MIN_VIEWPORT_W: below
// that the fitted text was too small to tell lines apart). A phone is also refused when turned
// sideways (e.g. 844x390), so read.html words the refusal for the device, not the orientation.
(function (root) {
  const MIN_MEASURE_W = 600;

  // Measuring and the accuracy check may start in a viewport this wide.
  const canMeasureAt = (viewportW) => Number(viewportW) >= MIN_MEASURE_W;

  // A phone-sized device: its screen's short side is under 600px (so turning it does not help).
  const isPhoneSized = (screenW, screenH) => {
    const shortSide = Math.min(Number(screenW) || 0, Number(screenH) || 0);
    return shortSide > 0 && shortSide < MIN_MEASURE_W;
  };

  // read.html: show "화면이 작아 측정할 수 없어요 · 태블릿이나 노트북에서 해 주세요." (instead of
  // "turn the device") when the viewport is too narrow or the device itself is phone-sized.
  const phoneRefusal = ({ viewportW, screenW, screenH }) => !canMeasureAt(viewportW) || isPhoneSized(screenW, screenH);

  const exported = { MIN_MEASURE_W, canMeasureAt, isPhoneSized, phoneRefusal };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, { screenSize: exported });
})(typeof window !== 'undefined' ? window : undefined);
