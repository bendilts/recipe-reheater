// Per-tab scan state. One ScanSession exists per browser tab the panel has
// seen; it owns that tab's status line, progress bar, scan results, and dev
// data, and keeps running when the user switches away. The panel repaints
// from whichever session belongs to the active tab, driven by onChange
// events: 'status' (status text / bar / running flag), 'results', 'dev'.

import { Progress } from './progress.js';
import { RecipeScanner } from './scanner.js';
import { TabConnection, restrictedReason, NO_ACCESS_STATUS } from './tab-io.js';
import { normText } from './text-utils.js';

// Finished scans are cached per-URL in chrome.storage.local, so they survive
// browser restarts; the newest CACHE_MAX entries are kept. Caching is strictly
// best-effort: storage.local has a quota (no unlimitedStorage), so every write
// here must be allowed to fail without disturbing the scan that produced it.
const cacheKey = (url) => `cache:${url}`;
const CACHE_MAX = 20;

async function pruneCache(max = CACHE_MAX) {
  const all = await chrome.storage.local.get(null);
  const entries = Object.entries(all).filter(([k]) => k.startsWith('cache:'));
  if (entries.length <= max) return;
  entries.sort((a, b) => (b[1].time || 0) - (a[1].time || 0));
  await chrome.storage.local.remove(entries.slice(max).map(([k]) => k));
}

// Write one finished scan to the cache, degrading gracefully when the quota
// is hit: evict older entries and retry, then retry without the bulky dev
// dump, then give up — the in-memory session still has everything.
async function cacheResult(url, data, dev) {
  const time = Date.now();
  const full = { url, time, data, dev };
  const attempts = [full, full, { url, time, data, dev: null }];
  for (const entry of attempts) {
    try {
      await chrome.storage.local.set({ [cacheKey(url)]: entry });
      return;
    } catch {
      await pruneCache(Math.floor(CACHE_MAX / 2)).catch(() => {});
    }
  }
}

export class ScanSession {
  constructor(tabId, url, onChange) {
    this.tabId = tabId;
    this.url = url;
    this.tab = new TabConnection(tabId);
    this.onChange = onChange;
    this.running = false;
    // An unreadable URL means activeTab was never granted for this tab —
    // say so up front instead of inviting a scan that can't start.
    this.status = url ? 'Click "Reheat recipe!" to scan this page.' : NO_ACCESS_STATUS;
    this.bar = null; // fraction in [0,1] shows the bar; null hides it
    this.data = null; // { recipes } once a scan has produced results
    this.dev = null;
    this.progress = new Progress((status) => this.setStatus(status));
  }

  emit(what) {
    this.onChange?.(this, what);
  }

  // status is either a plain string or a { fun, detail } pair from Progress
  // (silly word + real status); the panel renders whichever shape it finds.
  setStatus(status) {
    this.status = status;
    this.emit('status');
  }

  setBar(fraction) {
    this.bar = fraction;
    this.emit('status');
  }

  // Rendering a cached result when a tab is first shown makes reopening the
  // panel (or revisiting a scanned URL, even after a browser restart)
  // instant. If the page's content has shifted so the cached links no longer
  // land on their text, the stale cache is cleared instead of shown.
  async restore() {
    const key = cacheKey(this.url);
    let cache;
    try {
      cache = (await chrome.storage.local.get(key))[key];
    } catch {
      return; // storage unavailable — same as no cache
    }
    if (!cache || !cache.data?.recipes?.length) return;
    let injected = true;
    try {
      await this.tab.inject(); // re-tags the page for the jump-to-source links
    } catch {
      injected = false; // page not scriptable right now — show the cache as-is
    }
    if (injected && !(await this.linksValid(cache.data))) {
      ScanSession.clearCache(this.url);
      return;
    }
    this.data = cache.data;
    this.dev = cache.dev;
    this.status = ''; // restored tables speak for themselves
    this.emit('results');
    this.emit('dev');
    this.emit('status');
  }

  // Re-tag the page and verify the cached sourceIds still land on the same
  // text. Ingredient texts and step excerpts are verbatim page quotes, so the
  // block a link points at must contain them; a changed page shifts block ids
  // and fails this check.
  async linksValid(data) {
    try {
      const page = await this.tab.extract();
      if (!page?.blocks?.length) return false;
      const checks = [];
      for (const r of data.recipes) {
        for (const ing of r.ingredients || []) checks.push({ id: ing.sourceId, text: ing.text });
        for (const st of r.steps || []) checks.push({ id: st.sourceId, text: st.excerpt });
      }
      const ids = checks.map((c) => c.id).filter(Number.isInteger);
      if (!ids.length) return false;
      const blocks = await this.tab.harvest([{ start: Math.min(...ids), end: Math.max(...ids) }]);
      const byId = new Map((blocks || []).map((b) => [b.id, normText(b.text)]));
      let ok = 0;
      let total = 0;
      for (const c of checks) {
        if (!Number.isInteger(c.id)) continue;
        total++;
        const block = byId.get(c.id);
        if (block == null) continue;
        // Harvest truncates long blocks — compare against the excerpt's head.
        const needle = c.text ? normText(c.text).slice(0, 200) : '';
        if (!needle || block.includes(needle)) ok++;
      }
      return total > 0 && ok / total >= 0.8;
    } catch {
      return false;
    }
  }

  async scan() {
    if (this.running) return;
    this.running = true;
    // Show the bar (empty) immediately so the layout doesn't shift when the
    // per-step phase starts reporting real fractions.
    this.bar = 0;
    this.emit('status');
    try {
      // Re-read the URL at click time — the tab may have navigated since this
      // session was created.
      const tab = await chrome.tabs.get(this.tabId).catch(() => null);
      if (!tab) return this.setStatus('This tab no longer exists.');
      this.url = tab.url;

      const restricted = restrictedReason(this.url);
      if (restricted) return this.setStatus(restricted);

      // A re-scan replaces the previous run: drop its cache entry and clear
      // the rendered tables so stale results don't sit under the new scan.
      ScanSession.clearCache(this.url);
      if (this.data || this.dev) {
        this.data = null;
        this.dev = null;
        this.emit('results');
        this.emit('dev');
      }

      this.progress.begin('Reading page');
      try {
        await this.tab.inject();
      } catch (e) {
        if (this.url?.startsWith('file:')) {
          return this.setStatus('Local files can’t be scanned — open the recipe on the web.');
        }
        return this.setStatus(`Could not inject into this page: ${e.message}`);
      }

      const scanner = new RecipeScanner({
        tab: this.tab,
        progress: this.progress,
        onBar: (f) => this.setBar(f),
        onData: (data) => {
          this.data = data;
          this.emit('results');
        },
        onDev: (dev) => {
          this.dev = dev;
          this.emit('dev');
        },
      });
      const { data, dev, message } = await scanner.scan();
      this.data = data;
      this.dev = dev;
      await cacheResult(this.url, data, dev);
      pruneCache().catch(() => {});
      this.emit('results');
      this.emit('dev');
      this.setStatus(message);
    } catch (e) {
      this.setStatus(`Error: ${e.message}`);
    } finally {
      this.tab.scanMsg({ type: 'REHEAT_SCAN_DONE' });
      this.progress.end();
      this.running = false;
      this.setBar(null);
    }
  }

  dispose() {
    this.progress.end();
  }

  static clearCache(url) {
    chrome.storage.local.remove(cacheKey(url)).catch(() => {});
  }
}
