// @ts-check
/** Kleine gemeinsame Hilfen fuer alle Ansichten. */

/** @param {unknown} s */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] || c);
}

/** Zufaellige id (auch auf alten iPads ohne crypto.randomUUID). */
export function uid() {
  const a = new Uint8Array(12);
  (globalThis.crypto || /** @type {any} */ (window).msCrypto).getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Bleibende Geraete id pro Ansicht (fuer die Verbindungsanzeige in der Regie).
 * @param {string} view
 */
export function clientId(view) {
  const key = `ng.client.${view}`;
  try {
    let id = localStorage.getItem(key);
    if (!id) { id = `${view}-${uid().slice(0, 10)}`; localStorage.setItem(key, id); }
    return id;
  } catch { return `${view}-${uid().slice(0, 10)}`; }
}

/** @param {string} key @param {string} value */
export function saveLocal(key, value) { try { localStorage.setItem(key, value); } catch { /* privates Safari */ } }
/** @param {string} key */
export function loadLocal(key) { try { return localStorage.getItem(key); } catch { return null; } }
/** @param {string} key */
export function dropLocal(key) { try { localStorage.removeItem(key); } catch { /* egal */ } }

/** @param {string} id */
export function $(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Element #${id} fehlt`);
  return el;
}
