// All communication with one browser tab: content-script injection, the
// extract/harvest messages, fire-and-forget scan visualization, and
// jump-to-source. A TabConnection is pinned to its tabId at creation, so a
// scan keeps talking to the tab it started on no matter which tab is active.
export class TabConnection {
  constructor(tabId) {
    this.tabId = tabId;
  }

  async inject() {
    await chrome.scripting.executeScript({ target: { tabId: this.tabId }, files: ['content.js'] });
  }

  // Outline scan: tag + preview every readable block on the page.
  extract() {
    return chrome.tabs.sendMessage(this.tabId, { type: 'REHEAT_EXTRACT' });
  }

  // Harvest: full text of the blocks inside the given id ranges.
  harvest(ranges) {
    return chrome.tabs.sendMessage(this.tabId, { type: 'REHEAT_GET_BLOCKS', ranges });
  }

  // Fire-and-forget scan-visualization messages (the page shows a live
  // highlight of what's being analyzed). Failures are irrelevant.
  scanMsg(msg) {
    try {
      chrome.tabs.sendMessage(this.tabId, msg).catch(() => {});
    } catch {
      /* tab gone */
    }
  }

  // The panel persists while the user browses other tabs — a jump first
  // refocuses the tab that was scanned, then scrolls it.
  jump(target) {
    chrome.tabs.update(this.tabId, { active: true }).catch(() => {});
    this.scanMsg({
      type: 'REHEAT_SCROLL_TO',
      sourceId: target.sourceId ?? null,
      text: target.text || '',
      excerpt: target.excerpt || null,
    });
  }
}

export async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// With activeTab as the only host access, the extension can only see and
// touch tabs the user invoked it on. A tab whose URL we can't read is one we
// can't scan, and the remedy is always the same: reopen the panel from the
// toolbar icon on that tab.
export const NO_ACCESS_STATUS =
  'Recipe Reheater can only scan tabs it was invoked on — click the microwave icon in the toolbar to grant access to this tab.';

export function restrictedReason(url) {
  if (!chrome.scripting || !chrome.storage?.local) {
    return 'Extension permissions changed — reload the extension in chrome://extensions (↻), then reopen this panel.';
  }
  if (!url) return NO_ACCESS_STATUS;
  if (/^(chrome|edge|about|devtools|view-source):/.test(url)) {
    return `Browser-internal pages (${url.split('/')[0]}//…) cannot be scanned — open a normal web page.`;
  }
  if (url.startsWith('chrome-extension:')) {
    return 'Extension pages cannot be scanned — open a normal web page.';
  }
  if (url.startsWith('https://chromewebstore.google.com')) {
    return 'The Chrome Web Store cannot be scanned.';
  }
  return null;
}
