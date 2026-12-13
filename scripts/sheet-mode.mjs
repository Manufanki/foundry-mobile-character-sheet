import { MODULE_ID, getSetting, setSetting, t, esc } from "./constants.mjs";
import { openOptions, ownedCharacters, pickCharacter, rollToast, toast, closeModal } from "./ui.mjs";
import { PaperSheet } from "./paper-sheet.mjs";
import { ConnectionGuard } from "./connection.mjs";
import { CharacterWizard } from "./wizard.mjs";

/**
 * Controls the "character sheet only" mode: a full-screen page showing one character.
 */
export class SheetMode {
  /** @type {HTMLElement} */
  static root;

  /** @type {Actor|null} */
  static actor = null;

  /** @type {PaperSheet|null} */
  static paper = null;

  /** The dnd5e sheet when the default template is used. */
  static defaultSheet = null;

  static #closingDefault = false;

  static async start() {
    this.#configureViewport();
    this.#buildRoot();
    this.#hideFoundryUI();
    this.#wrapNotifications();
    this.#registerHooks();
    try { ConnectionGuard.install(); } catch(err) { console.error(err); }
    await this.selectActor();
  }

  /* -------------------------------------------- */

  /** Stop iOS from zooming in when an input gets focus. */
  static #configureViewport() {
    let meta = document.querySelector("meta[name=viewport]");
    if ( !meta ) {
      meta = document.createElement("meta");
      meta.name = "viewport";
      document.head.append(meta);
    }
    meta.content = "width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover";
  }

  static #buildRoot() {
    const root = document.createElement("div");
    root.id = "mcs-root";
    root.className = "mcs";
    document.body.append(root);
    this.root = root;

    // Floating options button (always available, also above the dnd5e sheet).
    const fab = document.createElement("button");
    fab.type = "button";
    fab.id = "mcs-fab";
    fab.className = "mcs-fab";
    fab.title = t("Options.Title");
    fab.innerHTML = `<i class="fa-solid fa-gear"></i>`;
    fab.addEventListener("click", () => this.openOptions());
    document.body.append(fab);
  }

  static #hideFoundryUI() {
    // Players without an assigned character get the user configuration window on load: not needed here.
    try {
      if ( game.user.sheet?.rendered ) game.user.sheet.close();
    } catch(err) { /* ignore */ }
    for ( const app of Object.values(ui.windows ?? {}) ) {
      if ( app?.close && (app !== this.defaultSheet) ) app.close();
    }
  }

  static #wrapNotifications() {
    const notifications = ui.notifications;
    if ( !notifications?.notify ) return;
    const original = notifications.notify;
    notifications.notify = function(message, type="info", options={}) {
      try {
        let text = String(message ?? "");
        // Foundry's "window too small" warning always appears on phones: not useful here
        if ( text.startsWith("ERROR.RESOLUTION") ) return original.call(this, message, type, options);
        // Connection messages are shown by the offline banner instead
        if ( ConnectionGuard.isCoreConnectionMessage(text) ) return original.call(this, message, type, options);
        if ( options?.localize || game.i18n.has?.(text) ) text = game.i18n.localize(text);
        const kind = type === "error" ? "error" : (type === "warning" ? "warning" : "info");
        toast(esc(text), kind, type === "error" ? 6000 : 4000);
      } catch(err) { /* ignore */ }
      return original.call(this, message, type, options);
    };
  }

  static #registerHooks() {
    const rerender = doc => {
      const actor = doc?.actor ?? doc?.parent ?? doc;
      if ( this.actor && (actor === this.actor || actor?.id === this.actor.id) ) this.paper?.requestRender();
    };
    for ( const hook of ["updateActor", "createItem", "updateItem", "deleteItem",
      "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"] ) {
      Hooks.on(hook, doc => {
        if ( hook === "updateActor" ) return rerender(doc);
        const parent = doc.parent;
        // Effects can live on items of the actor
        if ( parent?.documentName === "Item" ) return rerender(parent.parent);
        return rerender(parent);
      });
    }
    // Ownership changed: the character list may change
    Hooks.on("updateActor", (actor, changes) => {
      if ( ("ownership" in changes) && (actor.id === this.actor?.id) && !actor.isOwner ) this.selectActor({ force: true, lost: true });
    });
    Hooks.on("deleteActor", actor => {
      if ( actor.id === this.actor?.id ) this.selectActor({ force: true, lost: true });
    });

    // Roll results as toasts
    Hooks.on("createChatMessage", message => {
      const authorId = message.author?.id ?? message.user?.id ?? message.author;
      if ( authorId !== game.user.id ) return;
      if ( !message.rolls?.length ) return;
      const show = () => rollToast(message);
      // Wait for Dice So Nice, if active
      if ( game.dice3d && message._dice3danimating ) Hooks.once("diceSoNiceRollComplete", show);
      else show();
    });

    // The dnd5e sheet in the default template: keep it full screen
    Hooks.on("renderApplicationV2", app => {
      if ( app === this.defaultSheet ) return app.element?.classList.add("mcs-fullscreen");
      // Roll dialogs can be measured before all their parts are laid out, which leaves them
      // squashed. Let them size to their content once rendered.
      if ( app.hasFrame && !app.minimized ) {
        requestAnimationFrame(() => {
          try { if ( app.rendered ) app.setPosition({ height: "auto" }); } catch(err) { /* ignore */ }
        });
      }
    });
    Hooks.on("closeApplicationV2", app => {
      if ( (app === this.defaultSheet) && !this.#closingDefault ) {
        this.defaultSheet = null;
        this.#renderDefaultPlaceholder();
      }
    });
  }

  /* -------------------------------------------- */

  /**
   * Choose the character to show.
   * @param {object} [options]
   * @param {boolean} [options.force]  Show the picker even if a character was chosen before.
   */
  static async selectActor({ force=false, lost=false }={}) {
    if ( lost ) this.actor = null;
    const characters = ownedCharacters();
    let actor = null;
    const storedId = getSetting("actorId");
    if ( !force ) actor = characters.find(a => a.id === storedId) ?? null;
    if ( !actor && (characters.length === 1) ) actor = characters[0];
    if ( !actor && !force && game.user.character && characters.includes(game.user.character) ) actor = game.user.character;
    if ( !actor ) actor = await pickCharacter(characters, { dismissible: !!this.actor, currentId: this.actor?.id });
    if ( actor === "new" ) actor = await CharacterWizard.run();
    if ( !actor && this.actor ) return;  // cancelled: keep the current character
    if ( !actor ) {
      this.root.innerHTML = `<div class="mcs-empty-screen"><p>${esc(t("NoCharacters"))}</p>
        <button type="button" class="mcs-btn" data-retry>${esc(t("PickCharacter"))}</button></div>`;
      this.root.querySelector("[data-retry]").addEventListener("click", () => this.selectActor({ force: true }));
      return;
    }
    if ( actor.id !== storedId ) await setSetting("actorId", actor.id);
    this.setActor(actor);
  }

  static setActor(actor) {
    this.actor = actor;
    document.title = `${actor.name} · ${game.world.title}`;
    this.renderTemplate();
  }

  /* -------------------------------------------- */

  static async renderTemplate() {
    const template = getSetting("template");
    this.root.classList.toggle("tpl-paper", template === "paper");
    this.root.classList.toggle("tpl-dnd5e", template === "dnd5e");
    document.body.classList.toggle("mcs-tpl-dnd5e", template === "dnd5e");

    if ( template === "dnd5e" ) {
      this.paper?.destroy();
      this.paper = null;
      await this.#openDefaultSheet();
    } else {
      await this.#closeDefaultSheet();
      if ( this.paper?.actor !== this.actor ) {
        this.paper?.destroy();
        this.paper = new PaperSheet(this.actor, this.root);
      }
      this.paper.render();
    }
  }

  static async #openDefaultSheet() {
    await this.#closeDefaultSheet();
    this.#renderDefaultPlaceholder();
    const sheet = this.actor.sheet;
    this.defaultSheet = sheet;
    try {
      await sheet.render({ force: true });
      sheet.element?.classList.add("mcs-fullscreen");
    } catch(err) {
      console.error(`${MODULE_ID} | Could not open the dnd5e sheet`, err);
    }
  }

  static async #closeDefaultSheet() {
    if ( !this.defaultSheet ) return;
    this.#closingDefault = true;
    try {
      this.defaultSheet.element?.classList.remove("mcs-fullscreen");
      await this.defaultSheet.close();
    } finally {
      this.#closingDefault = false;
      this.defaultSheet = null;
    }
  }

  static #renderDefaultPlaceholder() {
    if ( getSetting("template") !== "dnd5e" ) return;
    this.root.innerHTML = `<div class="mcs-empty-screen">
      <img src="${esc(this.actor.img)}" alt="">
      <h2>${esc(this.actor.name)}</h2>
      <button type="button" class="mcs-btn mcs-btn-primary" data-open>${esc(t("OpenSheet"))}</button></div>`;
    this.root.querySelector("[data-open]").addEventListener("click", () => this.#openDefaultSheet());
  }

  /* -------------------------------------------- */

  static openOptions() {
    openOptions({
      inSheetMode: true,
      onCharacter: async action => {
        closeModal();
        if ( action === "switch" ) return this.selectActor({ force: true });
        const actor = await CharacterWizard.run();
        if ( !actor ) return;
        await setSetting("actorId", actor.id);
        this.setActor(actor);
      },
      onChange: (key) => {
        if ( key === "template" ) {
          closeModal();
          this.renderTemplate();
        } else if ( key === "actorId" ) {
          closeModal();
          const actor = game.actors.get(getSetting("actorId"));
          if ( actor ) this.setActor(actor);
        }
      }
    });
  }
}
