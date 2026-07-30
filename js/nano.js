// Gemini Nano (Prompt API) plumbing.
//
// All calls go through one shared FIFO queue: several tabs can be scanning at
// once, and serializing keeps Nano from thrashing on overlapping sessions
// while still letting every scan make visible interleaved progress.
//
// One template session is kept per distinct system prompt (there are only a
// handful) and each call clones it. The clone inherits the template's
// already-prefilled system prompt — the Prompt API's equivalent of prefix
// caching — and is destroyed after one prompt, so every call is still
// history-free. This avoids re-prefilling ~500 tokens of system prompt on
// every call, which dominated per-call latency.

let queue = Promise.resolve();

// systemPrompt -> live template session. Calls are serialized by the queue,
// so this map is never raced.
const templates = new Map();

// Template-cache counters for the dev panel. The cache is shared by every
// tab's scan, so these are global since the panel page loaded. A rebuild
// (dead template replaced mid-call) counts one hit AND one create.
const stats = { calls: 0, hits: 0, creates: 0, rebuilds: 0 };

export function sessionStats() {
  return { ...stats };
}

// Full reset for the dev panel's "start fresh" button: destroy every cached
// template session and zero the counters. In-flight calls on the queue keep
// their already-resolved template clones and finish normally.
export function resetSessions() {
  for (const key of [...templates.keys()]) dropTemplate(key);
  stats.calls = stats.hits = stats.creates = stats.rebuilds = 0;
}

// One self-contained model call: clone of the cached template (no history),
// one prompt constrained to a JSON schema, streamed, parsed and returned.
// `note` receives progress detail strings — only for the (rare, long)
// first-use model download; routine call chatter would just clutter the
// status line, which the page's live scan highlights already cover.
export function promptOnce(systemPrompt, userText, schema, note = () => {}) {
  const call = queue.then(() => promptNow(systemPrompt, userText, schema, note));
  queue = call.then(
    () => {},
    () => {}
  );
  return call;
}

async function promptNow(systemPrompt, userText, schema, note) {
  stats.calls++;
  let raw;
  try {
    raw = await runPrompt(await templateFor(systemPrompt, note), userText, schema);
  } catch (e) {
    // A cached template can die out from under us (Chrome evicts the model
    // under memory pressure, or updates it). Rebuild it once and retry;
    // a second failure is a real error and propagates.
    stats.rebuilds++;
    dropTemplate(systemPrompt);
    raw = await runPrompt(await templateFor(systemPrompt, note), userText, schema);
  }
  return JSON.parse(raw);
}

async function templateFor(systemPrompt, note) {
  const cached = templates.get(systemPrompt);
  if (cached) {
    stats.hits++;
    return cached;
  }

  if (typeof LanguageModel === 'undefined') {
    throw new Error('Prompt API not found. Gemini Nano requires Chrome 138+ on desktop.');
  }
  const availability = await LanguageModel.availability();
  if (availability === 'unavailable') {
    throw new Error('Gemini Nano is unavailable on this device.');
  }
  // downloadprogress fires on every session creation even when the model is
  // already on disk — only report it when a real download is needed, and
  // clear the note once it completes so it doesn't stick on the status line.
  const needsDownload = availability !== 'available';

  const tpl = await LanguageModel.create({
    temperature: 0.2,
    topK: 3,
    initialPrompts: [{ role: 'system', content: systemPrompt }],
    monitor(m) {
      if (!needsDownload) return;
      m.addEventListener('downloadprogress', (e) => {
        note(e.loaded < 1 ? `downloading model ${Math.round(e.loaded * 100)}%` : '');
      });
    },
  });
  stats.creates++;
  templates.set(systemPrompt, tpl);
  return tpl;
}

function dropTemplate(systemPrompt) {
  const tpl = templates.get(systemPrompt);
  templates.delete(systemPrompt);
  try {
    tpl?.destroy();
  } catch {
    // already dead — that's why we're dropping it
  }
}

async function runPrompt(tpl, userText, schema) {
  const session = await tpl.clone();
  try {
    // The schema is deliberately left in the model input (the default).
    // omitResponseConstraintInput: true saved ~100 input tokens per call but
    // tanked output quality — Nano leans on seeing the schema text, not just
    // on constrained decoding.
    const stream = session.promptStreaming(userText, { responseConstraint: schema });
    let raw = '';
    for await (const chunk of stream) {
      raw += chunk;
    }
    return raw;
  } finally {
    session.destroy();
  }
}
