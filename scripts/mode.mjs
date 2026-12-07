import { MODULE_ID, MANAGED_NOCANVAS_KEY, SESSION_CHOICE_KEY } from "./constants.mjs";

/* -------------------------------------------- */
/*  core.noCanvas handling                      */
/* -------------------------------------------- */

/**
 * Write core.noCanvas straight into localStorage. Used during "init", before Foundry builds the canvas.
 * Only reverts the value when this module was the one that switched it on.
 */
export function writeNoCanvasEarly(on) {
  try {
    const key = "core.noCanvas";
    const current = localStorage.getItem(key);
    if ( on ) {
      if ( current !== "true" ) {
        localStorage.setItem(key, "true");
        localStorage.setItem(MANAGED_NOCANVAS_KEY, "1");
      }
    } else if ( localStorage.getItem(MANAGED_NOCANVAS_KEY) === "1" ) {
      localStorage.setItem(key, "false");
      localStorage.removeItem(MANAGED_NOCANVAS_KEY);
    }
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not write core.noCanvas`, err);
  }
}

/** Set core.noCanvas through the settings API (used before a reload). */
export async function setNoCanvas(on) {
  try {
    const current = game.settings.get("core", "noCanvas");
    if ( on && !current ) {
      await game.settings.set("core", "noCanvas", true);
      localStorage.setItem(MANAGED_NOCANVAS_KEY, "1");
    } else if ( !on && current && (localStorage.getItem(MANAGED_NOCANVAS_KEY) === "1") ) {
      await game.settings.set("core", "noCanvas", false);
      localStorage.removeItem(MANAGED_NOCANVAS_KEY);
    }
  } catch(err) {
    writeNoCanvasEarly(on);
  }
}

/**
 * Switch this device to sheet-only or full mode and reload the page.
 * @param {"sheet"|"full"} choice
 */
export async function switchMode(choice) {
  sessionStorage.setItem(SESSION_CHOICE_KEY, choice);
  await setNoCanvas(choice === "sheet");
  window.location.reload();
}

