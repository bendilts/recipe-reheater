// ---------------------------------------------------------------------------
// Dev view: the raw result of every LLM call, with each piece of text as a
// clickable link that highlights its source on the page. One instance owns
// the #dev-results container; render() repaints it for whichever tab's
// session is being shown.
// ---------------------------------------------------------------------------

import { trunc } from './text-utils.js';

function devDetails(title, open) {
  const d = document.createElement('details');
  d.open = !!open;
  const s = document.createElement('summary');
  s.textContent = title;
  d.appendChild(s);
  return d;
}

function devList(items) {
  const ul = document.createElement('ul');
  for (const item of items) {
    const li = document.createElement('li');
    li.appendChild(item);
    ul.appendChild(li);
  }
  return ul;
}

function devMuted(text) {
  const div = document.createElement('div');
  div.className = 'dev-muted';
  div.textContent = text;
  return div;
}

export class DevView {
  // onReset: clear all extension state (caches, sessions) and start fresh.
  constructor(container, onReset) {
    this.container = container;
    this.onReset = onReset;
    this.jump = () => {};
  }

  // Destructive, so it arms on the first click and only fires on a second
  // click within 3 seconds.
  resetButton() {
    const b = document.createElement('button');
    b.id = 'dev-reset';
    b.textContent = 'Reset extension state';
    b.title = 'Clear all cached scans and Nano sessions, and start fresh';
    let armed = false;
    b.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        b.textContent = 'Really clear everything?';
        setTimeout(() => {
          armed = false;
          b.textContent = 'Reset extension state';
        }, 3000);
        return;
      }
      this.onReset?.();
    });
    return b;
  }

  link(text, target) {
    const a = document.createElement('span');
    a.className = 'dev-link';
    a.textContent = text;
    a.title = 'Highlight on the page';
    a.addEventListener('click', () => this.jump(target));
    return a;
  }

  // dev: the scan's dev-data object | null; jump(target): highlight a source
  // on the owning tab.
  render(dev, jump) {
    this.jump = jump || (() => {});
    this.container.textContent = '';

    const toolbar = document.createElement('div');
    toolbar.id = 'dev-toolbar';
    this.container.appendChild(toolbar);

    if (!dev) {
      toolbar.appendChild(this.resetButton());
      this.container.appendChild(devMuted('No dev data — run a scan first.'));
      return;
    }

    const copyBtn = document.createElement('button');
    copyBtn.id = 'dev-copy';
    copyBtn.textContent = 'Copy full output';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(JSON.stringify(dev, null, 2));
        copyBtn.textContent = 'Copied ✓';
      } catch (e) {
        copyBtn.textContent = `Copy failed: ${e.message}`;
      }
      setTimeout(() => (copyBtn.textContent = 'Copy full output'), 2000);
    });
    toolbar.appendChild(copyBtn);
    toolbar.appendChild(this.resetButton());

    // Nano template-session cache counters. The cache is shared by every
    // tab's scan, so these are global since the panel page loaded — a
    // snapshot taken when this scan last emitted dev data.
    if (dev.nano) {
      const n = dev.nano;
      const lookups = n.hits + n.creates;
      const rate = lookups ? Math.round((n.hits / lookups) * 100) : 0;
      this.container.appendChild(
        devMuted(
          `Session cache (all tabs, since panel load): ${n.calls} call(s) — ` +
            `${n.hits} clone hit(s), ${n.creates} template create(s), ` +
            `${n.rebuilds} rebuild(s) · ${rate}% hit rate`
        )
      );
    }

    // Phase 0: the outline of every block the content script scraped.
    if (dev.map?.length) {
      const d = devDetails(`Page outline (${dev.map.length} blocks, previews)`, false);
      d.appendChild(
        devList(
          dev.map.map((b) => this.link(`[${b.id}] ${b.text}`, { sourceId: b.id, text: b.text }))
        )
      );
      this.container.appendChild(d);
    }

    // Phase 1: locate-call results per outline section.
    if (dev.locate?.length) {
      const d = devDetails(`Recipe location — ${dev.spans?.length ?? 0} merged span(s)`, true);
      for (const entry of dev.locate) {
        const row = document.createElement('div');
        const lbl = document.createElement('span');
        lbl.className = 'dev-muted';
        lbl.textContent = `section [${entry.first}–${entry.last}]: `;
        row.appendChild(lbl);
        if (entry.error) {
          row.appendChild(devMuted(`locate failed: ${entry.error}`));
        } else if (!entry.found.length) {
          lbl.textContent += 'no recipe found';
        } else {
          entry.found.forEach((f, i) => {
            if (i) row.appendChild(document.createTextNode(', '));
            row.appendChild(
              this.link(`${f.title || 'recipe'} [${f.start}–${f.end}]`, { sourceId: f.start })
            );
          });
        }
        d.appendChild(row);
      }
      if (dev.pick) {
        const row = document.createElement('div');
        const lbl = document.createElement('span');
        lbl.className = 'dev-muted';
        lbl.textContent = `main-recipe pick (${dev.pick.candidates.length} candidates): `;
        row.appendChild(lbl);
        dev.pick.candidates.forEach((s, i) => {
          if (i) row.appendChild(document.createTextNode(', '));
          const label = `[${s.start}–${s.end}]${i === dev.pick.chosen ? ' ✓' : ''}`;
          row.appendChild(this.link(label, { sourceId: s.start }));
        });
        if (dev.pick.error) {
          row.appendChild(document.createTextNode(' — '));
          row.appendChild(devMuted(`pick failed, kept all: ${dev.pick.error}`));
        }
        d.appendChild(row);
      } else if (dev.spans?.length) {
        const row = document.createElement('div');
        const lbl = document.createElement('span');
        lbl.className = 'dev-muted';
        lbl.textContent = 'merged & padded: ';
        row.appendChild(lbl);
        dev.spans.forEach((s, i) => {
          if (i) row.appendChild(document.createTextNode(', '));
          row.appendChild(this.link(`[${s.start}–${s.end}]`, { sourceId: s.start }));
        });
        d.appendChild(row);
      }
      this.container.appendChild(d);
    }

    // Phase 2: full text handed to extraction.
    if (dev.harvested?.length) {
      const d = devDetails(`Recipe text harvested (${dev.harvested.length} blocks, full)`, false);
      d.appendChild(
        devList(
          dev.harvested.map((b) =>
            this.link(`[${b.id}] ${trunc(b.text, 160)}`, { sourceId: b.id, text: b.text })
          )
        )
      );
      this.container.appendChild(d);
    }

    // Call 1: extraction results.
    for (const r of dev.extract || []) {
      const d = devDetails(`Extracted: ${r.title || 'Recipe'}`, true);
      const ings = r.ingredients || [];
      const steps = r.steps || [];
      const di = devDetails(`Ingredients (${ings.length})`, true);
      di.appendChild(
        devList(
          ings.map((ing) =>
            this.link(ing.text, { sourceId: ing.sourceId, text: ing.text, excerpt: ing.text })
          )
        )
      );
      const ds = devDetails(`Steps (${steps.length})`, true);
      ds.appendChild(
        devList(steps.map((st) => this.link(st.text, { sourceId: st.sourceId, text: st.text })))
      );
      d.appendChild(di);
      d.appendChild(ds);
      this.container.appendChild(d);
    }

    // Calls 2..n: per-step split + structure analysis.
    for (const r of dev.recipes || []) {
      const d = devDetails(`Analysis: ${r.title || 'Recipe'}`, true);
      r.steps.forEach((st, i) => {
        const sd = devDetails(`Step ${i + 1}: ${trunc(st.text, 60)}`, false);
        const src = document.createElement('div');
        src.appendChild(
          this.link('⤴ highlight source paragraph', { sourceId: st.sourceId, text: st.text })
        );
        sd.appendChild(src);

        if (st.split?.skipped) {
          sd.appendChild(devMuted('split: skipped (short step)'));
        } else if (st.split?.error) {
          sd.appendChild(devMuted(`split failed: ${st.split.error}`));
        } else if (st.split?.quotes) {
          const nLeft = st.split.leftovers?.length || 0;
          const q = devDetails(
            `split into ${st.split.quotes.length} action(s)` +
              (nLeft ? `, recovered ${nLeft} dropped segment(s)` : ''),
            true
          );
          q.appendChild(
            devList(
              st.split.quotes.map((quote) =>
                this.link(quote, { sourceId: st.sourceId, text: quote, excerpt: quote })
              )
            )
          );
          if (nLeft) {
            q.appendChild(devMuted('recovered (dropped by the split call):'));
            q.appendChild(
              devList(
                st.split.leftovers.map((t) =>
                  this.link(t, { sourceId: st.sourceId, text: t, excerpt: t })
                )
              )
            );
          }
          sd.appendChild(q);
        }

        for (const p of st.parts) {
          const div = document.createElement('div');
          div.className = 'dev-part';
          div.appendChild(
            this.link(p.label || p.text, {
              sourceId: st.sourceId,
              text: p.text,
              excerpt: p.excerpt || null,
            })
          );
          const meta = document.createElement('span');
          meta.className = 'dev-muted';
          const origin = p.origin === 'leftover' ? ' [recovered]' : '';
          meta.textContent = p.error
            ? `${origin} — call failed: ${p.error}`
            : p.skipped
              ? `${origin} — judged ${p.kind || 'not an action'}, skipped`
              : p.usedNames.length
                ? `${origin} — uses: ${p.usedNames.join(' + ')} → ${p.resultName || '(unnamed)'}`
                : `${origin} — no inputs → banner row`;
          div.appendChild(meta);

          // Veto gate: picked items the text never mentioned, re-checked.
          for (const v of p.vetoes || []) {
            div.appendChild(
              devMuted(
                v.error
                  ? `unmentioned pick "${v.item}" — check failed (${v.error}), kept`
                  : v.kept
                    ? `unmentioned pick "${v.item}" — model confirmed, kept`
                    : `unmentioned pick "${v.item}" — vetoed`
              )
            );
          }
          // Continuation repair: a likely-missed mixture offered back.
          if (p.continuation) {
            const c = p.continuation;
            const why = c.why ? ` (${c.why})` : '';
            div.appendChild(
              devMuted(
                c.error
                  ? `offered mixture "${c.mixture}"${why} — check failed: ${c.error}`
                  : c.linked
                    ? `offered mixture "${c.mixture}"${why} — linked as an input`
                    : `offered mixture "${c.mixture}"${why} — model said separate`
              )
            );
          }

          const poolD = devDetails(`pool offered (${p.pool.length})`, false);
          poolD.appendChild(devList(p.pool.map((t) => devMuted(t))));
          div.appendChild(poolD);
          sd.appendChild(div);
        }
        d.appendChild(sd);
      });

      // Circuit breaker: extraction routed a junk tail (bio/promo/comments).
      if (r.truncated) {
        d.appendChild(
          devMuted(
            `Inert tail: dropped ${r.truncated.dropped} remaining step(s) after ` +
              `${r.truncated.inertRun} consecutive steps produced no actions`
          )
        );
      }

      // Rescue pass: one entry per ingredient no step used.
      if (r.repairs?.length) {
        const rd = devDetails(`Unused-ingredient rescue (${r.repairs.length})`, true);
        for (const fix of r.repairs) {
          const div = document.createElement('div');
          div.className = 'dev-part';
          div.appendChild(
            this.link(fix.ingredient, {
              sourceId: fix.sourceId,
              text: fix.ingredient,
              excerpt: fix.ingredient,
            })
          );
          const meta = document.createElement('span');
          meta.className = 'dev-muted';
          meta.textContent = fix.error
            ? ` — check failed: ${fix.error}`
            : fix.attachedTo
              ? ` — (${fix.words.join(', ')}) attached to "${fix.attachedTo}"`
              : fix.candidates.length
                ? ` — (${fix.words.join(', ')}) matched ${fix.candidates.length} step(s), model said not used`
                : ' — no step mentions it, left as unused row';
          div.appendChild(meta);
          rd.appendChild(div);
        }
        d.appendChild(rd);
      }

      // Reattach pass: one entry per orphaned mixture no later step consumed.
      if (r.reattach?.length) {
        const rd = devDetails(`Orphaned-mixture reattach (${r.reattach.length})`, true);
        for (const fix of r.reattach) {
          const div = document.createElement('div');
          div.className = 'dev-part';
          const name = document.createElement('span');
          name.textContent = `"${fix.mixture}"`;
          div.appendChild(name);
          const meta = document.createElement('span');
          meta.className = 'dev-muted';
          meta.textContent = fix.error
            ? ` — check failed: ${fix.error}`
            : fix.attachedTo
              ? ` (from "${fix.madeBy}") — attached to "${fix.attachedTo}"`
              : ` (from "${fix.madeBy}") — ${fix.candidates.length} downstream step(s) declined, left dangling`;
          div.appendChild(meta);
          rd.appendChild(div);
        }
        d.appendChild(rd);
      }
      this.container.appendChild(d);
    }
  }
}
