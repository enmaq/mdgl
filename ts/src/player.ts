import { renderToElement, RenderHandle } from './dom';

/** Register once, explicitly, without reading browser globals at module import time. */
export function registerMDGLPlayer(): void {
  if (typeof customElements === 'undefined' || typeof HTMLElement === 'undefined') return;
  if (customElements.get('mdgl-player')) return;
  class MDGLPlayer extends HTMLElement {
    static get observedAttributes(): string[] { return ['src', 'reduced-motion', 'max-cells', 'max-fps']; }
    private inline: string | undefined;
    private playback?: RenderHandle;
    private pending?: AbortController;
    private revision = 0;
    private queued = false;

    /** Use this property for programmatic inline-source updates after connection. */
    get source(): string { return this.inline ?? this.textContent ?? ''; }
    set source(value: string) { this.inline = value; this.schedule(); }

    connectedCallback(): void { this.schedule(); }
    disconnectedCallback(): void {
      this.revision++;
      this.pending?.abort();
      this.playback?.stop();
    }
    attributeChangedCallback(): void { this.schedule(); }
    private schedule(): void {
      this.revision++;
      this.pending?.abort();
      this.playback?.stop();
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (this.isConnected) void this.load();
      });
    }
    private async load(): Promise<void> {
      if (this.inline === undefined) this.inline = this.textContent ?? '';
      const revision = this.revision;
      const src = this.getAttribute('src');
      let source = this.inline;
      try {
        if (src !== null) {
          const url = new URL(src, this.ownerDocument.baseURI);
          if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('src must use HTTP or HTTPS');
          this.pending = new AbortController();
          const response = await fetch(url.href, { signal: this.pending.signal });
          if (!response.ok) throw new Error(`src request failed (${response.status})`);
          source = await response.text();
        }
        if (revision !== this.revision || !this.isConnected) return;
        this.playback = renderToElement(this, source, {
          reducedMotion: this.hasAttribute('reduced-motion') ? this.getAttribute('reduced-motion') !== 'false' : undefined,
          maxCells: this.hasAttribute('max-cells') ? Number(this.getAttribute('max-cells')) : undefined,
          maxFps: this.hasAttribute('max-fps') ? Number(this.getAttribute('max-fps')) : undefined,
        });
      } catch (e) {
        if (revision !== this.revision || !this.isConnected) return;
        const pre = this.ownerDocument.createElement('pre');
        pre.className = 'mdgl-frame mdgl-error';
        pre.textContent = `${this.inline}\n\nMDGL: ${e instanceof Error ? e.message : String(e)}`;
        this.replaceChildren(pre);
      }
    }
  }
  customElements.define('mdgl-player', MDGLPlayer);
}
