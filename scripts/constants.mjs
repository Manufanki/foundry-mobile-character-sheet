export const MODULE_ID = "mobile-character-sheet";

/** localStorage key: set when this module (not the user) switched core.noCanvas on. */
export const MANAGED_NOCANVAS_KEY = `${MODULE_ID}.managedNoCanvas`;

/** sessionStorage key: the choice made in this browser tab ("sheet" | "full"). */
export const SESSION_CHOICE_KEY = `${MODULE_ID}.sessionChoice`;

export const getSetting = key => game.settings.get(MODULE_ID, key);
export const setSetting = (key, value) => game.settings.set(MODULE_ID, key, value);

/** Localize a key of this module. */
export function t(key, data) {
  const k = `MCS.${key}`;
  return data ? game.i18n.format(k, data) : game.i18n.localize(k);
}

/** Escape text for HTML. */
export function esc(value) {
  if ( value === undefined || value === null ) return "";
  return String(value)
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;").replaceAll("'", "&#39;");
}

/** Format a number as a signed modifier (+2 / −1). */
export function signed(n) {
  const v = Number(n);
  if ( !Number.isFinite(v) ) return n ?? "";
  return v >= 0 ? `+${v}` : `${v}`;
}

/** Whether this device is a touch device (phone or tablet). */
export function isTouchDevice() {
  try {
    return window.matchMedia("(pointer: coarse)").matches || (navigator.maxTouchPoints > 1);
  } catch(e) {
    return false;
  }
}
