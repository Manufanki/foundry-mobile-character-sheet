import { tableUser } from "./targeting.mjs";
import { WheelResolver } from "./dice-wheel.mjs";
import { MODULE_ID, SESSION_CHOICE_KEY, getSetting, setSetting, t, esc } from "./constants.mjs";
import { switchMode } from "./mode.mjs";

/* -------------------------------------------- */
/*  Modal                                       */
/* -------------------------------------------- */

let openModalEl = null;

/**
 * Open a simple modal panel.
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.content           HTML content
 * @param {string} [options.cssClass]
 * @param {boolean} [options.dismissible=true]
 * @param {Function} [options.onRender]      Called with the panel element
 * @param {Function} [options.onClose]
 * @returns {HTMLElement}
 */
export function openModal({ title, content, cssClass="", dismissible=true, onRender, onClose }) {
  closeModal();
  const backdrop = document.createElement("div");
  backdrop.className = `mcs-modal-backdrop ${cssClass}`;
  backdrop.innerHTML = `
    <div class="mcs-modal" role="dialog" aria-modal="true">
      <header class="mcs-modal-header">
        <h2>${esc(title)}</h2>
        ${dismissible ? `<button type="button" class="mcs-icon-btn" data-modal-close aria-label="${esc(t("Close"))}">
          <i class="fa-solid fa-xmark"></i></button>` : ""}
      </header>
      <div class="mcs-modal-body">${content}</div>
    </div>`;
  backdrop._onClose = onClose;
  if ( dismissible ) {
    backdrop.addEventListener("click", ev => {
      if ( (ev.target === backdrop) || ev.target.closest("[data-modal-close]") ) closeModal();
    });
  }
  document.body.append(backdrop);
  openModalEl = backdrop;
  onRender?.(backdrop.querySelector(".mcs-modal"));
  return backdrop;
}

export function closeModal() {
  if ( !openModalEl ) return;
  const el = openModalEl;
  openModalEl = null;
  el.remove();
  el._onClose?.();
}

/**
 * Show a list of choices and resolve with the chosen value (or null).
 * @param {string} title
 * @param {{label: string, value: string, icon?: string}[]} choices
 */
export function chooseAction(title, choices) {
  return new Promise(resolve => {
    let resolved = false;
    const content = `<div class="mcs-action-list">${choices.map(c => `
      <button type="button" class="mcs-btn mcs-btn-block" data-value="${esc(c.value)}">
        ${c.icon ? `<i class="${esc(c.icon)}"></i>` : ""} ${esc(c.label)}
      </button>`).join("")}</div>`;
    openModal({
      title, content, cssClass: "mcs-action-sheet",
      onRender: el => el.querySelectorAll("[data-value]").forEach(b => b.addEventListener("click", () => {
        resolved = true;
        closeModal();
        resolve(b.dataset.value);
      })),
      onClose: () => { if ( !resolved ) resolve(null); }
    });
  });
}

/* -------------------------------------------- */
/*  Toasts                                      */
/* -------------------------------------------- */

const rollLog = [];

function toastContainer() {
  let el = document.getElementById("mcs-toasts");
  if ( !el ) {
    el = document.createElement("div");
    el.id = "mcs-toasts";
    document.body.append(el);
  }
  return el;
}

/**
 * Show a short message at the bottom of the screen.
 * @param {string} html
 * @param {string} [type]  info | warning | error | roll
 * @param {number} [duration]
 */
export function toast(html, type="info", duration=4000) {
  const el = document.createElement("div");
  el.className = `mcs-toast mcs-toast-${type}`;
  el.innerHTML = html;
  el.addEventListener("click", () => el.remove());
  const container = toastContainer();
  container.append(el);
  while ( container.children.length > 4 ) container.firstElementChild.remove();
  setTimeout(() => el.classList.add("fade"), duration);
  setTimeout(() => el.remove(), duration + 600);
}

/** Show a toast for a roll result and remember it in the roll log. */
export function rollToast(message) {
  const rolls = message.rolls ?? [];
  if ( !rolls.length ) return;
  const flavor = message.flavor || rolls[0]?.options?.flavor || "";
  const totals = rolls.map(r => {
    const dice = r.dice?.flatMap(d => d.results?.filter(x => x.active !== false).map(x => x.result) ?? []) ?? [];
    return { total: r.total, formula: r.formula, dice };
  });
  const entry = { flavor: flavor.replace(/<[^>]*>/g, ""), totals, time: new Date() };
  rollLog.unshift(entry);
  rollLog.length = Math.min(rollLog.length, 30);
  const totalsHtml = totals.map(x => `<span class="mcs-toast-total">${esc(x.total)}</span>`).join(" / ");
  const detail = totals.map(x => `${esc(x.formula)}${x.dice.length ? ` [${x.dice.join(", ")}]` : ""}`).join(" · ");
  toast(`<div class="mcs-toast-title">${esc(entry.flavor || t("RollGeneric"))}</div>
    <div class="mcs-toast-line">${totalsHtml}<span class="mcs-toast-detail">${detail}</span></div>`, "roll", 6000);
}

export function showRollLog() {
  const content = rollLog.length ? `<ul class="mcs-roll-log">${rollLog.map(e => `
    <li><div class="mcs-roll-log-head"><strong>${esc(e.flavor || t("RollGeneric"))}</strong>
      <span>${e.time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></div>
      <div>${e.totals.map(x => `<span class="mcs-toast-total">${esc(x.total)}</span>
        <span class="mcs-toast-detail">${esc(x.formula)}${x.dice.length ? ` [${x.dice.join(", ")}]` : ""}</span>`).join("<br>")}
      </div></li>`).join("")}</ul>` : `<p class="mcs-empty">${esc(t("RollLogEmpty"))}</p>`;
  openModal({ title: t("RollLog"), content });
}

/* -------------------------------------------- */
/*  Mode chooser (after login)                  */
/* -------------------------------------------- */

/** @returns {Promise<{choice: "sheet"|"full", remember: boolean}>} */
export function showModeChooser() {
  return new Promise(resolve => {
    const content = `
      <p>${esc(t("Mode.ChooserText", { name: game.user.name }))}</p>
      <div class="mcs-mode-buttons">
        <button type="button" class="mcs-btn mcs-btn-primary mcs-mode-btn" data-choice="sheet">
          <i class="fa-solid fa-scroll"></i><span>${esc(t("Mode.SheetOnly"))}</span>
          <small>${esc(t("Mode.SheetOnlyHint"))}</small>
        </button>
        <button type="button" class="mcs-btn mcs-mode-btn" data-choice="full">
          <i class="fa-solid fa-map"></i><span>${esc(t("Mode.Full"))}</span>
          <small>${esc(t("Mode.FullHint"))}</small>
        </button>
      </div>
      <label class="mcs-switch"><input type="checkbox" name="remember" checked>
        <span class="mcs-switch-track"></span><span>${esc(t("Mode.Remember"))}</span></label>`;
    openModal({
      title: t("Mode.ChooserTitle"), content, dismissible: false, cssClass: "mcs-mode-chooser",
      onRender: el => el.querySelectorAll("[data-choice]").forEach(b => b.addEventListener("click", () => {
        const remember = el.querySelector("input[name=remember]").checked;
        closeModal();
        resolve({ choice: b.dataset.choice, remember });
      }))
    });
  });
}

/* -------------------------------------------- */
/*  Characters                                  */
/* -------------------------------------------- */

/** Characters this user owns explicitly (GMs: all owned characters). */
export function ownedCharacters() {
  const user = game.user;
  const list = game.actors.filter(a => (a.type === "character") && (user.isGM
    ? a.isOwner
    : (a.ownership?.[user.id] === CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER)));
  if ( user.character && !list.includes(user.character) && user.character.isOwner ) list.unshift(user.character);
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

/** @returns {Promise<Actor|null>} */
/**
 * @param {Actor[]} characters
 * @param {object} [options]
 * @param {boolean} [options.allowCreate=true]  Offer a "New character" card. Picking it resolves to "new".
 * @param {boolean} [options.dismissible=false]
 * @param {string} [options.currentId]          Highlight this character.
 * @returns {Promise<Actor|"new"|null>}
 */
export function pickCharacter(characters, { allowCreate=true, dismissible=false, currentId=null }={}) {
  return new Promise(resolve => {
    let resolved = false;
    const cards = characters.map(a => `
      <button type="button" class="mcs-char-card ${a.id === currentId ? "current" : ""}" data-actor-id="${a.id}">
        <img src="${esc(a.img)}" alt="">
        <span class="mcs-char-name">${esc(a.name)}</span>
        <span class="mcs-char-sub">${esc(Object.values(a.classes ?? {}).map(c => `${c.name} ${c.system.levels}`).join(" / "))}</span>
      </button>`).join("");
    const newCard = allowCreate ? `<button type="button" class="mcs-char-card mcs-char-new" data-new>
        <span class="mcs-char-new-icon"><i class="fa-solid fa-plus"></i></span>
        <span class="mcs-char-name">${esc(t("Wizard.NewCharacter"))}</span>
      </button>` : "";
    const content = `${characters.length ? "" : `<p class="mcs-empty">${esc(t(allowCreate ? "NoCharactersCreate" : "NoCharacters"))}</p>`}
      <div class="mcs-char-list">${cards}${newCard}</div>`;
    openModal({
      title: t("PickCharacter"), content, dismissible, cssClass: "mcs-picker",
      onRender: el => {
        el.querySelectorAll("[data-actor-id]").forEach(b => b.addEventListener("click", () => {
          resolved = true;
          closeModal();
          resolve(game.actors.get(b.dataset.actorId) ?? null);
        }));
        el.querySelector("[data-new]")?.addEventListener("click", () => {
          resolved = true;
          closeModal();
          resolve("new");
        });
      },
      onClose: () => { if ( !resolved ) resolve(null); }
    });
  });
}

/* -------------------------------------------- */
/*  Dice mode                                   */
/* -------------------------------------------- */

/** Our own manual-entry method, so players don't need Foundry's "Manual rolls" permission. */
export const MANUAL_METHOD = "mcsManual";

/** Register the manual dice method. Call during "init". */
export function registerManualDice() {
  try {
    const fulfillment = CONFIG.Dice.fulfillment;
    if ( !fulfillment?.methods ) return;
    fulfillment.methods[MANUAL_METHOD] = {
      label: "MCS.Options.DiceManual",
      icon: '<i class="fa-solid fa-keyboard"></i>',
      interactive: true,
      resolver: WheelResolver
    };
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not register manual dice`, err);
  }
}

/**
 * Switch this device between virtual dice and manual entry of real dice results.
 * Uses Foundry's dice fulfillment: an interactive method makes Foundry show a popup to type in the results.
 * @param {"virtual"|"manual"} mode
 */
export async function applyDiceMode(mode) {
  try {
    const dice = Object.keys(CONFIG.Dice.fulfillment?.dice ?? {})
      .concat(["d4", "d6", "d8", "d10", "d12", "d20", "d100"])
      .filter((d, i, arr) => arr.indexOf(d) === i);
    const current = foundry.utils.deepClone(game.settings.get("core", "diceConfiguration") ?? {});
    for ( const d of dice ) {
      if ( mode === "manual" ) current[d] = MANUAL_METHOD;
      else if ( [MANUAL_METHOD, "manual"].includes(current[d]) ) current[d] = "";
    }
    await game.settings.set("core", "diceConfiguration", current);
  } catch(err) {
    console.error(`${MODULE_ID} | Could not change dice configuration`, err);
    ui.notifications.error(t("DiceModeError"));
  }
}

/* -------------------------------------------- */
/*  Options                                     */
/* -------------------------------------------- */

/**
 * Open the options panel.
 * @param {object} [hooks]
 * @param {Function} [hooks.onChange]  Called with the key of the changed option while in sheet mode.
 * @param {boolean} [hooks.inSheetMode]
 */
/** Where this player picks targets: touch table, an active user's device (also their own PC), the phone, or off. */
function targetDeviceField(opt) {
  const current = getSetting("targetMode") ?? "auto";
  const table = tableUser();
  // Foundry lets each user sign in only once, so the device is always another user's (e.g. the GM's PC)
  const users = game.users.filter(u => u.active && (u !== table) && (u !== game.user) && !u.isGM);
  const options = [
    opt("auto", current, table ? t("Target.Options.Table", { name: table.name }) : t("Target.Options.NoTable")),
    ...users.map(u => opt(u.id, current, t("Target.Options.User", { name: u.name }))),
    ...game.users.filter(u => u.active && u.isGM && (u !== game.user)).map(u => opt(u.id, current, t("Target.Options.User", { name: u.name }))),
    opt("phone", current, t("Target.Options.phone")),
    opt("off", current, t("Target.Options.off"))
  ];
  // Keep a chosen user who is offline right now
  const known = ["auto", "phone", "off", ...game.users.filter(u => u.active).map(u => u.id)];
  if ( !known.includes(current) ) {
    const u = game.users.get(current);
    if ( u ) options.splice(1, 0, opt(u.id, current, `${t("Target.Options.User", { name: u.name })} (${t("Target.Options.Offline")})`));
  }
  return `<label class="mcs-field"><span>${esc(t("Target.Options.Label"))}</span>
    <select name="targetMode">${options.join("")}</select>
    <small class="mcs-hint">${esc(t("Target.Options.Hint"))}</small></label>`;
}

export function openOptions({ onChange, onCharacter, inSheetMode=false }={}) {
  const characters = ownedCharacters();
  const actorId = getSetting("actorId");
  const opt = (value, current, label) => `<option value="${esc(value)}" ${value === current ? "selected" : ""}>${esc(label)}</option>`;
  const template = getSetting("template");
  const dice = getSetting("diceMode");
  const startMode = getSetting("startMode");
  const content = `
    <form class="mcs-options">
      ${inSheetMode ? `<div class="mcs-field"><span>${esc(t("Options.Character"))}</span>
        <div class="mcs-char-current">
          <strong>${esc(game.actors.get(actorId)?.name ?? "—")}</strong>
          <button type="button" class="mcs-btn" data-action="switch-character"><i class="fa-solid fa-user-group"></i> ${esc(t("Options.SwitchCharacter"))}</button>
          <button type="button" class="mcs-btn" data-action="new-character"><i class="fa-solid fa-user-plus"></i> ${esc(t("Wizard.NewCharacter"))}</button>
        </div></div>` : ""}
      <div class="mcs-field">
        <span>${esc(t("Options.Template"))}</span>
        <div class="mcs-segmented">
          <label class="mcs-seg"><input type="radio" name="template" value="paper" ${template === "paper" ? "checked" : ""}>
            <span>${esc(t("Options.TemplatePaper"))}</span></label>
          <label class="mcs-seg"><input type="radio" name="template" value="dnd5e" ${template === "dnd5e" ? "checked" : ""}>
            <span>${esc(t("Options.TemplateDefault"))}</span></label>
        </div>
      </div>
      <div class="mcs-field">
        <span>${esc(t("Options.Dice"))}</span>
        <div class="mcs-segmented">
          <label class="mcs-seg"><input type="radio" name="diceMode" value="virtual" ${dice === "virtual" ? "checked" : ""}>
            <span>${esc(t("Options.DiceVirtual"))}</span></label>
          <label class="mcs-seg"><input type="radio" name="diceMode" value="manual" ${dice === "manual" ? "checked" : ""}>
            <span>${esc(t("Options.DiceManual"))}</span></label>
        </div>
      </div>
      ${inSheetMode ? targetDeviceField(opt) : ""}
      <label class="mcs-switch"><input type="checkbox" name="skipRollDialogs" ${getSetting("skipRollDialogs") ? "checked" : ""}>
        <span class="mcs-switch-track"></span><span>${esc(t("Options.SkipDialogs"))}</span></label>
      <label class="mcs-field"><span>${esc(t("Options.StartMode"))}</span>
        <select name="startMode">
          ${opt("ask", startMode, t("Settings.StartModeAsk"))}
          ${opt("sheet", startMode, t("Settings.StartModeSheet"))}
          ${opt("full", startMode, t("Settings.StartModeFull"))}
        </select></label>
      <div class="mcs-options-actions">
        ${inSheetMode
          ? `<button type="button" class="mcs-btn" data-switch="full"><i class="fa-solid fa-map"></i> ${esc(t("Options.SwitchFull"))}</button>`
          : `<button type="button" class="mcs-btn mcs-btn-primary" data-switch="sheet"><i class="fa-solid fa-scroll"></i> ${esc(t("Options.SwitchSheet"))}</button>`}
        ${inSheetMode ? `<button type="button" class="mcs-btn" data-action="roll-log"><i class="fa-solid fa-dice-d20"></i> ${esc(t("RollLog"))}</button>` : ""}
        <button type="button" class="mcs-btn mcs-btn-logout" data-action="logout"><i class="fa-solid fa-door-open"></i> ${esc(t("Options.Logout"))}</button>
      </div>
    </form>`;

  openModal({
    title: t("Options.Title"), content, cssClass: "mcs-options-modal",
    onRender: el => {
      const form = el.querySelector("form");
      form.addEventListener("change", async ev => {
        const input = ev.target;
        const key = input.name;
        let value = input.type === "checkbox" ? input.checked : input.value;
        if ( !key ) return;
        await setSetting(key, value);
        if ( key === "diceMode" ) await applyDiceMode(value);
        onChange?.(key, value);
      });
      el.querySelectorAll("[data-switch]").forEach(b => b.addEventListener("click", async () => {
        const choice = b.dataset.switch;
        if ( (choice === "full") && (getSetting("startMode") === "sheet") ) await setSetting("startMode", "ask");
        sessionStorage.setItem(SESSION_CHOICE_KEY, choice);
        switchMode(choice);
      }));
      el.querySelector("[data-action=roll-log]")?.addEventListener("click", () => showRollLog());
      el.querySelector("[data-action=logout]")?.addEventListener("click", () => {
        // Back to the join page, where another player can sign in
        if ( typeof game.logOut === "function" ) return game.logOut();
        window.location.href = foundry.utils.getRoute("join");
      });
      el.querySelector("[data-action=switch-character]")?.addEventListener("click", () => onCharacter?.("switch"));
      el.querySelector("[data-action=new-character]")?.addEventListener("click", () => onCharacter?.("new"));
    }
  });
}

/**
 * Used by the module settings menu (Configure Settings → Mobile Character Sheet).
 * Foundry requires an Application class here; rendering it just opens our own options panel.
 */
export class OptionsMenuStub extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = { id: "mcs-options-menu", window: { title: "MCS.Options.Title" } };

  /** @override */
  async render() {
    openOptions({ inSheetMode: document.body.classList.contains("mcs-active") });
    return this;
  }

  /** @override */
  async close() {
    closeModal();
    return this;
  }
}
