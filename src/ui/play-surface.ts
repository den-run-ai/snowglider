/** Visible game area in CSS pixels. Mobile toolbars can leave innerHeight
 * stale even after the fixed HUD has resized. Pinch zoom instead pans over
 * the existing layout, so keep its original client coordinates. */
export function playSurfaceSize(): { width: number; height: number } {
  const surface = document.getElementById('gameCanvas');
  const viewport = window.visualViewport;
  const visible = viewport?.scale === 1 ? viewport : null;
  return {
    width: Math.max(1, Math.round(Math.min(surface?.clientWidth || window.innerWidth, visible?.width || Infinity))),
    height: Math.max(1, Math.round(Math.min(surface?.clientHeight || window.innerHeight, visible?.height || Infinity))),
  };
}
