// share-card.ts - Build a shareable run image: the final game frame with the
// result (time + branding) composited on top.
//
// This is the "screenshot + card overlay" half of the social-sharing feature
// (see docs/CHANGELOG.md). Instagram has no web share-intent URL, so the
// only way to post a run there is to hand the user an image — on mobile through
// the native file-share sheet, on desktop as a download they upload manually.
//
// Two steps, both defensive (they return null rather than throw, so a missing
// canvas / WebGL context can never break the share menu):
//   - captureGameFrame(ctx): renders one fresh frame and returns its canvas.
//     Copy it synchronously before any other render can replace the frame.
//   - composeShareCard(opts): draws that frame as the background of a portrait
//     1080x1350 card (Instagram-friendly) and overlays the time/branding text.

import type * as THREE from 'three';
import { encode } from 'uqr';
import { formatRunSeconds, isPracticeResult, shareDifficultyLabel, shareAirScoreLabel, type ResultShareContext } from './share.js';
import { PUBLIC_URL } from './shared-run.js';

/** Renderer/scene/camera needed to grab the current game frame. */
export interface CaptureContext {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
}

/** Inputs for {@link composeShareCard}. */
export interface ShareCardOptions extends ResultShareContext {
  /** Live game canvas, or null to fall back to a gradient. */
  frame: HTMLCanvasElement | null;
  time: number;
  isBest: boolean;
  /** Public invitation from buildResultShareData. Only its short form is printed. */
  url: string;
}

// Portrait 4:5 — the largest aspect Instagram shows in-feed without cropping.
const CARD_W = 1080;
const CARD_H = 1350;
const PNG = 'image/png';

/**
 * Render a fresh frame for immediate compositing. Avoid a synchronous full-size
 * PNG readback, base64 allocation and second image decode on the result path.
 */
export function captureGameFrame(ctx: CaptureContext | null): HTMLCanvasElement | null {
  if (!ctx?.renderer || !ctx.scene || !ctx.camera) return null;
  try {
    const canvas = ctx.renderer.domElement;
    if (!canvas?.width || !canvas.height || ctx.renderer.getContext?.().isContextLost()) return null;
    ctx.renderer.render(ctx.scene, ctx.camera);
    return canvas;
  } catch {
    return null;
  }
}

/** Draw `img` so it covers the whole target box, center-cropping the overflow. */
function drawCover(
  g: CanvasRenderingContext2D, img: HTMLCanvasElement,
  dw: number, dh: number
): void {
  const scale = Math.max(dw / img.width, dh / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  g.drawImage(img, (dw - w) / 2, (dh - h) / 2, w, h);
}

/**
 * Stamp the playable invitation on a PNG or video overlay. Keep the full four-module
 * quiet zone and draw at integer pixels so rescaling the post won't blur thin edges.
 */
export function drawShareQr(
  g: CanvasRenderingContext2D, url: string, x: number, y: number, size: number
): void {
  if (!url.startsWith(PUBLIC_URL) || url.length > 256) return;
  const qr = encode(url, { ecc: 'M', border: 4 });
  const cell = Math.floor(size / qr.size);
  if (cell < 1) return;
  const inset = Math.floor((size - cell * qr.size) / 2);
  const previous = g.fillStyle;
  g.fillStyle = '#ffffff';
  g.fillRect(x, y, size, size);
  g.fillStyle = '#081020';
  qr.data.forEach((row, j) => row.forEach((dark, i) => {
    if (dark) g.fillRect(x + inset + i * cell, y + inset + j * cell, cell, cell);
  }));
  g.fillStyle = previous;
}

function cardHeadline(opts: ShareCardOptions, practice: boolean): string {
  if (opts.crashed) return opts.dailyChallenge ? 'DAILY MOUNTAIN' : 'DOWNHILL';
  if (practice) return 'PRACTICE RUN';
  if (opts.dailyChallenge) return 'DAILY MOUNTAIN';
  return opts.isBest ? 'NEW PERSONAL BEST' : 'RUN COMPLETE';
}

/**
 * Compose the share card. Draws the game frame (or a gradient fallback) as the
 * background, darkens the lower third for legibility, and overlays the time and
 * branding. Returns a PNG Blob, or null if Canvas 2D isn't available. Never
 * rejects.
 */
export async function composeShareCard(opts: ShareCardOptions): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  let canvas: HTMLCanvasElement;
  try {
    canvas = document.createElement('canvas');
  } catch {
    return null;
  }
  try {
    canvas.width = CARD_W;
    canvas.height = CARD_H;
    const g = canvas.getContext('2d');
    if (!g) return null;

    // --- Background: captured frame (cover) or a sky-blue gradient fallback. ---
    // This copy must precede any await so it always captures the result frame.
    const frame = opts.frame;
    if (frame && frame.width > 0 && frame.height > 0) {
      try {
        drawCover(g, frame, CARD_W, CARD_H);
      } catch {
        return composeShareCard({ ...opts, frame: null });
      }
    } else {
      const sky = g.createLinearGradient(0, 0, 0, CARD_H);
      sky.addColorStop(0, '#74b9ff');
      sky.addColorStop(1, '#0984e3');
      g.fillStyle = sky;
      g.fillRect(0, 0, CARD_W, CARD_H);
    }

    // --- Scrims so text stays legible over any frame. ---
    const top = g.createLinearGradient(0, 0, 0, 220);
    top.addColorStop(0, 'rgba(8,16,32,0.72)');
    top.addColorStop(1, 'rgba(8,16,32,0)');
    g.fillStyle = top;
    g.fillRect(0, 0, CARD_W, 220);

    const bottom = g.createLinearGradient(0, CARD_H * 0.5, 0, CARD_H);
    bottom.addColorStop(0, 'rgba(8,16,32,0)');
    bottom.addColorStop(0.34, 'rgba(8,24,43,0.79)');
    bottom.addColorStop(1, 'rgba(5,19,35,0.98)');
    g.fillStyle = bottom;
    g.fillRect(0, CARD_H * 0.5, CARD_W, CARD_H * 0.5);

    // --- Text overlay. ---
    const margin = 69;
    // A 45-module daily invitation remains two pixels per module at 360px wide.
    const qrSize = 270;
    const textWidth = CARD_W - margin * 2 - qrSize - 36;
    const family = 'Arial, Helvetica, sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';

    // Top brand.
    g.fillStyle = '#ffffff';
    g.font = `bold 60px ${family}`;
    g.fillText('SnowGlider', margin, 110);

    // Reuse the link's eligibility rules even when a social app drops its caption.
    const practice = isPracticeResult(opts.time, opts);
    g.fillStyle = '#9cdaff';
    g.font = `bold 50px ${family}`;
    g.fillText(cardHeadline(opts, practice), margin, CARD_H - 452);

    // Keep the level and optional air score visible on every shared result, so
    // times from different mountains are never mistaken for the same leaderboard.
    const context = [
      opts.dailyChallenge?.date,
      shareDifficultyLabel(opts.dailyChallenge?.difficulty ?? opts.difficulty),
      shareAirScoreLabel(opts.airScore),
    ].filter(Boolean).join(' · ');
    if (context) {
      g.font = `bold 38px ${family}`;
      g.fillStyle = '#dfe6e9';
      g.fillText(context, margin, CARD_H - 394, CARD_W - margin * 2);
    }

    g.fillStyle = '#ffffff';
    g.font = `bold ${opts.crashed ? 136 : 170}px ${family}`;
    g.fillText(opts.crashed ? 'WIPEOUT' : `${formatRunSeconds(opts.time)}s`, margin - 5, CARD_H - 230, textWidth);

    const invitation = opts.crashed ? 'Can you finish the run?' : practice ? 'Try the mountain!' : 'Can you beat my run?';
    g.font = `48px ${family}`;
    g.fillStyle = '#dfe6e9';
    g.fillText(invitation, margin, CARD_H - 145, textWidth);

    // An image-only destination might drop every character of the caption.
    // The QR preserves the exact same invitation as the shared link.
    g.font = `bold 44px ${family}`;
    g.fillStyle = '#9cdaff';
    g.fillText(opts.url.replace(/^https?:\/\//, '').split(/[?#]/, 1)[0]!.replace(/\/$/, ''), margin, CARD_H - 74, textWidth);
    drawShareQr(g, opts.url, CARD_W - margin - qrSize, CARD_H - margin - qrSize, qrSize);

    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), PNG);
      } catch {
        // A tainted source canvas can copy successfully but prevent export.
        resolve(frame ? composeShareCard({ ...opts, frame: null }) : null);
      }
    });
  } catch {
    return null;
  }
}

/**
 * Convenience: capture the current frame and compose it into a share-card Blob.
 * `ctx` may be null (e.g. in tests / before the renderer exists), in which case
 * the card is drawn on the gradient fallback.
 */
export async function buildShareCardBlob(
  ctx: CaptureContext | null,
  time: number,
  isBest: boolean,
  url: string,
  context: ResultShareContext = {}
): Promise<Blob | null> {
  const frame = captureGameFrame(ctx);
  return composeShareCard({ ...context, frame, time, isBest, url });
}

/**
 * Trigger a browser download of `blob`. Returns false when downloading isn't
 * possible (no DOM / object URLs), so callers can surface a different fallback.
 */
export function downloadBlob(blob: Blob, filename = 'snowglider-run.png'): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function') {
    return false;
  }
  let objectUrl: string | null = null;
  let a: HTMLAnchorElement | null = null;
  let attached = false;
  let started = false;
  try {
    objectUrl = URL.createObjectURL(blob);
    a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    attached = true;
    a.click();
    started = true;
    return true;
  } catch {
    return false;
  } finally {
    if (attached && a) {
      try { document.body.removeChild(a); } catch { /* already detached */ }
    }
    if (objectUrl !== null) {
      const revoke = (): void => {
        try { URL.revokeObjectURL(objectUrl!); } catch { /* unsupported / disposed */ }
      };
      // Keep a successful download alive long enough for the browser to read it;
      // failures still release the URL instead of leaking a screenshot Blob.
      if (started) setTimeout(revoke, 4000);
      else revoke();
    }
  }
}
