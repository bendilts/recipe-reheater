// ---------------------------------------------------------------------------
// Table layout
//
// Renders the classic tabular-recipe grid: ingredients down the left column,
// steps as cells to the right, chronological left-to-right. A step cell spans
// the rows of everything it consumes (rowspan) and stretches right until the
// step that consumes *it* begins (colspan). Runs of pass-through steps (each
// consuming only the previous step) share one cell instead of a column each.
//
// One view instance owns one container element; render() repaints it for
// whichever tab's session is being shown, wiring cell clicks to that
// session's jump callback.
// ---------------------------------------------------------------------------

export class RecipeTableView {
  constructor(container) {
    this.container = container;
    this.jump = () => {};
  }

  // data: { recipes } | null; jump(target): scroll the owning tab to a source.
  render(data, jump) {
    this.jump = jump || (() => {});
    this.container.textContent = '';
    for (const recipe of data?.recipes || []) {
      const el = this.renderRecipe(recipe);
      if (el) this.container.appendChild(el);
    }
  }

  renderRecipe(recipe) {
    const ings = recipe.ingredients || [];
    const nIng = ings.length;

    // Sanitize the graph: valid indexes only, steps may only reference
    // earlier steps.
    const steps = (recipe.steps || []).map((s, i) => ({
      index: i,
      text: s.text || '',
      excerpt: typeof s.excerpt === 'string' ? s.excerpt : null,
      sourceId: Number.isInteger(s.sourceId) ? s.sourceId : null,
      resultName: typeof s.resultName === 'string' ? s.resultName.trim().slice(0, 60) : '',
      ingIn: [
        ...new Set(
          (s.ingredientInputs || []).filter((j) => Number.isInteger(j) && j >= 0 && j < nIng)
        ),
      ],
      stepIn: [
        ...new Set((s.stepInputs || []).filter((j) => Number.isInteger(j) && j >= 0 && j < i)),
      ],
    }));
    if (!nIng && !steps.length) return null;

    // The grid is a tree: each ingredient/step feeds at most one later step.
    // First consumer wins; duplicate references are dropped.
    const ingConsumer = new Array(nIng).fill(null);
    const stepConsumer = new Array(steps.length).fill(null);
    for (const s of steps) {
      s.ingIn = s.ingIn.filter((j) =>
        ingConsumer[j] === null ? ((ingConsumer[j] = s.index), true) : false
      );
      s.stepIn = s.stepIn.filter((j) =>
        stepConsumer[j] === null ? ((stepConsumer[j] = s.index), true) : false
      );
    }

    // Major-component headers: a join (a step combining two or more mixtures)
    // is where components meet — each joined-in step completes a component
    // ("meringue", "baked pie shell") and its cell gets the model-given
    // resultName as a small title. A branch that contains a join itself is
    // the accumulating assembly, not a component, and stays untitled. Linear
    // recipes have no joins and so no headers.
    const hasJoin = new Array(steps.length).fill(false);
    for (const s of steps) {
      hasJoin[s.index] = s.stepIn.length >= 2 || s.stepIn.some((j) => hasJoin[j]);
    }
    const componentName = new Array(steps.length).fill(null);
    for (const s of steps) {
      if (s.stepIn.length < 2) continue;
      for (const j of s.stepIn) {
        if (!hasJoin[j] && steps[j].resultName) componentName[j] = steps[j].resultName;
      }
    }

    // A step with no inputs at all ("preheat oven") renders as a full-width
    // banner row instead of a grid cell: on top if it precedes the first real
    // step, otherwise slotted into the chain cell of the step immediately
    // before it — keeping its chronological place — or, with no grid to
    // join, below the table.
    const noInput = (s) => !s.ingIn.length && !s.stepIn.length;
    const banners = steps.filter(noInput);
    let real = steps.filter((s) => !noInput(s));
    // With no grid at all, list every step below the ingredients in order.
    const firstRealIndex = real.length ? real[0].index : -1;
    const topBanners = banners.filter((s) => s.index < firstRealIndex);
    const bottomBanners = banners.filter((s) => !topBanners.includes(s));

    // Consecutive pass-through steps — each consuming ONLY the previous step —
    // occupy the same rows and would render as a run of tall, thin cells. Fold
    // each such run into its head step's cell; the cell lists every step in
    // the run as its own clickable area.
    const isReal = new Set(real.map((s) => s.index));
    const chainNext = new Array(steps.length).fill(null);
    const inChain = new Array(steps.length).fill(false);
    for (const s of real) {
      const c = stepConsumer[s.index];
      if (c !== null && isReal.has(c) && steps[c].stepIn.length === 1 && !steps[c].ingIn.length) {
        chainNext[s.index] = c;
        inChain[c] = true;
      }
    }
    const groups = [];
    for (const s of real) {
      if (inChain[s.index]) continue; // listed inside its chain head's group
      const members = [s];
      for (let j = chainNext[s.index]; j !== null; j = chainNext[j]) members.push(steps[j]);
      groups.push({ head: s, tail: members[members.length - 1], members });
    }

    // A mid-recipe banner ("set aside") belongs alongside the work it follows:
    // slot it into the chain cell holding the step immediately before it, at
    // its chronological position — a bottom-of-table row would lose its place
    // in the recipe's order. Banners are processed in index order, so one
    // whose predecessor is an already-absorbed banner stacks in after it.
    const chainAbsorbed = new Set();
    for (const b of bottomBanners) {
      const prev = steps[b.index - 1];
      for (const g of groups) {
        const k = g.members.indexOf(prev);
        if (k >= 0) {
          g.members.splice(k + 1, 0, b);
          chainAbsorbed.add(b);
          break;
        }
      }
    }

    // A group that (transitively) touches EVERY ingredient (final assembly,
    // baking, serving) would render as one giant cell filling the whole
    // right-hand side of the table. Show its members as full-width rows below
    // the grid instead — same members, same order, banner visuals — and let
    // its mixture inputs extend to the table edge.
    const leafSets = new Array(steps.length);
    for (const s of steps) {
      const set = new Set(s.ingIn);
      for (const j of s.stepIn) for (const v of leafSets[j]) set.add(v);
      leafSets[s.index] = set;
    }
    const absorbed = new Array(nIng).fill(false);
    const tailBanners = [];
    for (const g of [...groups]) {
      if (!nIng || leafSets[g.head.index].size !== nIng) continue;
      groups.splice(groups.indexOf(g), 1);
      if (g.head.ingIn.length === 1) {
        // A bannered head with a single direct ingredient absorbs it: no
        // separate ingredient row, the banner shows the ingredient inline.
        g.head.absorbedIngredient = ings[g.head.ingIn[0]];
        absorbed[g.head.ingIn[0]] = true;
      } else {
        // Its ingredients lose their consumer: they render as unconsumed rows.
        for (const j of g.head.ingIn) ingConsumer[j] = null;
      }
      for (const j of g.head.stepIn) stepConsumer[j] = null;
      tailBanners.push(...g.members);
    }
    const pulled = new Set(tailBanners);
    real = real.filter((s) => !pulled.has(s));

    // Column = one past the latest input (ingredients live in column 0).
    const colOf = new Array(steps.length).fill(0);
    for (const s of real) {
      let c = 1;
      for (const j of s.stepIn) c = Math.max(c, colOf[j] + 1);
      colOf[s.index] = c;
    }
    const nCols = real.length ? 1 + Math.max(...real.map((s) => colOf[s.index])) : 1;

    // Row order: depth-first from the final steps so each cell's inputs occupy
    // contiguous rows. Children are ordered chronologically — sub-mixtures by
    // when they were produced, direct ingredients at the moment this step uses
    // them (tie-broken by their order in the ingredient list).
    const rowOf = new Array(nIng).fill(-1);
    let nextRow = 0;
    const placeRows = (s) => {
      const children = [
        ...s.stepIn.map((j) => ({ isStep: true, key: j, tie: 0, j })),
        ...s.ingIn.map((j) => ({ isStep: false, key: s.index, tie: j, j })),
      ].sort((a, b) => a.key - b.key || a.tie - b.tie);
      for (const ch of children) {
        if (ch.isStep) placeRows(steps[ch.j]);
        else rowOf[ch.j] = nextRow++;
      }
    };
    for (const root of real) {
      if (stepConsumer[root.index] === null) placeRows(root);
    }
    for (let j = 0; j < nIng; j++) {
      if (rowOf[j] < 0 && !absorbed[j]) rowOf[j] = nextRow++;
    }
    const nRows = nextRow;

    // Row span of each step = span of everything it (transitively) consumes.
    const spanOf = new Array(steps.length).fill(null);
    for (const s of real) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const j of s.ingIn) {
        lo = Math.min(lo, rowOf[j]);
        hi = Math.max(hi, rowOf[j]);
      }
      for (const j of s.stepIn) {
        lo = Math.min(lo, spanOf[j][0]);
        hi = Math.max(hi, spanOf[j][1]);
      }
      spanOf[s.index] = [lo, hi];
    }

    // A cell stretches right until its consumer's column (or the table edge).
    const cellsByRow = Array.from({ length: nRows }, () => []);
    for (let j = 0; j < nIng; j++) {
      if (absorbed[j]) continue;
      const end = ingConsumer[j] !== null ? colOf[ingConsumer[j]] : nCols;
      cellsByRow[rowOf[j]].push({
        col: 0,
        colspan: end,
        rowspan: 1,
        text: ings[j].text,
        excerpt: ings[j].text, // highlight just this ingredient within its block
        sourceId: Number.isInteger(ings[j].sourceId) ? ings[j].sourceId : null,
        cls: 'ing',
      });
    }
    for (const { head, tail, members } of groups) {
      // Every step in the run has the head's row span (pass-through steps
      // consume nothing new; absorbed banners consume nothing at all), so the
      // merged cell keeps the head's rows and stretches right to the last
      // CHAIN member's consumer — the tail, which stays the last chain member
      // even when absorbed banners slot in after it.
      const [lo, hi] = spanOf[head.index];
      const end = stepConsumer[tail.index] !== null ? colOf[stepConsumer[tail.index]] : nCols;
      // A folded chain finishes its component at whichever member completes
      // it (usually the tail) — the whole cell wears that title.
      const named = members.filter((m) => componentName[m.index]);
      cellsByRow[lo].push({
        col: colOf[head.index],
        colspan: end - colOf[head.index],
        rowspan: hi - lo + 1,
        header: named.length ? componentName[named[named.length - 1].index] : null,
        text: head.text,
        excerpt: head.excerpt,
        sourceId: head.sourceId,
        cls: 'step',
        parts:
          members.length > 1
            ? members.map((m) => ({ text: m.text, excerpt: m.excerpt, sourceId: m.sourceId }))
            : null,
      });
    }

    // Build the DOM.
    const section = document.createElement('section');
    const h2 = document.createElement('h2');
    h2.textContent = recipe.title || 'Recipe';
    section.appendChild(h2);

    const table = document.createElement('table');
    const bannerRow = (b) => {
      const tr = document.createElement('tr');
      const td = this.makeCell({ ...b, colspan: nCols, rowspan: 1, cls: 'banner' });
      if (b.absorbedIngredient) {
        const ing = b.absorbedIngredient;
        const chip = document.createElement('span');
        chip.className = 'banner-ing';
        chip.textContent = ing.text;
        chip.title = 'Jump to this ingredient on the page';
        chip.addEventListener('click', (e) => {
          e.stopPropagation();
          this.jump({
            sourceId: Number.isInteger(ing.sourceId) ? ing.sourceId : null,
            text: ing.text,
            excerpt: ing.text,
          });
        });
        td.appendChild(document.createTextNode(' '));
        td.appendChild(chip);
      }
      tr.appendChild(td);
      table.appendChild(tr);
    };
    for (const b of topBanners) bannerRow(b);
    for (const row of cellsByRow) {
      const tr = document.createElement('tr');
      row.sort((a, b) => a.col - b.col);
      for (const cell of row) tr.appendChild(this.makeCell(cell));
      table.appendChild(tr);
    }
    for (const b of tailBanners) bannerRow(b);
    for (const b of bottomBanners) {
      if (!chainAbsorbed.has(b) && !pulled.has(b)) bannerRow(b);
    }
    section.appendChild(table);
    return section;
  }

  makeCell(cell) {
    const td = document.createElement('td');
    td.className = cell.cls;
    if (cell.rowspan > 1) td.rowSpan = cell.rowspan;
    if (cell.colspan > 1) td.colSpan = cell.colspan;
    if (cell.header) {
      const h = document.createElement('div');
      h.className = 'cell-header';
      h.textContent = cell.header;
      td.appendChild(h);
    }
    if (cell.parts) {
      // A folded chain of pass-through steps: each one is its own clickable
      // area within the shared cell.
      td.classList.add('chain');
      for (const p of cell.parts) {
        const div = document.createElement('div');
        div.className = 'chain-part';
        div.textContent = p.text;
        div.title = 'Jump to this on the page';
        div.addEventListener('click', (e) => {
          e.stopPropagation();
          this.jump({ sourceId: p.sourceId, text: p.text, excerpt: p.excerpt || null });
        });
        td.appendChild(div);
      }
      // Clicking the cell outside any part acts like clicking the first part.
      const first = cell.parts[0];
      td.title = 'Jump to this on the page';
      td.addEventListener('click', () => {
        this.jump({ sourceId: first.sourceId, text: first.text, excerpt: first.excerpt || null });
      });
      return td;
    }
    td.appendChild(document.createTextNode(cell.text));
    td.title = 'Jump to this on the page';
    td.addEventListener('click', () => {
      this.jump({
        sourceId: cell.sourceId,
        text: cell.text,
        excerpt: cell.excerpt || null,
      });
    });
    return td;
  }
}
