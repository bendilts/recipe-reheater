# Recipe Reheater

A Manifest V3 Chrome extension that scans the current page for recipes using
**Gemini Nano** (Chrome's built-in Prompt API) and renders each one in a
**side panel** as a tabular timeline: ingredients down the left column,
instruction steps flowing chronologically left-to-right, with rowspans showing
which ingredients feed into which step. Every cell links back to the spot on
the page where that ingredient or instruction is written — click a cell to
focus the scanned tab and scroll there.

The extension's only host access is **activeTab**: it can read just the tabs
whose toolbar icon you've clicked, and nothing else. The panel is **per-tab**:
it always shows the scan state of the tab you're looking at, and scans keep
running when you switch away. A tab that hasn't been granted yet shows a
prompt to click the microwave icon; clicking it grants that tab too, so scans
can run concurrently. Finished scans are cached per-URL, so revisiting a
scanned page repaints instantly.

## Files

- `manifest.json` — MV3 manifest (side panel + `activeTab`/`scripting`/
  `storage`/`sidePanel`; no host permissions — activeTab is the only page
  access, which keeps the Web Store review out of the broad-host lane).
- `background.js` — opens the side panel from `action.onClicked` (NOT
  `openPanelOnActionClick`, which wouldn't grant activeTab) so every icon
  click both opens the panel and grants access to the clicked tab, then
  notifies the panel so it can refresh that tab's session.
- `sidepanel.html` / `sidepanel.js` — the panel page and its entry module.
- `js/panel.js` — `SidePanel`: owns the DOM, tracks the active tab
  (`tabs.onActivated`), keeps one `ScanSession` per tab, repaints from the
  active tab's session; paints a click-the-icon prompt for tabs that have no
  activeTab grant yet.
- `js/session.js` — `ScanSession`: one tab's scan state (status line, bar,
  results, dev data), pinned to its tabId; caches finished scans per-URL in
  `chrome.storage.local` (survives browser restarts, newest 20 kept). On
  restore it re-tags the page and verifies the cached links still land on
  their text, clearing the cache if the page has changed.
- `js/scanner.js` — `RecipeScanner`: the full Nano pipeline for one tab
  (locate → harvest → extract → split → structure).
- `js/nano.js` — `promptOnce`: one schema-constrained Gemini Nano call;
  all calls (across all tabs) serialize through a shared FIFO queue.
- `js/tab-io.js` — `TabConnection`: injection + messaging pinned to one tab,
  plus jump-to-source; `restrictedReason` URL checks.
- `js/recipe-table.js` / `js/dev-view.js` — `RecipeTableView` and `DevView`
  renderers for the panel's two views.
- `js/prompts.js` / `js/text-utils.js` / `js/progress.js` — prompt text +
  schemas, pure text helpers (quote alignment, chunking, span merging), and
  the per-session live status ticker.
- `content.js` — injected on demand; tags text blocks with `data-reheat-id`,
  returns outline/full text for the model, and handles scroll-to-source
  requests with excerpt-level highlighting (CSS Custom Highlight API).
- `icons/` — microwave icon in 16/48/128 px (generated from
  `icons/microwave.svg`).
- `demo-sites/` — two synthetic recipe pages for testing/screenshots. Serve
  them over HTTP (`python3 -m http.server` in `demo-sites/`) — `file://`
  injection is unreliable under activeTab.
- `PRIVACY.md` / `store-listing.md` — privacy policy and Chrome Web Store
  listing copy (not shipped in the extension package).

## How it works

Gemini Nano is a small model, so the work is many focused calls:

1. **Outline** — `content.js` tags every readable block on the page and
   returns short previews (whole page, no budget cutoff).
2. **Locate** — the outline is chunked (~5k chars, overlapping) and each chunk
   is scanned by Nano for spans holding an actual, specific recipe (quantities
   + steps, not narration). Spans are padded and merged.
3. **Harvest** — the full text (up to 1500 chars/block) of just those spans is
   fetched; Nano then only ROUTES line ids into title/ingredients/steps — the
   text itself is looked up locally, never transcribed by the model.
4. **Split** — each long step paragraph is broken into distinct actions
   (combination events and stages), returned as verbatim quotes that are
   coverage-checked so dropped text is recovered, not lost. Quotes double as
   highlight ranges within the paragraph.
5. **Structure** — for each action in order, Nano picks which items it uses
   from a pool of ingredients/mixtures with integer ids; used items leave the
   pool and the action's output joins it. This yields a tree by construction.
   "Divided" ingredients stay in the pool and get one table row per portion.
6. **Table** — a step's column is one past its latest input, its rowspan
   covers everything it transitively consumes, and its colspan stretches right
   until the step that consumes it. No-input prep steps render as top banner
   rows; steps that touch ALL ingredients (final assembly, baking) render as
   chronological bottom banner rows, absorbing their single ingredient inline
   when they have exactly one.

The **Dev** view shows the raw result of every call, with each piece of text
as a clickable link that highlights its source on the page, and a **Copy full
output** button for troubleshooting. It's hidden by default — click the
**Recipe Reheater** title five times to reveal the Recipes/Dev tabs (they
hide again when the panel is closed and reopened).

## Requirements

- Chrome **138+** on desktop (the Prompt API is available to extensions
  without flags from 138).
- Gemini Nano downloads on first use (~a few GB; needs sufficient disk/VRAM).
  The panel shows download progress. See `chrome://on-device-internals` to
  debug model availability.

## Install & test in Chrome

1. Open `chrome://extensions`.
2. Toggle **Developer mode** on (top-right).
3. Click **Load unpacked** and select this folder (`recipe-reheater`).
4. Open a recipe page, click the microwave icon to open the side panel, then click
   **Reheat recipe!**.
5. First run may pause to download Gemini Nano. Once the table renders, click
   any cell to jump to its source (highlighted in orange).

Panel debugging: right-click inside the panel → **Inspect**.

Dev loop: `sidepanel.*` changes apply on panel reopen; `content.js` changes
need a page refresh; `manifest.json`/`background.js` changes need the ↻
reload button on `chrome://extensions`.

## Packaging for the Chrome Web Store

```sh
./pack.sh   # writes dist/recipe-reheater-<version>.zip
```

The zip contains only what ships: `manifest.json`, `background.js`,
`content.js`, `sidepanel.*`, `print.html`, `js/`, and `icons/*.png`.
Store listing copy and permission justifications live in `store-listing.md`.

## Regenerating icons

```sh
cd icons
for s in 16 48 128; do rsvg-convert -w $s -h $s microwave.svg -o icon$s.png; done
```
