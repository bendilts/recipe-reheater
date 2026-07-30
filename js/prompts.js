// ---------------------------------------------------------------------------
// Gemini Nano prompt text + response schemas for every call in the pipeline.
//
// Nano is a small model, so the work is split into many focused calls:
//   1. Locate: chunked outline scan finds the recipe's spans on the page.
//   2. Pick: if locate produced several spans, one call chooses the span
//      holding the page's primary recipe (pages rarely have more than one
//      real recipe — the rest are exposition/comments that look like one).
//   3. Extract: routes harvested line ids into title/ingredients/steps — the
//      text is looked up locally, never transcribed by the model. Routed ids
//      are post-filtered: group headers are dropped, ids at or past the first
//      comment-metadata line ("… says: … Reply") are cut, and a tail of 4+
//      consecutive steps yielding no actions aborts the walk — extraction
//      sometimes routes the page's bio/comments tail as steps.
//   4. One call PER STEP determines structure: given the step's full text and
//      a numbered pool of available ingredients/mixtures, it picks which items
//      the step uses. Used items leave the pool and the step's output joins it
//      as a new mixture — which also guarantees the tree shape the table needs.
//   5. Two double-checks per part correct that call's misfires, because a
//      wrong pick is unrecoverable (the item leaves the pool before its real
//      step, and being marked used hides it from the rescue pass): a picked
//      item the text never mentions is re-asked as a focused yes/no and
//      dropped on a no; and when a part likely missed its working mixture —
//      its result duplicates an unconsumed mixture's name, an "add/stir in"
//      action consumed only raw ingredients, or a veto emptied its picks —
//      that mixture is offered back with the same yes/no and linked on a yes
//      (a missed continuation strands an orphan that later steps grab).
//   6. Rescue: for each ingredient no step ended up using, any step whose text
//      literally mentions it gets a focused yes/no re-check.
//   7. Reattach: a step result no later step consumed (an orphaned chain) is
//      offered to each downstream step with the same yes/no trick.
// ---------------------------------------------------------------------------

export const LOCATE_SYSTEM = `You find recipes in the outline of a web page.
The input is numbered lines of the form "[id] text" — an in-order outline of part of a web page, each line truncated.

Identify every span of lines containing an ACTUAL, SPECIFIC recipe: a complete ingredient list with quantities, and/or its step-by-step cooking instructions. General discussion of cooking, tips, stories, ingredient shopping advice, and summaries are NOT recipes.

For each recipe span return:
- title: the recipe's name (best guess)
- startId: the id of the first line belonging to the recipe (its heading or first ingredient)
- endId: the id of the last line (usually the final instruction)

If there is no specific recipe in this outline, return {"found": []}.`;

export const LOCATE_SCHEMA = {
  type: 'object',
  required: ['found'],
  properties: {
    found: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'startId', 'endId'],
        properties: {
          title: { type: 'string' },
          startId: { type: 'integer' },
          endId: { type: 'integer' },
        },
      },
    },
  },
};

// A page almost never has more than one real recipe, but locate judges each
// outline window in isolation, so recipe-shaped exposition ("Milk: I
// recommend whole milk...") and comments quoting the recipe produce extra
// spans. Comparing the candidates side by side is an easy call even for a
// small model: only the real recipe card has quantities on every line.
export const PICK_SYSTEM = `You compare candidate sections from ONE web page to find the page's main recipe.
The input is numbered candidates. Each is an in-order outline of one section, with lines of the form "[id] text", each line truncated.

Exactly one candidate is the page's PRIMARY recipe: the actual recipe card, with a specific ingredient list (quantities, like "2 cups flour" or "¾ teaspoon salt") and its step-by-step directions.
The other candidates only LOOK like recipes — blog discussion about the ingredients, tips and variations, or reader comments quoting parts of the recipe. Pick the candidate with the most specific, complete ingredient list and directions.

Return main: the number of that candidate.`;

export const PICK_SCHEMA = {
  type: 'object',
  required: ['main'],
  properties: {
    main: { type: 'integer' },
  },
};

// Extraction only ROUTES line ids — it never transcribes text. We already
// have every line's full text from the harvest, so returning ids instead of
// copies makes this call ~10x faster and can't mangle the wording.
export const EXTRACT_SYSTEM = `You identify recipes in web page text.
The input is lines of the form "[id] text" where id identifies the line.

Find every distinct recipe. For each recipe return:
- title: the recipe's name
- ingredientIds: the ids of the lines that are ingredients (with quantities), in order
- stepIds: the ids of the lines that are cooking instructions, in chronological order — include EVERY instruction line (e.g. "Preheat oven to 325F" and "Let rest 10 minutes after cooking")

Only include lines that are actually part of the recipe: skip headings, commentary, yield notes, nutrition facts, and ads. Component headers inside the ingredient list ("For the crust:", "Filling:") are headings, not ingredients — never put them in ingredientIds. If the page has no recipe, return {"recipes": []}.`;

export const EXTRACT_SCHEMA = {
  type: 'object',
  required: ['recipes'],
  properties: {
    recipes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'ingredientIds', 'stepIds'],
        properties: {
          title: { type: 'string' },
          ingredientIds: { type: 'array', items: { type: 'integer' } },
          stepIds: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
};

// Safety net for pages that lump several ingredients into one block: split
// that block verbatim so each ingredient gets its own row (and highlight).
export const ING_SPLIT_SYSTEM = `You are given text containing several recipe ingredients run together. Return an "ingredients" array listing each individual ingredient verbatim — the exact words from the text including its quantity. Do not paraphrase or reword.`;

export const ING_SPLIT_SCHEMA = {
  type: 'object',
  required: ['ingredients'],
  properties: {
    ingredients: { type: 'array', items: { type: 'string' } },
  },
};

export const SPLIT_SYSTEM = `You split one paragraph of recipe instructions into its distinct actions.

Split ONLY where the recipe combines something new or begins a distinct stage:
- Combining new ingredients or mixtures. If one sentence adds one thing and then another ("whisk in X, then whisk in Y"), that is TWO actions — the order matters.
- A distinct stage: chilling, baking, cooling, resting, storing, serving.

Do NOT split consecutive operations on the same thing where nothing new is added: "Roll into a ball, shape it taller, repeat with remaining dough, arrange on sheets" is ONE action. Prefer fewer, larger actions.

For each action, "quote" must be an EXACT, contiguous, word-for-word excerpt copied from the paragraph that describes the action. Never paraphrase or reword. Quotes must not overlap.

Keep introductory phrases ("Using a cookie scoop,"), short trailing phrases ("Set aside."), and purely descriptive sentences ("The mixture will be thin.") inside the quote of the adjacent action — never as their own actions.

If the paragraph describes only one action, return a single entry quoting it.`;

export const SPLIT_SCHEMA = {
  type: 'object',
  required: ['steps'],
  properties: {
    steps: {
      type: 'array',
      items: {
        type: 'object',
        required: ['quote'],
        properties: {
          quote: { type: 'string' },
        },
      },
    },
  },
};

export const STEP_SYSTEM = `You analyze one action from a recipe's instructions. You are given the action, context about the paragraph it came from, the current working mixture, and a numbered list of the ingredients and mixtures currently available.

Return:
- kind: classify the text.
  "action" — it tells the cook to do something that changes the food or equipment: combine, add, mix, whisk, toss, pour, place, spoon, sprinkle, bake, chill, cool, rest, let stand, store, serve, ...
  "noop" — a command that changes nothing: holding something to use later ("Set aside.", "Reserve for later.") or repeating actions already given ("Repeat with remaining dough."). If it does not change the food in any way, it is "noop", not "action".
  "description" — it only describes how something looks or feels ("The mixture will be thin.").
  "commentary" — the author's aside or recommendation about an action already given ("I highly recommend chilling overnight...").
- label: a short phrase (2-6 words) summarizing the action, e.g. "whisk" or "bake 20 min."
- uses: the ids of every available item this action uses, combines, or works on (empty unless kind is "action").
- resultName: a 1-4 word name for what the action produces, e.g. "onion mixture" or "assembled casserole".

Choosing "uses":
- An action that starts in a NEW or separate container ("In a medium bowl...", "In a separate bowl...", "In a clean pan...") starts a NEW mixture: do NOT include the current working mixture — only the items the action itself names.
- Otherwise, "Add X", "mix in X", "stir in X", "whisk in X", or "continue mixing" means adding X to the current working mixture: include BOTH X's id and the current working mixture's id.
- Pouring, sprinkling, drizzling, brushing, or topping WITH something ("pour X over...", "sprinkle X on top", "top with X") uses X: include BOTH X's id and the id of the mixture it lands on.
- Baking, cooking, pouring over, topping, resting, cooling, or serving acts on the current working mixture / assembled dish: include its id.
- Covering, tenting, uncovering, or moving a pan or dish that already CONTAINS the working mixture acts on the mixture: include its id.
- Only actions that touch no listed item at all (preheating an empty oven, greasing a still-empty pan, lining a baking sheet) return uses: [].
- Include only items this action names or clearly implies. When unsure whether an item is involved, leave it out.
- Only use ids that appear in the available list.`;

// Post-scan repair check: one unused ingredient vs one step whose text
// mentions it. A binary question is far more reliable for Nano than the
// pick-from-a-pool selection that missed the ingredient in the first place.
export const RESCUE_SYSTEM = `You double-check one action from a recipe's instructions.
You are given the action (with the paragraph it came from) and ONE ingredient from the recipe's ingredient list that no step has used yet.

Return uses: true if this action tells the cook to add, pour, sprinkle, mix in, or otherwise incorporate THIS ingredient.
Return uses: false if the ingredient is not part of this action — for example the matching word refers to something else (a water bath, greasing a pan, an already-mixed component) or is only mentioned descriptively.`;

// Reattach check: one orphaned mixture vs one later step. Steps usually feed
// into a later step (everything eventually reaches "bake it"), so a step
// result nothing consumed usually means one analysis call missed a link —
// e.g. "Add the onion and cook" not picking up "oil in skillet".
export const MIX_RESCUE_SYSTEM = `You double-check one action from a recipe's instructions.
You are given the action (with the paragraph it came from) and ONE in-progress mixture that an earlier step produced but that no later step has used yet.

Return uses: true if this action adds to, cooks, combines, assembles, or otherwise works on THIS mixture — including when the mixture is implied rather than named: "Add the onion and cook" performed in the pan that holds the mixture, or "Bake" when the mixture is part of the assembled dish.
Return uses: false if the action happens in a different container or does not involve this mixture at all.`;

export const RESCUE_SCHEMA = {
  type: 'object',
  required: ['uses'],
  properties: {
    uses: { type: 'boolean' },
  },
};

export const STEP_SCHEMA = {
  type: 'object',
  required: ['kind', 'label', 'uses', 'resultName'],
  properties: {
    kind: { type: 'string', enum: ['action', 'noop', 'description', 'commentary'] },
    label: { type: 'string' },
    uses: { type: 'array', items: { type: 'integer' } },
    resultName: { type: 'string' },
  },
};
