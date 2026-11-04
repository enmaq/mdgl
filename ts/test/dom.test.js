const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { renderToElement, MDGL_COLORS } = require('../dist/dom.js');
const { registerMDGLPlayer } = require('../dist/player.js');
const { compile, frameNs, fallbackFrame } = require('../dist/index.js');

const animated = 'scene width=8 height=1 period=4 repeat=2 fallback=end fps=30\nactor t = text("ABCD") at (0,0) color=cyan\n@0: t.type(per_char=1)';
const textOf = frame => frame.cells.map(row => row.map(cell => cell.r).join('')).join('\n');

function browser(reduced = false) {
  const dom = new JSDOM('<div id="host"></div>', { url: 'https://example.test/', pretendToBeVisual: true });
  const { window } = dom;
  const host = window.document.getElementById('host');
  let now = 0, next = 1;
  const frames = new Map(), listeners = new Set();
  Object.defineProperty(window.performance, 'now', { value: () => now });
  window.requestAnimationFrame = fn => { const id = next++; frames.set(id, fn); return id; };
  window.cancelAnimationFrame = id => frames.delete(id);
  const media = { matches: reduced, addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  window.matchMedia = () => media;
  return {
    dom, window, host, frames, listeners,
    at(ms) { now = ms; const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(now)); },
    motion(value) { media.matches = value; [...listeners].forEach(fn => fn()); },
    close() { dom.window.close(); },
  };
}

test('browser parser retains UTF-8 byte counts and byte-based limits without Buffer', () => {
  const sandbox = { exports: {}, TextEncoder };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../dist/parse.js'), 'utf8'), sandbox);
  const { bytes, parse } = sandbox.exports;
  assert.equal(bytes('aé😀\ud800'), 10);
  assert.equal(bytes('\udc00'), 3);
  assert.equal(bytes('a'.repeat(16384)), 16384);
  assert.match(parse('é'.repeat(8193)).inputError.message, /16 KiB/);
  assert.match(parse('😀'.repeat(65537)).inputError.message, /256 KiB/);
});

test('DOM matches every .expect timestamp and evaluator cell colors', () => {
  const dir = path.join(__dirname, '../../conformance');
  let cases = 0, frames = 0;
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.expect'))) {
    const source = fs.readFileSync(path.join(dir, file.replace(/\.expect$/, '.mdgl')), 'utf8');
    const compiled = compile(source);
    assert.equal(compiled.ok, true, file);
    const scene = compiled.scene;
    // Keep blank glyph rows intact; only the final file newline is framing.
    const raw = fs.readFileSync(path.join(dir, file), 'utf8').split('\n');
    if (raw.at(-1) === '') raw.pop();
    for (let i = 0; i < raw.length; i += scene.height + 1) {
      assert.match(raw[i], /^@/);
      const seconds = Number(raw[i].slice(1));
      const expected = raw.slice(i + 1, i + 1 + scene.height).map(row => row.padEnd(scene.width, ' ')).join('\n');
      const b = browser();
      const h = renderToElement(b.host, source, { maxFps: 60, reducedMotion: false });
      b.at(seconds * 1000);
      const terminal = frameNs(scene, Math.round(seconds * 1e9));
      assert.equal(b.host.querySelectorAll('pre').length, 1);
      assert.equal(h.error, null, file);
      assert.equal(b.host.textContent, textOf(terminal), `${file} @${seconds} DOM/terminal`);
      assert.equal(b.host.textContent, expected, `${file} @${seconds} fixture`);
      // Re-expand the DOM's adjacent color runs into evaluator cells.
      const colors = [...b.host.querySelectorAll('span')].flatMap(span => Array.from(span.textContent).map(() => [span.dataset.mdglFg, span.dataset.mdglBg]));
      assert.deepEqual(colors, terminal.cells.flatMap(row => row.map(c => [c.fg, c.bg])), `${file} @${seconds} colors`);
      h.stop(); b.close(); frames++;
    }
    cases++;
  }
  assert.ok(cases > 0 && frames > cases);
  console.log(`DOM conformance: ${cases} .expect cases, ${frames} frames (glyphs + fg/bg)`);
});

test('caps, literal diagnostics, markup safety, palette and replacement cleanup', () => {
  const b = browser();
  let reported = '';
  const bad = '<img src=x onerror=alert(1)>';
  const invalid = renderToElement(b.host, bad, { onError: message => { reported = message; throw new Error('host callback'); } });
  assert.match(invalid.error, /\d+:\d+:/);
  assert.equal(reported, invalid.error);
  assert.ok(b.host.textContent.startsWith(bad));
  assert.equal(b.host.querySelector('img'), null);
  assert.equal(b.frames.size, 0);
  assert.match(renderToElement(b.host, animated, { maxCells: 7 }).error, /8 cells/);
  for (const value of [0, -1, NaN, Infinity]) {
    assert.match(renderToElement(b.host, animated, { maxCells: value }).error, /maxCells/);
    assert.match(renderToElement(b.host, animated, { maxFps: value }).error, /maxFps/);
  }
  const safe = 'scene width=24 height=1 fallback=end\nactor t = text("<script> & </script>") at (0,0) color=red';
  const h = renderToElement(b.host, safe, { palette: { red: '#123456' } });
  assert.equal(h.error, null);
  assert.equal(b.host.querySelector('script'), null);
  assert.equal(b.host.querySelector('pre').style.getPropertyValue('--mdgl-red'), '#123456');
  assert.ok(b.host.textContent.includes('<script> & </script>'));
  const old = renderToElement(b.host, animated);
  const fresh = renderToElement(b.host, animated);
  old.destroy();
  assert.equal(b.host.querySelectorAll('pre').length, 1);
  assert.equal(b.frames.size, 1);
  assert.equal(b.listeners.size, 1);
  fresh.stop(); fresh.stop();
  assert.equal(b.frames.size, 0);
  assert.equal(b.listeners.size, 0);
  b.close();
});

test('fps cap, paused elapsed time, finite completion and permanent stop', () => {
  const b = browser();
  const h = renderToElement(b.host, animated, { maxFps: 2, autoplay: false });
  const pre = b.host.firstChild;
  assert.equal(b.frames.size, 0);
  assert.equal(pre.textContent, textOf(fallbackFrame(compile(animated).scene)), 'paused before first play shows fallback');
  h.play();
  const initial = pre.firstChild;
  b.at(250);
  assert.equal(pre.firstChild, initial, 'skip frame before cap interval');
  b.at(1000);
  assert.ok(pre.textContent.startsWith('A'));
  h.pause();
  b.at(5000);
  assert.equal(b.frames.size, 0);
  h.play(); b.at(6000);
  assert.equal(pre.textContent, textOf(frameNs(compile(animated).scene, 2e9)));
  b.at(12000);
  assert.equal(b.frames.size, 0, 'finite repeat completes');
  h.stop(); h.play();
  assert.equal(b.frames.size, 0);
  h.destroy(); assert.equal(b.host.childNodes.length, 0);
  b.close();
});

test('reduced motion uses declared fallback and reacts without timers or leaks', () => {
  for (const fallback of ['start', 'end', '@2']) {
    const source = animated.replace('fallback=end', `fallback=${fallback}`);
    const b = browser(true);
    const h = renderToElement(b.host, source);
    const scene = compile(source).scene;
    assert.equal(h.error, null);
    assert.equal(b.host.textContent, textOf(fallbackFrame(scene)), fallback);
    assert.equal(b.frames.size, 0);
    b.motion(false); b.at(1000);
    assert.equal(b.host.textContent, textOf(frameNs(scene, 1e9)));
    b.motion(true);
    assert.equal(b.host.textContent, textOf(fallbackFrame(scene)));
    assert.equal(b.frames.size, 0);
    h.stop(); assert.equal(b.listeners.size, 0);
    b.close();
  }
  const b = browser(true);
  const h = renderToElement(b.host, animated, { reducedMotion: false });
  assert.equal(b.listeners.size, 0);
  assert.equal(b.frames.size, 1, 'explicit false overrides system preference');
  h.stop(); b.close();
});

test('render failures during RAF or first play stop and report without escaping', () => {
  for (const autoplay of [true, false]) {
    const b = browser();
    let reported = '';
    const h = renderToElement(b.host, animated, { autoplay, onError: message => { reported = message; } });
    b.host.firstChild.replaceChildren = () => { throw new Error('render unavailable'); };
    assert.doesNotThrow(() => autoplay ? b.at(1000) : h.play());
    assert.equal(reported, 'render unavailable');
    assert.equal(h.error, reported);
    assert.match(b.host.textContent, /MDGL: render unavailable/);
    assert.equal(b.frames.size, 0);
    assert.equal(b.listeners.size, 0);
    b.close();
  }
});

test('custom element inline reconnect, source update, src races, abort and failures', async () => {
  const b = browser();
  const saved = new Map();
  for (const name of ['HTMLElement', 'customElements', 'fetch']) saved.set(name, global[name]);
  global.HTMLElement = b.window.HTMLElement;
  global.customElements = b.window.customElements;
  const requests = [];
  global.fetch = (url, opts) => new Promise(resolve => requests.push({ url, opts, resolve }));
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  try {
    registerMDGLPlayer(); registerMDGLPlayer();
    const el = b.window.document.createElement('mdgl-player');
    el.textContent = animated;
    b.host.appendChild(el); await flush();
    assert.equal(b.frames.size, 1);
    el.remove(); assert.equal(b.frames.size, 0);
    b.host.appendChild(el); await flush();
    assert.equal(el.source, animated, 'reconnect must not compile its rendered frame');
    assert.equal(b.frames.size, 1);
    el.setAttribute('reduced-motion', ''); await flush();
    assert.equal(b.frames.size, 0);
    assert.equal(el.textContent, textOf(fallbackFrame(compile(animated).scene)));
    el.setAttribute('src', '/old.mdgl'); await flush();
    el.setAttribute('src', '/new.mdgl'); await flush();
    assert.equal(requests[0].opts.signal.aborted, true);
    const other = animated.replace('ABCD', 'NEW!');
    requests[1].resolve({ ok: true, text: async () => other }); await flush();
    requests[0].resolve({ ok: true, text: async () => animated }); await flush();
    assert.equal(el.textContent, textOf(fallbackFrame(compile(other).scene)));
    el.removeAttribute('src'); el.source = other; await flush();
    assert.equal(el.textContent, textOf(fallbackFrame(compile(other).scene)));
    el.setAttribute('src', '/missing.mdgl'); await flush();
    requests[2].resolve({ ok: false, status: 404 }); await flush();
    assert.match(el.textContent, /src request failed \(404\)/);
    el.setAttribute('src', '/pending.mdgl'); await flush();
    el.remove(); assert.equal(requests[3].opts.signal.aborted, true);
    requests[3].resolve({ ok: true, text: async () => animated }); await flush();
    assert.equal(b.frames.size, 0);
  } finally {
    for (const [name, value] of saved) { if (value === undefined) delete global[name]; else global[name] = value; }
    b.close();
  }
});

test('browser subpaths and stylesheet preserve the Node-only entry', () => {
  const pkg = require('../package.json');
  assert.ok(pkg.exports['./dom'] && pkg.exports['./browser'] && pkg.exports['./player']);
  const css = fs.readFileSync(path.join(__dirname, '../mdgl.css'), 'utf8');
  for (const color of MDGL_COLORS) assert.match(css, new RegExp(`--mdgl-${color}:`));
  assert.match(css, /prefers-color-scheme: dark/);
  assert.match(css, /white-space: pre/);
  const nodeEntry = fs.readFileSync(path.join(__dirname, '../dist/index.d.ts'), 'utf8');
  assert.doesNotMatch(nodeEntry, /dom|player|browser/);
});
