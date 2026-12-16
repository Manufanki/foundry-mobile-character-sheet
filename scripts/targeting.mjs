import { MODULE_ID, getSetting, t, esc } from "./constants.mjs";
import { openModal, closeModal } from "./ui.mjs";

/**
 * Targets for attacks and other actions started on the phone.
 *
 * The phone has no map (no canvas), so it can't target tokens itself. Instead it asks the
 * touch table: the client logged in as the table user shows a banner, the player taps the
 * token(s) on the table, and the phone gets the chosen tokens back. If no table is online,
 * the player picks from a list of the scene's tokens on the phone.
 *
 * dnd5e reads targets from game.user.targets (name and actor of each token) when it builds
 * attack rolls and chat cards. While the roll runs we put the chosen tokens' data there.
 */

const SOCKET = `module.${MODULE_ID}`;
const PICK_TIMEOUT = 180_000;
const ACK_TIMEOUT = 5000;

/** Replies to our requests, by request id. */
const pending = new Map();

/* -------------------------------------------- */
/*  Settings and registration                   */
/* -------------------------------------------- */

export function registerTargetSettings() {
  game.settings.register(MODULE_ID, "tableUser", {
    name: "MCS.Target.Settings.TableUser", hint: "MCS.Target.Settings.TableUserHint",
    scope: "world", config: true, type: String, default: "Table"
  });
  // Where this player picks targets: "auto" (the touch table), "phone", "off", or a user id
  game.settings.register(MODULE_ID, "targetMode", {
    scope: "client", config: false, type: String, default: "auto"
  });
}

/**
 * Listen on the module socket (every client). Messages:
 * pick (phone → device), ack and result (device → phone), cancel (phone → device).
 * A socket message reaches every other client, also other devices of the same user,
 * so a phone can use the same player's PC as its target device.
 */
export function registerTargetSocket() {
  game.socket.on(SOCKET, msg => {
    if ( !msg?.requestId ) return;
    switch ( msg.type ) {
      case "pick":
        if ( TablePicker.canHandle(msg) ) {
          game.socket.emit(SOCKET, { type: "ack", requestId: msg.requestId });
          TablePicker.request(msg).then(result => {
            if ( result?.status === "busy-elsewhere" ) return;
            game.socket.emit(SOCKET, { type: "result", requestId: msg.requestId, result });
          });
        }
        return;
      case "cancel":
        return TablePicker.cancel(msg.requestId);
      case "ack":
        return pending.get(msg.requestId)?.ack();
      case "result":
        // Another device of the same user may have shown the banner too: close it
        TablePicker.cancel(msg.requestId, { silent: true });
        return pending.get(msg.requestId)?.result(msg.result);
    }
  });
}

/** The user whose device picks this player's targets, or null to pick on the phone. */
export function targetDeviceUser() {
  const mode = getSetting("targetMode") ?? "auto";
  if ( (mode === "phone") || (mode === "off") ) return null;
  const user = mode === "auto" ? tableUser() : game.users.get(mode);
  return user?.active ? user : null;
}

/** The user the touch table is logged in as, if any. */
export function tableUser() {
  const name = String(getSetting("tableUser") ?? "").trim().toLowerCase();
  if ( !name ) return null;
  return game.users.find(u => u.name.trim().toLowerCase() === name) ?? null;
}

/* -------------------------------------------- */
/*  Which actions need a target                 */
/* -------------------------------------------- */

/**
 * @returns {number|null}  How many targets to ask for (0 = any number), or null if none needed.
 */
export function targetCount(activity) {
  if ( !activity ) return null;
  if ( activity.type === "attack" ) return 1;
  if ( !["save", "damage", "heal", "utility", "check"].includes(activity.type) ) return null;
  const target = activity.target ?? {};
  // Area effects are placed as templates on the map, not targeted
  if ( target.template?.type ) return null;
  const type = target.affects?.type;
  if ( !type || (type === "self") ) return null;
  const count = Number(target.affects?.count);
  return Number.isFinite(count) && (count > 0) ? count : 0;
}

/* -------------------------------------------- */
/*  Phone side                                  */
/* -------------------------------------------- */

/**
 * Ask for targets (if the activity needs any), then run the roll with them.
 * @param {Activity} activity
 * @param {Function} fn  The roll to run.
 */
export async function withTargets(activity, fn) {
  const count = targetCount(activity);
  const mode = getSetting("targetMode") ?? "auto";
  if ( (count === null) || (mode === "off") ) return fn();

  const tokens = await chooseTargets(activity, count);
  if ( tokens === null ) return;               // cancelled
  if ( !tokens.length ) return fn();           // without target

  const targets = game.user.targets;
  const fakes = tokens.map(doc => ({ name: doc.name, actor: doc.actor, document: doc, id: doc.id }))
    .filter(f => f.actor);
  // Add directly to the Set: nothing is broadcast, it only lives on this phone for the roll
  for ( const f of fakes ) Set.prototype.add.call(targets, f);
  try {
    return await fn();
  } finally {
    for ( const f of fakes ) Set.prototype.delete.call(targets, f);
  }
}

/** @returns {Promise<TokenDocument[]|null>} null = cancelled, [] = no target */
async function chooseTargets(activity, count) {
  const device = targetDeviceUser();
  if ( device ) {
    const result = await askDevice(device, activity, count);
    if ( result !== "phone" ) return result;
  }
  return pickOnPhone(activity, count);
}

/** The scene shown on the table (the active scene). */
function currentScene() {
  return game.scenes.active ?? game.scenes.viewed ?? null;
}

function resolveTokens(uuids) {
  return (uuids ?? []).map(u => fromUuidSync(u)).filter(d => d?.documentName === "Token");
}

/** Send the request to the target device and wait, while the phone shows what is happening. */
function askDevice(device, activity, count) {
  return new Promise(resolve => {
    const requestId = foundry.utils.randomID();
    let done = false;
    let ackTimer = null;
    let pickTimer = null;
    const finish = value => {
      if ( done ) return;
      done = true;
      clearTimeout(ackTimer);
      clearTimeout(pickTimer);
      pending.delete(requestId);
      closeModal();
      resolve(value);
    };
    const cancelOnDevice = () => game.socket.emit(SOCKET, { type: "cancel", requestId });

    pending.set(requestId, {
      ack: () => clearTimeout(ackTimer),
      result: result => {
        if ( !result || (result.status === "cancelled") ) return finish(null);
        if ( result.status === "none" ) return finish([]);
        if ( result.status === "ok" ) return finish(resolveTokens(result.tokens));
        finish("phone");
      }
    });

    const item = activity.item;
    const where = device === tableUser() ? t("Target.TapOnTable") : t("Target.TapOnDevice", { name: device.name });
    openModal({
      title: t("Target.Title"),
      cssClass: "mcs-target-wait",
      content: `<div class="mcs-target-wait-body">
          <i class="fa-solid fa-hand-pointer fa-beat"></i>
          <p><strong>${esc(where)}</strong></p>
          <p class="mcs-hint">${esc(item?.name ?? "")}${count > 1 ? ` · ${esc(t("Target.UpTo", { count }))}` : ""}</p>
        </div>
        <div class="mcs-action-list">
          <button type="button" class="mcs-btn mcs-btn-block" data-choice="phone"><i class="fa-solid fa-mobile-screen"></i> ${esc(t("Target.OnPhone"))}</button>
          <button type="button" class="mcs-btn mcs-btn-block" data-choice="none"><i class="fa-solid fa-ban"></i> ${esc(t("Target.WithoutTarget"))}</button>
        </div>`,
      onRender: el => el.querySelectorAll("[data-choice]").forEach(b => b.addEventListener("click", () => {
        cancelOnDevice();
        finish(b.dataset.choice === "phone" ? "phone" : []);
      })),
      onClose: () => { if ( !done ) { cancelOnDevice(); finish(null); } }
    });

    game.socket.emit(SOCKET, {
      type: "pick",
      requestId,
      to: device.id,
      userId: game.user.id,
      actorName: activity.actor?.name ?? "",
      itemName: item?.name ?? "",
      img: item?.img ?? "",
      count
    });
    // No device with a map answered (e.g. only phones logged in): choose on the phone
    ackTimer = setTimeout(() => finish("phone"), ACK_TIMEOUT);
    pickTimer = setTimeout(() => { cancelOnDevice(); finish("phone"); }, PICK_TIMEOUT);
  });
}

/** Pick targets from the tokens of the current scene. */
function pickOnPhone(activity, count) {
  return new Promise(resolve => {
    let done = false;
    const scene = currentScene();
    const own = new Set([activity.actor?.id]);
    const tokens = (scene?.tokens.contents ?? []).filter(d => !d.hidden && d.actor)
      .sort((a, b) => (a.disposition - b.disposition) || a.name.localeCompare(b.name));
    const disp = d => d.disposition === CONST.TOKEN_DISPOSITIONS.HOSTILE ? "hostile"
      : (d.disposition === CONST.TOKEN_DISPOSITIONS.FRIENDLY ? "friendly" : "neutral");
    const list = tokens.length ? tokens.map(d => `<li><label class="mcs-target-row ${disp(d)} ${own.has(d.actor?.id) ? "own" : ""}">
        <input type="checkbox" value="${esc(d.uuid)}">
        <img src="${esc(d.texture?.src ?? d.actor?.img ?? "")}" alt="">
        <span>${esc(d.name)}</span></label></li>`).join("")
      : `<li class="mcs-empty">${esc(t("Target.NoTokens"))}</li>`;
    const finish = value => {
      if ( done ) return;
      done = true;
      closeModal();
      resolve(value);
    };
    openModal({
      title: t("Target.Title"),
      cssClass: "mcs-target-modal",
      content: `<p class="mcs-hint">${esc(activity.item?.name ?? "")}${count > 1 ? ` · ${esc(t("Target.UpTo", { count }))}` : ""}</p>
        <ul class="mcs-target-list">${list}</ul>
        <div class="mcs-btn-row">
          <button type="button" class="mcs-btn" data-choice="none">${esc(t("Target.WithoutTarget"))}</button>
          <button type="button" class="mcs-btn mcs-btn-primary" data-choice="ok" disabled ${count === 1 ? "hidden" : ""}>${esc(t("Target.Confirm"))}</button>
        </div>`,
      onRender: el => {
        const ok = el.querySelector("[data-choice=ok]");
        const boxes = [...el.querySelectorAll("input[type=checkbox]")];
        el.querySelector(".mcs-target-list").addEventListener("change", ev => {
          if ( (count === 1) && ev.target.checked ) {
            // Single target: tapping one is the choice
            return finish(resolveTokens([ev.target.value]));
          }
          const picked = boxes.filter(b => b.checked);
          if ( count > 1 && picked.length > count ) ev.target.checked = false;
          ok.disabled = !boxes.some(b => b.checked);
        });
        el.querySelector("[data-choice=none]").addEventListener("click", () => finish([]));
        ok.addEventListener("click", () => finish(resolveTokens(boxes.filter(b => b.checked).map(b => b.value))));
      },
      onClose: () => finish(null)
    });
  });
}

/* -------------------------------------------- */
/*  Table side                                  */
/* -------------------------------------------- */

class TablePicker {
  static #queue = Promise.resolve();
  static #current = null;
  static #cancelled = new Set();

  /** Is this client the device asked for? It must be that user and show the map. */
  static canHandle(msg) {
    return (msg.to === game.user.id) && !!canvas?.ready && !document.body.classList.contains("mcs-active");
  }

  /** Requests are handled one after another. */
  static request(data) {
    const run = () => this.#cancelled.has(data.requestId) ? { status: "busy-elsewhere" } : this.#pick(data);
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => {});
    return result;
  }

  static cancel(requestId, { silent=false }={}) {
    if ( !requestId ) return;
    this.#cancelled.add(requestId);
    if ( this.#current?.requestId === requestId ) this.#current.finish({ status: silent ? "busy-elsewhere" : "cancelled" });
  }

  static #pick(data) {
    return new Promise(resolve => {
      const user = game.users.get(data.userId);
      const color = user?.color?.css ?? String(user?.color ?? "#c0392b");
      const max = Number(data.count) || 0;
      const picked = new Map();   // token id -> Token
      let down = null;

      const banner = document.createElement("div");
      banner.id = "mcs-table-target";
      banner.style.setProperty("--mcs-player", color);
      banner.innerHTML = `
        ${data.img ? `<img src="${esc(data.img)}" alt="">` : ""}
        <div class="mcs-tt-text">
          <strong>${esc(data.actorName)}${data.itemName ? ` · ${esc(data.itemName)}` : ""}</strong>
          <span>${esc(t(max === 1 ? "Target.TableTapOne" : "Target.TableTapMany"))}</span>
        </div>
        <span class="mcs-tt-count"></span>
        <button type="button" data-tt="ok" ${max === 1 ? "hidden" : ""}>${esc(t("Target.Confirm"))}</button>
        <button type="button" data-tt="none">${esc(t("Target.WithoutTarget"))}</button>`;
      document.body.append(banner);
      const countEl = banner.querySelector(".mcs-tt-count");
      const updateCount = () => { countEl.textContent = picked.size ? `${picked.size}${max ? ` / ${max}` : ""}` : ""; };

      const view = canvas.app?.view ?? canvas.app?.canvas;
      const onDown = ev => { if ( ev.target === view ) down = { x: ev.clientX, y: ev.clientY }; };
      const onUp = ev => {
        if ( (ev.target !== view) || !down ) return;
        const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
        down = null;
        if ( moved > 15 ) return;   // a drag (moving a token or the map), not a tap
        const p = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });
        const hits = canvas.tokens.placeables.filter(tk => tk.visible && tk.bounds?.contains(p.x, p.y));
        const token = hits.at(-1);
        if ( !token ) return;
        if ( picked.has(token.id) ) {
          picked.delete(token.id);
          token.setTarget(false, { releaseOthers: false, groupSelection: true });
        } else {
          if ( max && (picked.size >= max) ) {
            const [firstId, first] = picked.entries().next().value;
            picked.delete(firstId);
            first.setTarget(false, { releaseOthers: false, groupSelection: true });
          }
          picked.set(token.id, token);
          token.setTarget(true, { releaseOthers: false, groupSelection: true });
        }
        updateCount();
        // One target: the tap is the choice (short pause so the marker is seen)
        if ( (max === 1) && picked.size ) setTimeout(() => finish({ status: "ok" }), 350);
      };
      document.addEventListener("pointerdown", onDown, true);
      document.addEventListener("pointerup", onUp, true);

      const timer = setTimeout(() => finish({ status: "cancelled" }), PICK_TIMEOUT - 5000);
      let finished = false;
      const finish = result => {
        if ( finished ) return;
        finished = true;
        clearTimeout(timer);
        document.removeEventListener("pointerdown", onDown, true);
        document.removeEventListener("pointerup", onUp, true);
        const uuids = [...picked.values()].map(tk => tk.document.uuid);
        for ( const tk of picked.values() ) tk.setTarget(false, { releaseOthers: false, groupSelection: true });
        banner.remove();
        this.#current = null;
        this.#cancelled.delete(data.requestId);
        resolve(result.status === "ok" ? { status: "ok", tokens: uuids } : result);
      };
      banner.querySelector("[data-tt=ok]").addEventListener("click", () => finish({ status: "ok" }));
      banner.querySelector("[data-tt=none]").addEventListener("click", () => finish({ status: "none" }));
      this.#current = { requestId: data.requestId, finish };
    });
  }
}
