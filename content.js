// Injected on demand from the popup. Tags readable text blocks with
// data-reheat-id so the model's output can link back to the page, and
// handles scroll-to-source requests from the popup's table.
(() => {
  if (window.__reheaterLoaded) return;
  window.__reheaterLoaded = true;

  const SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, figcaption';
  const PREVIEW_CHARS = 80; // outline scan: short previews of EVERY block
  const FULL_CHARS = 1500; // harvest: full text of located recipe blocks
  const MAX_BLOCKS = 500;

  // Text belonging to this element but not to nested matching blocks
  // (so an <li> containing a <p> doesn't produce the text twice).
  function ownText(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll(`${SELECTOR}, noscript, script, style, template`).forEach((n) => n.remove());
    return clone.textContent.replace(/\s+/g, ' ').trim();
  }

  // Outline scan: tag and preview every readable block on the whole page.
  // Previews are short so even long pages fit the locate calls; the full text
  // of interesting spans is fetched afterwards via REHEAT_GET_BLOCKS.
  function extract() {
    document
      .querySelectorAll('[data-reheat-id]')
      .forEach((el) => delete el.dataset.reheatId);

    const blocks = [];
    let id = 0;
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (el.closest('nav, footer')) continue;
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
      const text = ownText(el);
      if (text.length < 3) continue;
      el.dataset.reheatId = String(id);
      blocks.push({ id: id++, text: text.slice(0, PREVIEW_CHARS) });
      if (blocks.length >= MAX_BLOCKS) break;
    }
    return { title: document.title, blocks };
  }

  // Harvest: full text of the blocks inside the given id ranges.
  function getBlocks(ranges) {
    const out = [];
    for (const el of document.querySelectorAll('[data-reheat-id]')) {
      const id = Number(el.dataset.reheatId);
      if (ranges.some((r) => id >= r.start && id <= r.end)) {
        out.push({ id, text: ownText(el).slice(0, FULL_CHARS) });
      }
    }
    out.sort((a, b) => a.id - b.id);
    return out;
  }

  // Punctuation-insensitive (matches the popup's normalization, so excerpts
  // that were merged/recovered across punctuation still highlight).
  function normalize(s) {
    return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function findTarget(sourceId, text) {
    if (sourceId != null) {
      const el = document.querySelector(`[data-reheat-id="${sourceId}"]`);
      if (el) return el;
    }
    // Fallback: fuzzy text search (survives model id mistakes / page reloads).
    if (text) {
      const needle = normalize(text);
      for (const el of document.querySelectorAll(SELECTOR)) {
        if (normalize(el.textContent).includes(needle)) return el;
      }
    }
    return null;
  }

  // Locate `excerpt` inside `root`'s text (whitespace/case-insensitive) and
  // return a DOM Range covering it, or null.
  function findTextRange(root, excerpt) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    const starts = [];
    let full = '';
    while (walker.nextNode()) {
      starts.push(full.length);
      nodes.push(walker.currentNode);
      full += walker.currentNode.nodeValue;
    }
    if (!nodes.length) return null;

    // Normalized copy of the text (punctuation treated as whitespace), with a
    // map back to raw indexes.
    const map = [];
    let norm = '';
    let lastSpace = true;
    for (let i = 0; i < full.length; i++) {
      if (/[\p{L}\p{N}]/u.test(full[i])) {
        norm += full[i].toLowerCase();
        map.push(i);
        lastSpace = false;
      } else if (!lastSpace) {
        norm += ' ';
        map.push(i);
        lastSpace = true;
      }
    }

    const needle = normalize(excerpt);
    if (!needle) return null;
    let idx = norm.indexOf(needle);
    let len = needle.length;
    if (idx < 0) {
      // The model paraphrased the tail? Try matching just the head.
      const head = needle.slice(0, 40);
      idx = norm.indexOf(head);
      len = head.length;
      if (idx < 0) return null;
    }

    const rawStart = map[idx];
    const rawEnd = map[idx + len - 1] + 1;
    const locate = (raw) => {
      for (let k = nodes.length - 1; k >= 0; k--) {
        if (starts[k] <= raw) return [nodes[k], raw - starts[k]];
      }
      return [nodes[0], 0];
    };
    const range = document.createRange();
    const [startNode, startOffset] = locate(rawStart);
    const [endNode, endOffset] = locate(rawEnd - 1);
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset + 1);
    return range;
  }

  let flashEl = null;
  let cleanupTimer = null;
  function clearHighlights() {
    if (flashEl) {
      flashEl.classList.remove('reheat-flash');
      flashEl = null;
    }
    if (window.CSS?.highlights) CSS.highlights.delete('reheat-excerpt');
  }

  function scrollToSource(sourceId, text, excerpt) {
    const el = findTarget(sourceId, excerpt || text);
    if (!el) return false;
    clearTimeout(cleanupTimer);
    clearHighlights();

    // Prefer highlighting just the excerpt's range within the block;
    // fall back to flashing the whole block.
    let range = null;
    if (excerpt && window.CSS?.highlights && typeof Highlight === 'function') {
      range = findTextRange(el, excerpt);
    }
    if (range) {
      CSS.highlights.set('reheat-excerpt', new Highlight(range));
      const rect = range.getBoundingClientRect();
      window.scrollBy({
        top: rect.top + rect.height / 2 - window.innerHeight / 2,
        behavior: 'smooth',
      });
    } else {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      flashEl = el;
      el.classList.add('reheat-flash');
    }
    cleanupTimer = setTimeout(clearHighlights, 2500);
    return true;
  }

  // --- live scan visualization (driven by the side panel while analyzing) ---

  const SCAN_COLORS = 6;
  let scanBlockEl = null;
  let scanRanges = []; // {color, range, excerpt}

  function scanClearHighlights() {
    if (!window.CSS?.highlights) return;
    for (let i = 0; i < SCAN_COLORS; i++) CSS.highlights.delete(`reheat-scan-${i}`);
    CSS.highlights.delete('reheat-scan-active');
  }

  // Re-render the scan highlights; the active excerpt (if any) gets the bright
  // spotlight style, everything else keeps its assigned color.
  function renderScan(activeExcerpt) {
    if (!window.CSS?.highlights || typeof Highlight !== 'function') return;
    const groups = Array.from({ length: SCAN_COLORS }, () => []);
    let activeRange = null;
    for (const r of scanRanges) {
      if (activeExcerpt && r.excerpt === activeExcerpt) activeRange = r.range;
      else groups[r.color].push(r.range);
    }
    for (let i = 0; i < SCAN_COLORS; i++) {
      if (groups[i].length) CSS.highlights.set(`reheat-scan-${i}`, new Highlight(...groups[i]));
      else CSS.highlights.delete(`reheat-scan-${i}`);
    }
    if (activeRange) {
      CSS.highlights.set('reheat-scan-active', new Highlight(activeRange));
      // Gently keep the active bit in view without jittering on every change.
      const rect = activeRange.getBoundingClientRect();
      if (rect.top < 80 || rect.bottom > window.innerHeight - 80) {
        window.scrollBy({
          top: rect.top + rect.height / 2 - window.innerHeight * 0.4,
          behavior: 'smooth',
        });
      }
    } else {
      CSS.highlights.delete('reheat-scan-active');
    }
  }

  function scanFocus(sourceId) {
    scanClearHighlights();
    scanRanges = [];
    if (scanBlockEl) scanBlockEl.classList.remove('reheat-scanning', 'reheat-scanning-active');
    scanBlockEl = document.querySelector(`[data-reheat-id="${sourceId}"]`);
    if (!scanBlockEl) return;
    scanBlockEl.classList.add('reheat-scanning');
    scanBlockEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function scanParts(sourceId, parts) {
    const el = document.querySelector(`[data-reheat-id="${sourceId}"]`) || scanBlockEl;
    if (!el) return;
    scanRanges = [];
    for (const p of parts) {
      if (!p.excerpt) continue;
      const range = findTextRange(el, p.excerpt);
      if (range) scanRanges.push({ color: (p.color || 0) % SCAN_COLORS, range, excerpt: p.excerpt });
    }
    renderScan(null);
  }

  function scanActive(sourceId, excerpt) {
    const el = document.querySelector(`[data-reheat-id="${sourceId}"]`) || scanBlockEl;
    if (!el) return;
    if (!excerpt) {
      // The whole block is being considered — brighten its outline.
      el.classList.add('reheat-scanning-active');
      renderScan(null);
      return;
    }
    el.classList.remove('reheat-scanning-active');
    // Single-part steps may skip SCAN_PARTS — build the range on demand.
    if (!scanRanges.some((r) => r.excerpt === excerpt)) {
      const range = findTextRange(el, excerpt);
      if (range) {
        scanRanges.push({ color: scanRanges.length % SCAN_COLORS, range, excerpt });
      }
    }
    renderScan(excerpt);
  }

  function scanDone() {
    scanClearHighlights();
    scanRanges = [];
    if (scanBlockEl) {
      scanBlockEl.classList.remove('reheat-scanning', 'reheat-scanning-active');
      scanBlockEl = null;
    }
  }

  const style = document.createElement('style');
  style.textContent = `
    .reheat-flash { outline: 3px solid #ff7a3c !important; outline-offset: 2px; border-radius: 3px; }
    ::highlight(reheat-excerpt) { background-color: #ff7a3c; color: #16181b; }
    .reheat-scanning {
      outline: 2px dashed rgba(255, 122, 60, 0.8) !important;
      outline-offset: 3px;
      border-radius: 3px;
      animation: reheat-pulse 1.2s ease-in-out infinite;
    }
    .reheat-scanning-active { outline-style: solid !important; }
    @keyframes reheat-pulse {
      0%, 100% { outline-color: rgba(255, 122, 60, 0.9); }
      50% { outline-color: rgba(255, 122, 60, 0.35); }
    }
    ::highlight(reheat-scan-0) { background-color: rgba(255, 122, 60, 0.30); }
    ::highlight(reheat-scan-1) { background-color: rgba(64, 192, 183, 0.30); }
    ::highlight(reheat-scan-2) { background-color: rgba(171, 130, 255, 0.30); }
    ::highlight(reheat-scan-3) { background-color: rgba(120, 200, 80, 0.30); }
    ::highlight(reheat-scan-4) { background-color: rgba(90, 160, 255, 0.30); }
    ::highlight(reheat-scan-5) { background-color: rgba(255, 120, 180, 0.30); }
    ::highlight(reheat-scan-active) { background-color: #ff7a3c; color: #16181b; }
  `;
  document.documentElement.appendChild(style);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'REHEAT_EXTRACT') {
      sendResponse(extract());
    } else if (msg.type === 'REHEAT_GET_BLOCKS') {
      sendResponse(getBlocks(msg.ranges || []));
    } else if (msg.type === 'REHEAT_SCROLL_TO') {
      sendResponse({ ok: scrollToSource(msg.sourceId, msg.text, msg.excerpt) });
    } else if (msg.type === 'REHEAT_SCAN_FOCUS') {
      scanFocus(msg.sourceId);
      sendResponse({});
    } else if (msg.type === 'REHEAT_SCAN_PARTS') {
      scanParts(msg.sourceId, msg.parts || []);
      sendResponse({});
    } else if (msg.type === 'REHEAT_SCAN_ACTIVE') {
      scanActive(msg.sourceId, msg.excerpt || null);
      sendResponse({});
    } else if (msg.type === 'REHEAT_SCAN_DONE') {
      scanDone();
      sendResponse({});
    }
  });
})();
