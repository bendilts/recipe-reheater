// The side panel controller: owns the DOM, tracks which tab is active in the
// panel's window, and keeps a ScanSession per tab. Scans keep running in the
// background when the user switches tabs; the panel simply repaints from the
// active tab's session. Host access is per-tab activeTab grants from
// toolbar-icon clicks, so a not-yet-granted tab paints a click-the-icon
// prompt rather than a scan button that can't work.

import { ScanSession } from './session.js';
import { THROB_HOLD_MIN, THROB_HOLD_MAX, THROB_PULSE } from './progress.js';
import { RecipeTableView } from './recipe-table.js';
import { DevView } from './dev-view.js';
import { getActiveTab } from './tab-io.js';
import { resetSessions } from './nano.js';

// The page text behind the tables, transcribed for the printout as two
// sections: the blocks spanning the referenced ingredients and the blocks
// spanning the referenced steps — nothing above the first reference or
// below the last, so exposition, comments, and bios stay out.
function sourceSections(data, dev) {
  const harvested = dev?.harvested || [];
  const range = (items) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const x of items) {
      if (Number.isInteger(x.sourceId)) {
        lo = Math.min(lo, x.sourceId);
        hi = Math.max(hi, x.sourceId);
      }
    }
    return lo > hi ? null : [lo, hi];
  };
  const recipes = data?.recipes || [];
  const sections = [];
  const add = (title, r) => {
    if (!r) return;
    const blocks = harvested.filter((b) => b.id >= r[0] && b.id <= r[1]).map((b) => b.text);
    if (blocks.length) sections.push({ title, blocks });
  };
  add('Ingredients', range(recipes.flatMap((r) => r.ingredients || [])));
  add('Instructions', range(recipes.flatMap((r) => r.steps || [])));
  return sections;
}

export class SidePanel {
  constructor() {
    this.statusEl = document.getElementById('status');
    this.btn = document.getElementById('reheat-btn');
    this.printBtn = document.getElementById('print-btn');
    this.barEl = document.getElementById('bar');
    this.barFillEl = document.getElementById('bar-fill');
    this.recipeView = new RecipeTableView(document.getElementById('results'));
    this.devView = new DevView(document.getElementById('dev-results'), () => this.resetAll());

    this.sessions = new Map(); // tabId -> ScanSession
    this.activeTabId = null;
    this.windowId = null;

    // The fun/detail status spans persist across paints so the throb
    // animation on the fun word isn't restarted by every text update.
    this.funEl = document.createElement('span');
    this.funEl.className = 'status-fun';
    this.funEl.addEventListener('animationend', () => this.throb());
    this.detailEl = document.createElement('span');
    this.detailEl.className = 'status-detail';
  }

  async init() {
    this.initViewTabs();
    if (!chrome.scripting || !chrome.storage?.local) {
      this.statusEl.textContent =
        'Extension permissions changed — reload the extension in chrome://extensions (↻), then reopen this panel.';
      return;
    }

    this.windowId = (await chrome.windows.getCurrent()).id;

    this.btn.addEventListener('click', async () => {
      const session = await this.sessionFor(this.activeTabId);
      session?.scan();
    });

    this.printBtn.addEventListener('click', () => this.printActive());

    chrome.tabs.onActivated.addListener((info) => {
      if (info.windowId === this.windowId) this.showTab(info.tabId);
    });
    // Navigating a tab to a new URL retires its session (unless a scan is
    // running — that scan is doomed to error out on its own, harmlessly).
    // The per-URL cache is untouched: a fresh session restores from it if
    // the new URL was scanned before. Navigation also revokes the activeTab
    // grant — and with it our ability to see change.url — so any 'loading'
    // event triggers a re-probe of the tab's URL.
    chrome.tabs.onUpdated.addListener((tabId, change) => {
      if (change.url || change.status === 'loading') this.handleNavigation(tabId, change.url);
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      this.sessions.get(tabId)?.dispose();
      this.sessions.delete(tabId);
    });
    // The background worker re-broadcasts toolbar-icon clicks. A click
    // grants activeTab for that tab, so a session created while the tab was
    // unreadable can be retired and rebuilt with its URL now visible.
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type !== 'REHEAT_INVOKED') return;
      const session = this.sessions.get(msg.tabId);
      if (session && !session.running && !session.url) {
        session.dispose();
        this.sessions.delete(msg.tabId);
      }
      if (msg.tabId === this.activeTabId) this.showTab(msg.tabId);
    });

    const tab = await getActiveTab();
    if (tab) await this.showTab(tab.id);
  }

  // The Recipes/Dev view switcher. The tab row starts hidden — the Dev view
  // is a developer tool, revealed by clicking the panel title five times.
  // Closing and reopening the panel reloads this page, hiding it again.
  initViewTabs() {
    const resultsEl = document.getElementById('results');
    const devEl = document.getElementById('dev-results');
    const tabsEl = document.getElementById('tabs');
    const tabButtons = document.querySelectorAll('.tab');
    for (const b of tabButtons) {
      b.addEventListener('click', () => {
        for (const x of tabButtons) x.classList.toggle('active', x === b);
        resultsEl.hidden = b.dataset.target !== 'results';
        devEl.hidden = b.dataset.target !== 'dev-results';
      });
    }
    let titleClicks = 0;
    document.getElementById('title').addEventListener('click', () => {
      if (++titleClicks >= 5) tabsEl.hidden = false;
    });
  }

  async sessionFor(tabId) {
    if (tabId == null) return null;
    let session = this.sessions.get(tabId);
    if (!session) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return null;
      session = new ScanSession(tabId, tab.url, (s, what) => this.onSessionChange(s, what));
      this.sessions.set(tabId, session);
      await session.restore();
    }
    return session;
  }

  async showTab(tabId) {
    this.activeTabId = tabId;
    const session = await this.sessionFor(tabId);
    if (this.activeTabId !== tabId) return; // user switched again meanwhile
    this.paintStatus(session);
    this.paintResults(session);
    this.paintDev(session);
  }

  // The dev tab's "start fresh" button: wipe every layer of extension state —
  // per-URL scan caches in chrome.storage.local, all in-memory tab sessions,
  // and the Nano template cache — then repaint the active tab from scratch.
  // A scan still running in a retired session finishes on its own and
  // re-caches its one URL, which is harmless.
  async resetAll() {
    for (const s of this.sessions.values()) s.dispose();
    this.sessions.clear();
    resetSessions();
    await chrome.storage.local.clear().catch(() => {});
    await this.showTab(this.activeTabId);
  }

  async handleNavigation(tabId, url) {
    const session = this.sessions.get(tabId);
    if (!session || session.running) return;
    if (!url) {
      // No URL in the event — either a same-page load or a navigation that
      // revoked our access. Probe: an unreadable URL means access is gone.
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      url = tab?.url;
    }
    if (session.url === url) return;
    session.dispose();
    this.sessions.delete(tabId);
    if (tabId === this.activeTabId) this.showTab(tabId);
  }

  // Sessions emit on every change; only the active tab's session paints.
  onSessionChange(session, what) {
    if (session.tabId !== this.activeTabId) return;
    if (what === 'status') this.paintStatus(session);
    else if (what === 'results') this.paintResults(session);
    else if (what === 'dev') this.paintDev(session);
  }

  paintStatus(session) {
    const status = session ? session.status : 'No active tab.';
    const isProgress = !!status && typeof status === 'object';
    this.statusEl.classList.toggle('progress', isProgress);
    if (isProgress) {
      // Progress-style status: silly word up front, real status in gray.
      if (this.funEl.parentNode !== this.statusEl) {
        this.statusEl.textContent = '';
        this.statusEl.append(this.funEl, this.detailEl);
        this.throb();
      }
      this.funEl.textContent = status.fun;
      this.detailEl.textContent = status.detail;
    } else {
      this.statusEl.textContent = status; // also drops the spans
    }
    this.btn.disabled = !!session?.running;
    const bar = session?.bar ?? null;
    const appearing = this.barEl.hidden && bar != null;
    this.barEl.hidden = bar == null;
    if (bar != null) {
      if (appearing) {
        // Snap into place on first paint — otherwise the fill visibly
        // animates down from the previous run's final width.
        this.barFillEl.style.transition = 'none';
        this.barFillEl.style.width = `${bar * 100}%`;
        void this.barFillEl.offsetWidth; // flush before re-enabling
        this.barFillEl.style.transition = '';
      } else {
        this.barFillEl.style.width = `${bar * 100}%`;
      }
    }
  }

  // Steady orange for about a second, then one quick 250ms pulse to red and
  // back; animationend brings us back here, so pulses chain forever at a
  // slightly irregular, fire-like pace.
  throb() {
    const delay = Math.round(
      THROB_HOLD_MIN + Math.random() * (THROB_HOLD_MAX - THROB_HOLD_MIN)
    );
    this.funEl.style.animation = 'none';
    void this.funEl.offsetWidth; // flush so the animation restarts from 0
    this.funEl.style.animation = `throb ${THROB_PULSE}ms ease-in-out ${delay}ms`;
  }

  paintResults(session) {
    this.recipeView.render(session?.data ?? null, (target) => session?.tab.jump(target));
    this.printBtn.hidden = !session?.data?.recipes?.length;
  }

  // Open the standalone print view for the active tab's results. The job is
  // handed off through storage — the print page reads the 'print' key,
  // renders the same tables on a light background, and opens the browser's
  // print dialog. Each job simply overwrites the previous one.
  async printActive() {
    const session = this.sessions.get(this.activeTabId);
    if (!session?.data?.recipes?.length) return;
    await chrome.storage.local.set({
      print: {
        url: session.url,
        time: Date.now(),
        data: session.data,
        sections: sourceSections(session.data, session.dev),
      },
    });
    // The print view opens in its own popup window: the side panel is
    // per-window, so it simply isn't there — and the main window's panel
    // never closes (it doesn't even unload), so it's untouched when the
    // user closes the print window and returns.
    chrome.windows.create({
      url: chrome.runtime.getURL('print.html'),
      type: 'popup',
      width: 900,
      height: Math.min(1100, screen.availHeight),
    });
  }

  paintDev(session) {
    this.devView.render(session?.dev ?? null, (target) => session?.tab.jump(target));
  }
}
