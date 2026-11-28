// @ts-check
/**
 * Kameraregie der Projektion.
 *
 * Uebersicht: langsame Kreisfahrt um das ganze Haus.
 * Erkundung (waehrend die Tische arbeiten): Wechsel zwischen Uebersicht und
 * Fluegen in einzelne Raeume. Die Kamera sinkt auf Augenhoehe, gleitet durch
 * den Raum und steigt wieder auf. Der Raum, in dem sie ist, zeigt dabei seine
 * echte Form (Scan). Bevorzugt werden die Raeume der aktuellen Spuren.
 */
import * as THREE from 'three';

/** @typedef {import('./house.js').HouseCloudData} HouseCloudData */

const ease = (/** @type {number} */ x) => x * x * (3 - 2 * x);
const rand = (/** @type {number} */ a, /** @type {number} */ b) => a + Math.random() * (b - a);
/** @template T @param {T[]} arr @returns {T} */
const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];

export class CameraDirector {
  /**
   * @param {THREE.PerspectiveCamera} camera @param {HouseCloudData} data
   * @param {{flights: boolean, flightMs: number, pauseMs: number, eyeHeight: number}} cfg
   */
  /** @param {Set<number>} [allowed] Raeume, durch die geflogen werden darf (z. B. nicht der Keller) */
  constructor(camera, data, cfg, allowed) {
    this.allowed = allowed || new Set(data.roomIds.map((_, i) => i));
    this.camera = camera;
    this.data = data;
    this.cfg = cfg;
    this.extent = 40;
    this.pos = new THREE.Vector3(30, 20, 30);
    this.look = new THREE.Vector3();
    /** @type {{ parts: THREE.CatmullRomCurve3[], start: number, dur: number, room: number } | null} */
    this.flight = null;
    this.nextFlightAt = 8;
    this.roomCursor = 0;
    /** @type {number} Raum, der gerade echt gehalten wird (-1 = keiner) */
    this.heldRoom = -1;
    /** @type {number} aktuelle Neigung (Rollen) der Kamera */
    this.roll = 0;
    /** @type {{phase: number, dir: number, amp: number, turn: number} | null} */
    this.sway = null;
    /** zuletzt besuchte Raeume (werden nicht gleich wiederholt) */
    /** @type {number[]} */ this.recent = [];
    /** 'orbit' (Uebersicht), 'ambient' (ruhige Fahrten waehrend des Essens), 'torch' (Taschenlampen-Rundgang) */
    this.mode = 'orbit';
    this.nextMode = 'orbit';
    /** Zeitpunkt des letzten Wechsels Uebersicht/Rundgang (fuer das Ueberblenden) */
    this.switchedAt = -1;
    /** Schwarzblende beim Wechsel: 0 = Bild, 1 = schwarz */
    this.cut = 0;
    this.cutDir = 0;
    this.cutSpeed = 1;
    /** @type {any} Zustand des Taschenlampen-Rundgangs */
    this.walk = null;
    /** wohin der Lichtkegel auf dem Bild zeigt (0..1), fuer die Nachbearbeitung */
    this.aim = new THREE.Vector2(0.5, 0.48);
    this.lastYaw = 0; this.lastPitch = 0;
    /** Lampe an (0..1), beim Betreten eines Raums geht sie erst an */
    this.lightOn = 1;
    /** @type {any} Grundriss (Raumrechtecke, Tueren) fuer den Rundgang */
    this.plan = null;
    /** @type {{curve: THREE.CatmullRomCurve3, start: number, dur: number, look0: THREE.Vector3} | null} Aufsteigen aus dem Rundgang */
    this.lift = null;
    /** @type {any} */ this.grid = null;
    /** @type {number[] | null} Bodenhoehe je Raum aus den Scans */ this.floorY = null;
    /** @type {Record<number, number>} wann zuletzt in welchem Raum (damit der Rundgang alle Raeume abdeckt) */ this.visitedAt = {};
  }

  /** @param {number} room */
  remember(room) { this.recent = [room, ...this.recent.filter((r) => r !== room)].slice(0, 2); }

  /** Raeume, durch die man gehen oder fliegen kann (gross genug, nicht Keller). */
  walkableRooms() {
    const boxes = this.data.roomBoxes;
    return boxes.map((_, i) => i).filter((i) => {
      if (boxes[i].isEmpty() || !this.allowed.has(i)) return false;
      const q = boxes[i].getSize(new THREE.Vector3());
      return Math.min(q.x, q.z) >= 3.2;
    });
  }

  /**
   * Grundriss fuer den Rundgang: Raumrechtecke und Tueren (in Weltkoordinaten).
   * @param {{ rects: ([number, number, number, number] | null)[], doors: {a: number, b: number, x: number, z: number, nx: number, nz: number, w: number}[] }} plan
   */
  setPlan(plan) { this.plan = plan; this.buildGrid(); }

  /** Raum, in dem ein Punkt liegt (bei Ueberlappung der kleinere). @param {number} x @param {number} z */
  roomAt(x, z) {
    if (!this.plan) return -1;
    let best = -1, area = Infinity;
    this.plan.rects.forEach((r, i) => {
      if (!r || x < r[0] || x > r[2] || z < r[1] || z > r[3]) return;
      const a = (r[2] - r[0]) * (r[3] - r[1]);
      if (a < area) { area = a; best = i; }
    });
    return best;
  }

  /**
   * Hindernis-Karte aus den echten Scans (einmal beim Start): Grundriss in 10 cm Feldern.
   * Ein Feld ist besetzt, wenn dort Scan zwischen Kniehoehe und Kopfhoehe ist (Moebel, Waende, Tueren).
   */
  buildGrid() {
    const groups = /** @type {any} */ (this.data).scanMeshes || [];
    if (!groups.length) { this.grid = null; return; }
    const B = this.data.bounds, C = 0.1;
    const x0 = B.min.x - 1, z0 = B.min.z - 1;
    const W = Math.ceil((B.max.x - x0 + 1) / C), H = Math.ceil((B.max.z - z0 + 1) / C);
    const v = new THREE.Vector3();
    /** @type {{pos: any, m: THREE.Matrix4, u: any}[]} */ const list = [];
    for (const g of groups) { g.updateMatrixWorld(true); g.traverse((/** @type {any} */ o) => { if (o.isMesh) list.push({ pos: o.geometry.attributes.position, m: o.matrixWorld, u: o.material && o.material.userData.clipU }); }); }
    // nur was auch zu sehen ist (innerhalb der Raumgrenze des Scans, nicht im Loch)
    const shown = (/** @type {any} */ u) => {
      if (!u) return true;
      const c = u.uClip.value, k = u.uCut.value, h = u.uHole.value;
      if (v.x < c.x || v.z < c.y || v.x > c.z || v.z > c.w) return false;
      if (v.x > k.x && v.z > k.y && v.x < k.z && v.z < k.w) return false;
      if (v.x > h.x && v.z > h.y && v.x < h.z && v.z < h.w && v.y > 0.04 && v.y < u.uHoleY.value) return false;
      return true;
    };
    const each = (/** @type {(i: number, y: number) => void} */ fn) => {
      for (const { pos, m, u } of list) for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(m);
        if (!shown(u)) continue;
        const gx = Math.floor((v.x - x0) / C), gz = Math.floor((v.z - z0) / C);
        if (gx >= 0 && gz >= 0 && gx < W && gz < H) fn(gz * W + gx, v.y);
      }
    };
    // Boden je Raum (untere 8 % der Scanpunkte im Raum), dann alles zwischen 0,3 m und 1,9 m darueber ist Hindernis
    const rooms = this.plan ? this.plan.rects : [];
    const cellRoom = new Int16Array(W * H).fill(-1);
    rooms.forEach((r, ri) => {
      if (!r) return;
      for (let z = Math.max(0, Math.floor((r[1] - z0) / C)); z < Math.min(H, Math.ceil((r[3] - z0) / C)); z++)
        for (let x = Math.max(0, Math.floor((r[0] - x0) / C)); x < Math.min(W, Math.ceil((r[2] - x0) / C)); x++) {
          const i = z * W + x, old = cellRoom[i];
          const area = (/** @type {number} */ k) => { const q = rooms[k]; return q ? (q[2] - q[0]) * (q[3] - q[1]) : Infinity; };
          if (old < 0 || area(ri) < area(old)) cellRoom[i] = ri;
        }
    });
    /** @type {number[][]} */ const ys = rooms.map(() => []);
    each((i, y) => { const r = cellRoom[i]; if (r >= 0 && Math.random() < 0.25) ys[r].push(y); });
    const fy = ys.map((l) => { if (!l.length) return 0; l.sort((p, q) => p - q); return l[Math.floor(l.length * 0.08)]; });
    this.floorY = fy;
    const occ = new Uint8Array(W * H);
    each((i, y) => { const r = cellRoom[i]; if (r < 0) return; const h = y - fy[r]; if (h > 0.3 && h < 2.1) occ[i] = 1; });
    // ausserhalb der Raeume (draussen, Keller) kann man nicht gehen
    for (let i = 0; i < W * H; i++) if (cellRoom[i] < 0) occ[i] = 1;
    // Tueren aus dem Grundriss sind immer offen (wie in VISITOR MODE): Durchgang frei machen
    for (const d of this.plan ? this.plan.doors.filter((x) => !x.open) : []) {
      const half = d.w / 2 - 0.05;
      for (let u = -half; u <= half; u += C / 2) for (let q = -0.7; q <= 0.7; q += C / 2) {
        const x = d.x + d.nz * u + d.nx * q, z = d.z + d.nx * u + d.nz * q;
        const gx = Math.floor((x - x0) / C), gz = Math.floor((z - z0) / C);
        if (gx >= 0 && gz >= 0 && gx < W && gz < H) occ[gz * W + gx] = 0;
      }
    }
    // Abstand jedes Feldes zum naechsten Hindernis (in Feldern), fuer Wege mit Abstand zu Moebeln
    const dist = new Uint16Array(W * H).fill(65535);
    /** @type {number[]} */ let front = [];
    for (let i = 0; i < W * H; i++) if (occ[i]) { dist[i] = 0; front.push(i); }
    for (let step = 1; front.length && step < 40; step++) {
      /** @type {number[]} */ const next = [];
      for (const i of front) {
        const x = i % W, z = (i - x) / W;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, zz = z + dz;
          if (xx < 0 || zz < 0 || xx >= W || zz >= H) continue;
          const j = zz * W + xx;
          if (dist[j] > step) { dist[j] = step; next.push(j); }
        }
      }
      front = next;
    }
    // Tuermitte bleibt immer begehbar (auch schmale Tueren)
    for (const d of this.plan ? this.plan.doors.filter((x) => !x.open) : []) for (let q = -1.0; q <= 1.0; q += C / 2) for (const u of [-0.05, 0, 0.05]) {
      const x = d.x + d.nz * u + d.nx * q, z = d.z + d.nx * u + d.nz * q;
      const gx = Math.floor((x - x0) / C), gz = Math.floor((z - z0) / C);
      if (gx >= 0 && gz >= 0 && gx < W && gz < H && !occ[gz * W + gx]) dist[gz * W + gx] = Math.max(dist[gz * W + gx], 4);
    }
    this.grid = { occ, dist, W, H, x0, z0, C };
  }

  /** ist dort ein Hindernis? (ausserhalb der Karte: ja) @param {number} x @param {number} z */
  blocked(x, z) {
    const g = this.grid;
    if (!g) return false;
    const gx = Math.floor((x - g.x0) / g.C), gz = Math.floor((z - g.z0) / g.C);
    if (gx < 0 || gz < 0 || gx >= g.W || gz >= g.H) return true;
    return g.occ[gz * g.W + gx] === 1;
  }

  /**
   * Wie weit ist frei? Ein Streifen von 0,4 m Breite in Blickrichtung ueber die Hindernis-Karte.
   * @param {THREE.Vector3} from @param {THREE.Vector3} dir waagrecht, normiert @param {number} far @param {number} [half]
   */
  freeDist(from, dir, far, half = 0.2) {
    if (!this.grid) return Infinity;
    const sx = -dir.z, sz = dir.x;
    for (let d = 0; d <= far; d += 0.05) {
      for (const o of [-half, 0, half]) if (this.blocked(from.x + dir.x * d + sx * o, from.z + dir.z * d + sz * o)) return d;
    }
    return Infinity;
  }

  /** freier Platz rundherum (Abstand zum naechsten Hindernis, hoechstens max) @param {THREE.Vector3} p @param {number} max */
  clearance(p, max) {
    let best = max;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      best = Math.min(best, this.freeDist(p, new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), best, 0));
    }
    return best;
  }

  /** ist der gerade Weg von a nach b frei (mit Schulterbreite)? @param {THREE.Vector3} a @param {THREE.Vector3} b */
  pathFree(a, b) {
    const d = b.clone().sub(a).setY(0);
    const len = d.length();
    if (len < 0.05) return true;
    return this.freeDist(a, d.normalize(), len) > len;
  }

  /** Richtung mit dem meisten freien Raum (fuer den Blick) @param {THREE.Vector3} p @param {THREE.Vector3} prefer */
  openDir(p, prefer) {
    let best = prefer.clone(), score = -1;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const sc = Math.min(this.freeDist(p, d, 4.5, 0), 4) + d.dot(prefer) * 0.8; // offen, aber nicht ins Leere
      if (sc > score) { score = sc; best = d; }
    }
    return best;
  }

  /** Abstand zum naechsten Hindernis in Metern @param {number} x @param {number} z */
  room2(x, z) {
    const g = this.grid;
    if (!g) return 9;
    const gx = Math.floor((x - g.x0) / g.C), gz = Math.floor((z - g.z0) / g.C);
    if (gx < 0 || gz < 0 || gx >= g.W || gz >= g.H) return 0;
    return g.dist[gz * g.W + gx] * g.C;
  }

  /**
   * Weg suchen (A*) ueber die Hindernis-Karte, mit mindestens 0,3 m Abstand zu allem, durch die Tueren.
   * @param {THREE.Vector3} a @param {THREE.Vector3} b @returns {THREE.Vector3[] | null}
   */
  findPath(a, b) {
    // erst mit gutem Abstand (0,4 m) suchen, in engen Gaengen notfalls knapper (0,3 m, 0,2 m)
    for (const min of [4, 3, 2]) { const p = this.searchPath(a, b, min); if (p) return p; }
    return null;
  }

  /** @param {THREE.Vector3} a @param {THREE.Vector3} b @param {number} MIN Mindestabstand in Feldern */
  searchPath(a, b, MIN) {
    const g = this.grid;
    if (!g) return [a.clone(), b.clone()];
    const { W, H, C, x0, z0, dist } = g;
    const cell = (/** @type {THREE.Vector3} */ p) => {
      let gx = Math.floor((p.x - x0) / C), gz = Math.floor((p.z - z0) / C);
      // falls der Punkt zu nah an etwas ist: naechstes gutes Feld in der Naehe
      if (dist[gz * W + gx] >= MIN) return gz * W + gx;
      for (let r = 1; r < 8; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        const xx = gx + dx, zz = gz + dz;
        if (xx >= 0 && zz >= 0 && xx < W && zz < H && dist[zz * W + xx] >= MIN) return zz * W + xx;
      }
      return -1;
    };
    const s0 = cell(a), s1 = cell(b);
    if (s0 < 0 || s1 < 0) return null;
    const gx1 = s1 % W, gz1 = (s1 - gx1) / W;
    const cost = new Float32Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1);
    /** @type {[number, number][]} */ const heap = [];
    const push = (/** @type {number} */ f, /** @type {number} */ i) => {
      heap.push([f, i]); let k = heap.length - 1;
      while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; }
    };
    const pop = () => {
      const top = heap[0], last = /** @type {[number, number]} */ (heap.pop());
      if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } }
      return top;
    };
    cost[s0] = 0; push(0, s0);
    let n = 0;
    while (heap.length && n++ < 60000) {
      const [, i] = pop();
      if (i === s1) break;
      const x = i % W, z = (i - x) / W;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= W || zz >= H) continue;
        const j = zz * W + xx;
        if (dist[j] < MIN) continue;
        // lieber mit Abstand gehen (Mitte des freien Raums)
        const c = cost[i] + (dx && dz ? 1.414 : 1) * (1 + 1.5 / Math.min(dist[j], 12));
        if (c < cost[j]) { cost[j] = c; from[j] = i; push(c + Math.hypot(xx - gx1, zz - gz1), j); }
      }
    }
    if (from[s1] < 0 && s0 !== s1) return null;
    /** @type {number[]} */ const cells = [];
    for (let i = s1; i >= 0; i = from[i]) { cells.push(i); if (i === s0) break; }
    cells.reverse();
    const P = cells.map((i) => { const x = i % W, z = (i - x) / W; return new THREE.Vector3(x0 + (x + 0.5) * C, 0, z0 + (z + 0.5) * C); });
    // glaetten: Ecken abschneiden, wo die Sicht frei ist (mit Abstand)
    const sight = (/** @type {THREE.Vector3} */ p, /** @type {THREE.Vector3} */ q) => {
      const len = p.distanceTo(q);
      for (let d = 0; d <= len; d += C / 2) { const v = p.clone().lerp(q, len ? d / len : 0); if (this.room2(v.x, v.z) < MIN * C) return false; }
      return true;
    };
    /** @type {THREE.Vector3[]} */ const out = [P[0]];
    let k = 0;
    while (k < P.length - 1) {
      let j = P.length - 1;
      while (j > k + 1 && !sight(P[k], P[j])) j--;
      out.push(P[j]); k = j;
    }
    // Hoehe: Augenhoehe des jeweiligen Raums
    for (const p of out) { const r = this.roomAt(p.x, p.z); p.y = r >= 0 ? this.eyeY(r) : a.y; }
    return out;
  }

  /** @param {THREE.Vector3[]} path @returns {THREE.Vector3[]} Wegpunkte, mit Zwischenpunkten bei langen Stuecken */
  densify(path) {
    /** @type {THREE.Vector3[]} */ const out = [];
    path.forEach((p, i) => {
      if (i) { const q = path[i - 1], n = Math.floor(q.distanceTo(p) / 1.5); for (let k = 1; k <= n; k++) out.push(q.clone().lerp(p, k / (n + 1))); }
      out.push(p);
    });
    return out;
  }

  /** zufaelliger freier Platz in einem Raum (Abstand zu Moebeln) @param {number} room @param {number} y @param {number} need */
  freeSpot(room, y, need = 0.55) {
    const r = this.plan.rects[room];
    for (let k = 0; k < 60; k++) {
      const p = this.inside(room, new THREE.Vector3(rand(r[0], r[2]), y, rand(r[1], r[3])));
      if (this.room2(p.x, p.z) >= need) return p;
    }
    return null;
  }

  /**
   * Hauptsteuerung der Kamera je nach Zustand der Projektion.
   * Kein Schwarz mehr: in den Rundgang sinkt die Kamera von oben in einen Raum, hinaus steigt sie auf.
   * @param {number} t @param {number} dt
   * @param {'orbit' | 'ambient' | 'torch'} mode
   * @param {number[]} preferred Raeume der aktuellen Spuren (fuer die Fahrten)
   * @param {boolean} [fast] schneller Wechsel (z. B. wenn ein Satz ankommt)
   * @returns {number} Raum, in dem die Kamera gerade ist, sonst -1
   */
  drive(t, dt, mode, preferred, fast = false) {
    if (mode === 'torch' && !this.plan) mode = 'orbit';
    if (mode !== this.mode) {
      const from = this.mode;
      this.mode = mode;
      this.nextMode = mode;
      // Wechsel zwischen Uebersicht und Rundgang: kein Flug durch Waende, sondern weich ueberblendet (main.js)
      if (mode === 'torch' || from === 'torch') this.switchedAt = t;
      if (mode === 'torch') this.startWalk(t, preferred);
      else if (from === 'torch') {
        this.walk = null; this.flight = null; this.lift = null;
        this.pos.copy(this.orbitPos(t)); this.look.set(0, -0.8, 0); this.roll = 0;
        this.camera.position.copy(this.pos); this.camera.lookAt(this.look);
        this.nextFlightAt = t + rand(6, 12);
      }
    }
    this.cut = 0;
    this.lightOn = 1;
    if (this.mode === 'torch' && this.walk) return this.updateWalk(t, dt);
    return this.update(t, dt, this.mode === 'ambient', preferred);
  }

  // -------------------------------------------------------------------------
  // Taschenlampen-Rundgang wie in VISITOR MODE: eine Person geht mit der Lampe durch das Haus,
  // von Raum zu Raum durch die echten Tueren, bleibt stehen, leuchtet herum, geht weiter.
  // Fuehler gegen die Scans: vor Moebeln und Waenden bleibt sie stehen und sucht einen anderen Weg.
  // -------------------------------------------------------------------------
  /** @param {number} room */
  eyeY(room) {
    const b = this.data.roomBoxes[room];
    const f = this.floorY && this.floorY[room] != null ? this.floorY[room] : b && !b.isEmpty() ? b.min.y : 0;
    return f + this.cfg.eyeHeight;
  }

  /** Punkt in einem Raum mit Wandabstand halten. @param {number} room @param {THREE.Vector3} p */
  inside(room, p) {
    const r = this.plan && this.plan.rects[room];
    if (!r) return p;
    for (const [k, lo, hi] of /** @type {const} */ ([['x', r[0], r[2]], ['z', r[1], r[3]]])) {
      const m = Math.min(0.55, (hi - lo) / 2);
      p[k] = THREE.MathUtils.clamp(p[k], lo + m, hi - m);
    }
    return p;
  }

  /** @param {number} room */
  isBig(room) { const r = this.plan && this.plan.rects[room]; return !!r && Math.min(r[2] - r[0], r[3] - r[1]) >= 3.2; }

  /** @param {number} room */
  doorsOf(room) { return this.plan ? this.plan.doors.filter((d) => d.a === room || d.b === room) : []; }

  /** @param {number} t @param {number[]} [preferred] */
  startWalk(t, preferred = []) {
    const pool = this.walkableRooms().filter((i) => this.isBig(i) && this.doorsOf(i).length);
    if (!pool.length) { this.walk = null; this.mode = 'orbit'; return; }
    const pref = pool.filter((i) => preferred.includes(i) && !this.recent.includes(i));
    const fresh = pool.filter((i) => !this.recent.includes(i));
    const room = pickRandom(pref.length ? pref : fresh.length ? fresh : pool);
    this.remember(room); this.visitedAt[room] = t;
    const r = /** @type {[number, number, number, number]} */ (/** @type {any} */ (this.plan).rects[room]);
    const eye = this.eyeY(room);
    const c = new THREE.Vector3((r[0] + r[2]) / 2, eye, (r[1] + r[3]) / 2);
    // Startpunkt: ein freier Platz (nicht in Moebeln), Blick dorthin, wo der Raum offen ist
    let start = null;
    for (let k = 0; k < 6 && !start; k++) start = this.freeSpot(room, eye, 0.9 - k * 0.1);
    if (!start) start = c.clone();
    const heading = this.openDir(start, c.clone().sub(start).setY(0).normalize());
    const enterDur = 0;
    this.walk = {
      room, from: -1, spots: this.isBig(room) ? 1 + Math.floor(Math.random() * 2) : 0, seg: null, queue: [], turning: false,
      dwellUntil: t + enterDur + rand(2, 4), heading, yaw: 0, pitch: -0.1,
      nextLookAt: t + rand(0.5, 2), speed: rand(0.45, 0.6), phase: Math.random() * 10,
      base: start.clone(), move: 0, step: 0, headT: 0, aim: new THREE.Vector2(0.5, 0.45), aimT: new THREE.Vector2(0.5, 0.45), aimV: new THREE.Vector2(), nextAimAt: t + enterDur + rand(0.5, 2),
      nextProbe: 0, stuck: 0,
      enter: null,
    };
    // direkt im Raum stehen (das Bild blendet weich hinueber)
    this.pos.copy(start);
    this.look.copy(start).addScaledVector(heading, 4).add(new THREE.Vector3(0, -0.4, 0));
    this.roll = 0;
    this.flight = null; this.lift = null;
  }

  /** naechstes Wegstueck planen: im Raum herumgehen oder durch eine Tuer weiter (Weg um Moebel herum). @param {number} t */
  planNext(t) {
    const w = this.walk;
    const here = w.base.clone();
    // 1) im grossen Raum: zu einem freien Platz gehen, dort stehen bleiben und herumleuchten
    if (w.spots > 0) {
      w.spots -= 1;
      const eye = this.eyeY(w.room);
      for (let k = 0; k < 8; k++) {
        const p = this.freeSpot(w.room, eye + rand(-0.06, 0.06), 0.6);
        if (!p || p.distanceTo(here) < 1.5) continue;
        const path = this.findPath(here, p);
        if (!path || path.length < 2 || path.some((q) => this.roomAt(q.x, q.z) !== w.room && !this.plan.doors.length)) continue;
        return this.setLeg(t, [here, ...this.densify(path).slice(1)], Math.random() < 0.2 ? rand(0.5, 1.5) : rand(3.5, 10), w.room);
      }
    }
    // 2) durch eine Tuer in den naechsten Raum (nicht gleich zurueck, ausser es geht nicht anders)
    const doors = this.doorsOf(w.room).filter((d) => this.allowed.has(d.a === w.room ? d.b : d.a));
    const order = doors.map((d) => {
      const to = d.a === w.room ? d.b : d.a;
      // alle Raeume abdecken: lieber dorthin, wo man am laengsten nicht war (auch ueber den Raum hinaus gedacht)
      const ago = (/** @type {number} */ r) => t - (this.visitedAt[r] ?? -1e6);
      const beyond = Math.max(0, ...this.doorsOf(to).map((e) => (e.a === to ? e.b : e.a)).filter((r) => r !== w.room).map(ago));
      const score = -Math.min(ago(to), 600) / 60 - Math.min(beyond, 600) / 240 + Math.random() * 0.8 + (to === w.from ? 1.5 : 0);
      return { d, to, score };
    }).sort((x, y) => x.score - y.score);
    for (const { d, to } of order) {
      const sgn = d.a === w.room ? 1 : -1;
      const y1 = this.eyeY(to);
      const big = this.isBig(to);
      // Ziel: ein freier Platz ein Stueck hinter der Tuer im neuen Raum
      let goal = this.inside(to, new THREE.Vector3(d.x + d.nx * sgn * (big ? 1.8 : 1.2), y1, d.z + d.nz * sgn * (big ? 1.8 : 1.2)));
      // vollgestellte Raeume: naechstbester freier Platz, notfalls knapper
      if (this.room2(goal.x, goal.z) < 0.45) {
        const dp = new THREE.Vector3(d.x, y1, d.z);
        for (const need of [0.5, 0.35, 0.25]) {
          let best = null;
          for (let k = 0; k < 6; k++) { const g2 = this.freeSpot(to, y1, need); if (g2 && g2.distanceTo(dp) < 4 && (!best || g2.distanceTo(dp) < best.distanceTo(dp))) best = g2; }
          if (best) { goal = best; break; }
        }
      }
      const path = this.findPath(here, goal);
      if (!path || path.length < 2) continue;
      // der Weg muss wirklich durch diese Tuer gehen (nahe an der Tuermitte vorbei)
      const dense = this.densify(path);
      const near = dense.some((q, i) => i && new THREE.Line3(dense[i - 1], q).closestPointToPoint(new THREE.Vector3(d.x, q.y, d.z), true, new THREE.Vector3()).distanceTo(new THREE.Vector3(d.x, q.y, d.z)) < Math.max(0.5, d.w / 2));
      if (!near) continue;
      const dead = this.doorsOf(to).length < 2;
      const dwell = big ? rand(2, 6) : dead ? rand(3, 6) : rand(0.2, 1.2);
      return this.setLeg(t, [here, ...dense.slice(1)], dwell, to);
    }
    // 3) kein Weg: stehen bleiben, sich umdrehen, nochmal versuchen
    w.stuck += 1;
    w.spots = Math.max(w.spots, 1);
    w.lookOpen = this.openDir(here, w.heading.clone().negate());
    w.dwellUntil = t + rand(1.5, 3);
  }

  /** @param {number} t @param {THREE.Vector3[]} pts @param {number} dwell @param {number} to */
  setLeg(t, pts, dwell, to) {
    const w = this.walk;
    /** @type {THREE.Vector3[]} */ const clean = [];
    for (const p of pts) if (!clean.length || clean[clean.length - 1].distanceTo(p) > 0.25) clean.push(p.clone());
    if (clean.length < 2) { w.dwellUntil = t + dwell; return; }
    const curve = new THREE.CatmullRomCurve3(clean, false, 'centripetal', 0.5);
    w.speed = rand(0.45, 0.62);
    w.seg = { curve, start: t, dur: Math.max(2.5, curve.getLength() / w.speed), dwell, to };
    w.turning = true; // erst in die neue Richtung drehen, dann losgehen
  }

  /** @param {number} t @param {number} dt @returns {number} */
  updateWalk(t, dt) {
    const w = this.walk;
    const Y = new THREE.Vector3(0, 1, 0);
    const entering = w.enter && t < w.enter.start + w.enter.dur;
    if (w.enter && !entering) w.enter = null;
    let want = w.base.clone();
    let move = 0; // 0 = steht, 1 = geht im vollen Tempo
    if (!entering && !w.seg && t > w.dwellUntil) this.planNext(t);
    if (w.seg) {
      const s = w.seg;
      if (w.turning) {
        // auf der Stelle in die neue Richtung drehen (natuerlich, nicht ruckartig)
        const tan = s.curve.getTangentAt(0.02).setY(0).normalize();
        const ang = Math.atan2(w.heading.x * tan.z - w.heading.z * tan.x, w.heading.dot(tan));
        const stepA = Math.sign(ang) * Math.min(Math.abs(ang), dt * 1.3);
        w.heading.applyAxisAngle(Y, -stepA).normalize();
        if (Math.abs(ang) < 0.5) { w.turning = false; s.start = t; }
        else s.start = t;
      } else {
        const u = Math.min(1, (t - s.start) / s.dur);
        const v = Math.min(1, Math.max(0, ease(u) * 0.75 + u * 0.25));
        want = s.curve.getPointAt(v);
        move = Math.min(1, Math.sin(Math.PI * u) * 1.6);
        const tan = s.curve.getTangentAt(Math.min(0.999, v)).setY(0);
        if (tan.lengthSq() > 1e-6) w.heading.lerp(tan.normalize(), 1 - Math.exp(-dt * 1.6)).normalize();
        // Fuehler: ist direkt voraus etwas im Weg, bleibt man davor stehen
        if (t > w.nextProbe) {
          w.nextProbe = t + 0.15;
          const fwd = tan.lengthSq() > 1e-6 ? tan : w.heading.clone();
          if (this.freeDist(w.base, fwd, 0.2, 0) < 0.15) {
            w.seg = null; w.stuck += 1;
            w.dwellUntil = t + rand(1.5, 3.5);
            w.aimT.set(0.5 + rand(-0.08, 0.08), 0.5); // auf das Hindernis leuchten
            w.nextAimAt = t + rand(1, 2);
            want = w.base.clone();
          }
        }
        if (w.seg && u >= 1) {
          w.from = w.room;
          if (s.to !== w.room) {
            w.room = s.to; this.remember(s.to); this.visitedAt[s.to] = t;
            w.spots = this.isBig(s.to) ? 1 + Math.floor(Math.random() * 2) : 0;
          }
          w.stuck = 0;
          w.dwellUntil = t + s.dwell;
          w.lookOpen = this.openDir(w.base, w.heading);
          w.seg = null;
        }
        if (w.seg || move > 0) w.base = want.clone();
      }
    }
    // im Stehen dreht man sich langsam dorthin, wo der Raum offen ist (nicht vor die Wand)
    if (!w.seg && t > (w.nextWallCheck || 0)) {
      w.nextWallCheck = t + 1;
      if (this.freeDist(w.base, w.heading, 1.3, 0.15) < 1.2) w.lookOpen = this.openDir(w.base, w.heading);
    }
    if (!w.seg && w.lookOpen) {
      const o = w.lookOpen;
      const ang = Math.atan2(w.heading.x * o.z - w.heading.z * o.x, w.heading.dot(o));
      w.heading.applyAxisAngle(Y, -Math.sign(ang) * Math.min(Math.abs(ang), dt * 0.7)).normalize();
    }
    w.move += (move - w.move) * (1 - Math.exp(-dt * 3));

    // Schritte wie echt: pro Schritt hebt sich der Kopf in einem runden Bogen und sackt beim Auftreten
    // kurz ab (kleiner Ruck), dazu Gewichtsverlagerung links/rechts, leichtes Nicken und Neigen.
    // Vorsichtiges Gehen im Dunkeln: kurze Schritte (ca. 0,5 m), etwa ein Schritt pro Sekunde.
    const stepLen = 0.5;
    const before = Math.floor(w.step / Math.PI);
    w.step += dt * w.move * (w.speed / stepLen) * Math.PI;
    if (Math.floor(w.step / Math.PI) !== before) w.jolt = 1; // Fuss setzt auf
    w.jolt = (w.jolt || 0) * Math.exp(-dt * 9);
    const right = new THREE.Vector3(w.heading.z, 0, -w.heading.x);
    const hump = Math.abs(Math.sin(w.step)); // 0 beim Auftreten, 1 in der Mitte des Schritts
    const bob = hump;
    const lift = ((hump - 0.64) * 0.05 - w.jolt * 0.012) * w.move;
    const sway = Math.sin(w.step) * 0.02 * w.move;

    // Kopf: schaut mal geradeaus, mal auf den Boden vor sich, mal nach oben; folgt dabei langsam dem Licht
    const walking = w.move > 0.3;
    const lightYaw = -(w.aim.x - 0.5) * 1.1, lightPitch = (w.aim.y - 0.5) * 0.7;
    if (t > w.nextLookAt) {
      w.headT = rand(-0.3, 0.3) * (walking ? 0.6 : 1);
      const r = Math.random();
      // beim Gehen oft auf den Boden (wo man hintritt), im Stehen auch mal hinauf zur Decke
      w.pitchT = walking ? (r < 0.45 ? rand(-0.6, -0.35) : rand(-0.18, 0.02))
        : (r < 0.25 ? rand(-0.65, -0.38) : r < 0.5 ? rand(0.18, 0.42) : rand(-0.15, 0.05));
      w.nextLookAt = t + (w.pitchT < -0.3 || w.pitchT > 0.15 ? rand(1.8, 4) : rand(2.5, 6));
    }
    w.yaw += (w.headT + lightYaw * 0.55 - w.yaw) * (1 - Math.exp(-dt * 0.45));
    w.pitchB = (w.pitchB == null ? -0.1 : w.pitchB) + ((w.pitchT == null ? -0.1 : w.pitchT) - (w.pitchB == null ? -0.1 : w.pitchB)) * (1 - Math.exp(-dt * 0.7));
    w.pitchF = (w.pitchF || 0) + (lightPitch * 0.4 - (w.pitchF || 0)) * (1 - Math.exp(-dt * 0.4));
    w.pitch = w.pitchB + w.pitchF;

    // Lampe in der Hand: sucht eigenstaendig nach links, rechts, oben, unten; beim Gehen eher nach vorn auf den Boden
    if (t > w.nextAimAt) {
      const wide = walking ? 0.16 : 0.3;
      w.aimT.set(0.5 + rand(-wide, wide) * 1.15, (walking ? 0.42 : 0.5) + rand(-wide, wide) * 0.7);
      w.nextAimAt = t + (Math.random() < 0.3 ? rand(0.4, 1.0) : rand(1.3, 3.6));
    }
    const k = 7, damp = 2 * Math.sqrt(k) * 0.85;
    w.aimV.x += ((w.aimT.x - w.aim.x) * k - w.aimV.x * damp) * dt;
    w.aimV.y += ((w.aimT.y - w.aim.y) * k - w.aimV.y * damp) * dt;
    w.aim.x += w.aimV.x * dt; w.aim.y += w.aimV.y * dt;
    const tremor = new THREE.Vector2(Math.sin(t * 3.1 + w.phase) * 0.004 + Math.sin(t * 7.3) * 0.002, Math.sin(t * 2.7 + w.phase * 2) * 0.004);
    const stepSwing = new THREE.Vector2(Math.sin(w.step) * 0.014, (bob - 0.6) * 0.025 - w.jolt * 0.01).multiplyScalar(w.move);
    const shown = new THREE.Vector2(w.aim.x + w.yaw / 1.1 * 0.7, w.aim.y - w.pitchF / 0.7 * 0.6);
    this.aim.copy(shown.add(tremor).add(stepSwing));
    // der Lichtkegel bleibt immer gut im Bild
    this.aim.x = THREE.MathUtils.clamp(this.aim.x, 0.2, 0.8); this.aim.y = THREE.MathUtils.clamp(this.aim.y, 0.25, 0.78);

    const dir = w.heading.clone().applyAxisAngle(Y, w.yaw);
    let wantLook = want.clone().addScaledVector(dir, 4).add(new THREE.Vector3(0, w.pitch * 4, 0));
    let kPos = 8, kLook = 2.2;
    if (entering && w.enter) {
      // Hinabgleiten in den Raum: erst Blick hinunter, dann in den Raum hinein
      const u = (t - w.enter.start) / w.enter.dur;
      want = w.enter.curve.getPointAt(ease(Math.min(1, u)));
      const down = 1 - THREE.MathUtils.smoothstep(u, 0.45, 1);
      wantLook = want.clone().addScaledVector(w.heading, 4).add(new THREE.Vector3(0, -4.5 * down + w.pitch * 4 * (1 - down), 0));
      kPos = 6; kLook = 1.6;
    }
    this.pos.lerp(want, 1 - Math.exp(-dt * kPos));
    this.look.lerp(wantLook, 1 - Math.exp(-dt * kLook));
    this.roll += (Math.sin(w.step) * 0.008 * w.move + Math.sin(t * 0.5 + w.phase) * 0.004 - this.roll) * (1 - Math.exp(-dt * 6));
    // Schrittbewegung direkt auf die Kamera (nicht weichgezeichnet): Heben/Senken, Pendeln, Nicken beim Auftreten
    const stepOff = new THREE.Vector3(0, lift, 0).addScaledVector(right, sway);
    this.camera.position.copy(this.pos).add(stepOff);
    this.camera.lookAt(this.look.clone().add(stepOff).add(new THREE.Vector3(0, lift * 0.6 - w.jolt * 0.02 * w.move, 0)));
    this.camera.rotateZ(this.roll);
    return this.roomAt(this.pos.x, this.pos.z);
  }

  /** @param {number} extent */
  setExtent(extent) { this.extent = extent; }

  /** @param {number} t */
  orbitPos(t) {
    const r = this.extent * 1.02 * Math.max(1, 1.7 / this.camera.aspect);
    const a = t * 0.014 + 0.6;
    return new THREE.Vector3(Math.cos(a) * r, r * 0.6 + Math.sin(t * 0.05) * 0.8, Math.sin(a) * r);
  }

  /** @param {number[]} preferred @param {number} t */
  startFlight(preferred, t) {
    const boxes = this.data.roomBoxes;
    // sehr schmale, vollgestellte Raeume (unter 3,2 m breit) werden nicht angeflogen: die Kamera stiesse dort an Moebel
    const roomy = (/** @type {number} */ i) => { const q = boxes[i].getSize(new THREE.Vector3()); return Math.min(q.x, q.z) >= 3.2; };
    const ok = (/** @type {number} */ i) => !boxes[i].isEmpty() && this.allowed.has(i) && roomy(i);
    let pool = preferred.filter(ok);
    if (!pool.length) pool = boxes.map((_, i) => i).filter(ok);
    if (!pool.length) return;
    // zufaellig, aber nicht gleich wieder einer der letzten Raeume
    const fresh = pool.filter((i) => !this.recent.includes(i));
    const room = pickRandom(fresh.length ? fresh : pool);
    this.remember(room);
    // jede Fahrt etwas anders lang
    const flightDur = (this.cfg.flightMs / 1000) * (0.75 + Math.random() * 0.5);
    const b = boxes[room];
    const c = b.getCenter(new THREE.Vector3()), size = b.getSize(new THREE.Vector3());
    // kleine Raeume: kuerzere, ruhigere Bahn
    const small = Math.min(size.x, size.z) < 4.5;
    const eye = b.min.y + Math.min(this.cfg.eyeHeight, size.y * 0.5);
    // von einer Ecke schraeg durch den Raum in die gegenueberliegende Ecke,
    // auf einer leicht geschwungenen Bahn (S-Kurve), mit kleinen Hoehenwellen
    const sx = Math.random() < 0.5 ? 1 : -1, sz = Math.random() < 0.5 ? 1 : -1;
    // Abstand zur Wand: mindestens gut 1 m, in kleinen Raeumen bleibt die Bahn nahe der Mitte
    const margin = (/** @type {number} */ half) => Math.max(half - Math.max(1.1, half * 0.4), half * 0.12);
    const corner = (/** @type {number} */ fx, /** @type {number} */ fz, /** @type {number} */ y) =>
      new THREE.Vector3(c.x + fx * margin(size.x / 2), y, c.z + fz * margin(size.z / 2));
    // sehr schmale Raeume (z. B. Arbeitszimmer, Katzenraum): innen an der Schmalseite beginnen
    // und nur ein kleines Stueck hineingleiten, Blick den Raum entlang
    const narrow = Math.min(size.x, size.z) < 3.2;
    let a = corner(-sx, -sz, eye);
    // nicht ganz bis in die Ecke: am Ende dreht sich der Blick in den Raum zurueck
    let z = a.clone().lerp(corner(sx, sz, eye - 0.05), small ? 0.85 : 0.72);
    if (narrow) {
      const along = size.x >= size.z ? new THREE.Vector3(sx, 0, 0) : new THREE.Vector3(0, 0, sz);
      const halfLong = (size.x >= size.z ? size.x : size.z) / 2;
      a = c.clone().addScaledVector(along, -(halfLong - 0.35)).setY(eye);
      z = a.clone().addScaledVector(along, 0.6).setY(eye - 0.05); // nur ein kleines Stueck: Moebel stehen in der Mitte
    }
    const diag = z.clone().sub(a);
    const sideDir = new THREE.Vector3(-diag.z, 0, diag.x).normalize();
    const bend = narrow ? 0 : Math.min(size.x, size.z) * (small ? 0.06 : 0.12) * (Math.random() < 0.5 ? 1 : -1);
    const m1 = a.clone().addScaledVector(diag, 0.33).addScaledVector(sideDir, bend).setY(eye + 0.22);
    const m2 = a.clone().addScaledVector(diag, 0.67).addScaledVector(sideDir, -bend * 0.8).setY(eye - 0.12);
    const end = this.orbitPos(t + flightDur);
    const dirIn = diag.clone().setY(0).normalize();
    // Anflug in einem Bogen von der Seite, Abflug ebenso
    const above = a.clone().addScaledVector(dirIn, -6).addScaledVector(sideDir, bend * 18).add(new THREE.Vector3(0, 8, 0));
    const near = a.clone().addScaledVector(dirIn, -1.5).add(new THREE.Vector3(0, 1.2, 0));
    const out = z.clone().addScaledVector(dirIn, 5).addScaledVector(sideDir, -bend * 14).add(new THREE.Vector3(0, 6, 0));
    const C = (/** @type {THREE.Vector3[]} */ p) => new THREE.CatmullRomCurve3(p, false, 'centripetal', 0.5);
    const parts = [C([this.pos.clone(), above, near, a]), C([a, m1, m2, z]), C([z, out, end])];
    /** kleine Drehungen: Blick schwenkt langsam hin und her, Kamera neigt sich leicht in die Kurve */
    this.sway = { phase: Math.random() * Math.PI * 2, dir: Math.random() < 0.5 ? 1 : -1, amp: narrow ? 0.4 : 1, turn: narrow ? 0.15 : 0.95 };
    this.flight = { parts, start: t, dur: flightDur, room };
  }

  /**
   * @param {number} t @param {number} dt
   * @param {boolean} explore  Fluege erlaubt (Tische arbeiten)
   * @param {number[]} preferred Raeume der aktuellen Spuren
   * @returns {number} Raum, in dem die Kamera gerade ist (fuer "echt"), sonst -1
   */
  update(t, dt, explore, preferred) {
    /** @type {THREE.Vector3} */ let wantPos;
    /** @type {THREE.Vector3} */ let wantLook;
    let inRoom = -1;
    let wantRoll = 0;
    if (this.flight && (!explore || t > this.flight.start + this.flight.dur)) {
      this.flight = null;
      this.nextFlightAt = t + (this.cfg.pauseMs / 1000) * (0.5 + Math.random() * 0.9);
    }
    if (!this.flight && !this.lift && explore && this.cfg.flights && t > this.nextFlightAt) this.startFlight(preferred, t);
    if (this.flight) {
      // Zeitaufteilung: 25 % hin, 55 % im Raum (langsam), 20 % hinaus
      const u = Math.min(1, (t - this.flight.start) / this.flight.dur);
      const [A, B, Z] = this.flight.parts;
      /** @type {THREE.CatmullRomCurve3} */ let cur; let v;
      if (u < 0.25) { cur = A; v = ease(u / 0.25); }
      else if (u < 0.8) { cur = B; v = (u - 0.25) / 0.55; v = v * 0.9 + ease(v) * 0.1; }
      else { cur = Z; v = ease((u - 0.8) / 0.2); }
      wantPos = cur.getPointAt(v);
      const center = this.data.roomBoxes[this.flight.room].getCenter(new THREE.Vector3());
      // ruhig: beim Hinsinken auf den Raum, im Raum geradeaus (Blick auf Augenhoehe),
      // beim Hinausfliegen zurueck auf das ganze Haus
      if (u < 0.25) wantLook = center;
      else if (u < 0.8) {
        // Blick in Flugrichtung, langsam leicht hin und her geschwenkt (Kopfdrehen)
        const tan = B.getTangentAt(Math.min(0.999, v)).setY(0).normalize();
        const sw = this.sway || { phase: 0, dir: 1, amp: 1, turn: 0.95 };
        const turn = THREE.MathUtils.smoothstep(v, 0.45, 1);
        const yaw = sw.dir * (Math.sin(v * Math.PI * 1.4 + sw.phase) * 0.3 * sw.amp * (1 - turn * 0.6) + turn * sw.turn);
        tan.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        const pitch = -0.06 + Math.sin(v * Math.PI * 2.3 + sw.phase * 0.7) * 0.05;
        wantLook = wantPos.clone().addScaledVector(tan, 5).add(new THREE.Vector3(0, pitch * 3, 0));
        // leichte Neigung in die Kurve
        const t1 = B.getTangentAt(Math.max(0, v - 0.02)), t2 = B.getTangentAt(Math.min(1, v + 0.02));
        wantRoll = THREE.MathUtils.clamp(-(t1.x * t2.z - t1.z * t2.x) * 1.6, -0.05, 0.05) + Math.sin(v * Math.PI * 1.3 + sw.phase) * 0.015;
      } else {
        wantLook = new THREE.Vector3(0, -0.8, 0);
        wantRoll = Math.sin(((u - 0.8) / 0.2) * Math.PI) * 0.03 * ((this.sway && this.sway.dir) || 1);
      }
      if (u < 0.25) wantRoll = Math.sin((u / 0.25) * Math.PI) * -0.035 * ((this.sway && this.sway.dir) || 1);
      if (u > 0.1 && u < 0.86) inRoom = this.flight.room;
    } else if (this.lift && t < this.lift.start + this.lift.dur) {
      // aus dem Rundgang nach oben hinaus in die Uebersicht
      const u = ease((t - this.lift.start) / this.lift.dur);
      wantPos = this.lift.curve.getPointAt(u);
      wantLook = this.lift.look0.clone().lerp(new THREE.Vector3(0, -0.8, 0), u);
    } else {
      this.lift = null;
      wantPos = this.orbitPos(t);
      wantLook = new THREE.Vector3(0, -0.8, 0);
    }
    const k = 1 - Math.exp(-dt * (this.flight ? 2.2 : this.lift ? 5 : 1.2));
    this.pos.lerp(wantPos, k);
    const inside = this.flight && inRoom >= 0;
    this.look.lerp(wantLook, 1 - Math.exp(-dt * (inside ? 1.4 : this.lift ? 4 : 0.9)));
    this.roll += (wantRoll - this.roll) * (1 - Math.exp(-dt * 0.8));
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
    this.camera.rotateZ(this.roll);
    return inRoom;
  }
}
