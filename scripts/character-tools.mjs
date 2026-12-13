import { MODULE_ID, t, esc } from "./constants.mjs";
import { openModal, closeModal, toast } from "./ui.mjs";

/* -------------------------------------------- */
/*  Level up                                    */
/* -------------------------------------------- */

/** Run one of dnd5e's advancement windows and wait until it closes. */
async function runAdvancement(manager, fallback) {
  if ( !manager?.steps?.length ) return fallback?.();
  await new Promise(resolve => {
    const hookId = Hooks.on("closeApplicationV2", app => {
      if ( app !== manager ) return;
      Hooks.off("closeApplicationV2", hookId);
      resolve();
    });
    manager.render({ force: true });
  });
}

const Manager = () => {
  try { if ( game.settings.get("dnd5e", "disableAdvancements") ) return null; } catch(err) { /* setting missing */ }
  return globalThis.dnd5e?.applications?.advancement?.AdvancementManager;
};

/** Raise a class by one level, with dnd5e's choices for the new level (hit points, features, ASI …). */
export async function levelUpClass(actor, cls) {
  const manager = Manager()?.forLevelChange(actor, cls.id, 1);
  await runAdvancement(manager, () => cls.update({ "system.levels": (cls.system.levels ?? 0) + 1 }));
}

/** Add another class (multiclassing) at level 1. */
export async function addClass(actor, uuid) {
  const source = await fromUuid(uuid);
  if ( !source ) return;
  const itemData = source.toObject();
  delete itemData._id;
  foundry.utils.setProperty(itemData, "_stats.compendiumSource", source.uuid);
  foundry.utils.setProperty(itemData, "system.levels", 1);
  const manager = Manager()?.forNewItem(actor, itemData);
  await runAdvancement(manager, () => actor.createEmbeddedDocuments("Item", [itemData]));
}

async function classIndex() {
  const entries = [];
  for ( const item of game.items ) {
    if ( (item.type === "class") && item.testUserPermission(game.user, "OBSERVER") ) {
      entries.push({ uuid: item.uuid, name: item.name, img: item.img, source: game.i18n.localize("DOCUMENT.Items"), rank: 0 });
    }
  }
  for ( const pack of game.packs ) {
    if ( (pack.documentName !== "Item") || !pack.visible ) continue;
    try {
      const index = await pack.getIndex({ fields: ["type", "img"] });
      for ( const e of index ) {
        if ( e.type === "class" ) entries.push({ uuid: e.uuid ?? `Compendium.${pack.collection}.Item.${e._id}`, name: e.name, img: e.img,
          source: pack.title, rank: pack.metadata.packageType === "system" ? 2 : 1 });
      }
    } catch(err) { /* ignore */ }
  }
  return entries.sort((a, b) => (a.rank - b.rank) || a.name.localeCompare(b.name));
}

/** The level-up panel: +1 level for each class, or add a new class. */
export function openLevelUp(actor, { run }) {
  const classes = Object.values(actor.classes ?? {}).sort((a, b) => (b.system.levels ?? 0) - (a.system.levels ?? 0));
  const total = actor.system.details?.level ?? 0;
  const xp = actor.system.details?.xp ?? {};
  const ready = Number.isFinite(xp.max) && (xp.value >= xp.max);
  const rows = classes.map(c => `<li class="mcs-level-row">
      <img src="${esc(c.img)}" alt="">
      <span class="mcs-level-name"><strong>${esc(c.name)}</strong><small>${esc(t("Level.Level"))} ${esc(c.system.levels)}${c.subclass ? ` · ${esc(c.subclass.name)}` : ""}</small></span>
      <button type="button" class="mcs-btn mcs-btn-primary" data-level-up="${c.id}" ${total >= 20 ? "disabled" : ""}><i class="fa-solid fa-arrow-up"></i> ${esc(t("Level.Up"))}</button>
    </li>`).join("");
  openModal({
    title: t("Level.Title"),
    cssClass: "mcs-level-modal",
    content: `
      <p class="mcs-hint">${esc(t("Level.Total"))}: <strong>${esc(total)}</strong>
        ${ready ? ` · <span class="mcs-level-ready">${esc(t("Level.Ready"))}</span>` : ""}</p>
      ${classes.length ? `<ul class="mcs-level-list">${rows}</ul>` : `<p class="mcs-empty">${esc(t("Level.NoClass"))}</p>`}
      <details class="mcs-level-add" ${classes.length ? "" : "open"}>
        <summary>${esc(t(classes.length ? "Level.Multiclass" : "Level.AddClass"))}</summary>
        <input type="search" class="mcs-add-search" placeholder="${esc(t("Add.Search"))}" autocomplete="off">
        <ul class="mcs-add-results"><li class="mcs-empty">…</li></ul>
      </details>
      <p class="mcs-hint">${esc(t("Level.Hint"))}</p>`,
    onRender: el => {
      el.querySelectorAll("[data-level-up]").forEach(b => b.addEventListener("click", async () => {
        const cls = actor.items.get(b.dataset.levelUp);
        if ( !cls ) return;
        closeModal();
        await run(() => levelUpClass(actor, cls));
      }));
      const search = el.querySelector(".mcs-add-search");
      const results = el.querySelector(".mcs-add-results");
      let index = null;
      const refresh = async () => {
        index ??= await classIndex();
        const q = search.value.trim().toLowerCase();
        const have = new Set(classes.map(c => c.identifier ?? c.system.identifier));
        const list = index.filter(e => !q || e.name.toLowerCase().includes(q)).slice(0, 50);
        results.innerHTML = list.length ? list.map(e => `<li><button type="button" class="mcs-add-result" data-uuid="${esc(e.uuid)}">
            <img src="${esc(e.img)}" alt=""><span class="mcs-add-name">${esc(e.name)}</span><small>${esc(e.source)}</small>
            <i class="fa-solid fa-plus"></i></button></li>`).join("")
          : `<li class="mcs-empty">${esc(t("Add.NothingFound"))}</li>`;
      };
      el.querySelector(".mcs-level-add").addEventListener("toggle", refresh, { once: true });
      if ( !classes.length ) refresh();
      search.addEventListener("input", () => refresh());
      results.addEventListener("click", async ev => {
        const btn = ev.target.closest("[data-uuid]");
        if ( !btn ) return;
        closeModal();
        await run(() => addClass(actor, btn.dataset.uuid));
      });
    }
  });
}

/* -------------------------------------------- */
/*  Images                                      */
/* -------------------------------------------- */

const UPLOAD_QUERY = `${MODULE_ID}.uploadImage`;
const uploadDir = () => `worlds/${game.world.id}/mcs-uploads`;
const TARGETS = {
  portrait: { size: 1000, field: "img" },
  token: { size: 512, field: "prototypeToken.texture.src" }
};

function canUpload() {
  return game.user.isGM || game.user.can("FILES_UPLOAD");
}

/** Shrink a picked image (phone photos are huge) and encode it as WebP, keeping transparency. */
async function prepareImage(file, maxSize) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  let dataUrl = canvas.toDataURL("image/webp", 0.85);
  // Safari before 17 can't encode WebP and returns PNG instead: use JPEG for photos then
  if ( !dataUrl.startsWith("data:image/webp") ) dataUrl = canvas.toDataURL("image/png");
  if ( dataUrl.length > 2_500_000 ) dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return dataUrl;
}

function dataUrlToFile(dataUrl, name) {
  const [head, body] = dataUrl.split(",");
  const type = head.match(/data:(image\/(?:webp|png|jpeg));base64/)?.[1];
  if ( !type ) throw new Error("Unsupported image");
  const bytes = Uint8Array.from(atob(body), c => c.charCodeAt(0));
  const ext = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" }[type];
  return new File([bytes], `${name}.${ext}`, { type });
}

/** Upload to the user data folder and point the actor (and its tokens) at the new image. Runs on a client allowed to upload. */
async function storeImage(actor, target, dataUrl) {
  const config = TARGETS[target];
  if ( !config ) throw new Error("Unknown target");
  const FP = foundry.applications.apps.FilePicker.implementation;
  const dir = `${uploadDir()}/${actor.id}`;
  for ( const path of [uploadDir(), dir] ) {
    try { await FP.createDirectory("data", path); } catch(err) { /* exists already */ }
  }
  const file = dataUrlToFile(dataUrl, `${target}-${Date.now()}`);
  const result = await FP.upload("data", dir, file, {}, { notify: false });
  const path = result?.path;
  if ( !path ) throw new Error(result?.message ?? "Upload failed");
  await actor.update({ [config.field]: path });
  if ( target === "token" ) {
    // Tokens already placed on scenes keep their own image: update them too
    for ( const token of actor.getActiveTokens(false, true) ) {
      if ( token.isOwner ) await token.update({ "texture.src": path });
    }
  }
  return path;
}

/** Register on every client: players without upload permission send the image to the GM's client. */
export function registerImageQuery() {
  CONFIG.queries ??= {};
  CONFIG.queries[UPLOAD_QUERY] = async data => {
    if ( !game.user.isGM || (game.users.activeGM !== game.user) ) return null;
    const user = game.users.get(data?.userId);
    const actor = game.actors.get(data?.actorId);
    if ( !user || !actor || !actor.testUserPermission(user, "OWNER") ) throw new Error("Not allowed");
    if ( !(data.target in TARGETS) ) throw new Error("Unknown target");
    if ( (typeof data.dataUrl !== "string") || (data.dataUrl.length > 4_000_000) ) throw new Error("Image too large");
    return storeImage(actor, data.target, data.dataUrl);
  };
}

async function uploadImage(actor, target, file) {
  const dataUrl = await prepareImage(file, TARGETS[target].size);
  if ( canUpload() ) return storeImage(actor, target, dataUrl);
  const gm = game.users.activeGM;
  if ( !gm ) throw new Error(t("Images.NeedGM"));
  return gm.query(UPLOAD_QUERY, { userId: game.user.id, actorId: actor.id, target, dataUrl }, { timeout: 60000 });
}

/** The image panel: portrait and token image, each with a picker. */
export function openImages(actor) {
  const tokenSrc = actor.prototypeToken?.texture?.src ?? actor.img;
  const box = (target, src) => `<div class="mcs-image-box" data-target="${target}">
      <span class="mcs-field-label">${esc(t(`Images.${target}`))}</span>
      <img class="mcs-image-preview ${target === "token" ? "round" : ""}" src="${esc(src)}" alt="">
      <label class="mcs-btn mcs-btn-primary mcs-image-pick">
        <i class="fa-solid fa-image"></i> ${esc(t("Images.Choose"))}
        <input type="file" accept="image/*" hidden>
      </label>
      <span class="mcs-image-status"></span>
    </div>`;
  openModal({
    title: t("Images.Title"),
    cssClass: "mcs-images-modal",
    content: `<div class="mcs-image-grid">${box("portrait", actor.img)}${box("token", tokenSrc)}</div>
      <p class="mcs-hint">${esc(t(canUpload() ? "Images.Hint" : "Images.HintGM"))}</p>`,
    onRender: el => {
      el.querySelectorAll(".mcs-image-box").forEach(boxEl => {
        const input = boxEl.querySelector("input[type=file]");
        const status = boxEl.querySelector(".mcs-image-status");
        const preview = boxEl.querySelector("img");
        input.addEventListener("change", async () => {
          const file = input.files?.[0];
          if ( !file ) return;
          const target = boxEl.dataset.target;
          status.textContent = t("Images.Uploading");
          boxEl.classList.add("busy");
          try {
            const path = await uploadImage(actor, target, file);
            if ( path ) preview.src = `${path}?v=${Date.now()}`;
            status.textContent = t("Images.Saved");
          } catch(err) {
            console.error(err);
            status.textContent = "";
            toast(esc(err.message ?? String(err)), "error", 6000);
          } finally {
            boxEl.classList.remove("busy");
            input.value = "";
          }
        });
      });
    }
  });
}
