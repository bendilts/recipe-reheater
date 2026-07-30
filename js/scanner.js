// The full Nano scan pipeline for one tab. Stateless between scans — a new
// RecipeScanner is created per run. It talks to its TabConnection (never "the
// active tab"), reports progress through the callbacks it was given, and
// returns { data, dev, message } when done. Several scanners can run at once
// (one per tab); their model calls interleave through nano.js's shared queue.

import { promptOnce, sessionStats } from './nano.js';
import {
  alignQuotes,
  chunkLines,
  componentName,
  contentWords,
  hasQuantity,
  isComponentHeader,
  mergeSpans,
  normText,
  stemWord,
  trunc,
} from './text-utils.js';
import {
  LOCATE_SYSTEM,
  LOCATE_SCHEMA,
  PICK_SYSTEM,
  PICK_SCHEMA,
  EXTRACT_SYSTEM,
  EXTRACT_SCHEMA,
  ING_SPLIT_SYSTEM,
  ING_SPLIT_SCHEMA,
  SPLIT_SYSTEM,
  SPLIT_SCHEMA,
  STEP_SYSTEM,
  STEP_SCHEMA,
  RESCUE_SYSTEM,
  RESCUE_SCHEMA,
  MIX_RESCUE_SYSTEM,
} from './prompts.js';

// The model-facing name of a pool item: ingredients carry their component tag
// ("…salted butter, softened (for the filling)") so near-identical lines are
// tellable apart. Rendered rows and cell headers always use the bare name —
// the tag exists only inside prompts.
const poolLabel = (it) => (it.component ? `${it.name} (for the ${it.component})` : it.name);

export class RecipeScanner {
  // tab: TabConnection; progress: Progress; onBar(fraction|null),
  // onData({recipes}), onDev(dev): incremental updates as phases finish.
  constructor({ tab, progress, onBar, onData, onDev }) {
    this.tab = tab;
    this.progress = progress;
    this.onBar = onBar || (() => {});
    this.onData = onData || (() => {});
    this.onDev = onDev || (() => {});
  }

  prompt(systemPrompt, userText, schema) {
    return promptOnce(systemPrompt, userText, schema, (d) => this.progress.note(d));
  }

  // Stamp the current session-cache counters onto the dev object on every
  // emit, so the dev panel's numbers stay live as the scan progresses.
  emitDev(dev) {
    dev.nano = sessionStats();
    this.onDev(dev);
  }

  async scan() {
    const page = await this.tab.extract();
    if (!page || !page.blocks.length) {
      return { data: { recipes: [] }, dev: null, message: 'Nothing readable on this page.' };
    }

    // Phase 1: locate recipe spans in a condensed outline of the WHOLE page.
    const chunks = chunkLines(page.blocks, 5000, 8);
    const rawSpans = [];
    const devLocate = [];
    for (let c = 0; c < chunks.length; c++) {
      const chunk = chunks[c];
      this.progress.begin(`Locating recipes ${c + 1}/${chunks.length}`);
      const first = chunk[0].id;
      const last = chunk[chunk.length - 1].id;
      const entry = { first, last, found: [], error: null };
      devLocate.push(entry);
      try {
        const outline = chunk.map((b) => `[${b.id}] ${b.text}`).join('\n');
        const res = await this.prompt(
          LOCATE_SYSTEM,
          `Page title: ${page.title}\n\n${outline}`,
          LOCATE_SCHEMA
        );
        for (const f of res.found || []) {
          if (!Number.isInteger(f.startId) || !Number.isInteger(f.endId)) continue;
          const start = Math.max(first, Math.min(f.startId, f.endId));
          const end = Math.min(last, Math.max(f.startId, f.endId));
          if (start > end) continue;
          rawSpans.push({ start, end });
          entry.found.push({ title: f.title || '', start, end });
        }
      } catch (e) {
        entry.error = String(e.message || e);
        console.warn('Locate failed for section', first, last, e);
      }
    }
    let spans = mergeSpans(rawSpans, 4, 2, page.blocks.length);

    // A page almost never has more than one real recipe; extra spans are
    // recipe-shaped exposition or comments that fooled an isolated locate
    // window. One more call compares the candidates and keeps only the span
    // holding the primary recipe. On failure, keep all spans (old behavior).
    let devPick = null;
    if (spans.length > 1) {
      this.progress.begin('Choosing the main recipe');
      devPick = { candidates: spans, chosen: null, error: null };
      const perCand = Math.floor(6000 / spans.length);
      const sections = spans
        .map((s, i) => {
          const lines = page.blocks
            .filter((b) => b.id >= s.start && b.id <= s.end)
            .map((b) => `[${b.id}] ${b.text}`)
            .join('\n')
            .slice(0, perCand);
          return `Candidate ${i + 1}:\n${lines}`;
        })
        .join('\n\n');
      try {
        const res = await this.prompt(
          PICK_SYSTEM,
          `Page title: ${page.title}\n\n${sections}`,
          PICK_SCHEMA
        );
        if (Number.isInteger(res.main) && res.main >= 1 && res.main <= spans.length) {
          devPick.chosen = res.main - 1;
          spans = [spans[res.main - 1]];
        } else {
          devPick.error = `pick returned ${JSON.stringify(res.main)}`;
        }
      } catch (e) {
        devPick.error = String(e.message || e);
        console.warn('Recipe pick failed, keeping all spans', e);
      }
    }

    const dev = {
      map: page.blocks,
      locate: devLocate,
      spans,
      pick: devPick,
      harvested: [],
      extract: [],
      recipes: [],
    };
    this.emitDev(dev);
    if (!spans.length) {
      return { data: { recipes: [] }, dev, message: 'No recipes found on this page.' };
    }

    // Phase 2: harvest the full text of the located spans.
    this.progress.begin('Reading recipe text');
    const harvested = await this.tab.harvest(spans);
    dev.harvested = harvested || [];
    this.emitDev(dev);

    // Phase 3: identify each span's recipes. The model only routes line ids;
    // the text itself is looked up locally from the harvest.
    const blockText = new Map(dev.harvested.map((b) => [b.id, b.text]));
    const recipes = [];
    for (let sIdx = 0; sIdx < spans.length; sIdx++) {
      const span = spans[sIdx];
      const blocksIn = dev.harvested.filter((b) => b.id >= span.start && b.id <= span.end);
      if (!blocksIn.length) continue;
      this.progress.begin(`Reading recipe ${sIdx + 1}/${spans.length}`);
      // Per-line truncation: extraction only routes ids (full text is looked
      // up locally), so the model needs enough of each line to classify it —
      // not whole blog paragraphs, which can blow the char cap before the
      // instruction lines even appear.
      const lines = blocksIn
        .map((b) => `[${b.id}] ${trunc(b.text, 200)}`)
        .join('\n')
        .slice(0, 9000);
      try {
        const extracted = await this.prompt(
          EXTRACT_SYSTEM,
          `Page title: ${page.title}\n\nPage text:\n${lines}`,
          EXTRACT_SCHEMA
        );
        for (const r of extracted.recipes || []) {
          const uniqIds = (arr) => [...new Set((arr || []).filter(Number.isInteger))];
          // Comment sections open with unmistakable metadata lines
          // ("Kathleen says: July 28, 2026 Reply"). Extraction sometimes
          // routes the whole section as steps — comments quote and discuss
          // the recipe convincingly — so everything at or past the first
          // such line is cut before it can reach the pool walk.
          const commentsAt =
            blocksIn.find(
              (b) =>
                (/\b(says|replied)\s*:/i.test(b.text) && /\breply\b/i.test(b.text)) ||
                /^leave a comment\b/i.test(b.text)
            )?.id ?? Infinity;
          // Group headers ("For the crust") that slip through extraction as
          // ingredients are dropped here, before they can enter the pool.
          const ingIds = uniqIds(r.ingredientIds).filter(
            (id) => id < commentsAt && blockText.has(id) && !isComponentHeader(blockText.get(id))
          );
          const stepIds = uniqIds(r.stepIds).filter(
            (id) => id < commentsAt && blockText.has(id) && !ingIds.includes(id)
          );
          const nCut = uniqIds(r.stepIds).filter((id) => id >= commentsAt).length;
          if (nCut) console.warn(`Comments section at [${commentsAt}]: cut ${nCut} routed step id(s)`);
          // Backstop: extraction sometimes stops routing ingredients at a
          // late "For the ..." group header, silently dropping the whole
          // group — the steps that need those items then consume whatever
          // mixture is at hand and the recipe graph collapses. A line the
          // model routed nowhere, sitting between the first ingredient and
          // the first step and carrying a quantity, is an ingredient.
          if (ingIds.length && stepIds.length) {
            const firstIng = Math.min(...ingIds);
            const firstStep = Math.min(...stepIds);
            const routed = new Set([...ingIds, ...stepIds]);
            const recovered = blocksIn
              .filter(
                (b) =>
                  b.id > firstIng &&
                  b.id < firstStep &&
                  !routed.has(b.id) &&
                  hasQuantity(b.text) &&
                  b.text.length <= 200 &&
                  !/^(makes|serves|yields?|prep|cook|total|time)\b/i.test(b.text.trim())
              )
              .map((b) => b.id);
            if (recovered.length) {
              console.warn('Extraction dropped ingredient lines, recovering:', recovered);
              ingIds.push(...recovered);
              ingIds.sort((a, b) => a - b);
            }
          }
          if (!ingIds.length && !stepIds.length) continue;

          // Component tags: the group headers filtered out of ingIds still
          // say which component each ingredient belongs to — "FILLING" is
          // what tells its "salted butter, softened" apart from the
          // frosting's. Walk the span once, tracking the latest header.
          const ingSet = new Set(ingIds);
          const componentOf = new Map();
          let comp = '';
          for (const b of blocksIn) {
            if (isComponentHeader(b.text)) comp = componentName(b.text);
            else if (ingSet.has(b.id)) componentOf.set(b.id, comp);
          }

          const ingredients = [];
          for (const id of ingIds) {
            const text = blockText.get(id);
            // A very long "ingredient" is usually several run together —
            // split it verbatim so each gets its own row.
            if (text.length > 120) {
              try {
                const sp = await this.prompt(ING_SPLIT_SYSTEM, text, ING_SPLIT_SCHEMA);
                const items = (sp.ingredients || [])
                  .map((t) => t.trim())
                  .filter((t) => t.length >= 3 && !isComponentHeader(t));
                if (items.length > 1) {
                  for (const t of items)
                    ingredients.push({ text: t, sourceId: id, component: componentOf.get(id) || '' });
                  continue;
                }
              } catch (e) {
                console.warn('Ingredient split failed, keeping whole block:', e);
              }
            }
            ingredients.push({ text, sourceId: id, component: componentOf.get(id) || '' });
          }
          const steps = stepIds.map((id) => ({ text: blockText.get(id), sourceId: id }));
          recipes.push({ title: r.title || '', ingredients, steps });
        }
      } catch (e) {
        console.warn('Extraction failed for span', span, e);
      }
    }
    dev.extract = recipes;
    this.emitDev(dev);
    if (!recipes.length) {
      return { data: { recipes: [] }, dev, message: 'No recipes found on this page.' };
    }

    // One model call per step from here on — track them all for the bar.
    const counter = {
      done: 0,
      total: recipes.reduce((n, r) => n + (r.steps?.length || 0), 0),
    };
    this.onBar(0);
    const resolved = [];
    for (let r = 0; r < recipes.length; r++) {
      const name = recipes[r].title || `recipe ${r + 1}`;
      const devRec = { title: name, steps: [], repairs: [], reattach: [], truncated: null };
      dev.recipes.push(devRec);
      resolved.push(await this.resolveStructure(recipes[r], trunc(name, 20), counter, devRec));
      this.onData({ recipes: [...resolved] }); // show tables as they finish
      this.emitDev(dev);
    }

    // Success needs no status line — the rendered tables ARE the result.
    return { data: { recipes: resolved }, dev, message: '' };
  }

  // Walk a recipe's steps in order, asking the model which pool items each
  // step consumes. Produces steps in the ingredientInputs/stepInputs graph
  // format the renderer consumes.
  async resolveStructure(recipe, recipeLabel, counter, devRec) {
    const ings = recipe.ingredients || [];
    const rawSteps = recipe.steps || [];

    let nextId = 0;
    const pool = ings.map((ing, i) => ({
      id: nextId++,
      name: ing.text,
      component: ing.component || '',
      isStep: false,
      ingIndex: i,
      // "divided" ingredients are used in several portions: they stay in the
      // pool after use, and each use gets its own row in the table.
      reusable: /\bdivided\b/i.test(ing.text || ''),
      instanceIndex: null,
      used: false,
    }));

    // The rendered ingredient column: one row per use (in use order); unused
    // ingredients are appended at the end.
    const instances = [];
    const steps = [];
    // The part text behind each pushed step (parallel to `steps`), kept for
    // the unused-ingredient rescue pass below.
    const stepTexts = [];

    // Circuit breaker for junk tails: extraction sometimes routes the page's
    // trailing bio/promo/notes as steps. Real instruction lists don't have
    // this many consecutive lines that change nothing, and each junk step
    // still costs a split call plus one analysis per part — and any stray
    // "action" among them absorbs the working mixture (the end product).
    let inertRun = 0;

    for (let i = 0; i < rawSteps.length; i++) {
      const raw = rawSteps[i];
      const stepsBefore = steps.length;
      // One compact label for the whole step — the page's live scan
      // highlights show the fine-grained detail (splits, active part).
      this.progress.begin(`${recipeLabel} · step ${i + 1}/${rawSteps.length}`);
      // A step's unit of bar progress is subdivided among its model calls —
      // the split pass plus one analysis call per part — so the bar creeps
      // forward within long paragraphs instead of jumping once per step.
      // sub.total is provisional until the split reveals the part count.
      const sub = { done: 0, total: raw.text.length >= 80 ? 2 : 1 };
      const tick = () =>
        this.onBar((counter.done + Math.min(sub.done / sub.total, 1)) / counter.total);
      tick();
      this.tab.scanMsg({ type: 'REHEAT_SCAN_FOCUS', sourceId: raw.sourceId });

      const devStep = {
        text: raw.text,
        sourceId: raw.sourceId,
        split: { skipped: true },
        parts: [],
      };
      devRec?.steps.push(devStep);

      // Pass 1: split a paragraph that performs several actions into
      // individual sub-steps, each a verbatim quote (also used to highlight
      // just that part of the paragraph on the page). The quotes are then
      // coverage-checked against the paragraph so dropped text is recovered,
      // not silently lost.
      let parts = [{ text: raw.text, excerpt: null, origin: 'whole' }];
      if (raw.text.length >= 80) {
        try {
          const res = await this.prompt(SPLIT_SYSTEM, raw.text, SPLIT_SCHEMA);
          const quotes = (res.steps || [])
            .map((s) => (s.quote || '').trim())
            .filter((q) => q.length >= 3)
            .slice(0, 8);
          if (quotes.length) {
            const aligned = alignQuotes(raw.text, quotes);
            // Every quote can be dropped as a hallucination and every
            // leftover can be too short to keep — fall back to the whole
            // paragraph rather than silently skipping the step.
            if (aligned.length) parts = aligned;
          }
          devStep.split = {
            quotes,
            leftovers: parts.filter((p) => p.origin === 'leftover').map((p) => p.text),
          };
        } catch (e) {
          devStep.split = { error: String(e.message || e) };
          console.warn('Step splitting failed, keeping whole step:', raw.text, e);
        }
        sub.done = 1; // the split call is behind us either way
      }
      sub.total = sub.done + parts.length;
      tick();

      // Show the split on the page: each sub-step range gets its own color.
      parts.forEach((p, idx) => (p.color = idx % 6));
      this.tab.scanMsg({
        type: 'REHEAT_SCAN_PARTS',
        sourceId: raw.sourceId,
        parts: parts.filter((p) => p.excerpt).map((p) => ({ excerpt: p.excerpt, color: p.color })),
      });

      // Actions from this paragraph already processed (context for the model:
      // "add X" usually means adding to what this paragraph just made).
      const paraHistory = [];

      // Pass 2: for each action, ask which pool items it consumes.
      for (let p = 0; p < parts.length; p++) {
        const part = parts[p];
        this.tab.scanMsg({
          type: 'REHEAT_SCAN_ACTIVE',
          sourceId: raw.sourceId,
          excerpt: part.excerpt || null,
        });
        const devPart = {
          text: part.text,
          excerpt: part.excerpt,
          origin: part.origin,
          pool: pool.map((it) => `[${it.id}] ${poolLabel(it)}`),
          label: null,
          kind: null,
          usedNames: [],
          resultName: '',
          skipped: false,
          vetoes: [],
          continuation: null,
          error: null,
        };
        devStep.parts.push(devPart);

        let label = part.text;
        let resultName = '';
        let used = [];
        let isAction = true;
        const lastMix = pool.filter((it) => it.isStep).sort((a, b) => b.id - a.id)[0] || null;
        if (pool.length) {
          try {
            let userText = `Action: "${part.text}"`;
            if (part.text !== raw.text) {
              userText += `\n\nFrom the paragraph:\n"${raw.text}"`;
            }
            if (paraHistory.length) {
              userText +=
                '\n\nEarlier actions in this paragraph:\n' +
                paraHistory.map((h) => `- "${h.text}" → produced [${h.id}] ${h.name}`).join('\n');
            }
            userText += `\n\nCurrent working mixture: ${
              lastMix ? `[${lastMix.id}] ${lastMix.name}` : 'none yet'
            }`;
            userText += `\n\nAvailable items:\n${pool.map((it) => `[${it.id}] ${poolLabel(it)}`).join('\n')}`;

            const res = await this.prompt(STEP_SYSTEM, userText, STEP_SCHEMA);
            isAction = res.kind === 'action';
            devPart.kind = res.kind;
            const ids = new Set((res.uses || []).filter(Number.isInteger));
            used = pool.filter((it) => ids.has(it.id));
            if (res.label) label = res.label;
            resultName = res.resultName || '';
          } catch (e) {
            devPart.error = String(e.message || e);
            console.warn('Step analysis failed, treating as banner:', part.text, e);
          }
        }

        // Veto gate — the mirror of the rescue/reattach passes. A picked item
        // the part (and its paragraph) never mentions is usually an id grab,
        // and a wrong pick is unrecoverable: the item leaves the pool before
        // its real step, and being marked used hides it from the safety nets.
        // A wrong drop, by contrast, is exactly what those nets repair. So
        // re-ask each unmentioned pick as the same focused yes/no and drop it
        // on a no. Implicit uses stay cheap and safe: the working mixture and
        // this paragraph's own products are exempt, and everything else gets
        // a lenient binary check, not a hard lexical veto ("add the dry
        // ingredients" never names the flour).
        const vetoedIds = new Set();
        if (isAction && used.length) {
          // Ingredients may be referenced anywhere in their paragraph ("add
          // the dry ingredients" after an earlier sentence names them). A
          // mixture, though, must be mentioned by the part itself — matching
          // against the whole paragraph is how "the mixture" in a LATER
          // sentence smuggled the wrong mixture into this part.
          const stemsOf = (s) => new Set(normText(s).split(' ').map(stemWord));
          const hayFull = stemsOf(`${part.text} ${raw.text}`);
          const hayPart = part.text === raw.text ? hayFull : stemsOf(part.text);
          const mentioned = (name, hay) => {
            const stems = contentWords(name).map(stemWord);
            return !stems.length || stems.some((s) => hay.has(s));
          };
          const kept = [];
          for (const it of used) {
            const exempt = it.isStep
              ? it === lastMix || paraHistory.some((h) => h.id === it.id)
              : false;
            if (exempt || mentioned(it.name, it.isStep ? hayPart : hayFull)) {
              kept.push(it);
              continue;
            }
            const devVeto = { item: poolLabel(it), kept: true, error: null };
            devPart.vetoes.push(devVeto);
            try {
              let vetoText = `Action: "${part.text}"`;
              if (part.text !== raw.text) vetoText += `\n\nFrom the paragraph:\n"${raw.text}"`;
              vetoText += it.isStep
                ? `\n\nMixture: "${it.name}", made earlier by: "${stepTexts[it.ref].text}"`
                : `\n\nIngredient: "${poolLabel(it)}"`;
              const v = await this.prompt(
                it.isStep ? MIX_RESCUE_SYSTEM : RESCUE_SYSTEM,
                vetoText,
                RESCUE_SCHEMA
              );
              if (v.uses) kept.push(it);
              else {
                devVeto.kept = false;
                vetoedIds.add(it.id);
              }
            } catch (e) {
              devVeto.error = String(e.message || e);
              kept.push(it); // check failed — keep the original selection
            }
          }
          used = kept;
        }

        // Continuation repair — one focused offer of the mixture this part
        // most plausibly should have consumed but didn't, decided by the
        // reattach pass's yes/no. Three triggers, in priority order:
        //   redirect — the veto emptied the picks: the grab was wrong, but
        //     the action still probably acts on the working mixture ("Allow
        //     the dough to rise" after a vetoed pick); losing the link would
        //     demote a chain step to a banner.
        //   duplicate result — the result is named exactly like an unconsumed
        //     pool mixture: the call minted a second "yeast mixture" and
        //     stranded the first as bait for later steps.
        //   mentioned — the part names an unconsumed pool mixture it didn't
        //     pick ("spread the frosting over the warm ROLLS" with "cinnamon
        //     rolls" sitting unconsumed): the mixture-side mirror of the
        //     ingredient rescue pass.
        //   add verb — "add / stir in / sprinkle / pour…" consumed only raw
        //     ingredients: those verbs act ON something, and with no new
        //     container named ("in a small bowl") it's almost always the
        //     working mixture.
        // The picked-nothing-at-all variant stays the noop backstop's domain.
        if (isAction) {
          let offer = null;
          if (!used.length && lastMix && vetoedIds.size && !vetoedIds.has(lastMix.id)) {
            offer = { it: lastMix, why: 'redirect' };
          } else if (used.length && resultName) {
            const rn = normText(resultName);
            const twin = pool
              .filter((it) => it.isStep && !used.includes(it) && normText(it.name) === rn)
              .sort((a, b) => b.id - a.id)[0];
            if (twin) offer = { it: twin, why: 'duplicate result' };
          }
          if (!offer && used.length) {
            const hay = new Set(normText(part.text).split(' ').map(stemWord));
            const named = pool
              .filter(
                (it) =>
                  it.isStep &&
                  !used.includes(it) &&
                  !vetoedIds.has(it.id) &&
                  contentWords(it.name)
                    .map(stemWord)
                    .some((s) => hay.has(s))
              )
              .sort((a, b) => b.id - a.id)[0];
            if (named) offer = { it: named, why: 'mentioned' };
          }
          if (
            !offer &&
            used.length &&
            lastMix &&
            !used.includes(lastMix) &&
            !vetoedIds.has(lastMix.id) &&
            !used.some((it) => it.isStep) &&
            /\b(add|sprinkle|pour|(stir|mix|whisk|beat|fold) in)\b/i.test(part.text) &&
            !/\bin an? [^.;]{0,40}?(bowl|pan|pot|skillet|saucepan|dish|jar|cup|mixer)/i.test(
              part.text
            )
          ) {
            offer = { it: lastMix, why: 'add verb' };
          }
          if (offer) {
            const devCont = { mixture: offer.it.name, why: offer.why, linked: false, error: null };
            devPart.continuation = devCont;
            try {
              let contText = `Action: "${part.text}"`;
              if (part.text !== raw.text) contText += `\n\nFrom the paragraph:\n"${raw.text}"`;
              contText += `\n\nMixture: "${offer.it.name}", made earlier by: "${stepTexts[offer.it.ref].text}"`;
              const res = await this.prompt(MIX_RESCUE_SYSTEM, contText, RESCUE_SCHEMA);
              if (res.uses) {
                used.push(offer.it);
                devCont.linked = true;
              }
            } catch (e) {
              devCont.error = String(e.message || e);
            }
          }
        }

        devPart.label = label;
        devPart.usedNames = used.map((it) => poolLabel(it));
        devPart.resultName = resultName;
        sub.done++;
        tick();
        // Backstop for no-ops the model still calls "action": a part that
        // consumes nothing and whose result, by the model's own account, is
        // something the pool already holds ("Set aside." → the mixture just
        // made) changed no food — drop it rather than mint a banner step.
        if (isAction && !used.length && resultName) {
          const rn = normText(resultName);
          if (pool.some((it) => normText(it.name) === rn)) {
            isAction = false;
            devPart.kind = 'noop';
          }
        }
        if (!isAction) {
          devPart.skipped = true;
          continue; // descriptive text — no step, nothing consumed
        }

        // Map used pool items to graph inputs. Normal ingredients leave the
        // pool; "divided" ingredients stay and yield a fresh row per portion.
        const ingredientInputs = [];
        const stepInputs = [];
        for (const it of used) {
          if (it.isStep) {
            stepInputs.push(it.ref);
            pool.splice(pool.indexOf(it), 1);
          } else if (it.reusable) {
            it.used = true;
            ingredientInputs.push(
              instances.push({ text: it.name, sourceId: ings[it.ingIndex].sourceId }) - 1
            );
          } else {
            it.used = true;
            it.instanceIndex =
              instances.push({ text: it.name, sourceId: ings[it.ingIndex].sourceId }) - 1;
            ingredientInputs.push(it.instanceIndex);
            pool.splice(pool.indexOf(it), 1);
          }
        }

        const stepIndex = steps.length;
        steps.push({
          text: label,
          sourceId: raw.sourceId,
          excerpt: part.excerpt,
          ingredientInputs,
          stepInputs,
          // What this step produces ("meringue", "baked pie shell") — the
          // renderer uses it to title the cell that completes a component.
          resultName: resultName || '',
        });
        stepTexts.push({ text: part.text, para: raw.text });

        if (used.length) {
          const item = { id: nextId++, name: resultName || label, isStep: true, ref: stepIndex };
          pool.push(item);
          paraHistory.push({ text: part.text, id: item.id, name: item.name });
        }
      }

      counter.done++;
      this.onBar(counter.done / counter.total);

      inertRun = steps.length > stepsBefore ? 0 : inertRun + 1;
      if (inertRun >= 4 && i < rawSteps.length - 1) {
        const dropped = rawSteps.length - 1 - i;
        if (devRec) devRec.truncated = { inertRun, dropped };
        console.warn(`Inert tail after ${inertRun} action-less steps: dropping ${dropped} more`);
        counter.done += dropped;
        this.onBar(counter.done / counter.total);
        break;
      }
    }

    // Rescue pass: an ingredient no step used, whose name nevertheless appears
    // in a step's text, was probably missed by that step's analysis call.
    // Re-ask as a focused yes/no — far more reliable for Nano than the
    // original pick-from-the-pool selection — and patch the step's inputs on
    // a yes. Add-only: existing uses never change, so the worst case is the
    // status quo.
    for (const it of pool) {
      if (it.isStep || it.used) continue;
      const words = contentWords(it.name);
      // Stem-match rather than exact-match so "each tortilla" in a step is a
      // candidate for the "flour tortillas" ingredient.
      const stems = new Set(words.map(stemWord));
      const candidates = stepTexts
        .map((t, stepIndex) => ({ ...t, stepIndex }))
        .filter((t) =>
          normText(t.text)
            .split(' ')
            .some((w) => stems.has(stemWord(w)))
        );
      const devFix = {
        ingredient: it.name,
        sourceId: ings[it.ingIndex].sourceId,
        words,
        candidates: candidates.map((t) => steps[t.stepIndex].text),
        attachedTo: null,
        error: null,
      };
      devRec?.repairs.push(devFix);
      if (!candidates.length) continue;
      this.progress.begin(`${recipeLabel} · rescuing ${trunc(it.name, 24)}`);
      for (const t of candidates) {
        try {
          let userText = `Action: "${t.text}"`;
          if (t.para !== t.text) userText += `\n\nFrom the paragraph:\n"${t.para}"`;
          userText += `\n\nIngredient: "${poolLabel(it)}"`;
          const res = await this.prompt(RESCUE_SYSTEM, userText, RESCUE_SCHEMA);
          if (!res.uses) continue;
          it.used = true;
          steps[t.stepIndex].ingredientInputs.push(
            instances.push({ text: it.name, sourceId: ings[it.ingIndex].sourceId }) - 1
          );
          devFix.attachedTo = steps[t.stepIndex].text;
          break;
        } catch (e) {
          devFix.error = String(e.message || e);
          console.warn('Rescue check failed:', it.name, e);
        }
      }
    }

    // Reattach pass: a step result no later step consumed usually means one
    // analysis call missed a link ("Add the onion and cook" not picking up
    // "oil in skillet") — the orphaned chain then renders as its own
    // disconnected section. Offer each orphan to its downstream steps as a
    // focused yes/no, earliest step first, and patch the first taker's
    // stepInputs. Not a hard rule: the latest-made mixture is the recipe's
    // end product and is left alone, and an orphan every downstream step
    // declines simply stays a separate component. Add-only, like the
    // ingredient rescue above.
    const orphans = pool.filter((it) => it.isStep).sort((a, b) => a.ref - b.ref);
    orphans.pop(); // the end product is supposed to dangle
    for (const it of orphans) {
      const madeBy = stepTexts[it.ref].text;
      const devFix = {
        mixture: it.name,
        madeBy,
        candidates: steps.slice(it.ref + 1).map((s) => s.text),
        attachedTo: null,
        error: null,
      };
      devRec?.reattach.push(devFix);
      this.progress.begin(`${recipeLabel} · reattaching ${trunc(it.name, 24)}`);
      for (let s = it.ref + 1; s < steps.length; s++) {
        const t = stepTexts[s];
        try {
          let userText = `Action: "${t.text}"`;
          if (t.para !== t.text) userText += `\n\nFrom the paragraph:\n"${t.para}"`;
          userText += `\n\nMixture: "${it.name}", made earlier by: "${madeBy}"`;
          const res = await this.prompt(MIX_RESCUE_SYSTEM, userText, RESCUE_SCHEMA);
          if (!res.uses) continue;
          steps[s].stepInputs.push(it.ref);
          pool.splice(pool.indexOf(it), 1);
          devFix.attachedTo = steps[s].text;
          break;
        } catch (e) {
          devFix.error = String(e.message || e);
          console.warn('Reattach check failed:', it.name, e);
        }
      }
    }

    this.tab.scanMsg({ type: 'REHEAT_SCAN_DONE' });

    // Ingredients never used still get a row.
    for (const it of pool) {
      if (!it.isStep && !it.used) {
        instances.push({ text: it.name, sourceId: ings[it.ingIndex].sourceId });
      }
    }

    return { title: recipe.title, ingredients: instances, steps };
  }
}
