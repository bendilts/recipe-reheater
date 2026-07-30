// Pure text/geometry helpers shared by the scan pipeline. No DOM, no chrome.*.

// Lowercase, treat punctuation as whitespace, collapse runs — so a quote
// still matches when the model swapped a comma for a period. Keeps a map from
// each normalized char back to its index in the original string.
function normalizeWithMap(s) {
  const map = [];
  let norm = '';
  let lastSpace = true;
  for (let i = 0; i < s.length; i++) {
    if (/[\p{L}\p{N}]/u.test(s[i])) {
      norm += s[i].toLowerCase();
      map.push(i);
      lastSpace = false;
    } else if (!lastSpace) {
      norm += ' ';
      map.push(i);
      lastSpace = true;
    }
  }
  return { norm, map };
}

// Same normalization for a needle string (no map needed).
export function normText(s) {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Coverage-validate a split: locate each quote in the paragraph (in order),
// then recover any substantial text the model dropped as extra parts, so no
// action can silently vanish. Mid-sentence fragments (e.g. a dropped
// "Using a cookie scoop," intro) are re-attached to the following part, and
// duplicates are removed. Returns ordered parts:
//   { text, excerpt, origin: 'split' | 'leftover' }
export function alignQuotes(paragraph, quotes) {
  const { norm, map } = normalizeWithMap(paragraph);
  const located = [];
  const unlocated = [];
  let searchFrom = 0;
  for (const q of quotes) {
    const needle = normText(q);
    if (!needle) continue;
    let idx = norm.indexOf(needle, searchFrom);
    if (idx < 0) idx = norm.indexOf(needle); // out-of-order quote
    if (idx < 0) {
      unlocated.push(q); // paraphrased — keep the quote, can't map coverage
      continue;
    }
    located.push({ start: map[idx], end: map[idx + needle.length - 1] + 1, quote: q });
    searchFrom = idx + needle.length;
  }
  located.sort((a, b) => a.start - b.start);

  const parts = [];
  const addLeftovers = (segment) => {
    // Sentence boundaries (allowing closing parens/quotes after the
    // punctuation — "(…by hand.) Spread…" is two sentences), and
    // ", then ..." — two combinations in one sentence are two actions
    // whose order matters.
    for (const sentence of segment.split(/(?<=[.!?;]['")\]]*)\s+/)) {
      const pieces = sentence.split(/,\s+(?=then\b)/i);
      for (const piece of pieces) {
        const t = piece.trim().replace(/^[.;,\s]+/, '');
        if (t.length >= 25) {
          // noMerge: a deliberate ", then" split must not be glued back
          // together by the fragment-merge pass below.
          parts.push({ text: t, excerpt: t, origin: 'leftover', noMerge: pieces.length > 1 });
        }
      }
    }
  };
  let pos = 0;
  for (const iv of located) {
    if (iv.start > pos) addLeftovers(paragraph.slice(pos, iv.start));
    parts.push({ text: iv.quote, excerpt: iv.quote, origin: 'split' });
    pos = Math.max(pos, iv.end);
  }
  if (pos < paragraph.length) addLeftovers(paragraph.slice(pos));

  // A leftover that ends mid-sentence (no terminal punctuation) is a fragment
  // of the next part's sentence — glue it back on. A closing paren or quote
  // after the punctuation still ends the sentence: "(…whisk by hand.)" is a
  // complete aside, and gluing it onto the next action makes the model judge
  // that action by the aside's text.
  const merged = [];
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    const next = parts[k + 1];
    if (p.origin === 'leftover' && !p.noMerge && next && !/[.!?]['")\]]*$/.test(p.text.trim())) {
      next.text = `${p.text} ${next.text}`;
      next.excerpt = next.excerpt ? `${p.text} ${next.excerpt}` : null;
      continue;
    }
    merged.push(p);
  }

  // Dedupe (a re-located quote and a recovered leftover can cover the same
  // text); unlocated quotes are dropped if any kept part already covers them.
  const seen = [];
  const result = [];
  for (const p of merged) {
    const n = normText(p.text);
    if (seen.includes(n)) continue;
    seen.push(n);
    result.push(p);
  }
  // An unlocated quote is either a mild paraphrase (keep — we just can't
  // highlight it) or a hallucination: shown text with no recipe in it, the
  // split model invents plausible steps ("cream together the butter and
  // sugar") that would become phantom parts consuming real mixtures. A
  // paraphrase shares its vocabulary with the paragraph; an invention
  // doesn't.
  const paraWords = new Set(norm.split(' '));
  for (const q of unlocated) {
    const n = normText(q);
    if (!n || seen.some((x) => x.includes(n) || n.includes(x))) continue;
    const words = n.split(' ').filter((w) => w.length >= 3);
    const hits = words.filter((w) => paraWords.has(w)).length;
    if (words.length && hits / words.length < 0.6) continue; // invented
    seen.push(n);
    result.push({ text: q, excerpt: q, origin: 'split' });
  }
  return result;
}

// Ingredient-list group headers ("For the crust", "Filling:") that extraction
// sometimes routes as ingredients. They name no food, so they can never be
// consumed by a step — they'd clutter every step call's pool, waste rescue
// checks (their content words match half the steps), and render as junk rows.
const BARE_HEADERS = new Set([
  'ingredients', 'instructions', 'directions', 'equipment', 'notes', 'optional',
  'topping', 'toppings', 'filling', 'crust', 'sauce', 'garnish', 'garnishes',
  'glaze', 'frosting', 'icing', 'dough', 'streusel', 'meringue', 'marinade',
  'dressing', 'batter', 'assembly', 'for serving', 'to serve',
]);

export function isComponentHeader(s) {
  const t = (s || '').trim();
  if (!t || t.length > 60) return false;
  // Any quantity (including unicode fractions) means a real ingredient.
  if (hasQuantity(t)) return false;
  if (/^for\b/i.test(t) || /:$/.test(t)) return true;
  const words = normText(t).split(' ');
  // A qualified header still ends in a header word ("cream cheese frosting").
  if (BARE_HEADERS.has(words.join(' ')) || BARE_HEADERS.has(words[words.length - 1])) return true;
  // Recipe cards often set group headers in all caps ("CREAM CHEESE FROSTING").
  return words.length <= 5 && /\p{Lu}/u.test(t) && !/\p{Ll}/u.test(t);
}

// Headers that organize the page rather than naming a component — as
// ingredient tags they'd say nothing ("milk (for the ingredients)").
const GENERIC_HEADERS = new Set([
  'ingredient', 'ingredients', 'instructions', 'directions', 'equipment',
  'notes', 'optional', 'serving', 'serve',
]);

// The component a group header names ("For the icing:" → "icing"), or ''
// when it names none. Used to tag ingredients with the component they belong
// to, so near-identical lines ("salted butter, softened" twice) stay
// distinguishable in the step calls' pools.
export function componentName(s) {
  const t = normText(s || '').replace(/^(for|to) (the |a |an )?/, '');
  return !t || GENERIC_HEADERS.has(t) ? '' : t;
}

// A digit or unicode fraction — the mark of a real ingredient line (vs a
// group header or commentary).
export function hasQuantity(s) {
  return /[\d¼-¾⅐-⅞]/u.test(s || '');
}

// Quantity, unit, prep/state, and container/purpose words that appear in
// ingredient lines but don't name the food itself ("olive oil, for greasing
// the bowl" must not lexically match every sentence containing "bowl").
// "mixture" is here for the same reason: it appears in most mixture names
// AND most instruction text, so it carries no signal. Unknown words are
// kept — being conservative here only costs an extra (harmless) check.
const ING_NOISE = new Set(
  (
    'cup cups teaspoon teaspoons tablespoon tablespoons tbsp tsp ounce ounces oz ' +
    'pound pounds lb lbs gram grams kilogram kilograms milliliter milliliters ' +
    'liter liters quart quarts pint pints gallon gallons pinch dash can cans jar jars ' +
    'package packages pkg stick sticks slice slices piece pieces clove cloves head heads ' +
    'sprig sprigs bunch handful inch inches ' +
    'large small medium fresh freshly ground chopped sliced diced minced grated shredded ' +
    'pitted peeled seeded halved quartered cubed crushed softened melted cooled chilled ' +
    'boiling cold warm hot room temperature divided optional needed taste plus more extra ' +
    'whole about and or for the with into thinly finely coarsely lightly firmly packed ' +
    'all purpose ' +
    'bowl bowls pan pans pot pots dish dishes skillet skillets sheet sheets rack racks ' +
    'plate plates container containers greasing mixture'
  ).split(' ')
);

// Light singular/plural stemmer, applied to BOTH sides of a comparison so
// "each tortilla" in a step matches the "tortillas" of an ingredient line.
// Imperfect stems are fine as long as they're consistent ("molasses" →
// "molass" on both sides still matches).
export function stemWord(w) {
  if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + 'y'; // berries → berry
  if (/(?:[sxz]|[cs]h|o)es$/.test(w)) return w.slice(0, -2); // dishes, tomatoes
  if (/[^su]s$/.test(w)) return w.slice(0, -1); // tortillas, eggs (not molasses, hummus)
  return w;
}

// The words of an ingredient line that name the food itself ("2 cups white
// sugar, divided" → white, sugar) — for lexically matching an ingredient
// against step text.
export function contentWords(s) {
  return [
    ...new Set(
      normText(s)
        .split(' ')
        .filter((w) => w.length >= 3 && !/\d/.test(w) && !ING_NOISE.has(w))
    ),
  ];
}

// Split the outline into model-sized chunks of whole lines, each overlapping
// the previous by `overlap` lines so a recipe straddling a boundary is still
// seen whole by at least one call.
export function chunkLines(blocks, maxChars, overlap) {
  const chunks = [];
  let cur = [];
  let size = 0;
  for (const b of blocks) {
    const len = b.text.length + 8;
    if (cur.length && size + len > maxChars) {
      chunks.push(cur);
      cur = cur.slice(-overlap);
      size = cur.reduce((n, x) => n + x.text.length + 8, 0);
    }
    cur.push(b);
    size += len;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

// Pad each located span by `pad` blocks, then merge spans that overlap or sit
// within `gap` blocks of each other.
export function mergeSpans(spans, gap, pad, blockCount) {
  const padded = spans
    .map((s) => ({
      start: Math.max(0, s.start - pad),
      end: Math.min(blockCount - 1, s.end + pad),
    }))
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of padded) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end + gap) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

export function trunc(s, n) {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
