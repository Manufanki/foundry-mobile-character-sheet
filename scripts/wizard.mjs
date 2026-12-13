import { MODULE_ID, t, esc } from "./constants.mjs";
import { openModal, closeModal, toast } from "./ui.mjs";

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];
const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];
const POINT_COST = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };
const POINT_BUDGET = 27;

/** Item types picked in the wizard, in the order dnd5e's advancement runs them. */
const ORIGIN_STEPS = [
  { step: "class", type: "class" },
  { step: "background", type: "background" },
  { step: "species", type: "race" }
];

/**
 * Step-by-step character creation for players.
 * Our own panels collect name, ability scores, class, background and species. After the actor is
 * created, dnd5e's advancement windows ask for the choices those items bring (skills, equipment,
 * feats, ability increases, hit points), one item after another.
 */
export class CharacterWizard {

  static QUERY = `${MODULE_ID}.createCharacter`;

  /**
   * Players may not create actors themselves (Foundry's default permissions), so the GM's client
   * creates the bare character for them and makes them its owner. Everything else (items,
   * advancement choices) the player then does on their own character. Register on every client.
   */
  static registerQuery() {
    CONFIG.queries ??= {};
    CONFIG.queries[this.QUERY] = async data => {
      if ( !game.user.isGM || (game.users.activeGM !== game.user) ) return null;
      const user = game.users.get(data?.userId);
      if ( !user ) throw new Error("Unknown user");
      const abilities = {};
      for ( const k of ABILITIES ) {
        const v = Math.floor(Number(data.abilities?.[k]));
        abilities[k] = { value: Number.isFinite(v) ? Math.clamp(v, 1, 30) : 10 };
      }
      const actor = await Actor.implementation.create({
        name: String(data.name ?? "").trim().slice(0, 100) || user.name,
        type: "character",
        ownership: { default: 0, [user.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
        system: { abilities }
      });
      return actor?.id ?? null;
    };
  }

  /** @returns {string|null} Why this user can't create a character right now. */
  static blocker() {
    if ( game.user.isGM || game.user.can("ACTOR_CREATE") ) return null;
    return game.users.activeGM ? null : "Wizard.NeedGM";
  }

  /** @returns {Promise<Actor|null>} The new character, or null if cancelled. */
  static async run() {
    const blocker = this.blocker();
    if ( blocker ) {
      openModal({ title: t("Wizard.Title"), content: `<p>${esc(t(blocker))}</p>` });
      return null;
    }
    return new CharacterWizard().#start();
  }

  /** Create the bare character: directly if allowed, otherwise through the GM. */
  static async #createActor(name, scores) {
    if ( game.user.isGM || game.user.can("ACTOR_CREATE") ) {
      return Actor.implementation.create({
        name, type: "character",
        ownership: { default: 0, [game.user.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
        system: { abilities: Object.fromEntries(ABILITIES.map(k => [k, { value: scores[k] }])) }
      });
    }
    const gm = game.users.activeGM;
    if ( !gm ) throw new Error(t("Wizard.NeedGM"));
    const id = await gm.query(this.QUERY, { userId: game.user.id, name, abilities: scores }, { timeout: 30000 });
    if ( !id ) throw new Error(t("Wizard.Failed"));
    // The new actor reaches this client by the normal document broadcast
    for ( let i = 0; (i < 50) && !game.actors.get(id); i++ ) await new Promise(r => setTimeout(r, 100));
    return game.actors.get(id) ?? null;
  }

  /* -------------------------------------------- */

  #steps = ["name", "abilities", "class", "background", "species", "summary"];
  #index = 0;
  #el = null;
  #resolve = null;
  #finished = false;
  #indexCache = null;

  state = {
    name: "",
    method: "standard",
    scores: Object.fromEntries(ABILITIES.map(k => [k, null])),   // standard / rolled: assigned value
    pointBuy: Object.fromEntries(ABILITIES.map(k => [k, 8])),
    manual: Object.fromEntries(ABILITIES.map(k => [k, 10])),
    rolled: [],
    picks: { class: null, background: null, species: null },
    search: { class: "", background: "", species: "" },
    source: { class: "", background: "", species: "" }
  };

  #start() {
    return new Promise(resolve => {
      this.#resolve = resolve;
      openModal({
        title: t("Wizard.Title"),
        cssClass: "mcs-wizard-modal",
        content: `<div class="mcs-wizard"></div>`,
        onRender: el => {
          this.#el = el.querySelector(".mcs-wizard");
          this.#el.addEventListener("click", ev => this.#onClick(ev));
          this.#el.addEventListener("input", ev => this.#onInput(ev));
          this.#el.addEventListener("change", ev => this.#onInput(ev));
          this.#render();
        },
        onClose: () => { if ( !this.#finished ) resolve(null); }
      });
    });
  }

  get #step() { return this.#steps[this.#index]; }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  async #render() {
    const step = this.#step;
    const dots = this.#steps.map((s, i) => `<span class="mcs-wiz-dot ${i === this.#index ? "on" : ""} ${i < this.#index ? "done" : ""}"></span>`).join("");
    let body = "";
    switch ( step ) {
      case "name": body = this.#renderName(); break;
      case "abilities": body = this.#renderAbilities(); break;
      case "summary": body = this.#renderSummary(); break;
      default: body = this.#renderPick(step);
    }
    const error = this.#validate();
    this.#el.innerHTML = `
      <div class="mcs-wiz-progress">${dots}</div>
      <h3 class="mcs-wiz-title">${esc(t(`Wizard.Step.${step}`))}</h3>
      <p class="mcs-hint mcs-wiz-intro">${esc(t(`Wizard.Intro.${step}`))}</p>
      <div class="mcs-wiz-body">${body}</div>
      <div class="mcs-wiz-nav">
        ${this.#index > 0 ? `<button type="button" class="mcs-btn" data-wiz="back"><i class="fa-solid fa-chevron-left"></i> ${esc(t("Wizard.Back"))}</button>` : "<span></span>"}
        ${step === "summary"
          ? `<button type="button" class="mcs-btn mcs-btn-primary" data-wiz="create" ${error ? "disabled" : ""}><i class="fa-solid fa-wand-magic-sparkles"></i> ${esc(t("Wizard.Create"))}</button>`
          : `<button type="button" class="mcs-btn mcs-btn-primary" data-wiz="next" ${error ? "disabled" : ""}>${esc(t("Wizard.Next"))} <i class="fa-solid fa-chevron-right"></i></button>`}
      </div>`;
    if ( ["class", "background", "species"].includes(step) ) this.#refreshResults(step);
    if ( step === "name" ) setTimeout(() => this.#el.querySelector("input[name=name]")?.focus(), 50);
  }

  /** Update only the Next button, so typing doesn't lose focus. */
  #updateNav() {
    const btn = this.#el.querySelector("[data-wiz=next], [data-wiz=create]");
    if ( btn ) btn.disabled = !!this.#validate();
  }

  #renderName() {
    return `<label class="mcs-field"><span>${esc(t("Wizard.Name"))}</span>
      <input type="text" name="name" value="${esc(this.state.name)}" autocomplete="off" placeholder="${esc(t("Wizard.NamePlaceholder"))}"></label>`;
  }

  #abilityLabel(key) {
    return game.i18n.localize(CONFIG.DND5E.abilities[key]?.label ?? key);
  }

  #renderAbilities() {
    const s = this.state;
    const methods = ["standard", "pointbuy", "roll", "manual"].map(m => `<label class="mcs-seg"><input type="radio" name="method" value="${m}" ${s.method === m ? "checked" : ""}>
      <span>${esc(t(`Wizard.Method.${m}`))}</span></label>`).join("");
    let rows = "";
    if ( (s.method === "standard") || (s.method === "roll") ) {
      const pool = s.method === "standard" ? STANDARD_ARRAY : s.rolled;
      if ( (s.method === "roll") && !pool.length ) {
        rows = `<button type="button" class="mcs-btn mcs-btn-primary mcs-wiz-roll" data-wiz="roll"><i class="fa-solid fa-dice"></i> ${esc(t("Wizard.RollAll"))}</button>`;
      } else {
        const used = this.#usedPoolIndices(pool);
        rows = (s.method === "roll" ? `<p class="mcs-wiz-pool">${esc(t("Wizard.Rolled"))}: <strong>${pool.join(", ")}</strong>
            <button type="button" class="mcs-btn mcs-btn-small" data-wiz="roll"><i class="fa-solid fa-rotate"></i> ${esc(t("Wizard.Reroll"))}</button></p>` : "")
          + ABILITIES.map(k => {
            const current = s.scores[k];
            const options = pool.map((v, i) => {
              const taken = used.has(i) && (current?.index !== i);
              return `<option value="${i}" ${current?.index === i ? "selected" : ""} ${taken ? "disabled" : ""}>${v}</option>`;
            }).join("");
            return `<label class="mcs-wiz-ability"><span>${esc(this.#abilityLabel(k))}</span>
              <select name="assign" data-key="${k}"><option value="">—</option>${options}</select></label>`;
          }).join("");
      }
    }
    else if ( s.method === "pointbuy" ) {
      const spent = ABILITIES.reduce((sum, k) => sum + POINT_COST[s.pointBuy[k]], 0);
      rows = `<p class="mcs-wiz-pool">${esc(t("Wizard.PointsLeft"))}: <strong class="${spent > POINT_BUDGET ? "mcs-bad" : ""}">${POINT_BUDGET - spent}</strong> / ${POINT_BUDGET}</p>`
        + ABILITIES.map(k => `<div class="mcs-wiz-ability"><span>${esc(this.#abilityLabel(k))}</span>
          <span class="mcs-stepper">
            <button type="button" data-wiz="pb" data-key="${k}" data-delta="-1" ${s.pointBuy[k] <= 8 ? "disabled" : ""}>−</button>
            <strong>${s.pointBuy[k]}</strong>
            <button type="button" data-wiz="pb" data-key="${k}" data-delta="1" ${(s.pointBuy[k] >= 15) || ((spent - POINT_COST[s.pointBuy[k]] + POINT_COST[s.pointBuy[k] + 1]) > POINT_BUDGET) ? "disabled" : ""}>+</button>
          </span></div>`).join("");
    }
    else {
      rows = ABILITIES.map(k => `<label class="mcs-wiz-ability"><span>${esc(this.#abilityLabel(k))}</span>
        <input type="number" name="manual" data-key="${k}" min="1" max="30" inputmode="numeric" value="${s.manual[k]}"></label>`).join("");
    }
    return `<div class="mcs-segmented mcs-seg-4">${methods}</div>
      <p class="mcs-hint">${esc(t(`Wizard.MethodHint.${s.method}`))}</p>
      <div class="mcs-wiz-abilities">${rows}</div>`;
  }

  #usedPoolIndices() {
    return new Set(Object.values(this.state.scores).filter(v => v).map(v => v.index));
  }

  #renderPick(step) {
    const pick = this.state.picks[step];
    return `${pick ? `<div class="mcs-wiz-picked"><img src="${esc(pick.img)}" alt=""><span><strong>${esc(pick.name)}</strong><small>${esc(pick.source)}</small></span>
        <button type="button" class="mcs-btn mcs-btn-small" data-wiz="clear" data-step="${step}">${esc(t("Wizard.Change"))}</button></div>` : ""}
      <select class="mcs-wiz-source" name="source" data-step="${step}"><option value="">${esc(t("Wizard.AllSources"))}</option></select>
      <input type="search" class="mcs-add-search" name="search" data-step="${step}" value="${esc(this.state.search[step])}" placeholder="${esc(t("Add.Search"))}" autocomplete="off">
      <ul class="mcs-add-results mcs-wiz-results"><li class="mcs-empty">…</li></ul>`;
  }

  #renderSummary() {
    const s = this.state;
    const scores = this.#finalScores();
    const line = (label, value) => `<li><span>${esc(label)}</span><strong>${esc(value)}</strong></li>`;
    return `<ul class="mcs-wiz-summary">
        ${line(t("Wizard.Name"), s.name)}
        ${ORIGIN_STEPS.map(o => line(t(`Wizard.Step.${o.step}`), s.picks[o.step]?.name ?? t("Wizard.None"))).join("")}
      </ul>
      <div class="mcs-wiz-scores">${ABILITIES.map(k => `<div><small>${esc(game.i18n.localize(CONFIG.DND5E.abilities[k]?.abbreviation ?? k))}</small><strong>${scores?.[k] ?? "—"}</strong></div>`).join("")}</div>
      <p class="mcs-hint">${esc(t("Wizard.AfterCreate"))}</p>`;
  }

  /* -------------------------------------------- */
  /*  Search                                      */
  /* -------------------------------------------- */

  async #loadIndex() {
    if ( this.#indexCache ) return this.#indexCache;
    const types = ORIGIN_STEPS.map(o => o.type);
    const entries = [];
    for ( const item of game.items ) {
      if ( types.includes(item.type) && item.testUserPermission(game.user, "OBSERVER") ) {
        entries.push({ uuid: item.uuid, name: item.name, type: item.type, img: item.img, source: game.i18n.localize("DOCUMENT.Items"), sourceKey: "world", rank: 0 });
      }
    }
    for ( const pack of game.packs ) {
      if ( (pack.documentName !== "Item") || !pack.visible ) continue;
      try {
        const index = await pack.getIndex({ fields: ["type", "img"] });
        for ( const e of index ) {
          if ( types.includes(e.type) ) entries.push({ uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`, name: e.name, type: e.type, img: e.img,
            source: pack.title, sourceKey: pack.collection, rank: pack.metadata.packageType === "system" ? 2 : 1 });
        }
      } catch(err) { /* ignore packs that fail to load */ }
    }
    // World items and module content (e.g. Adventures in Middle-earth) before the system's own packs
    this.#indexCache = entries.sort((a, b) => (a.rank - b.rank) || a.name.localeCompare(b.name));
    return this.#indexCache;
  }

  async #refreshResults(step) {
    const list = this.#el.querySelector(".mcs-wiz-results");
    if ( !list ) return;
    const type = ORIGIN_STEPS.find(o => o.step === step).type;
    const q = this.state.search[step].trim().toLowerCase();
    const all = (await this.#loadIndex()).filter(e => e.type === type);
    if ( this.#step !== step ) return;
    const sourceSelect = this.#el.querySelector(".mcs-wiz-source");
    if ( sourceSelect && (sourceSelect.options.length === 1) ) {
      const sources = new Map(all.map(e => [e.sourceKey, e.source]));
      sourceSelect.insertAdjacentHTML("beforeend", [...sources].map(([k, label]) =>
        `<option value="${esc(k)}" ${k === this.state.source[step] ? "selected" : ""}>${esc(label)}</option>`).join(""));
      sourceSelect.hidden = sources.size < 2;
    }
    const source = this.state.source[step];
    const entries = all.filter(e => (!source || (e.sourceKey === source)) && (!q || e.name.toLowerCase().includes(q)));
    const picked = this.state.picks[step]?.uuid;
    list.innerHTML = entries.length ? entries.slice(0, 60).map(e => `<li><button type="button" class="mcs-add-result ${e.uuid === picked ? "on" : ""}" data-wiz="pick" data-uuid="${esc(e.uuid)}">
        <img src="${esc(e.img)}" alt=""><span class="mcs-add-name">${esc(e.name)}</span><small>${esc(e.source)}</small>
        <i class="fa-solid ${e.uuid === picked ? "fa-check" : "fa-chevron-right"}"></i></button></li>`).join("")
      : `<li class="mcs-empty">${esc(t("Wizard.NothingFound"))}</li>`;
  }

  /* -------------------------------------------- */
  /*  Events                                      */
  /* -------------------------------------------- */

  async #onClick(ev) {
    const btn = ev.target.closest("[data-wiz]");
    if ( !btn || btn.disabled ) return;
    const s = this.state;
    switch ( btn.dataset.wiz ) {
      case "back": this.#index = Math.max(0, this.#index - 1); return this.#render();
      case "next":
        if ( this.#validate() ) return;
        this.#index = Math.min(this.#steps.length - 1, this.#index + 1);
        return this.#render();
      case "roll": return this.#rollScores();
      case "pb": {
        const key = btn.dataset.key;
        s.pointBuy[key] = Math.clamp(s.pointBuy[key] + Number(btn.dataset.delta), 8, 15);
        return this.#render();
      }
      case "pick": {
        const step = this.#step;
        const entry = (await this.#loadIndex()).find(e => e.uuid === btn.dataset.uuid);
        if ( !entry ) return;
        s.picks[step] = entry;
        // Go on to the next step right away
        this.#index = Math.min(this.#steps.length - 1, this.#index + 1);
        return this.#render();
      }
      case "clear": s.picks[btn.dataset.step] = null; return this.#render();
      case "create": return this.#create();
    }
  }

  #onInput(ev) {
    const input = ev.target;
    const s = this.state;
    switch ( input.name ) {
      case "name": s.name = input.value; return this.#updateNav();
      case "method":
        if ( ev.type !== "change" ) return;
        s.method = input.value;
        s.scores = Object.fromEntries(ABILITIES.map(k => [k, null]));
        return this.#render();
      case "assign": {
        if ( ev.type !== "change" ) return;
        const pool = s.method === "standard" ? STANDARD_ARRAY : s.rolled;
        const index = input.value === "" ? null : Number(input.value);
        s.scores[input.dataset.key] = index === null ? null : { index, value: pool[index] };
        return this.#render();
      }
      case "manual":
        s.manual[input.dataset.key] = Math.clamp(Math.floor(Number(input.value) || 0), 1, 30);
        return this.#updateNav();
      case "source":
        if ( ev.type !== "change" ) return;
        s.source[input.dataset.step] = input.value;
        return this.#refreshResults(input.dataset.step);
      case "search": {
        const step = input.dataset.step;
        s.search[step] = input.value;
        clearTimeout(this._searchTimer);
        this._searchTimer = setTimeout(() => this.#refreshResults(step), 200);
      }
    }
  }

  async #rollScores() {
    const values = [];
    try {
      for ( let i = 0; i < 6; i++ ) {
        const roll = await new Roll("4d6kh3").evaluate();
        values.push(roll.total);
      }
    } catch(err) {
      console.error(err);
      return;
    }
    this.state.rolled = values.sort((a, b) => b - a);
    this.state.scores = Object.fromEntries(ABILITIES.map(k => [k, null]));
    this.#render();
  }

  /** @returns {string|null} Why the current step can't continue yet. */
  #validate() {
    const s = this.state;
    switch ( this.#step ) {
      case "name": return s.name.trim() ? null : "name";
      case "abilities": return this.#finalScores() ? null : "abilities";
      case "summary": return (s.name.trim() && this.#finalScores()) ? null : "incomplete";
      default: return null;  // class / background / species may be skipped
    }
  }

  /** @returns {object|null} Final ability scores, or null while incomplete. */
  #finalScores() {
    const s = this.state;
    if ( s.method === "pointbuy" ) {
      const spent = ABILITIES.reduce((sum, k) => sum + POINT_COST[s.pointBuy[k]], 0);
      return spent <= POINT_BUDGET ? { ...s.pointBuy } : null;
    }
    if ( s.method === "manual" ) return { ...s.manual };
    if ( ABILITIES.some(k => !s.scores[k]) ) return null;
    return Object.fromEntries(ABILITIES.map(k => [k, s.scores[k].value]));
  }

  /* -------------------------------------------- */
  /*  Creation                                    */
  /* -------------------------------------------- */

  async #create() {
    const s = this.state;
    const scores = this.#finalScores();
    if ( !scores ) return;
    this.#finished = true;
    closeModal();

    let actor;
    try {
      actor = await CharacterWizard.#createActor(s.name.trim(), scores);
    } catch(err) {
      console.error(err);
      toast(esc(err.message ?? String(err)), "error", 6000);
    }
    if ( !actor ) {
      this.#resolve(null);
      return;
    }

    // Class, background and species one after another, each with dnd5e's own choice windows
    for ( const { step } of ORIGIN_STEPS ) {
      const pick = s.picks[step];
      if ( !pick ) continue;
      try {
        await this.#addWithAdvancement(actor, pick);
      } catch(err) {
        console.error(err);
        toast(esc(`${pick.name}: ${err.message ?? err}`), "error", 6000);
      }
    }

    // Hit points at level 1 are set by the class advancement. Start at full health.
    try {
      const max = actor.system.attributes?.hp?.max;
      if ( Number.isFinite(max) && max > 0 ) await actor.update({ "system.attributes.hp.value": max });
    } catch(err) { /* not important */ }

    toast(esc(t("Wizard.Done", { name: actor.name })), "info", 4000);
    this.#resolve(actor);
  }

  /** Add an item to the actor, running dnd5e's advancement steps if it has any. */
  async #addWithAdvancement(actor, pick) {
    const source = await fromUuid(pick.uuid);
    if ( !source ) return;
    const itemData = source.toObject();
    delete itemData._id;
    foundry.utils.setProperty(itemData, "_stats.compendiumSource", source.uuid);

    const Manager = dnd5e?.applications?.advancement?.AdvancementManager;
    const manager = Manager?.forNewItem(actor, itemData);
    if ( !manager?.steps?.length ) {
      await actor.createEmbeddedDocuments("Item", [itemData]);
      return;
    }
    await new Promise(resolve => {
      const onClose = app => {
        if ( app !== manager ) return;
        Hooks.off("closeApplicationV2", hookId);
        resolve();
      };
      const hookId = Hooks.on("closeApplicationV2", onClose);
      manager.render({ force: true });
    });
  }
}
