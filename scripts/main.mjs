import { MODULE_ID, SESSION_CHOICE_KEY, getSetting, setSetting, t, isTouchDevice } from "./constants.mjs";
import { SheetMode } from "./sheet-mode.mjs";
import { switchMode, setNoCanvas, writeNoCanvasEarly } from "./mode.mjs";
import { showModeChooser, OptionsMenuStub, registerManualDice } from "./ui.mjs";
import { CharacterWizard } from "./wizard.mjs";
import { registerImageQuery } from "./character-tools.mjs";
import { registerTargetSettings, registerTargetSocket } from "./targeting.mjs";

/**
 * Boot state for this page load.
 * choice: "sheet" | "full" | null (undecided -> ask)
 * active: whether character-sheet-only mode runs in this page load.
 */
const state = { choice: null, active: false, needsPrompt: false, isGM: false };

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

function registerSettings() {
  const reg = (key, data) => game.settings.register(MODULE_ID, key, { scope: "client", config: false, ...data });

  reg("startMode", {
    name: "MCS.Settings.StartMode", type: String, default: "ask",
    choices: { ask: "MCS.Settings.StartModeAsk", sheet: "MCS.Settings.StartModeSheet", full: "MCS.Settings.StartModeFull" }
  });
  reg("template", { type: String, default: "paper" });
  reg("diceMode", { type: String, default: "virtual" });
  reg("skipRollDialogs", { type: Boolean, default: false });
  reg("actorId", { type: String, default: "" });
  registerTargetSettings();

  try {
    game.settings.registerMenu(MODULE_ID, "options", {
    name: "MCS.Settings.MenuName",
    label: "MCS.Settings.MenuLabel",
    hint: "MCS.Settings.MenuHint",
    icon: "fa-solid fa-mobile-screen",
    type: OptionsMenuStub,
    restricted: false
    });
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not register the settings menu`, err);
  }
}

/* -------------------------------------------- */
/*  Lightweight mode: no audio, no A/V          */
/* -------------------------------------------- */

function patchHeavyFeatures() {
  const noop = () => Promise.resolve();
  try {
    const AH = foundry.audio?.AudioHelper;
    if ( AH ) {
      if ( typeof AH.play === "function" ) AH.play = noop;
      if ( typeof AH.preloadSound === "function" ) AH.preloadSound = noop;
      if ( typeof AH.prototype.play === "function" ) AH.prototype.play = noop;
      if ( typeof AH.prototype.preload === "function" ) AH.prototype.preload = noop;
    }
  } catch(err) { console.warn(`${MODULE_ID} | audio patch failed`, err); }

  try {
    const PS = CONFIG.PlaylistSound?.documentClass;
    if ( PS?.prototype && ("sync" in PS.prototype) ) PS.prototype.sync = function() {};
  } catch(err) { console.warn(`${MODULE_ID} | playlist patch failed`, err); }

  try {
    const AV = foundry.av?.AVMaster;
    if ( AV?.prototype?.connect ) AV.prototype.connect = async function() { return false; };
  } catch(err) { console.warn(`${MODULE_ID} | A/V patch failed`, err); }
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

function detectGM() {
  try {
    const userId = game.userId ?? game.data?.userId;
    const user = game.data?.users?.find(u => u._id === userId);
    return (user?.role ?? 0) >= CONST.USER_ROLES.ASSISTANT;
  } catch(err) {
    return false;
  }
}

Hooks.once("init", () => {
  registerSettings();
  if ( game.system?.id !== "dnd5e" ) return;
  registerManualDice();
  // Every client, so the GM can create characters for players who may not create actors
  try { CharacterWizard.registerQuery(); } catch(err) { console.error(err); }
  try { registerImageQuery(); } catch(err) { console.error(err); }

  state.isGM = detectGM();

  // URL override: ?sheet=1 or ?sheet=0
  const param = new URLSearchParams(window.location.search).get("sheet");
  let choice = param === "1" ? "sheet" : (param === "0" ? "full" : null);
  if ( choice ) sessionStorage.setItem(SESSION_CHOICE_KEY, choice);
  choice ??= sessionStorage.getItem(SESSION_CHOICE_KEY);
  if ( !choice ) {
    const mode = getSetting("startMode");
    if ( mode === "sheet" ) choice = "sheet";
    else if ( mode === "full" ) choice = "full";
  }

  state.choice = choice;
  state.needsPrompt = !choice && !state.isGM;
  // On phones and tablets, skip the map already while the player is still choosing.
  state.active = (choice === "sheet") || (state.needsPrompt && isTouchDevice());

  writeNoCanvasEarly(state.active);
  if ( state.active ) {
    document.body.classList.add("mcs-active");
    patchHeavyFeatures();
  }
});

Hooks.once("ready", async () => {
  if ( game.system?.id !== "dnd5e" ) return;
  try { registerTargetSocket(); } catch(err) { console.error(err); }

  if ( state.needsPrompt ) {
    const result = await showModeChooser();
    if ( result.remember ) await setSetting("startMode", result.choice);
    sessionStorage.setItem(SESSION_CHOICE_KEY, result.choice);
    if ( (result.choice === "sheet") && !state.active ) return switchMode("sheet");
    if ( (result.choice === "full") && state.active ) return switchMode("full");
  }

  if ( state.active ) {
    try {
      // Make sure the next load also skips the canvas through the official settings API.
      await setNoCanvas(true);
      await SheetMode.start();
    } catch(err) {
      console.error(`${MODULE_ID} | Could not start character sheet only mode`, err);
      ui.notifications.error(`Mobile Character Sheet: ${err.message}`);
    }
  }
});

/** A button in the Settings sidebar to open the character sheet only mode. */
Hooks.on("renderSettings", (app, html) => {
  if ( game.system?.id !== "dnd5e" ) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if ( !root || root.querySelector(".mcs-open-sheet-mode") ) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mcs-open-sheet-mode";
  button.innerHTML = `<i class="fa-solid fa-mobile-screen"></i> ${t("Mode.OpenSheetOnly")}`;
  button.addEventListener("click", () => switchMode("sheet"));
  const section = root.querySelector("section.info, section, .settings-sidebar") ?? root;
  section.append(button);
});

export { state as bootState };
