import { compile, fallbackFrame, frameNs, Frame } from './eval';

export const MDGL_COLORS = ['normal', 'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'accent'] as const;
export type MDGLColor = typeof MDGL_COLORS[number];
export interface RenderOptions {
  /** Omit to follow prefers-reduced-motion, including changes while mounted. */
  reducedMotion?: boolean;
  /** Reject larger stages; default and hard ceiling: 12000 cells. */
  maxCells?: number;
  /** Default 30; hard ceiling 60. The scene's own fps may be lower. */
  maxFps?: number;
  palette?: Partial<Record<MDGLColor, string>>;
  autoplay?: boolean;
  onError?: (message: string) => void;
}
export interface RenderHandle {
  /** Permanent stop; retain the current frame. */
  stop(): void;
  /** Pause/resume without advancing scene time while paused. */
  pause(): void;
  play(): void;
  /** Stop and remove this player's output. Safe after replacement. */
  destroy(): void;
  readonly error: string | null;
}

const owners = new WeakMap<HTMLElement, RenderHandle>();

function color(value: string, background = false): string {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  if (MDGL_COLORS.includes(value as MDGLColor)) return `var(--mdgl-${value})`;
  return background ? 'transparent' : 'var(--mdgl-normal)';
}

/** Paint evaluator cells verbatim, grouping only adjacent equal colors. Never parse HTML. */
function paint(pre: HTMLPreElement, frame: Frame): void {
  const doc = pre.ownerDocument;
  const fragment = doc.createDocumentFragment();
  frame.cells.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const first = row[x];
      let text = first.r;
      let end = x + 1;
      while (end < row.length && row[end].fg === first.fg && row[end].bg === first.bg) text += row[end++].r;
      const span = doc.createElement('span');
      span.textContent = text;
      span.dataset.mdglFg = first.fg;
      span.dataset.mdglBg = first.bg;
      span.style.color = color(first.fg);
      span.style.backgroundColor = color(first.bg, true);
      fragment.appendChild(span);
      x = end;
    }
    if (y + 1 < frame.height) fragment.appendChild(doc.createTextNode('\n'));
  });
  pre.replaceChildren(fragment);
}

function cap(value: number | undefined, fallback: number, ceiling: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 1) throw new Error(`${name} must be a finite number >= 1`);
  return Math.min(Math.floor(value), ceiling);
}

/** Browser-only entry point. Importing this module itself is safe outside a browser. */
export function renderToElement(el: HTMLElement, source: string, opts: RenderOptions = {}): RenderHandle {
  owners.get(el)?.stop();
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  const pre = doc.createElement('pre');
  pre.className = 'mdgl-frame';
  pre.setAttribute('aria-live', 'off');
  el.replaceChildren(pre);
  let error: string | null = null;
  let stopped = false, paused = opts.autoplay === false, finished = false, started = false;
  let request: number | null = null;
  let media: MediaQueryList | undefined;
  let reduced = opts.reducedMotion === true;
  let elapsed = 0, origin = 0, lastPaint = -Infinity;
  let resume: () => void = () => {};
  let mediaChange: () => void = () => {};
  const now = (): number => win?.performance.now() ?? 0;
  const cancel = (): void => {
    if (request !== null) win?.cancelAnimationFrame(request);
    request = null;
  };
  const stop = (): void => {
    stopped = true;
    cancel();
    media?.removeEventListener('change', mediaChange);
    if (owners.get(el) === handle) owners.delete(el);
  };
  const handle: RenderHandle = {
    stop,
    pause() {
      if (stopped || paused) return;
      if (!reduced && !finished) elapsed = Math.max(elapsed, now() - origin);
      paused = true;
      cancel();
    },
    play() {
      if (stopped || !paused) return;
      paused = false;
      try { resume(); } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
    },
    destroy() { stop(); pre.remove(); },
    get error() { return error; },
  };
  owners.set(el, handle);
  const fail = (message: string): void => {
    error = message;
    stop();
    pre.classList.add('mdgl-error');
    pre.textContent = `${source}\n\nMDGL: ${message}`;
    // Consumer error reporting must not turn a rejected scene into a page exception.
    try { opts.onError?.(message); } catch { /* callback belongs to the host */ }
  };
  try {
    const maxCells = cap(opts.maxCells, 12000, 12000, 'maxCells');
    const maxFps = cap(opts.maxFps, 30, 60, 'maxFps');
    const result = compile(source);
    if (!result.ok) {
      fail(result.diagnostics.map(d => `${d.line}:${d.col}: ${d.message}`).join('\n'));
      return handle;
    }
    const scene = result.scene;
    if (scene.width * scene.height > maxCells) {
      fail(`stage has ${scene.width * scene.height} cells; maxCells is ${maxCells}`);
      return handle;
    }
    for (const name of MDGL_COLORS) {
      const value = opts.palette?.[name];
      if (value !== undefined) pre.style.setProperty(`--mdgl-${name}`, value);
    }
    if (opts.reducedMotion === undefined && win?.matchMedia) {
      media = win.matchMedia('(prefers-reduced-motion: reduce)');
      reduced = media.matches;
    }
    // A headless/nonvisual document has no animation clock: render the declared fallback.
    reduced ||= !win?.requestAnimationFrame;
    const interval = 1000 / Math.min(scene.fps, maxFps);
    const draw = (time: number): void => {
      const frame = frameNs(scene, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(time * 1e6)));
      paint(pre, frame);
      finished = frame.done === true;
      lastPaint = time;
      started = true;
    };
    const tick = (): void => {
      request = null;
      if (stopped || paused || reduced || finished) return;
      try {
        elapsed = Math.max(elapsed, now() - origin);
        if (elapsed - lastPaint + 1e-7 >= interval) draw(elapsed);
        if (!finished) request = win!.requestAnimationFrame(tick);
      } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
    };
    resume = (): void => {
      if (stopped || reduced || paused || finished) return;
      if (!started) draw(elapsed);
      if (finished) return;
      origin = now() - elapsed;
      if (request === null) request = win!.requestAnimationFrame(tick);
    };
    mediaChange = (): void => {
      if (stopped) return;
      try {
        const next = media!.matches;
        if (next === reduced) return;
        if (!paused && !finished && !reduced) elapsed = Math.max(elapsed, now() - origin);
        reduced = next;
        cancel();
        if (reduced) paint(pre, fallbackFrame(scene));
        else if (started || !paused) { draw(elapsed); resume(); }
      } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
    };
    media?.addEventListener('change', mediaChange);
    if (reduced || paused) paint(pre, fallbackFrame(scene));
    else { draw(0); resume(); }
  } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
  return handle;
}
