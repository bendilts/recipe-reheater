// The printable view: a standalone light-themed page that renders one
// session's tables with the same RecipeTableView the panel uses, then opens
// the browser's print dialog. The panel writes the job to the 'print' key in
// chrome.storage.local just before opening this page, so the data survives a
// reload of this tab (and the key is simply overwritten by the next job).

import { RecipeTableView } from './recipe-table.js';

async function main() {
  const root = document.getElementById('tables');
  const { print: job } = await chrome.storage.local.get('print');
  if (!job?.data?.recipes?.length) {
    root.textContent = 'Nothing to print — scan a page from the side panel first.';
    return;
  }

  const title = job.data.recipes[0]?.title;
  if (title) document.title = title;
  const source = document.getElementById('source');
  source.textContent = job.url || '';
  source.href = job.url || '#';

  // Jump-to-source has no page to jump to here — render inert tables.
  new RecipeTableView(root).render(job.data, () => {});

  // Below the tables: the page text the recipes were built from, as
  // "Ingredients" and "Instructions" sections spanning first to last
  // referenced block.
  const sections = (job.sections || []).filter((s) => s?.blocks?.length);
  if (sections.length) {
    const wrap = document.getElementById('page-text');
    wrap.hidden = false;
    for (const s of sections) {
      const h = document.createElement('h2');
      h.textContent = s.title;
      wrap.appendChild(h);
      for (const t of s.blocks) {
        if (typeof t !== 'string' || !t.trim()) continue;
        const p = document.createElement('p');
        p.textContent = t;
        wrap.appendChild(p);
      }
    }
  }

  document.getElementById('print-again').addEventListener('click', () => window.print());
  // Let layout settle before the dialog snapshots the page.
  requestAnimationFrame(() => setTimeout(() => window.print(), 50));
}

main();
