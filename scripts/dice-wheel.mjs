import { t, esc } from "./constants.mjs";

/**
 * Entry of real dice results with a scroll wheel per die, like the rings of a number lock.
 *
 * Foundry uses this class instead of its own RollResolver for our "mcsManual" fulfillment method.
 * It implements the parts of the RollResolver interface that Roll and DiceTerm call:
 * awaitFulfillment, addTerm, resolveResult, registerResult and close.
 *
 * With advantage or disadvantage (2d20kh / 2d20kl, or any term that keeps one die) the player
 * enters only the die they keep. All dice of that term get this value, so Foundry keeps it and
 * the modifiers and bonuses are added as usual.
 */
/** Thrown when the player cancels the dice entry: the whole roll is aborted. */
export class RollCancelled extends Error {
  constructor() {
    super("Roll cancelled");
    this.name = "RollCancelled";
    this.mcsRollCancelled = true;
  }
}

/** Whether an error (or a rejection reason) is a cancelled dice entry. */
export function isRollCancelled(err) {
  return !!err?.mcsRollCancelled;
}

const CANCEL = Symbol("cancel");

export class WheelResolver {
  constructor(roll, options={}) {
    this.roll = roll;
    this.options = options;
    this.fulfillable = new Map();
    this.rendered = false;
    this.#queue = Promise.resolve();
  }

  #queue;
  #panel = null;

  /* -------------------------------------------- */
  /*  RollResolver interface                      */
  /* -------------------------------------------- */

  async awaitFulfillment() {
    const terms = this.#identify(this.roll.terms);
    if ( !terms.length ) return;
    Roll.defaultImplementation.RESOLVERS?.set(this.roll, this);
    await this.#enqueue(() => this.#promptTerms(terms));
    await this.#throwIfCancelled();
  }

  /** A term found during evaluation (e.g. dice inside a parenthetical formula). */
  async addTerm(term) {
    const terms = this.#identify([term]);
    if ( !terms.length ) return;
    await this.#enqueue(() => this.#promptTerms(terms));
    await this.#throwIfCancelled();
  }

  /** One more result for a term: a reroll or an exploding die. */
  async resolveResult(term, method, { reroll=false, explode=false }={}) {
    let value;
    await this.#enqueue(async () => {
      const hint = reroll ? t("Wheel.Reroll") : (explode ? t("Wheel.Explode") : "");
      const values = await this.#showPanel([{ term, count: 1, hint }]);
      if ( values === CANCEL ) this.cancelled = true;
      else value = values?.[0]?.[0];
    });
    await this.#throwIfCancelled();
    return value ?? term.randomFace();
  }

  /** Results from connected physical dice are not supported here. */
  registerResult() {
    return false;
  }

  /** After the player cancelled: close and abort the roll. */
  async #throwIfCancelled() {
    if ( !this.cancelled ) return;
    await this.close();
    throw new RollCancelled();
  }

  async close() {
    this.#panel?.cancel();
    Roll.defaultImplementation.RESOLVERS?.delete(this.roll);
    this.rendered = false;
  }

  /* -------------------------------------------- */
  /*  Terms                                       */
  /* -------------------------------------------- */

  #identify(terms) {
    const config = game.settings.get("core", "diceConfiguration") ?? {};
    const found = Roll.defaultImplementation.identifyFulfillableTerms(terms);
    const out = [];
    for ( const term of found ) {
      if ( term._id ) continue;
      term._id = foundry.utils.randomID();
      term.method = config[term.denomination] || CONFIG.Dice.fulfillment.defaultMethod;
      this.fulfillable.set(term._id, { id: term._id, term, method: term.method });
      out.push(term);
    }
    return out;
  }

  /**
   * How many dice of this term count in the end, from keep/drop modifiers.
   * @returns {{kept: number, direction: "h"|"l"|null}}
   */
  static keptDice(term) {
    const number = Math.abs(term.number ?? 1);
    for ( const mod of term.modifiers ?? [] ) {
      let m = mod.match(/^k([hl])?(\d+)?$/i);
      if ( m ) return { kept: Math.min(number, Number(m[2] ?? 1)), direction: (m[1] ?? "h").toLowerCase() };
      m = mod.match(/^d([hl])?(\d+)?$/i);
      if ( m ) {
        const dropHighest = (m[1] ?? "l").toLowerCase() === "h";
        return { kept: Math.max(0, number - Number(m[2] ?? 1)), direction: dropHighest ? "l" : "h" };
      }
    }
    return { kept: number, direction: null };
  }

  async #promptTerms(terms) {
    const rows = terms.map(term => {
      const number = Math.abs(term.number ?? 1) - term.results.length;
      const { kept, direction } = WheelResolver.keptDice(term);
      const single = (number > 1) && (kept === 1);
      let hint = "";
      if ( single ) hint = t(direction === "l" ? "Wheel.KeepLowest" : "Wheel.KeepHighest");
      return { term, count: single ? 1 : number, fillAll: single ? number : 0, hint };
    }).filter(r => r.count > 0);
    if ( !rows.length ) return;
    const values = await this.#showPanel(rows);
    if ( values === CANCEL ) {
      this.cancelled = true;
      return;
    }
    rows.forEach((row, i) => {
      const chosen = values?.[i];
      if ( row.fillAll ) {
        // Every die of the term shows the kept value, so keeping one of them gives exactly it
        const v = chosen?.[0] ?? row.term.randomFace();
        for ( let n = 0; n < row.fillAll; n++ ) row.term.results.push({ result: v, active: true });
      } else {
        for ( let n = 0; n < row.count; n++ ) {
          row.term.results.push({ result: chosen?.[n] ?? row.term.randomFace(), active: true });
        }
      }
    });
  }

  #enqueue(fn) {
    const next = this.#queue.then(fn, fn);
    this.#queue = next.catch(() => {});
    return next;
  }

  /* -------------------------------------------- */
  /*  Panel                                       */
  /* -------------------------------------------- */

  /**
   * Show wheels for the given rows and wait for the player.
   * @param {{term: DiceTerm, count: number, hint?: string}[]} rows
   * @returns {Promise<number[][]|null>}  Chosen values per row, or null for "roll digitally".
   */
  #showPanel(rows) {
    return new Promise(resolve => {
      this.rendered = true;
      const backdrop = document.createElement("div");
      backdrop.className = "mcs-modal-backdrop mcs-wheel-modal";
      const wheels = [];
      const body = rows.map((row, r) => {
        const faces = row.term.faces;
        const dice = Array.from({ length: row.count }, (_, n) => {
          const id = `${r}-${n}`;
          wheels.push({ id, row: r, faces });
          return `<div class="mcs-wheel" data-wheel="${id}" data-faces="${faces}">
              <div class="mcs-wheel-window"></div>
              <div class="mcs-wheel-scroll" tabindex="0" aria-label="${esc(row.term.denomination)}"></div>
            </div>`;
        }).join("");
        return `<section class="mcs-wheel-row">
            <header><strong>${esc(row.count > 1 ? `${row.count}${row.term.denomination}` : row.term.denomination)}</strong>
              ${row.hint ? `<span class="mcs-wheel-hint">${esc(row.hint)}</span>` : ""}</header>
            <div class="mcs-wheel-set">${dice}</div>
          </section>`;
      }).join("");

      backdrop.innerHTML = `
        <div class="mcs-modal" role="dialog" aria-modal="true">
          <header class="mcs-modal-header">
            <h2>${esc(t("Wheel.Title"))}</h2>
            <button type="button" class="mcs-icon-btn" data-wheel-cancel title="${esc(t("Wheel.Cancel"))}"><i class="fa-solid fa-xmark"></i></button>
          </header>
          <div class="mcs-modal-body">
            <p class="mcs-wheel-formula">${esc(this.roll.formula)}</p>
            ${body}
            <p class="mcs-wheel-total"></p>
            <div class="mcs-wheel-actions">
              <button type="button" class="mcs-btn" data-wheel-cancel><i class="fa-solid fa-xmark"></i> ${esc(t("Wheel.Cancel"))}</button>
              <button type="button" class="mcs-btn" data-wheel-digital><i class="fa-solid fa-dice"></i> ${esc(t("Wheel.Digital"))}</button>
              <button type="button" class="mcs-btn mcs-btn-primary" data-wheel-ok><i class="fa-solid fa-check"></i> ${esc(t("Wheel.Apply"))}</button>
            </div>
          </div>
        </div>`;
      document.body.append(backdrop);

      const ITEM = 56;          // px per number
      const COPIES = 5;         // repeated so the wheel can spin past the end like a lock ring
      const state = new Map();  // wheel id -> value

      const totalEl = backdrop.querySelector(".mcs-wheel-total");
      const updateTotal = () => {
        const total = this.#previewTotal(rows, state);
        totalEl.textContent = total === null ? "" : `${t("Wheel.Total")}: ${total}`;
      };

      for ( const w of wheels ) {
        const el = backdrop.querySelector(`[data-wheel="${w.id}"] .mcs-wheel-scroll`);
        const items = [];
        for ( let c = 0; c < COPIES; c++ ) {
          for ( let v = 1; v <= w.faces; v++ ) items.push(`<div class="mcs-wheel-item" data-v="${v}">${v}</div>`);
        }
        el.innerHTML = `<div class="mcs-wheel-pad"></div>${items.join("")}<div class="mcs-wheel-pad"></div>`;
        const copyHeight = w.faces * ITEM;
        const start = Math.ceil(w.faces / 2);
        const middle = Math.floor(COPIES / 2);
        const scrollFor = v => ((middle * w.faces) + (v - 1)) * ITEM;
        el.scrollTop = scrollFor(start);
        state.set(w.id, start);

        const read = () => {
          const index = Math.round(el.scrollTop / ITEM);
          const v = (index % w.faces) + 1;
          state.set(w.id, v);
          el.querySelectorAll(".mcs-wheel-item.on").forEach(i => i.classList.remove("on"));
          el.children[index + 1]?.classList.add("on");
          updateTotal();
          return v;
        };
        let timer = null;
        el.addEventListener("scroll", () => {
          read();
          clearTimeout(timer);
          timer = setTimeout(() => {
            // Back to the middle copy without a visible jump, so the ring never runs out
            const v = read();
            const target = scrollFor(v);
            if ( Math.abs(el.scrollTop - target) >= copyHeight / 2 ) el.scrollTop = target;
          }, 140);
        }, { passive: true });
        // Tap a number to pick it; arrow keys on a keyboard
        el.addEventListener("click", ev => {
          const item = ev.target.closest(".mcs-wheel-item");
          if ( item ) el.scrollTo({ top: [...el.children].indexOf(item) * ITEM - ITEM, behavior: "smooth" });
        });
        el.addEventListener("keydown", ev => {
          if ( !["ArrowUp", "ArrowDown"].includes(ev.key) ) return;
          ev.preventDefault();
          el.scrollBy({ top: ev.key === "ArrowDown" ? ITEM : -ITEM, behavior: "smooth" });
        });
        requestAnimationFrame(() => read());
      }
      updateTotal();

      const finish = values => {
        if ( !this.#panel ) return;
        this.#panel = null;
        backdrop.remove();
        resolve(values);
      };
      const collect = () => rows.map((row, r) => wheels.filter(w => w.row === r).map(w => state.get(w.id)));
      backdrop.querySelector("[data-wheel-ok]").addEventListener("click", () => finish(collect()));
      backdrop.querySelectorAll("[data-wheel-digital]").forEach(b => b.addEventListener("click", () => finish(null)));
      backdrop.querySelectorAll("[data-wheel-cancel]").forEach(b => b.addEventListener("click", () => finish(CANCEL)));
      backdrop.addEventListener("click", ev => { if ( ev.target === backdrop ) finish(CANCEL); });
      this.#panel = { cancel: () => finish(CANCEL) };
      backdrop.querySelector(".mcs-wheel-scroll")?.focus({ preventScroll: true });
    });
  }

  /** The roll total with the chosen values, if it can be worked out from the formula alone. */
  #previewTotal(rows, state) {
    try {
      const byTerm = new Map(rows.map((row, r) => [row.term, { row, r }]));
      let formula = "";
      for ( const term of this.roll.terms ) {
        const entry = byTerm.get(term);
        if ( entry ) {
          const vals = [...state.entries()].filter(([id]) => id.startsWith(`${entry.r}-`)).map(([, v]) => v);
          if ( (entry.row.count > 1) && entry.row.term.modifiers?.length ) return null;   // e.g. 4d6kh3
          const sum = entry.row.count === 1 ? (vals[0] ?? 0) : vals.reduce((a, b) => a + b, 0);
          formula += String(sum);
        }
        else if ( term instanceof foundry.dice.terms.DiceTerm ) return null;   // other dice: unknown yet
        else formula += term.formula ?? term.expression ?? "";
      }
      const total = Roll.safeEval(formula);
      return Number.isFinite(total) ? total : null;
    } catch(err) {
      return null;
    }
  }
}
