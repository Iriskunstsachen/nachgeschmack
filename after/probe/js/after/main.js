// @ts-check
/**
 * Oeffentliche Nachseite eines Abends (/after/<session>), Ziel des QR Codes auf der Rechnung.
 * Ein ruhiges, dunkles Nacharchiv (Zusatzbriefing QR Website, Reihenfolge nach Iris 28.11.):
 *   1. Punktwolke des Hauses, kurz hineingezoomt, zerfaellt dabei in Punkte (etwa 4,5 s)
 *   2. gleich darunter der freiwillige Beitrag mit QR Code zum Ueberweisen
 *   3. weiter unten: die drei Tische (Wuerfel-Videos und Saetze)
 *   4. der gesprochene Endtext, begleitet von Dokumentfotos
 *   5. die originale Speisekarte, Dank
 * Keine Meta-Formel, keine Aufloesung einzelner Proben, kein richtig/falsch.
 * Liest vom laufenden Server (/api/after/..) oder aus eingebetteten Daten (statischer Export).
 */
import { esc } from '../core/util.js';

const main = /** @type {HTMLElement} */ (document.getElementById('main'));
/** Lautsprecher-Symbole fuer den Ton des Trailers (durchgestrichen = stumm) */
const SPK = '<path d="M3 9h4l5-4v14l-5-4H3z" fill="currentColor" stroke="none"/>';
const ICON_OFF = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">${SPK}<path d="M16 9l5 6M21 9l-5 6"/></svg>`;
const ICON_ON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">${SPK}<path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>`;
const id = location.pathname.split('/').filter(Boolean).pop() || '';
/** Pfade: im statischen Export liegen die Dateien neben der Seite (ohne fuehrenden Schrägstrich) */
const base = /** @type {any} */ (window).NG_AFTER_DATA ? '' : '/';
const url = (/** @type {string} */ src) => (src.startsWith('/') ? base + src.slice(1) : src);

async function load() {
  const embedded = /** @type {any} */ (window).NG_AFTER_DATA;
  if (embedded) return embedded;
  const res = await fetch(`/api/after/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('not found');
  return res.json();
}

/** @param {any} s eine Tischgeschichte */
function tableBlock(s) {
  const vids = (s.traces || []).map((/** @type {any} */ v) => `
      <figure class="trace">
        <video src="${esc(url(v.src))}" muted loop playsinline preload="metadata"></video>
        <figcaption>${esc(v.label)}</figcaption>
      </figure>`).join('');
  return `
    <section class="table-story">
      <div class="k">TISCH ${s.table}</div>
      ${vids ? `<div class="traces">${vids}</div>` : ''}
      <div class="sentences">
        ${s.sentences.length ? s.sentences.map((/** @type {string} */ x) => `<p>${esc(x)}</p>`).join('') : '<p class="meta">Keine Sätze gespeichert.</p>'}
      </div>
    </section>`;
}

/** Endtext; Dokumentfotos begleiten die Zeilen, zu denen sie gehoeren. @param {any[]} lines */
function narration(lines) {
  return lines.map((l) => {
    const doc = l.document && l.document.src ? `
      <figure class="doc"><img src="${esc(url(l.document.src))}" alt="${esc(l.document.label || '')}" loading="lazy">
      ${l.document.label ? `<figcaption>${esc(l.document.label)}</figcaption>` : ''}</figure>` : '';
    return `<p class="${l.emphasis ? 'em' : ''}">${esc(l.text)}</p>${doc}`;
  }).join('');
}

/** @param {any} d */
function render(d) {
  const p = d.page;
  // Datum fest aus nachseite.json ("date"), sonst das Datum, an dem der Abend angelegt wurde
  const date = p.date || new Date(d.session.createdAt).toLocaleDateString('de-AT', { day: 'numeric', month: 'long', year: 'numeric' });
  const bank = p.donation.bank || {};
  const menu = p.menu || {};
  document.title = `${p.title} · ${date}`;
  /** @type {HTMLElement} */ (document.getElementById('date')).textContent = date;
  const qr = d.donationQr
    ? `<figure class="qr"><div class="qr-code">${d.donationQr}</div>
        <figcaption>Mit der Banking-App scannen: Empfänger, IBAN und Verwendungszweck sind schon ausgefüllt, den Betrag wählt ihr selbst.</figcaption></figure>`
    : '<div class="qr-empty">QR Code zum Überweisen erscheint hier, sobald die echte IBAN eingetragen ist</div>';
  main.innerHTML = `
    <section class="donation" id="donation">
      <h2>${esc(p.donation.heading)}</h2>
      <p>${esc(p.donation.text)}</p>
      ${qr}
      <dl>
        <dt>Empfänger</dt><dd>${esc(bank.recipient)}</dd>
        <dt>IBAN</dt><dd>${esc(bank.iban)}${d.donationQr ? ' <button class="copy" type="button" data-copy="iban">kopieren</button>' : ''}</dd>
        <dt>Verwendung</dt><dd>${esc(String(bank.reference || '').replace('{session}', d.session.id))}</dd>
      </dl>
      ${p.donation.link ? `<p><a class="pay" href="${esc(p.donation.link)}" rel="noopener">BEITRAG ÜBERWEISEN</a></p>` : ''}
      <p class="meta">${esc(p.donation.cash)}</p>
    </section>

    ${p.tourVideo ? `<section class="tour"><video src="${esc(url(p.tourVideo))}" muted loop playsinline autoplay preload="auto" aria-label="Trailer NACHGESCHMACK"></video><button class="sound" type="button" aria-label="Ton an">${ICON_OFF}</button></section>` : ''}

    ${p.showStories === false ? '' : `<div class="later">
      <h2>${esc(p.storiesHeading)}</h2>
      ${d.stories.map(tableBlock).join('')}

      <h2>${esc(p.narrationHeading)}</h2>
      <div class="narr">${narration(d.narration.lines)}</div>

      <section class="menu">
        <h2>${esc(menu.heading || 'Speisekarte')}</h2>
        ${menu.src ? `<img src="${esc(url(menu.src))}" alt="Originale Speisekarte" loading="lazy">` : '<div class="menu-empty">Foto der Speisekarte folgt</div>'}
        ${menu.text ? `<p class="meta">${esc(menu.text)}</p>` : ''}
      </section>

      <p class="thanks">${esc(p.thanks)}</p>
    </div>`}`;
  const copy = main.querySelector('.copy');
  if (copy) copy.addEventListener('click', () => {
    navigator.clipboard?.writeText(String(bank.iban).replace(/\s+/g, '')).then(() => { copy.textContent = 'kopiert'; }).catch(() => {});
  });
  // Video unten: startet stumm (Handys erlauben nur so Autoplay), Antippen schaltet den Ton ein und aus
  const tv = /** @type {HTMLVideoElement | null} */ (main.querySelector('.tour video'));
  const sb = main.querySelector('.tour .sound');
  if (tv && sb) {
    const toggle = () => { tv.muted = !tv.muted; if (!tv.muted) tv.play().catch(() => {}); sb.innerHTML = tv.muted ? ICON_OFF : ICON_ON; sb.setAttribute('aria-label', tv.muted ? 'Ton an' : 'Ton aus'); };
    tv.addEventListener('click', toggle); sb.addEventListener('click', toggle);
  }
  playWhenVisible();
  startHero(d);
}

/** Videos laufen nur, wenn sie zu sehen sind (schont Akku am Handy); Loops starten versetzt. */
function playWhenVisible() {
  const vids = /** @type {HTMLVideoElement[]} */ ([...document.querySelectorAll('.trace video')]);
  vids.forEach((v) => v.addEventListener('loadedmetadata', () => { if (v.duration) v.currentTime = Math.random() * v.duration; }, { once: true }));
  if (!('IntersectionObserver' in window)) { vids.forEach((v) => v.play().catch(() => {})); return; }
  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    const v = /** @type {HTMLVideoElement} */ (e.target);
    if (e.isIntersecting) v.play().catch(() => {}); else v.pause();
  }), { rootMargin: '120px' });
  vids.forEach((v) => io.observe(v));
}

/**
 * Punktwolke oben: Haus, hineinzoomen, Zerfall. Danach verschwindet die Animation ganz
 * und der Beitrag mit dem QR Code ploppt auf. @param {any} d
 */
async function startHero(d) {
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('plan'));
  let gone = false;
  const show = () => {
    if (document.body.classList.contains('ready')) return;
    document.body.classList.add('ready');
    setTimeout(() => { gone = true; }, 2500); // nach dem Ausblenden nicht mehr zeichnen (Akku)
  };
  addEventListener('scroll', show, { once: true, passive: true });
  setTimeout(show, 6000); // falls die Punktwolke am Handy nicht laeuft
  if (!d.haus) { show(); return; }
  try {
    const { startHero: run } = await import('./hero.js');
    await run(canvas, { haus: d.haus, einstellungen: d.einstellungen }, { onDone: show, stop: () => gone });
  } catch (e) { console.warn('Punktwolke nicht geladen', e); show(); }
}

load().then(render).catch(() => {
  main.innerHTML = '<p>Dieser Abend wurde nicht gefunden.</p>';
});
