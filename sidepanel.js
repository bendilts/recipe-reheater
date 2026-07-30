// Entry point: everything lives in classes under js/ —
//   SidePanel (js/panel.js)        DOM + active-tab tracking, one session/tab
//   ScanSession (js/session.js)    per-tab state: status, results, cache
//   RecipeScanner (js/scanner.js)  the Nano pipeline for one tab
//   TabConnection (js/tab-io.js)   messaging pinned to one tabId
//   RecipeTableView / DevView      renderers for the two panel views
//   promptOnce (js/nano.js)        shared, serialized Gemini Nano calls

import { SidePanel } from './js/panel.js';

new SidePanel().init();
