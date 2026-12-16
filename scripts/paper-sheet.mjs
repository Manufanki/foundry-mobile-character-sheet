import { MODULE_ID, getSetting, t, esc, signed } from "./constants.mjs";
import { buildContext, attackInfo, isFlatAbility } from "./data.mjs";
import { openModal, closeModal, chooseAction, showRollLog, toast } from "./ui.mjs";
import { openLevelUp, openImages } from "./character-tools.mjs";
import { withTargets } from "./targeting.mjs";
import { isRollCancelled } from "./dice-wheel.mjs";

const PROF_ICONS = { 0: "", 0.5: "half", 1: "full", 2: "expert" };

/**
 * The paper-style character sheet: three pages (character, spells, background).
 * On large screens the boxes sit where they are on the official paper sheet,
 * on small screens they are stacked.
 */
export class PaperSheet {
  constructor(actor, root) {
    this.actor = actor;
    this.root = root;
    this.page = "main";
    this._renderTimeout = null;
    this._pendingRender = false;
    this._onClick = this.#onClick.bind(this);
    this._onChange = this.#onChange.bind(this);
    this._onFocusOut = this.#onFocusOut.bind(this);
    root.addEventListener("click", this._onClick);
    root.addEventListener("change", this._onChange);
    root.addEventListener("focusout", this._onFocusOut);
  }

  destroy() {
    this.root.removeEventListener("click", this._onClick);
    this.root.removeEventListener("change", this._onChange);
    this.root.removeEventListener("focusout", this._onFocusOut);
    this.root.innerHTML = "";
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  /** Re-render soon. Waits while the player is typing. */
  requestRender() {
    clearTimeout(this._renderTimeout);
    this._renderTimeout = setTimeout(() => {
      const active = document.activeElement;
      if ( active && this.root.contains(active) && active.matches("input, textarea, select, [contenteditable]") ) {
        this._pendingRender = true;
        return;
      }
      this.render();
    }, 60);
  }

  #onFocusOut(event) {
    const rich = event.target?.closest?.("[data-html-field]");
    if ( rich ) {
      const field = rich.dataset.htmlField;
      const html = rich.innerHTML;
      if ( html !== (foundry.utils.getProperty(this.actor, field) ?? "") ) {
        this.#run(() => this.actor.update({ [field]: html }));
      }
    }
    if ( !this._pendingRender ) return;
    setTimeout(() => {
      const active = document.activeElement;
      if ( active && this.root.contains(active) && active.matches("input, textarea, select, [contenteditable]") ) return;
      this._pendingRender = false;
      this.render();
    }, 150);
  }

  render() {
    const scroll = {};
    this.root.querySelectorAll("[data-scroll]").forEach(el => scroll[el.dataset.scroll] = el.scrollTop);
    let ctx;
    try {
      ctx = buildContext(this.actor);
    } catch(err) {
      console.error(`${MODULE_ID} | Could not prepare the sheet`, err);
      this.root.innerHTML = `<div class="mcs-empty-screen"><p>${esc(err.message)}</p></div>`;
      return;
    }
    this.ctx = ctx;
    this.root.innerHTML = `
      ${this.#topbar(ctx)}
      <main class="mcs-pages" data-scroll="pages">
        ${this.page === "main" ? this.#pageMain(ctx) : ""}
        ${this.page === "spells" ? this.#pageSpells(ctx) : ""}
        ${this.page === "background" ? this.#pageBackground(ctx) : ""}
      </main>`;
    this.root.querySelectorAll("[data-scroll]").forEach(el => {
      if ( scroll[el.dataset.scroll] ) el.scrollTop = scroll[el.dataset.scroll];
    });
  }

  #topbar(ctx) {
    const tab = (id, icon, label) => `<button type="button" class="mcs-tab ${this.page === id ? "active" : ""}"
      data-action="page" data-page="${id}"><i class="${icon}"></i><span>${esc(label)}</span></button>`;
    const hpClass = ctx.hp.value <= 0 ? "down" : (ctx.hp.value <= ctx.hp.max / 2 ? "low" : "");
    return `<nav class="mcs-topbar">
      <div class="mcs-tabs">
        ${tab("main", "fa-solid fa-user-shield", t("Page.Main"))}
        ${tab("spells", "fa-solid fa-wand-sparkles", t("Page.Spells"))}
        ${tab("background", "fa-solid fa-book-open", t("Page.Background"))}
      </div>
      <div class="mcs-quick">
        <button type="button" class="mcs-pill mcs-pill-hp ${hpClass}" data-action="hp">
          <i class="fa-solid fa-heart"></i> ${esc(ctx.hp.value)}${ctx.hp.temp ? `<small>+${esc(ctx.hp.temp)}</small>` : ""}<span>/${esc(ctx.hp.max)}</span>
        </button>
        <span class="mcs-pill mcs-pill-ac"><i class="fa-solid fa-shield-halved"></i> ${esc(ctx.ac)}</span>
        <button type="button" class="mcs-icon-btn" data-action="add" title="${esc(t("Add.Title"))}"><i class="fa-solid fa-plus"></i></button>
        <button type="button" class="mcs-icon-btn" data-action="notes" title="${esc(t("Notes.Title"))}"><i class="fa-solid fa-note-sticky"></i></button>
        <button type="button" class="mcs-icon-btn" data-action="rest" title="${esc(t("Rest"))}"><i class="fa-solid fa-campground"></i></button>
      </div>
    </nav>`;
  }

  /* -------------------------------------------- */
  /*  Page 1: character                           */
  /* -------------------------------------------- */

  #box(label, inner, { cls="", scroll=null }={}) {
    return `<section class="mcs-box ${cls}">
      <div class="mcs-box-content" ${scroll ? `data-scroll="${scroll}"` : ""}>${inner}</div>
      <h3 class="mcs-box-label">${esc(label)}</h3>
    </section>`;
  }

  #input(field, value, { type="text", cls="", placeholder="" }={}) {
    return `<input type="${type}" class="mcs-input ${cls}" data-field="${esc(field)}" value="${esc(value)}"
      ${type === "number" ? "inputmode=\"numeric\"" : ""} placeholder="${esc(placeholder)}">`;
  }

  #textarea(field, value, cls="") {
    return `<textarea class="mcs-textarea ${cls}" data-field="${esc(field)}" rows="3">${esc(value)}</textarea>`;
  }

  #profDot(level, action, key) {
    const cls = PROF_ICONS[level] ?? (level ? "full" : "");
    return `<button type="button" class="mcs-prof-btn" data-action="${action}" data-key="${key}" aria-label="${esc(t("Stat.Proficiency"))}">
      <span class="mcs-prof ${cls}"></span></button>`;
  }

  #header(ctx) {
    const cell = (label, value) => `<div class="mcs-head-cell"><span class="mcs-head-value">${esc(value) || "&nbsp;"}</span>
      <span class="mcs-head-label">${esc(label)}</span></div>`;
    return `<header class="mcs-sheet-header">
      <div class="mcs-name-banner">
        <button type="button" class="mcs-portrait-btn" data-action="images" title="${esc(t("Images.Title"))}">
          <img class="mcs-portrait" src="${esc(ctx.img)}" alt=""><span class="mcs-portrait-edit"><i class="fa-solid fa-camera"></i></span></button>
        <div class="mcs-name-wrap">
          <div class="mcs-char-name-big">${esc(ctx.name)}</div>
          <span class="mcs-head-label">${esc(t("Head.CharacterName"))}</span>
          ${ctx.conditions.length ? `<div class="mcs-conditions">${ctx.conditions.map(c => `<span class="mcs-condition">
            ${c.img ? `<img src="${esc(c.img)}" alt="">` : ""}${esc(c.name)}</span>`).join("")}</div>` : ""}
        </div>
      </div>
      <div class="mcs-head-info">
        <button type="button" class="mcs-head-cell mcs-head-level" data-action="level">
          <span class="mcs-head-value">${esc(ctx.classLabel) || "&nbsp;"}
            <span class="mcs-level-badge ${ctx.levelReady ? "ready" : ""}"><i class="fa-solid fa-arrow-up"></i>${ctx.levelReady ? ` ${esc(t("Level.Up"))}` : ""}</span></span>
          <span class="mcs-head-label">${esc(t("Head.ClassLevel"))}</span></button>
        ${cell(t("Head.Background"), ctx.background)}
        ${cell(t("Head.PlayerName"), ctx.players)}
        ${cell(t("Head.Race"), ctx.race)}
        ${cell(t("Head.Alignment"), ctx.alignment)}
        <div class="mcs-head-cell">
          <span class="mcs-head-value">${this.#input("system.details.xp.value", ctx.xp, { type: "number", cls: "mcs-xp" })}
            ${ctx.xpMax ? `<small>/ ${esc(ctx.xpMax)}</small>` : ""}</span>
          <span class="mcs-head-label">${esc(t("Head.XP"))}</span>
        </div>
      </div>
    </header>`;
  }

  #pageMain(ctx) {
    const abilities = ctx.abilities.map(a => a.flat ? `
      <button type="button" class="mcs-ability mcs-ability-flat" data-action="ability" data-key="${a.key}">
        <span class="mcs-ability-label">${esc(a.label)}</span>
        <span class="mcs-ability-mod">${esc(a.value)}</span>
      </button>` : `
      <button type="button" class="mcs-ability" data-action="ability" data-key="${a.key}">
        <span class="mcs-ability-label">${esc(a.label)}</span>
        <span class="mcs-ability-mod">${esc(signed(a.mod))}</span>
        <span class="mcs-ability-score">${esc(a.value)}</span>
      </button>`).join("");

    const saves = ctx.abilities.filter(a => !a.flat).map(a => `
      <li class="mcs-row-wrap">${this.#profDot(a.saveProf, "prof-save", a.key)}
        <button type="button" class="mcs-row" data-action="save" data-key="${a.key}">
        <span class="mcs-row-mod">${esc(signed(a.save))}</span>
        <span class="mcs-row-name" title="${esc(a.label)}">${esc(a.abbr ? a.abbr.charAt(0).toUpperCase() + a.abbr.slice(1) : a.label)}</span></button></li>`).join("");

    const skills = ctx.skills.map(s => `
      <li class="mcs-row-wrap">${this.#profDot(s.prof, "prof-skill", s.key)}
        <button type="button" class="mcs-row" data-action="skill" data-key="${s.key}">
        <span class="mcs-row-mod">${esc(signed(s.total))}</span>
        <span class="mcs-row-name">${esc(s.label)} <small>(${esc(s.ability)})</small></span></button></li>`).join("");

    const pips = (type, count) => [0, 1, 2].map(i => `<button type="button" class="mcs-pip ${i < count ? "on" : ""}"
      data-action="death-pip" data-type="${type}" data-index="${i}" aria-label="${i + 1}"></button>`).join("");

    const hitDice = ctx.hitDice.map(h => `<button type="button" class="mcs-hd" data-action="hit-die"
      data-denomination="${esc(h.denomination)}" ${h.value ? "" : "disabled"}>${esc(h.value)}/${esc(h.max)} ${esc(h.denomination)}</button>`).join("");

    const attacks = ctx.attacks.length ? `<div class="mcs-attacks">
      <div class="mcs-attack-head"><span>${esc(t("Attack.Name"))}</span><span>${esc(t("Attack.Bonus"))}</span><span>${esc(t("Attack.Damage"))}</span></div>
      ${ctx.attacks.map(a => {
        const equipped = a.hasEquip && a.equipped;
        return `<div class="mcs-attack-row ${a.hasEquip && !a.equipped ? "unequipped" : ""}">
        <button type="button" class="mcs-link mcs-attack-name" data-action="item" data-item-id="${a.id}">
          ${equipped ? `<i class="fa-solid fa-shield-halved mcs-eq" title="${esc(t("Item.Equipped"))}"></i>` : ""}${esc(a.name)}</button>
        ${a.canAttack ? `<button type="button" class="mcs-cell-btn" data-action="attack" data-item-id="${a.id}">${esc(a.bonus || "—")}</button>`
          : `<span class="mcs-cell-text">${esc(a.bonus || "—")}</span>`}
        ${a.canDamage ? `<button type="button" class="mcs-cell-btn" data-action="damage" data-item-id="${a.id}">${esc(a.damage || t("Attack.Damage"))}</button>`
          : `<span class="mcs-cell-text">${esc(a.damage || "—")}</span>`}
      </div>`;
      }).join("")}</div>` : `<p class="mcs-empty">—</p>`;

    const coins = ctx.currencies.map(c => `<label class="mcs-coin"><span>${esc(c.label)}</span>
      ${this.#input(`system.currency.${c.key}`, c.value, { type: "number" })}</label>`).join("")
      + `<button type="button" class="mcs-coin-edit" data-action="money" title="${esc(t("Money.Title"))}">
        <i class="fa-solid fa-coins"></i> ${esc(t("Money.Edit"))}</button>`;

    const profs = ctx.proficiencies.map(p => `<p><strong>${esc(game.i18n.localize(p.label))}:</strong> ${esc(p.values)}</p>`).join("");

    return `<section class="mcs-page mcs-page-main">
      ${this.#header(ctx)}
      <div class="mcs-grid-main">
        <div class="mcs-area-left mcs-frame">
          <div class="mcs-abilities">${abilities}</div>
          <div class="mcs-left-col">
            <button type="button" class="mcs-inline-stat mcs-inspiration ${ctx.inspiration ? "on" : ""}" data-action="inspiration">
              <span class="mcs-inline-value">${ctx.inspiration ? "<i class=\"fa-solid fa-star\"></i>" : ""}</span>
              <span class="mcs-inline-label">${esc(t("Stat.Inspiration"))}</span></button>
            <div class="mcs-inline-stat">
              <span class="mcs-inline-value">${esc(signed(ctx.prof))}</span>
              <span class="mcs-inline-label">${esc(t("Stat.Proficiency"))}</span></div>
            ${this.#box(t("Stat.SavingThrows"), `<ul class="mcs-rows mcs-rows-2col">${saves}</ul>`, { cls: "mcs-saves", scroll: "saves" })}
            ${this.#box(t("Stat.Skills"), `<ul class="mcs-rows">${skills}</ul>`, { cls: "mcs-skills", scroll: "skills" })}
          </div>
        </div>

        <div class="mcs-area-vitals mcs-frame">
          <div class="mcs-vitals-top">
            <div class="mcs-stat-box mcs-ac"><span class="mcs-stat-value">${esc(ctx.ac)}</span><span class="mcs-stat-label">${esc(t("Stat.AC"))}</span></div>
            <button type="button" class="mcs-stat-box" data-action="initiative"><span class="mcs-stat-value">${esc(signed(ctx.init))}</span>
              <span class="mcs-stat-label">${esc(t("Stat.Initiative"))}</span></button>
            <div class="mcs-stat-box"><span class="mcs-stat-value">${esc(ctx.speed)}<small>${esc(ctx.speedUnits)}</small></span>
              <span class="mcs-stat-label">${esc(t("Stat.Speed"))}</span></div>
          </div>
          <button type="button" class="mcs-box mcs-hp" data-action="hp">
            <span class="mcs-hp-max">${esc(t("Stat.HPMax"))} <strong>${esc(ctx.hp.max)}</strong></span>
            <span class="mcs-hp-value">${esc(ctx.hp.value)}</span>
            <h3 class="mcs-box-label">${esc(t("Stat.HPCurrent"))}</h3>
          </button>
          <button type="button" class="mcs-box mcs-hp-temp" data-action="hp">
            <span class="mcs-hp-value">${esc(ctx.hp.temp || "")}</span>
            <h3 class="mcs-box-label">${esc(t("Stat.HPTemp"))}</h3>
          </button>
          <div class="mcs-vitals-bottom">
            <section class="mcs-box mcs-hitdice">
              <div class="mcs-box-content"><span class="mcs-small-label">${esc(t("Stat.Total"))} ${esc(ctx.hdMax)}</span>
                <div class="mcs-hd-list">${hitDice || "—"}</div></div>
              <h3 class="mcs-box-label">${esc(t("Stat.HitDice"))}</h3>
            </section>
            <section class="mcs-box mcs-death">
              <div class="mcs-box-content">
                <div class="mcs-death-row"><span>${esc(t("Stat.Successes"))}</span>${pips("success", ctx.death.success)}</div>
                <div class="mcs-death-row"><span>${esc(t("Stat.Failures"))}</span>${pips("failure", ctx.death.failure)}</div>
              </div>
              <h3 class="mcs-box-label"><button type="button" class="mcs-link" data-action="death-save">
                <i class="fa-solid fa-dice-d20"></i> ${esc(t("Stat.DeathSaves"))}</button></h3>
            </section>
          </div>
        </div>

        <div class="mcs-area-persona mcs-frame">
          ${this.#box(t("Persona.Traits"), this.#textarea("system.details.trait", ctx.personality.trait))}
          ${this.#box(t("Persona.Ideals"), this.#textarea("system.details.ideal", ctx.personality.ideal))}
          ${this.#box(t("Persona.Bonds"), this.#textarea("system.details.bond", ctx.personality.bond))}
          ${this.#box(t("Persona.Flaws"), this.#textarea("system.details.flaw", ctx.personality.flaw))}
        </div>

        ${this.#box(t("Box.Attacks"), attacks, { cls: "mcs-area-attacks", scroll: "attacks" })}

        ${this.#box(t("Box.Features"), this.#itemList(ctx.features, { uses: true }), { cls: "mcs-area-features", scroll: "features" })}

        <div class="mcs-area-profs">
          <div class="mcs-inline-stat mcs-passive">
            <span class="mcs-inline-value">${esc(ctx.passivePerception)}</span>
            <span class="mcs-inline-label">${esc(t("Stat.Passive"))}</span></div>
          ${this.#box(t("Box.OtherProf"), profs || "<p class=\"mcs-empty\">—</p>", { cls: "mcs-profs", scroll: "profs" })}
        </div>

        <section class="mcs-box mcs-area-equip">
          <div class="mcs-equip-inner">
            <div class="mcs-coins">${coins}</div>
            <div class="mcs-box-content" data-scroll="equipment">${this.#itemList(ctx.equipment, { quantity: true, uses: true })}</div>
          </div>
          <h3 class="mcs-box-label">${esc(t("Box.Equipment"))}</h3>
        </section>
      </div>
    </section>`;
  }

  #itemList(items, { quantity=false, uses=false }={}) {
    if ( !items.length ) return `<p class="mcs-empty">—</p>`;
    return `<ul class="mcs-items">${items.map(i => {
      const qty = quantity && (i.quantity !== undefined) && (i.quantity !== 1) ? `<span class="mcs-item-qty">×${esc(i.quantity)}</span>` : "";
      const usesTag = uses && i.uses ? `<span class="mcs-item-uses">${esc(i.uses.value)}/${esc(i.uses.max)}</span>` : "";
      const eq = i.hasEquip && i.equipped ? `<i class="fa-solid fa-shield-halved mcs-eq"></i>` : "";
      return `<li><button type="button" class="mcs-item ${i.equipped === false && i.hasEquip ? "unequipped" : ""}"
        data-action="item" data-item-id="${i.id}">
        <span class="mcs-item-name">${eq}${esc(i.name)}</span>${qty}${usesTag}</button></li>`;
    }).join("")}</ul>`;
  }

  /* -------------------------------------------- */
  /*  Page 2: spells                              */
  /* -------------------------------------------- */

  #pageSpells(ctx) {
    const sc = ctx.spellcasting;
    const level = l => {
      const pips = l.level ? Array.from({ length: l.max }, (_, i) => `<button type="button" class="mcs-pip ${i < l.expended ? "on" : ""}"
        data-action="slot" data-level="${l.level}" data-index="${i}" aria-label="${i + 1}"></button>`).join("") : "";
      const spells = l.spells.map(s => `<li class="mcs-spell ${s.prepared || !s.canToggle ? "" : "unprepared"}">
        ${l.level ? (s.canToggle
          ? `<button type="button" class="mcs-prep ${s.prepared ? "on" : ""}" data-action="prepare" data-item-id="${s.id}" aria-label="${esc(t("Spell.Prepared"))}"></button>`
          : `<span class="mcs-prep ${s.always || s.prepared || (s.method !== "spell") ? "on locked" : ""}"></span>`) : ""}
        <button type="button" class="mcs-link" data-action="item" data-item-id="${s.id}">${esc(s.name)}</button>
        ${s.concentration ? `<span class="mcs-tag" title="${esc(t("Spell.Concentration"))}">C</span>` : ""}
        ${s.ritual ? `<span class="mcs-tag" title="${esc(t("Spell.Ritual"))}">R</span>` : ""}
      </li>`).join("");
      const empty = !l.spells.length && !l.max;
      return `<section class="mcs-spell-level mcs-lvl-${l.level} ${empty ? "empty" : ""}">
        <header class="mcs-spell-head">
          <span class="mcs-lvl-num">${l.level}</span>
          ${l.level ? `<span class="mcs-slots-total"><small>${esc(t("Spell.SlotsTotal"))}</small>${esc(l.max)}</span>
            <span class="mcs-slots-used"><small>${esc(t("Spell.SlotsExpended"))}</small><span class="mcs-pips">${pips || "—"}</span></span>`
            : `<span class="mcs-cantrips">${esc(t("Spell.Cantrips"))}</span>`}
        </header>
        <ul class="mcs-spell-list" data-scroll="spells-${l.level}">${spells}</ul>
      </section>`;
    };
    const cols = [[0, 1, 2], [3, 4, 5], [6, 7, 8, 9]];
    const pact = ctx.pactSlots ? `<section class="mcs-spell-level mcs-pact">
      <header class="mcs-spell-head"><span class="mcs-lvl-num">P</span>
        <span class="mcs-slots-total"><small>${esc(t("Spell.Pact"))} (${esc(t("Spell.Level"))} ${esc(ctx.pactSlots.level)})</small>${esc(ctx.pactSlots.max)}</span>
        <span class="mcs-slots-used"><small>${esc(t("Spell.SlotsExpended"))}</small><span class="mcs-pips">${Array.from({ length: ctx.pactSlots.max }, (_, i) =>
          `<button type="button" class="mcs-pip ${i < (ctx.pactSlots.max - ctx.pactSlots.value) ? "on" : ""}" data-action="slot" data-level="pact" data-index="${i}"></button>`).join("")}</span></span>
      </header></section>` : "";
    return `<section class="mcs-page mcs-page-spells">
      <header class="mcs-sheet-header mcs-spell-header">
        <div class="mcs-name-banner"><div class="mcs-name-wrap">
          <div class="mcs-char-name-big">${esc(sc.classes || "—")}</div>
          <span class="mcs-head-label">${esc(t("Spell.Class"))}</span></div></div>
        <div class="mcs-spell-stats">
          <div class="mcs-stat-box"><span class="mcs-stat-value mcs-stat-text">${esc(sc.ability || "—")}</span><span class="mcs-stat-label">${esc(t("Spell.Ability"))}</span></div>
          <div class="mcs-stat-box"><span class="mcs-stat-value">${esc(sc.dc)}</span><span class="mcs-stat-label">${esc(t("Spell.SaveDC"))}</span></div>
          <div class="mcs-stat-box"><span class="mcs-stat-value">${esc(sc.attack === "" ? "" : signed(sc.attack))}</span><span class="mcs-stat-label">${esc(t("Spell.AttackBonus"))}</span></div>
        </div>
      </header>
      ${pact}
      <div class="mcs-grid-spells">
        ${cols.map((col, i) => `<div class="mcs-spell-col mcs-spell-col-${i}">${col.map(l => level(ctx.spellLevels[l])).join("")}</div>`).join("")}
      </div>
    </section>`;
  }

  /* -------------------------------------------- */
  /*  Page 3: background                          */
  /* -------------------------------------------- */

  #pageBackground(ctx) {
    const b = ctx.bio;
    const cell = (label, field, value) => `<div class="mcs-head-cell"><span class="mcs-head-value">${this.#input(field, value)}</span>
      <span class="mcs-head-label">${esc(label)}</span></div>`;
    return `<section class="mcs-page mcs-page-background">
      <header class="mcs-sheet-header">
        <div class="mcs-name-banner"><div class="mcs-name-wrap">
          <div class="mcs-char-name-big">${esc(ctx.name)}</div>
          <span class="mcs-head-label">${esc(t("Head.CharacterName"))}</span></div></div>
        <div class="mcs-head-info">
          ${cell(t("Bio.Age"), "system.details.age", b.age)}
          ${cell(t("Bio.Height"), "system.details.height", b.height)}
          ${cell(t("Bio.Weight"), "system.details.weight", b.weight)}
          ${cell(t("Bio.Eyes"), "system.details.eyes", b.eyes)}
          ${cell(t("Bio.Skin"), "system.details.skin", b.skin)}
          ${cell(t("Bio.Hair"), "system.details.hair", b.hair)}
        </div>
      </header>
      <div class="mcs-grid-background">
        ${this.#box(t("Bio.Appearance"), `<img class="mcs-appearance-img" src="${esc(ctx.img)}" alt="">
          ${this.#textarea("system.details.appearance", b.appearance)}`, { cls: "mcs-area-appearance", scroll: "appearance" })}
        ${this.#box(t("Bio.Allies"), this.#textarea(`flags.${MODULE_ID}.allies`, b.allies, "mcs-fill"), { cls: "mcs-area-allies" })}
        ${this.#box(t("Notes.Title"), this.#textarea(`flags.${MODULE_ID}.notes`, b.notes, "mcs-fill"), { cls: "mcs-area-notes", scroll: "notes" })}
        ${this.#box(t("Bio.Backstory"), `<div class="mcs-richtext" contenteditable="true" data-html-field="system.details.biography.value">${b.biography}</div>`,
          { cls: "mcs-area-backstory", scroll: "backstory" })}
      </div>
    </section>`;
  }

  /* -------------------------------------------- */
  /*  Events                                      */
  /* -------------------------------------------- */

  /** Dialog options for dnd5e rolls. */
  #dialog() {
    return getSetting("skipRollDialogs") ? { configure: false } : {};
  }

  async #run(fn) {
    try {
      await fn();
    } catch(err) {
      if ( isRollCancelled(err) ) return;     // the player cancelled the dice entry
      console.error(`${MODULE_ID} |`, err);
      ui.notifications.error(err.message);
    }
  }

  async #onChange(event) {
    const el = event.target;
    const field = el.dataset?.field;
    if ( !field ) return;
    let value = el.value;
    if ( el.type === "number" ) {
      value = value === "" ? 0 : Number(value);
      if ( !Number.isFinite(value) ) return;
    }
    await this.#run(() => this.actor.update({ [field]: value }));
  }

  async #onClick(event) {
    const target = event.target.closest("[data-action]");
    if ( !target || !this.root.contains(target) ) return;
    const action = target.dataset.action;
    const actor = this.actor;
    const item = target.dataset.itemId ? actor.items.get(target.dataset.itemId) : null;
    const d = this.#dialog();

    switch ( action ) {
      case "page":
        this.page = target.dataset.page;
        this.render();
        this.root.querySelector(".mcs-pages")?.scrollTo(0, 0);
        return;
      case "ability": {
        const key = target.dataset.key;
        const label = game.i18n.localize(CONFIG.DND5E.abilities[key]?.label ?? key);
        if ( isFlatAbility(key) ) return this.#openFlatAbility(key, label);
        const choice = await chooseAction(label, [
          { value: "check", label: t("Roll.Check"), icon: "fa-solid fa-dice-d20" },
          { value: "save", label: t("Roll.Save"), icon: "fa-solid fa-shield" }
        ]);
        if ( choice === "check" ) return this.#run(() => actor.rollAbilityCheck({ ability: key }, d));
        if ( choice === "save" ) return this.#run(() => actor.rollSavingThrow({ ability: key }, d));
        return;
      }
      case "save": return this.#run(() => actor.rollSavingThrow({ ability: target.dataset.key }, d));
      case "skill": return this.#run(() => actor.rollSkill({ skill: target.dataset.key }, d));
      case "initiative": return this.#run(() => actor.rollInitiativeDialog({}, d));
      case "death-save": return this.#run(() => actor.rollDeathSave({}, d));
      case "hit-die": return this.#run(() => actor.rollHitDie({ denomination: target.dataset.denomination }, d));
      case "inspiration":
        return this.#run(() => actor.update({ "system.attributes.inspiration": !actor.system.attributes.inspiration }));
      case "death-pip": {
        const type = target.dataset.type;
        const index = Number(target.dataset.index);
        const current = actor.system.attributes.death?.[type] ?? 0;
        const value = index < current ? index : index + 1;
        return this.#run(() => actor.update({ [`system.attributes.death.${type}`]: value }));
      }
      case "prof-skill": {
        // Cycle like the dnd5e sheet: none → proficient → expertise → half → none
        const key = target.dataset.key;
        const current = Number(actor.system._source?.skills?.[key]?.value ?? actor.system.skills?.[key]?.value ?? 0);
        const order = [0, 1, 2, 0.5];
        const next = order[(order.indexOf(current) + 1) % order.length] ?? 0;
        return this.#run(() => actor.update({ [`system.skills.${key}.value`]: next }));
      }
      case "prof-save": {
        const key = target.dataset.key;
        const current = Number(actor.system._source?.abilities?.[key]?.proficient ?? actor.system.abilities?.[key]?.proficient ?? 0);
        return this.#run(() => actor.update({ [`system.abilities.${key}.proficient`]: current ? 0 : 1 }));
      }
      case "slot": return this.#toggleSlot(target);
      case "prepare": {
        if ( !item ) return;
        if ( "method" in item.system ) return this.#run(() => item.update({ "system.prepared": item.system.prepared ? 0 : 1 }));
        return this.#run(() => item.update({ "system.preparation.prepared": !item.system.preparation?.prepared }));
      }
      case "qty": {
        if ( !item ) return;
        const q = Math.max(0, (item.system.quantity ?? 0) + Number(target.dataset.delta));
        return this.#run(() => item.update({ "system.quantity": q }));
      }
      case "uses": return this.#changeUses(item, Number(target.dataset.delta));
      case "attack": return this.#rollAttack(item);
      case "damage": return this.#rollDamage(item);
      case "item": return this.#openItem(item);
      case "hp": return this.#openHP();
      case "rest": return this.#openRest();
      case "log": return showRollLog();
      case "add": return this.#openAdd();
      case "notes": return this.#openNotes();
      case "level": return openLevelUp(this.actor, { run: fn => this.#run(fn) });
      case "images": return openImages(this.actor);
      case "money": return this.#openMoney();
    }
  }

  async #toggleSlot(target) {
    const level = target.dataset.level;
    const key = level === "pact" ? "pact" : `spell${level}`;
    const slot = this.actor.system.spells?.[key];
    if ( !slot ) return;
    const max = Number(slot.max) || 0;
    const expended = Math.max(0, max - (Number(slot.value) || 0));
    const index = Number(target.dataset.index);
    const newExpended = index < expended ? index : index + 1;
    await this.#run(() => this.actor.update({ [`system.spells.${key}.value`]: Math.clamp(max - newExpended, 0, max) }));
  }

  async #changeUses(item, delta) {
    if ( !item?.system.uses ) return;
    const max = Number(item.system.uses.max) || 0;
    const spent = Number(item.system.uses.spent) || 0;
    // "+" gives a use back, "−" spends one
    const newSpent = Math.clamp(spent - delta, 0, max);
    await this.#run(() => item.update({ "system.uses.spent": newSpent }));
  }

  async #rollAttack(item) {
    if ( !item ) return;
    const { attack } = attackInfo(item);
    if ( !attack ) return this.#openItem(item);
    closeModal();
    await this.#run(() => withTargets(attack, () => attack.rollAttack({}, this.#dialog())));
  }

  async #rollDamage(item) {
    if ( !item ) return;
    const { damager } = attackInfo(item);
    if ( !damager?.rollDamage ) return this.#openItem(item);
    closeModal();
    await this.#run(() => damager.rollDamage({}, this.#dialog()));
  }

  /* -------------------------------------------- */
  /*  Popups                                      */
  /* -------------------------------------------- */

  async #openItem(item) {
    if ( !item ) return;
    let description = "";
    try {
      const TextEditor = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
      description = await TextEditor.enrichHTML(item.system.description?.value ?? "", {
        rollData: item.getRollData?.(), relativeTo: item, secrets: item.isOwner
      });
    } catch(err) {
      description = item.system.description?.value ?? "";
    }
    const acts = item.system.activities ? Array.from(item.system.activities.values?.() ?? item.system.activities) : [];
    const buttons = [];
    for ( const a of acts ) {
      const name = a.name || game.i18n.localize(CONFIG.DND5E.activityTypes?.[a.type]?.documentClass?.metadata?.title ?? a.type);
      buttons.push(`<button type="button" class="mcs-btn mcs-btn-primary" data-act="use" data-id="${a.id}"><i class="fa-solid fa-play"></i> ${esc(name)}</button>`);
      if ( a.type === "attack" ) buttons.push(`<button type="button" class="mcs-btn" data-act="attack" data-id="${a.id}"><i class="fa-solid fa-dice-d20"></i> ${esc(t("Attack.Roll"))} ${esc(a.labels?.toHit ?? "")}</button>`);
      if ( a.rollDamage && (a.damage?.parts?.length || a.healing || (a.type === "heal")) ) {
        const label = a.type === "heal" ? t("Attack.Healing") : t("Attack.Damage");
        buttons.push(`<button type="button" class="mcs-btn" data-act="damage" data-id="${a.id}"><i class="fa-solid fa-burst"></i> ${esc(label)}</button>`);
      }
    }
    const sys = item.system;
    const meta = [];
    const stepper = (label, action, value) => `<div class="mcs-meta-row"><span>${esc(label)}</span>
      <span class="mcs-stepper">
        <button type="button" data-step="${action}" data-delta="-1" aria-label="-">−</button>
        <span class="mcs-step-value" data-value="${action}">${esc(value)}</span>
        <button type="button" data-step="${action}" data-delta="1" aria-label="+">+</button></span></div>`;
    if ( (sys.quantity !== undefined) && !["spell", "feat"].includes(item.type) ) meta.push(stepper(t("Item.Quantity"), "qty", sys.quantity));
    if ( Number(sys.uses?.max) ) meta.push(stepper(t("Item.Uses"), "uses", `${sys.uses.value}/${sys.uses.max}`));
    if ( item.type === "spell" ) meta.push(`<div class="mcs-meta-row"><span>${esc(t("Spell.Level"))}</span><span>${esc(sys.level)}</span></div>`);
    const equipToggle = ("equipped" in sys) ? `<label class="mcs-switch"><input type="checkbox" data-equip ${sys.equipped ? "checked" : ""}>
      <span class="mcs-switch-track"></span><span>${esc(t("Item.Equipped"))}</span></label>` : "";

    openModal({
      title: item.name,
      cssClass: "mcs-item-modal",
      content: `<div class="mcs-item-head"><img src="${esc(item.img)}" alt="">
          <div class="mcs-item-meta">${meta.join("")}${equipToggle}</div></div>
        ${buttons.length ? `<div class="mcs-item-actions">${buttons.join("")}</div>` : ""}
        <div class="mcs-item-description">${description || "<p class=\"mcs-empty\">—</p>"}</div>
        ${(item.isOwner && !["class", "subclass", "race", "background"].includes(item.type)) ? `<div class="mcs-item-delete-row"><button type="button" class="mcs-btn mcs-btn-danger" data-delete>
          <i class="fa-solid fa-trash"></i> <span>${esc(t("Item.Delete"))}</span></button></div>` : ""}`,
      onRender: el => {
        // Two taps: the first asks, the second deletes
        el.querySelector("[data-delete]")?.addEventListener("click", async ev => {
          const btn = ev.currentTarget;
          if ( !btn.classList.contains("confirm") ) {
            btn.classList.add("confirm");
            btn.querySelector("span").textContent = t("Item.DeleteConfirm", { name: item.name });
            setTimeout(() => {
              if ( !btn.isConnected ) return;
              btn.classList.remove("confirm");
              btn.querySelector("span").textContent = t("Item.Delete");
            }, 4000);
            return;
          }
          closeModal();
          const name = item.name;
          // Containers: dnd5e's own dialog asks what happens to the contents
          if ( (item.type === "container") && item.system.contents?.size ) return this.#run(() => item.deleteDialog());
          await this.#run(async () => {
            await item.delete();
            toast(esc(t("Item.Deleted", { name })), "info", 2500);
          });
        });
        el.querySelectorAll("[data-step]").forEach(b => b.addEventListener("click", async () => {
          const delta = Number(b.dataset.delta);
          if ( b.dataset.step === "qty" ) {
            const q = Math.max(0, (item.system.quantity ?? 0) + delta);
            await this.#run(() => item.update({ "system.quantity": q }));
            el.querySelector("[data-value=qty]").textContent = item.system.quantity;
          } else {
            await this.#changeUses(item, delta);
            el.querySelector("[data-value=uses]").textContent = `${item.system.uses.value}/${item.system.uses.max}`;
          }
        }));
        el.querySelector("[data-equip]")?.addEventListener("change", ev => {
          this.#run(() => item.update({ "system.equipped": ev.target.checked }));
        });
        el.querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", () => {
          const activity = acts.find(a => a.id === b.dataset.id);
          if ( !activity ) return;
          closeModal();
          const kind = b.dataset.act;
          if ( kind === "use" ) return this.#run(() => withTargets(activity, () => activity.use({}, {}, {})));
          if ( kind === "attack" ) return this.#run(() => withTargets(activity, () => activity.rollAttack({}, this.#dialog())));
          if ( kind === "damage" ) return this.#run(() => activity.rollDamage({}, this.#dialog()));
        }));
      }
    });
  }

  #openHP() {
    const hp = this.actor.system.attributes.hp;
    openModal({
      title: t("HP.Title"),
      cssClass: "mcs-hp-modal",
      content: `<form class="mcs-hp-form">
        <div class="mcs-hp-grid">
          <label class="mcs-field"><span>${esc(t("Stat.HPCurrent"))}</span>
            <input type="number" inputmode="numeric" name="value" value="${esc(hp.value)}"></label>
          <label class="mcs-field"><span>${esc(t("Stat.HPMax"))}</span>
            <input type="number" value="${esc(hp.max)}" disabled></label>
          <label class="mcs-field"><span>${esc(t("Stat.HPTemp"))}</span>
            <input type="number" inputmode="numeric" name="temp" value="${esc(hp.temp || 0)}"></label>
        </div>
        <label class="mcs-field"><span>${esc(t("HP.Amount"))}</span>
          <input type="number" inputmode="numeric" name="amount" class="mcs-hp-amount" min="0" placeholder="0"></label>
        <div class="mcs-hp-buttons">
          <button type="button" class="mcs-btn mcs-btn-danger" data-hp="damage"><i class="fa-solid fa-heart-crack"></i> ${esc(t("HP.Damage"))}</button>
          <button type="button" class="mcs-btn mcs-btn-heal" data-hp="heal"><i class="fa-solid fa-heart-pulse"></i> ${esc(t("HP.Heal"))}</button>
          <button type="button" class="mcs-btn" data-hp="temp"><i class="fa-solid fa-shield-heart"></i> ${esc(t("HP.SetTemp"))}</button>
        </div>
        <button type="button" class="mcs-btn mcs-btn-block mcs-btn-primary" data-hp="save">${esc(t("Save"))}</button>
      </form>`,
      onRender: el => {
        const form = el.querySelector("form");
        const num = name => Number(form.elements[name].value) || 0;
        el.querySelectorAll("[data-hp]").forEach(b => b.addEventListener("click", async () => {
          const cur = this.actor.system.attributes.hp;
          const amount = Math.max(0, num("amount"));
          const update = {};
          switch ( b.dataset.hp ) {
            case "damage": {
              const fromTemp = Math.min(cur.temp || 0, amount);
              update["system.attributes.hp.temp"] = (cur.temp || 0) - fromTemp;
              update["system.attributes.hp.value"] = Math.max(0, cur.value - (amount - fromTemp));
              break;
            }
            case "heal":
              update["system.attributes.hp.value"] = Math.min(cur.max, cur.value + amount);
              break;
            case "temp":
              update["system.attributes.hp.temp"] = Math.max(cur.temp || 0, amount);
              break;
            case "save":
              update["system.attributes.hp.value"] = Math.max(0, num("value"));
              update["system.attributes.hp.temp"] = Math.max(0, num("temp"));
              break;
          }
          closeModal();
          await this.#run(() => this.actor.update(update));
        }));
        setTimeout(() => form.elements.amount.focus(), 50);
      }
    });
  }

  /** Shadow / Permanent: change the score with plus and minus. */
  #openFlatAbility(key, label) {
    const path = `system.abilities.${key}.value`;
    let value = Number(foundry.utils.getProperty(this.actor, path)) || 0;
    openModal({
      title: label,
      cssClass: "mcs-flat-modal",
      content: `<div class="mcs-flat-stepper">
          <button type="button" class="mcs-btn" data-step="-1" aria-label="-1">−</button>
          <span class="mcs-flat-value">${esc(value)}</span>
          <button type="button" class="mcs-btn" data-step="1" aria-label="+1">+</button>
        </div>`,
      onRender: el => {
        const out = el.querySelector(".mcs-flat-value");
        let timer = null;
        el.querySelectorAll("[data-step]").forEach(b => b.addEventListener("click", () => {
          value = Math.max(0, value + Number(b.dataset.step));
          out.textContent = value;
          // Save shortly after the last tap, so quick taps become one update
          clearTimeout(timer);
          timer = setTimeout(() => this.#run(() => this.actor.update({ [path]: value })), 400);
        }));
      }
    });
  }

  #openNotes() {
    const value = this.actor.getFlag(MODULE_ID, "notes") ?? "";
    let timer = null;
    const save = text => this.#run(() => this.actor.setFlag(MODULE_ID, "notes", text));
    openModal({
      title: t("Notes.Title"),
      cssClass: "mcs-notes-modal",
      content: `<textarea class="mcs-notes-text" placeholder="${esc(t("Notes.Placeholder"))}">${esc(value)}</textarea>
        <p class="mcs-hint">${esc(t("Notes.Hint"))}</p>`,
      onRender: el => {
        const area = el.querySelector("textarea");
        area.addEventListener("input", () => {
          clearTimeout(timer);
          timer = setTimeout(() => save(area.value), 800);
        });
        area.addEventListener("blur", () => { clearTimeout(timer); save(area.value); });
      },
      onClose: () => {
        // Save what was typed last, in case the panel closed before the timer ran
        const area = document.querySelector(".mcs-notes-text");
        clearTimeout(timer);
        if ( area && (area.value !== (this.actor.getFlag(MODULE_ID, "notes") ?? "")) ) save(area.value);
      }
    });
  }

  /** Item types the player can add, grouped as shown in the add panel. */
  static ADD_GROUPS = {
    gear: ["equipment", "consumable", "tool", "loot", "container"],
    weapon: ["weapon"],
    feat: ["feat"],
    spell: ["spell"]
  };

  async #openAdd() {
    let group = "gear";
    let searchTimer = null;
    let indexCache = null;

    const loadIndex = async () => {
      if ( indexCache ) return indexCache;
      const entries = [];
      for ( const item of game.items ) {
        if ( item.testUserPermission(game.user, "OBSERVER") ) entries.push({ uuid: item.uuid, name: item.name, type: item.type, img: item.img, source: game.i18n.localize("DOCUMENT.Items") });
      }
      for ( const pack of game.packs ) {
        if ( (pack.documentName !== "Item") || !pack.visible ) continue;
        try {
          const index = await pack.getIndex({ fields: ["type", "img", "system.level"] });
          for ( const e of index ) entries.push({ uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`, name: e.name, type: e.type, img: e.img, source: pack.title });
        } catch(err) { /* ignore packs that fail to load */ }
      }
      indexCache = entries;
      return entries;
    };

    const typeOptions = g => PaperSheet.ADD_GROUPS[g].map(type => {
      const label = game.i18n.localize(CONFIG.Item?.typeLabels?.[type] ?? type);
      return `<option value="${type}">${esc(label)}</option>`;
    }).join("");

    const content = `
      <div class="mcs-segmented mcs-seg-4">
        ${["gear", "weapon", "feat", "spell"].map(g => `<label class="mcs-seg"><input type="radio" name="group" value="${g}" ${g === group ? "checked" : ""}>
          <span>${esc(t(`Add.Group.${g}`))}</span></label>`).join("")}
      </div>
      <input type="search" class="mcs-add-search" placeholder="${esc(t("Add.Search"))}" autocomplete="off">
      <ul class="mcs-add-results"></ul>
      <div class="mcs-add-new">
        <span class="mcs-add-new-label">${esc(t("Add.CreateNew"))}</span>
        <select class="mcs-add-type">${typeOptions(group)}</select>
        <button type="button" class="mcs-btn mcs-btn-primary" data-create><i class="fa-solid fa-plus"></i> ${esc(t("Add.Create"))}</button>
      </div>`;

    openModal({
      title: t("Add.Title"),
      cssClass: "mcs-add-modal",
      content,
      onRender: el => {
        const search = el.querySelector(".mcs-add-search");
        const results = el.querySelector(".mcs-add-results");
        const typeSelect = el.querySelector(".mcs-add-type");

        const refresh = async () => {
          const q = search.value.trim().toLowerCase();
          if ( q.length < 2 ) {
            results.innerHTML = `<li class="mcs-empty">${esc(t("Add.TypeToSearch"))}</li>`;
            return;
          }
          results.innerHTML = `<li class="mcs-empty">…</li>`;
          const types = PaperSheet.ADD_GROUPS[group];
          const entries = (await loadIndex()).filter(e => types.includes(e.type) && e.name.toLowerCase().includes(q))
            .sort((a, b) => (a.name.toLowerCase().startsWith(q) ? 0 : 1) - (b.name.toLowerCase().startsWith(q) ? 0 : 1) || a.name.localeCompare(b.name))
            .slice(0, 40);
          results.innerHTML = entries.length ? entries.map(e => `<li><button type="button" class="mcs-add-result" data-uuid="${esc(e.uuid)}">
              <img src="${esc(e.img)}" alt=""><span class="mcs-add-name">${esc(e.name)}</span><small>${esc(e.source)}</small>
              <i class="fa-solid fa-plus"></i></button></li>`).join("")
            : `<li class="mcs-empty">${esc(t("Add.NothingFound"))}</li>`;
        };

        el.querySelectorAll("input[name=group]").forEach(r => r.addEventListener("change", () => {
          group = r.value;
          typeSelect.innerHTML = typeOptions(group);
          refresh();
        }));
        search.addEventListener("input", () => {
          clearTimeout(searchTimer);
          searchTimer = setTimeout(refresh, 250);
        });
        results.addEventListener("click", async ev => {
          const btn = ev.target.closest("[data-uuid]");
          if ( !btn ) return;
          btn.disabled = true;
          await this.#run(async () => {
            const source = await fromUuid(btn.dataset.uuid);
            if ( !source ) return;
            const data = source.toObject();
            delete data._id;
            foundry.utils.setProperty(data, "_stats.compendiumSource", source.uuid);
            const [created] = await this.actor.createEmbeddedDocuments("Item", [data]);
            if ( created ) toast(esc(t("Add.Added", { name: created.name })), "info", 2500);
          });
          btn.disabled = false;
        });
        el.querySelector("[data-create]").addEventListener("click", async () => {
          const type = typeSelect.value;
          const name = search.value.trim() || game.i18n.localize(CONFIG.Item?.typeLabels?.[type] ?? type);
          await this.#run(async () => {
            const [created] = await this.actor.createEmbeddedDocuments("Item", [{ name, type }]);
            if ( created ) {
              closeModal();
              this.#openItem(created);
            }
          });
        });
        refresh();
        setTimeout(() => search.focus(), 50);
      }
    });
  }

  /** Add or subtract coins. Missing coins are taken by breaking larger coins. */
  #openMoney() {
    const config = CONFIG.DND5E.currencies ?? {};
    // Largest coin first (smallest conversion value relative to gold)
    const keys = Object.keys(config).sort((a, b) => (config[a].conversion ?? 1) - (config[b].conversion ?? 1));
    const label = k => game.i18n.localize(config[k]?.abbreviation ?? "") || k.toUpperCase();
    const current = this.actor.system.currency ?? {};
    const fields = keys.map(k => `<label class="mcs-money-field">
        <span class="mcs-money-label">${esc(label(k))}</span>
        <small>${esc(String(current[k] ?? 0))}</small>
        <input type="number" name="${k}" min="0" step="1" inputmode="numeric" placeholder="0">
      </label>`).join("");
    openModal({
      title: t("Money.Title"),
      cssClass: "mcs-money-modal",
      content: `<form class="mcs-money-form">
          <div class="mcs-money-grid">${fields}</div>
          <p class="mcs-hint">${esc(t("Money.Hint"))}</p>
          <div class="mcs-btn-row">
            <button type="submit" class="mcs-btn" data-mode="remove"><i class="fa-solid fa-minus"></i> ${esc(t("Money.Remove"))}</button>
            <button type="submit" class="mcs-btn mcs-btn-primary" data-mode="add"><i class="fa-solid fa-plus"></i> ${esc(t("Money.Add"))}</button>
          </div>
        </form>`,
      onRender: el => {
        const form = el.querySelector("form");
        form.addEventListener("submit", async ev => {
          ev.preventDefault();
          const mode = ev.submitter?.dataset.mode ?? "add";
          const amounts = Object.fromEntries(keys.map(k => [k, Math.max(0, Math.floor(Number(form.elements[k].value) || 0))]));
          if ( !Object.values(amounts).some(v => v > 0) ) return;
          const result = PaperSheet.changeMoney(this.actor.system.currency ?? {}, amounts, mode === "add" ? 1 : -1, keys, config);
          if ( !result ) return toast(esc(t("Money.NotEnough")), "warning", 3000);
          closeModal();
          const update = Object.fromEntries(keys.map(k => [`system.currency.${k}`, result[k]]));
          await this.#run(() => this.actor.update(update));
        });
        setTimeout(() => el.querySelector("input")?.focus(), 50);
      }
    });
  }

  /**
   * Apply a coin change. When subtracting more coins of one kind than the character has,
   * larger coins are broken into smaller ones (and smaller coins combined if nothing larger is left).
   * @returns {object|null}  The new purse, or null if there is not enough money.
   */
  static changeMoney(purse, amounts, sign, keys, config) {
    const out = Object.fromEntries(keys.map(k => [k, Math.max(0, Number(purse[k]) || 0)]));
    if ( sign > 0 ) {
      for ( const k of keys ) out[k] += amounts[k];
      return out;
    }
    const conv = k => config[k]?.conversion ?? 1;  // coins of this kind per gold piece
    for ( const k of keys ) out[k] -= amounts[k];
    // Break larger coins to cover any negative count
    for ( let i = keys.length - 1; i >= 0; i-- ) {
      const k = keys[i];
      for ( let j = i - 1; (j >= 0) && (out[k] < 0); j-- ) {
        const big = keys[j];
        const per = conv(k) / conv(big);  // small coins per big coin
        if ( !Number.isInteger(per) || (per < 1) ) continue;
        const need = Math.ceil(-out[k] / per);
        const take = Math.min(need, out[big]);
        out[big] -= take;
        out[k] += take * per;
      }
    }
    if ( keys.every(k => out[k] >= 0) ) return out;
    // Still short: pay with the total value, change given in the largest coins possible
    const value = k => 1 / conv(k);
    let total = keys.reduce((sum, k) => sum + ((Number(purse[k]) || 0) - amounts[k]) * value(k), 0);
    if ( total < -1e-9 ) return null;
    const smallest = keys[keys.length - 1];
    let rest = Math.round(total * conv(smallest));  // in smallest coins
    const result = {};
    for ( const k of keys ) {
      const per = Math.round(conv(smallest) / conv(k));
      result[k] = Math.floor(rest / per);
      rest -= result[k] * per;
    }
    return result;
  }

  async #openRest() {
    const choice = await chooseAction(t("Rest"), [
      { value: "short", label: t("RestShort"), icon: "fa-solid fa-mug-hot" },
      { value: "long", label: t("RestLong"), icon: "fa-solid fa-bed" }
    ]);
    if ( choice === "short" ) return this.#run(() => this.actor.shortRest());
    if ( choice === "long" ) return this.#run(() => this.actor.longRest());
  }
}
