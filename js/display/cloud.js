// @ts-check
/**
 * Die Punktwolke des Hauses: Das Haus SETZT SICH ZUSAMMEN.
 * Am Anfang schweben alle Punkte als formloser Schwarm ueber dem Haus.
 * Jede Antwort holt Punkte ihrer Raeume (und ein wenig ueberall) an ihren Platz.
 * Ab dem Dessert kommt der Rest herunter, am Ende ist das ganze Haus da.
 * Dazu: Atmen, Aufleuchten und das Verwandeln in die echten Scans.
 *
 * Jeder Punkt hat zwei Positionen: abstrakt (Grundriss) und echt (Scan).
 * Pro Raum gibt es einen Regler 0..1 ("echt"). Steigt er, fliegen die Punkte
 * des Raums wirbelnd an ihre echte Stelle und bekommen die Helligkeit der
 * Scan Textur.
 *
 * Parallelitaet: Jede Antwort bekommt eigene Punkte (eigene Startzeit je Punkt)
 * und einen eigenen Leucht Platz. Kein globaler "Animation laeuft" Zustand.
 *
 * Rekonstruktion: Welche Punkte schon an ihrem Platz sind, haengt nur von den
 * gespeicherten Interpretationen ab (wiederholbarer Zufall, gespeicherte
 * Reihenfolge). Nach einem Reload entsteht exakt dieselbe Zersetzung.
 */
import * as THREE from 'three';
import { rng } from './random.js';

/** @typedef {import('./house.js').HouseCloudData} HouseCloudData */
/** @typedef {import('../../../types/nachgeschmack').Interpretation} Interpretation */
/** @typedef {import('../../../types/nachgeschmack').Content} Content */

const GLOW_SLOTS = 12;
const MAX_ROOMS = 24;
const NEVER = -1e6;

const vertex = /* glsl */`
  uniform float uTime, uSize, uPixelRatio, uVis, uBreath, uRise, uGlowDur, uFogNear, uFogFar, uCollectY, uCollectR;
  uniform float uGlowRoom[${GLOW_SLOTS}];
  uniform float uGlowStart[${GLOW_SLOTS}];
  uniform float uReal[${MAX_ROOMS}];
  attribute vec3 aReal;
  attribute float aRoom, aSeed, aEvent, aSwarm, aHeight, aLum;
  varying float vAlpha;
  void main() {
    float s = aSeed * 6.2831;
    // abstrakt -> echt, jeder Punkt etwas versetzt
    float rv = uReal[int(aRoom + .5)];
    float k = clamp(rv * 1.7 - aSeed * .7, 0.0, 1.0);
    k = k * k * (3.0 - 2.0 * k);
    vec3 p = mix(position, aReal, k);
    float mid = sin(3.14159 * k);
    p += vec3(sin(s * 3.0 + uTime * .7), cos(s * 5.0 + uTime * .5) * .5 + .7, cos(s * 4.0 + uTime * .6)) * mid * (.5 + aSeed * 1.6);
    // sehr langsames Atmen und Flimmern (echte Raeume ruhiger)
    p += vec3(sin(uTime * .13 + s + p.z * .3), sin(uTime * .09 + s * 1.7 + p.x * .2) * .6, cos(uTime * .11 + s * 2.3 + p.x * .25)) * .03 * uBreath * (1.0 - .7 * k);
    float alpha = mix(.4 + .25 * fract(aSeed * 13.7), .1 + pow(aLum, .85) * 1.05, k);
    alpha *= 1.0 + mid * .8;
    float size = mix(1.0, .8, k);
    float te = uTime - aEvent;
    // Schwarm: formlos, langsam kreisend, ueber und um das Haus
    float h1 = fract(sin(aSeed * 127.1 + 11.3) * 43758.5453);
    float h2 = fract(sin(aSeed * 269.5 + 3.7) * 24634.6345);
    float h3 = fract(sin(aSeed * 419.2 + 7.1) * 37281.2241);
    float ca = h1 * 6.2831 + uTime * (.01 + .015 * h3);
    float cr = uCollectR * pow(h2, .7);
    // Klumpen: Dichte schwankt mit der Richtung, Hoehe unregelmaessig
    float lump = .55 + .45 * sin(ca * 3.0 + h3 * 2.0) * sin(ca * 5.0 - 1.3);
    cr *= mix(.6, 1.0, lump);
    vec3 C = vec3(cos(ca) * cr, uCollectY + (h3 - .5) * 6.0 * (1.0 - .6 * cr / uCollectR), sin(ca) * cr);
    C += vec3(sin(uTime * .07 + h2 * 20.0), sin(uTime * .11 + h1 * 17.0) * .6, cos(uTime * .09 + h3 * 23.0)) * (.6 + 1.2 * h1);
    float cAlpha = (.14 + .4 * fract(aSeed * 17.9)) * (.7 + .3 * sin(uTime * (1.0 + 2.0 * fract(aSeed * 7.1)) + s));
    if (aSwarm > .5) {
      p = C; alpha = cAlpha; size = 1.5;
    } else if (te >= 0.0 && te < uRise) {
      // herabsinken an den eigenen Platz, mit einem Wirbel unterwegs
      float q = te / uRise;
      float m = q * q * (3.0 - 2.0 * q);
      float arc = sin(3.14159 * m);
      p = mix(C, p, m) + vec3(sin(s + te * .5) * 2.0, aHeight * .25, cos(s * 1.3 + te * .45) * 2.0) * arc;
      alpha = mix(cAlpha, alpha, m) + arc * .5 * (.65 + .35 * sin(te * 6.0 + s));
      size = mix(1.5, size, m) + arc * .8;
    }
    float glow = 0.0;
    for (int i = 0; i < ${GLOW_SLOTS}; i++) {
      if (abs(aRoom - uGlowRoom[i]) < .5) {
        float g = uTime - uGlowStart[i];
        if (g >= 0.0 && g < uGlowDur) glow = max(glow, g < .4 ? g / .4 : exp(-(g - .4) * 3.5 / uGlowDur));
      }
    }
    alpha = min(1.2, alpha + glow * .8 * (1.0 - aSwarm));
    size *= 1.0 + glow * 1.0;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dist = -mv.z;
    alpha *= mix(1.0, .25, smoothstep(uFogNear, uFogFar, dist));   // Tiefe: hinten verschwindet das Haus im Dunkel
    alpha *= smoothstep(.5, 3.2, dist);                             // nichts klebt direkt vor der Kamera (in kleinen Raeumen wichtig)
    vAlpha = alpha * uVis;
    gl_Position = projectionMatrix * mv;
    gl_PointSize = vAlpha < .003 ? 0.0 : min(uSize * size * uPixelRatio * (38.0 / dist), 6.0 * uPixelRatio);
  }`;

const fragment = /* glsl */`
  varying float vAlpha;
  void main() {
    vec2 d = gl_PointCoord - .5;
    float r = dot(d, d);
    if (r > .25) discard;
    gl_FragColor = vec4(vec3(1.0), vAlpha * (1.0 - r * 3.2));
  }`;

export class HouseCloud {
  /** @param {HouseCloudData} data @param {Content} content */
  constructor(data, content) {
    this.data = data;
    this.content = content;
    const bs = content.einstellungen.build;
    /** Haus setzt sich erst mit den Antworten zusammen (sonst von Anfang an ganz da) */
    this.buildOn = !!(bs && bs.on);
    const n = data.room.length;
    this.count = n;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('aReal', new THREE.BufferAttribute(data.real, 3));
    geo.setAttribute('aLum', new THREE.BufferAttribute(data.lum, 1));
    geo.setAttribute('aRoom', new THREE.BufferAttribute(data.room, 1));
    const seed = new Float32Array(n), height = new Float32Array(n);
    const R = rng(7);
    for (let i = 0; i < n; i++) { seed[i] = R(); height[i] = 3 + Math.pow(R(), 1.5) * 13; }
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geo.setAttribute('aHeight', new THREE.BufferAttribute(height, 1));
    this.event = new Float32Array(n).fill(NEVER);
    this.lost = new Float32Array(n).fill(this.buildOn ? 1 : 0); // 1 = noch im Schwarm
    this.eventAttr = new THREE.BufferAttribute(this.event, 1);
    this.lostAttr = new THREE.BufferAttribute(this.lost, 1);
    this.eventAttr.setUsage(THREE.DynamicDrawUsage);
    this.lostAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aEvent', this.eventAttr);
    geo.setAttribute('aSwarm', this.lostAttr);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 500);

    /** @type {number[][]} Punkt Indizes je Raum */
    this.byRoom = data.roomIds.map(() => []);
    for (let i = 0; i < n; i++) this.byRoom[data.room[i]].push(i);
    this.lostCount = this.buildOn ? n : 0; // Punkte noch im Schwarm
    this.completed = false;
    this.applied = new Set();
    this.glowCursor = 0;
    /** Regler "echt" je Raum: aktueller Wert und bis wann er oben bleibt */
    this.realNow = new Array(MAX_ROOMS).fill(0);
    this.realUntil = new Array(MAX_ROOMS).fill(NEVER);
    this.realHold = new Array(MAX_ROOMS).fill(false);
    /** am Ende: alle Raeume in ihrer echten Form */
    this.allReal = false;

    const a = content.einstellungen.answer;
    const fog = content.einstellungen.display.fog || [18, 70];
    this.material = new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: fragment, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 }, uSize: { value: content.einstellungen.display.pointSize }, uPixelRatio: { value: Math.min(devicePixelRatio, 2) },
        uVis: { value: 1 }, uBreath: { value: content.einstellungen.display.breath },
        uCollectY: { value: data.bounds.max.y + 9 },
        uCollectR: { value: Math.max(4, Math.max(data.bounds.max.x - data.bounds.min.x, data.bounds.max.z - data.bounds.min.z) * 0.4) },
        uRise: { value: a.riseMs / 1000 }, uGlowDur: { value: a.glowMs / 1000 },
        uFogNear: { value: fog[0] }, uFogFar: { value: fog[1] },
        uGlowRoom: { value: new Array(GLOW_SLOTS).fill(-10) }, uGlowStart: { value: new Array(GLOW_SLOTS).fill(NEVER) },
        uReal: { value: this.realNow },
      },
    });
    this.points = new THREE.Points(geo, this.material);

    // Geisterbild: das ganze Haus von Anfang an ganz schwach sichtbar (jeder 3. Punkt, abstrakte Form).
    // Je mehr sich das Haus zusammensetzt, desto mehr tritt es zurueck.
    const step = 3, gn = Math.floor(n / step), gp = new Float32Array(gn * 3), gs = new Float32Array(gn);
    for (let i = 0; i < gn; i++) { const k = i * step; gp.set(data.positions.subarray(k * 3, k * 3 + 3), i * 3); gs[i] = seed[k]; }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.BufferAttribute(gp, 3));
    gg.setAttribute('aSeed', new THREE.BufferAttribute(gs, 1));
    gg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 500);
    const b = content.einstellungen.build;
    this.ghostLevel = b && b.ghost != null ? b.ghost : 0.7;
    this.ghostMaterial = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uA: { value: 0 }, uTime: { value: 0 }, uPixelRatio: { value: Math.min(devicePixelRatio, 2) },
        uFogNear: { value: fog[0] }, uFogFar: { value: fog[1] } },
      vertexShader: `uniform float uA, uTime, uPixelRatio, uFogNear, uFogFar; attribute float aSeed; varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0); float d = -mv.z;
          vA = uA * (.55 + .45 * sin(uTime * .4 + aSeed * 40.0)) * mix(1.0, .3, smoothstep(uFogNear, uFogFar, d)) * smoothstep(.3, 1.5, d);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = vA < .002 ? 0.0 : min(1.8 * uPixelRatio * (38.0 / d), 5.0 * uPixelRatio);
        }`,
      fragmentShader: `varying float vA; void main() { vec2 q = gl_PointCoord - .5; float r = dot(q, q); if (r > .25) discard;
        gl_FragColor = vec4(vec3(.75, .8, .9), vA * (1.0 - r * 3.2)); }`,
    });
    this.ghost = new THREE.Points(gg, this.ghostMaterial);
    this.points.frustumCulled = false;
  }

  /** Raum Indizes einer Interpretation (unbekannte Raeume: wiederholbarer Ersatz). @param {Interpretation} it */
  roomsOf(it) {
    const ids = this.data.roomIds;
    const out = it.rooms.map((r) => ids.indexOf(r)).filter((x) => x >= 0);
    if (!out.length) out.push(it.id % ids.length);
    return out;
  }

  /**
   * Interpretation einrechnen.
   * @param {Interpretation} it
   * @param {number | null} animateAt  Startzeit der Animation (Sekunden) oder null = nur Zustand
   */
  apply(it, animateAt) {
    if (this.applied.has(it.id)) return;
    this.applied.add(it.id);
    const b = this.content.einstellungen.build || { perAnswer: 0.4, everywhere: 0.04, perClosing: 0.5 };
    const share = it.kind === 'closing' ? b.perClosing : b.perAnswer;
    const R = rng(it.id * 7919 + 13);
    const rooms = this.roomsOf(it);
    /** @type {number[]} */ const placed = [];
    for (let ri = 0; ri < this.byRoom.length; ri++) {
      const p = rooms.includes(ri) ? share : b.everywhere;
      for (const i of this.byRoom[ri]) if (this.lost[i] > 0.5 && R() < p) { this.lost[i] = 0; this.lostCount--; placed.push(i); }
    }
    const V = rng(it.id * 31 + 5);
    // Herabsinken ueber einige Sekunden verteilt; ohne Animation sofort am Platz
    for (const i of placed) this.event[i] = animateAt === null ? NEVER : animateAt + 0.4 + Math.pow(V(), 1.4) * 6.0;
    if (animateAt !== null) for (const ri of rooms) this.glow(ri, animateAt + 3);
    this.eventAttr.needsUpdate = true;
    this.lostAttr.needsUpdate = true;
  }

  /** @param {number} roomIndex @param {number} at */
  glow(roomIndex, at) {
    const u = this.material.uniforms;
    const k = this.glowCursor++ % GLOW_SLOTS;
    u.uGlowRoom.value[k] = roomIndex;
    u.uGlowStart.value[k] = at;
  }

  /** Raum zeigt seine echte Form bis `until` (Sekunden). @param {number} roomIndex @param {number} until */
  reveal(roomIndex, until) {
    if (!this.data.hasScans || roomIndex >= MAX_ROOMS) return;
    this.realUntil[roomIndex] = Math.max(this.realUntil[roomIndex], until);
  }

  /** Raum dauerhaft echt halten (z. B. waehrend die Kamera darin ist). @param {number} roomIndex @param {boolean} on */
  hold(roomIndex, on) { if (roomIndex < MAX_ROOMS) this.realHold[roomIndex] = on && this.data.hasScans; }

  /** Alles zuruecksetzen und aus einer Liste neu aufbauen (Reload, Resync). @param {Interpretation[]} list */
  rebuild(list) {
    this.event.fill(NEVER); this.lost.fill(this.buildOn ? 1 : 0); this.lostCount = this.buildOn ? this.count : 0; this.applied.clear(); this.completed = false;
    const u = this.material.uniforms;
    u.uGlowRoom.value.fill(-10); u.uGlowStart.value.fill(NEVER);
    this.realUntil.fill(NEVER);
    for (const it of [...list].sort((a, b) => a.id - b.id)) this.apply(it, null);
  }

  /**
   * Alle restlichen Punkte kommen herunter: das ganze Haus ist da.
   * @param {number | null} animateAt  Startzeit oder null = sofort
   */
  complete(animateAt) {
    if (this.completed) return;
    this.completed = true;
    const V = rng(424242);
    for (let i = 0; i < this.count; i++) {
      if (this.lost[i] < 0.5) continue;
      this.lost[i] = 0;
      this.event[i] = animateAt === null ? NEVER : animateAt + Math.pow(V(), 0.8) * 22;
    }
    this.lostCount = 0;
    this.eventAttr.needsUpdate = true;
    this.lostAttr.needsUpdate = true;
  }

  /**
   * Punktgroesse an die Bildhoehe anpassen: bei 1200 Pixel Hoehe (Beamer) unveraendert,
   * in kleineren Vorschau-Fenstern kleiner, damit das Bild gleich aussieht.
   * @param {number} cssHeight
   */
  setViewHeight(cssHeight) {
    const s = Math.min(devicePixelRatio, 2) * Math.max(0.3, Math.min(1.5, cssHeight / 1200));
    this.material.uniforms.uPixelRatio.value = s;
    this.ghostMaterial.uniforms.uPixelRatio.value = s;
  }

  /** Anteil des Hauses, der schon da ist (0..1). */
  get built() { return 1 - this.lostCount / this.count; }

  /** @param {number} t Sekunden @param {number} dt @param {number} vis 0..1 */
  update(t, dt, vis) {
    for (let r = 0; r < this.data.roomIds.length && r < MAX_ROOMS; r++) {
      const target = this.allReal || this.realHold[r] || t < this.realUntil[r] ? 1 : 0;
      const speed = target > this.realNow[r] ? 0.32 : 0.2; // ca. 3 s hin, 5 s zurueck
      this.realNow[r] += Math.sign(target - this.realNow[r]) * Math.min(Math.abs(target - this.realNow[r]), dt * speed);
    }
    this.material.uniforms.uTime.value = t;
    this.material.uniforms.uVis.value = vis;
    this.ghostMaterial.uniforms.uTime.value = t;
    this.ghostMaterial.uniforms.uA.value = this.buildOn ? this.ghostLevel * vis * (1 - 0.75 * this.built) : 0;
  }
}
