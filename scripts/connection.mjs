import { t, esc } from "./constants.mjs";

/**
 * Keep the sheet on screen when the connection drops (screen lock, switching apps, bad Wi-Fi).
 *
 * Foundry core only retries for about five seconds and then navigates to its "Critical Failure"
 * page. In sheet mode we keep retrying forever, show a small offline banner and block edits
 * (they could not be saved). Once the connection is back, the page reloads to fetch fresh data.
 */
export class ConnectionGuard {
  static #offline = false;
  static #offlineSince = 0;
  static #banner = null;
  static #reloadTimer = null;

  /** Messages from core about the connection, replaced by the banner. */
  static CORE_MESSAGES = ["lost connection to the server", "Server connection lost", "Server connection re-established"];

  static install() {
    const socket = game.socket;
    const manager = socket?.io;
    if ( !manager ) return;

    // Retry forever instead of giving up after ~5 s and leaving the page.
    manager.reconnectionAttempts(Infinity);
    manager.reconnectionDelay(1000);
    manager.reconnectionDelayMax(5000);
    manager.off("reconnect_failed");
    // Core reloads on "reconnect" after a long break; we handle that ourselves below.
    manager.off("reconnect");

    socket.on("disconnect", () => this.#setOffline(true));
    socket.on("connect", () => this.#setOffline(false));

    // Phones freeze the page while locked. When it is shown again, check the connection at once.
    document.addEventListener("visibilitychange", () => {
      if ( document.visibilityState !== "visible" ) return;
      if ( !socket.connected ) {
        this.#setOffline(true);
        try { socket.connect(); } catch(err) { /* keep retrying */ }
      }
      else if ( this.#reloadPending ) this.#scheduleReload();
    });
    window.addEventListener("online", () => { if ( !socket.connected ) socket.connect(); });
  }

  static isCoreConnectionMessage(text) {
    return this.CORE_MESSAGES.some(m => text.includes(m));
  }

  static #reloadPending = false;

  static #setOffline(offline) {
    if ( offline ) {
      if ( !this.#offline ) this.#offlineSince = Date.now();
      this.#offline = true;
      clearTimeout(this.#reloadTimer);
      document.body.classList.add("mcs-offline");
      this.#showBanner("offline");
      return;
    }
    if ( !this.#offline ) return;
    this.#offline = false;
    document.body.classList.remove("mcs-offline");
    // A short drop loses nothing worth a reload. After a longer break the data may be stale.
    if ( (Date.now() - this.#offlineSince) < 5000 ) return this.#hideBanner();
    this.#reloadPending = true;
    this.#showBanner("back");
    if ( document.visibilityState === "visible" ) this.#scheduleReload();
  }

  static #scheduleReload() {
    clearTimeout(this.#reloadTimer);
    this.#reloadTimer = setTimeout(() => {
      // Do not throw away what the player is typing
      const active = document.activeElement;
      if ( active?.matches?.("input, textarea, select, [contenteditable]") ) {
        active.addEventListener("blur", () => this.#scheduleReload(), { once: true });
        return;
      }
      if ( !this.#offline ) window.location.reload();
    }, 1500);
  }

  static #showBanner(state) {
    if ( !this.#banner ) {
      this.#banner = document.createElement("div");
      this.#banner.id = "mcs-offline";
      this.#banner.addEventListener("click", ev => {
        if ( ev.target.closest("[data-reload]") ) window.location.reload();
      });
      document.body.append(this.#banner);
    }
    this.#banner.className = `mcs-offline-${state}`;
    this.#banner.innerHTML = state === "offline"
      ? `<i class="fa-solid fa-wifi"></i> <span>${esc(t("Offline.Lost"))}</span>`
      : `<i class="fa-solid fa-rotate"></i> <span>${esc(t("Offline.Back"))}</span>
         <button type="button" data-reload>${esc(t("Offline.Refresh"))}</button>`;
  }

  static #hideBanner() {
    this.#banner?.remove();
    this.#banner = null;
  }
}
