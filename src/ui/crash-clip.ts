// Only the existing post-crash debris repaint callback supplies frames. No
// playback buffer during a run, audio, screen capture, storage or uploads.
import { downloadBlob, drawShareQr } from '../share-card.js';
import { prefersNativeShare, shareImageFile } from '../share.js';
import { styleShareAction } from './share-menu.js';

export interface CrashClip {
  button: HTMLButtonElement;
  dispose(): void;
}

const FPS = 24;
const MAX_BYTES = 2 * 1024 * 1024;
const FOOTER = 160;

/** Keep the whole slope in frame, with the invitation below the action. */
function makeCanvas(source: HTMLCanvasElement, url: string) {
  if (!source.width || !source.height) return;
  const scale = 864 / Math.max(source.width, source.height);
  const width = 2 * Math.round(source.width * scale / 2);
  const height = 2 * Math.round(source.height * scale / 2);
  if (!width || !height) return;
  const canvas = document.createElement('canvas');
  if (typeof canvas.captureStream !== 'function') return;
  canvas.width = Math.max(396, width);
  canvas.height = height + FOOTER;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  ctx.fillStyle = '#092640';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  const headline = Math.min(36, Math.floor((canvas.width - 196) / 7.5));
  ctx.font = `bold ${headline}px Arial, sans-serif`;
  ctx.fillText('Can you finish?', 20, height + 70, canvas.width - 196);
  ctx.fillStyle = '#89d5ff';
  ctx.font = `bold ${Math.round(headline * 0.84)}px Arial, sans-serif`;
  ctx.fillText('snowglider.ai', 20, height + 113, canvas.width - 196);
  drawShareQr(ctx, url, canvas.width - 150, height + 10, 140);
  return { canvas, draw: () => ctx.drawImage(source, (canvas.width - width) / 2, 0, width, height) };
}

/** Prepare a local clip if the browser can encode it. Failures must never
 * interrupt the animation, reroute a tap or block the ordinary share actions. */
export function createCrashClip(source: HTMLCanvasElement, url: string):
  (CrashClip & { frame(last: boolean): void }) | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof document === 'undefined' || document.hidden) return;
  try {
    let stream: MediaStream | undefined;
    const mimeType = ['video/mp4;codecs=avc1.42E01F', 'video/webm;codecs=vp8', 'video/mp4', 'video/webm']
      .find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) return;
    const surface = makeCanvas(source, url);
    if (!surface) return;
    const { canvas, draw } = surface;
    const options = { mimeType, videoBitsPerSecond: 1_600_000 };
    let recorder: MediaRecorder | undefined;
    const type = mimeType.startsWith('video/mp4') ? 'video/mp4' : 'video/webm';
    const filename = type === 'video/mp4' ? 'snowglider-crash.mp4' : 'snowglider-crash.webm';
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'shareCrashClipBtn';
    button.hidden = true;

    let blob: Blob | null = null;
    let cancelCheck: (() => void) | undefined;
    const chunks: Blob[] = [];
    let bytes = 0;
    let frames = 0;
    let nextFrame = 0;
    let done = false;
    // A slow PNG readback on the result screen can delay the first repaint.
    // Start the clip budget only once we actually have frames.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let finish: ReturnType<typeof setTimeout> | undefined;
    function stop() {
      if (recorder?.state !== 'recording') return;
      try { recorder.stop(); } catch { dispose(); }
    }
    function release() {
      done = true;
      clearTimeout(finish);
      clearTimeout(deadline);
      document.removeEventListener('visibilitychange', dispose);
      if (recorder) {
        recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
        try { if (recorder.state !== 'inactive') recorder.stop(); } catch { /* already stopped */ }
        recorder = undefined;
      }
      stream?.getTracks().forEach(track => track.stop());
      stream = undefined;
      canvas.width = 0;
      chunks.length = 0;
    }
    function dispose() {
      if (!done) release();
      cancelCheck?.();
      blob = null;
      button.remove();
    }

    function onData({ data }: BlobEvent) {
      bytes += data.size;
      if (bytes > MAX_BYTES) dispose();
      else if (data.size) chunks.push(data);
    }
    function onStop() {
      // Overloaded encoders can deliver just a header or a static footer.
      if (frames < 3 || bytes < 8192) { dispose(); return; }
      blob = new Blob(chunks, { type });
      release();
      // A GPU stall can drop frames *after* the draw calls above. Check the
      // actual media before surfacing a button. Some WebM files omit duration.
      try {
        const video = document.createElement('video');
        const localUrl = URL.createObjectURL(blob);
        const timer = setTimeout(dispose, 3000);
        cancelCheck = () => {
          clearTimeout(timer);
          video.onloadedmetadata = video.onerror = null;
          URL.revokeObjectURL(localUrl);
          cancelCheck = undefined;
        };
        video.preload = 'metadata';
        video.onerror = dispose;
        video.onloadedmetadata = () => {
          cancelCheck?.();
          if (!video.videoWidth || !(video.duration >= 0.5) ||
            (!Number.isFinite(video.duration) && frames < 10)) { dispose(); return; }
          offer();
        };
        video.src = localUrl;
      } catch { dispose(); }
    }
    function offer() {
      const native = prefersNativeShare();
      styleShareAction(button);
      button.textContent = native ? '🎬 Share crash clip' : '🎬 Download crash clip';
      button.hidden = false;
      button.addEventListener('click', () => { void share(); });
      async function share() {
        if (!blob || button.disabled) return;
        button.disabled = true;
        const payload = { title: 'SnowGlider', text: 'I wiped out on SnowGlider. Can you finish?', url };
        const outcome = native ? await shareImageFile(blob, payload, filename) : 'unavailable';
        if (blob && outcome === 'unavailable' && !downloadBlob(blob, filename)) {
          button.textContent = 'Clip unavailable';
        }
        button.disabled = false;
      }
    }
    document.addEventListener('visibilitychange', dispose);
    function frame(last: boolean) {
      if (done || recorder?.state === 'inactive') return;
      const now = performance.now();
      if (now < nextFrame && !last) return;
      nextFrame = now + 1000 / FPS;
      try {
        draw();
        if (++frames === 1) {
          // captureStream can snapshot immediately, so attach it only
          // after the first *complete* scene + footer is on the canvas.
          stream = canvas.captureStream(FPS);
          recorder = new MediaRecorder(stream, options);
          recorder.onerror = dispose;
          recorder.ondataavailable = onData;
          recorder.onstop = onStop;
          recorder.start(500);
          // Slow GPUs may take longer to settle. Keep the first ~3s and
          // release the stream even when the encoder misses its stop event.
          finish = setTimeout(stop, 2900);
          deadline = setTimeout(dispose, 4200);
        }
        if (last) stop();
      } catch { dispose(); }
    }
    return { button, frame, dispose };
  } catch {
    return undefined;
  }
}
