// @ts-check
/**
 * Punktwolke des Hauses erzeugen.
 *
 * content/haus.json "source":
 *   mixed       abstrakte Punktwolke aus dem Grundriss UND die echten Scans.
 *               Jeder Punkt kennt beide Positionen und kann zwischen ihnen wandern
 *               (der Raum "nimmt seine echte Form an").
 *   procedural  nur die abstrakte Punktwolke
 *   scans       nur die echten Scans
 * Fehlen die Scans (NG_SCAN_DIR nicht gesetzt), wird automatisch abstrakt gezeigt.
 */
import * as THREE from 'three';
import { rng } from './random.js';

/** @typedef {import('../../../types/nachgeschmack').Content} Content */
/** @typedef {import('../../../types/nachgeschmack').HouseRoom} HouseRoom */

/**
 * @typedef {object} HouseCloudData
 * @property {Float32Array} positions  abstrakte Position je Punkt (zentriert)
 * @property {Float32Array} real       echte Scan Position je Punkt (bei fehlenden Scans = positions)
 * @property {Float32Array} lum        Helligkeit aus der Scan Textur (0..1)
 * @property {boolean} hasScans
 * @property {Float32Array} room       Raum Index je Punkt
 * @property {string[]} roomIds
 * @property {THREE.Vector3[]} roomCenters
 * @property {THREE.Box3[]} roomBoxes  Raumgrenzen (echte Form, sonst abstrakt)
 * @property {THREE.Box3} bounds
 * @property {THREE.Group[]} scanMeshes  echte 3D Scans je Raum (leer ohne Scans), schon zentriert
 */

/** @typedef {{ pos: number[], lum: number[] }} RoomPoints */

/** @param {Content} content @param {(p: number) => void} [onProgress] @returns {Promise<HouseCloudData>} */
export async function buildHouse(content, onProgress = () => {}) {
  const h = content.haus;
  const abstract = proceduralRooms(content);
  /** @type {RoomPoints[] | null} */
  let real = null;
  /** @type {THREE.Group[]} */ let meshes = [];
  if (h.source === 'mixed' || h.source === 'scans') {
    try { const r = await scanRooms(content, onProgress); real = r.points; meshes = r.groups; } catch (e) {
      console.warn('Scans nicht geladen, zeige abstrakte Punktwolke', e);
    }
  }
  const data = real && h.source === 'scans' ? combine(content, real, real, true)
    : real ? combine(content, abstract, real, true) : combine(content, abstract, abstract, false);
  for (const g of meshes) {
    g.position.x -= data.offset.x; g.position.z -= data.offset.z; g.updateMatrixWorld(true);
    // Schnittgrenzen in dieselben (verschobenen) Koordinaten
    for (const h of g.children) {
      const u = h.userData.clipU;
      if (!u) continue;
      for (const k of ['uClip', 'uCut', 'uHole']) { const v = u[k].value; if (Math.abs(v.x) < 1e8) { v.x -= data.offset.x; v.z -= data.offset.x; v.y -= data.offset.z; v.w -= data.offset.z; } }
    }
  }
  return { ...data, scanMeshes: meshes };
}

/** @param {HouseRoom} r @param {number} x @param {number} z */
function inRoom(r, x, z) {
  const [x1, z1, x2, z2] = r.rect;
  if (x < x1 || x > x2 || z < z1 || z > z2) return false;
  const c = r.cut;
  if (c && x > c[0] && x < c[2] && z > c[1] && z < c[3]) return false;
  return true;
}

/** Abstrakte Punkte je Raum aus den Grundriss Rechtecken. @param {Content} content @returns {RoomPoints[]} */
function proceduralRooms(content) {
  const P = content.haus.procedural;
  const R = rng(P.seed);
  const H = P.wallHeight;
  return content.haus.rooms.map((r) => {
    /** @type {number[]} */ const pos = [];
    const [x1, z1, x2, z2] = r.rect;
    const y0 = r.level === 'keller' ? -P.cellarDepth : 0;
    const w = x2 - x1, d = z2 - z1;
    const add = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) => { if (inRoom(r, x, z)) pos.push(x, y0 + y, z); };
    const nFloor = Math.round(w * d * P.pointsPerSquareMeter * 0.2);
    for (let i = 0; i < nFloor; i++) add(x1 + R() * w, (R() - 0.5) * 0.03, z1 + R() * d);
    const per = 2 * (w + d);
    const nWall = Math.round(per * H * P.pointsPerSquareMeter * 0.62);
    for (let i = 0; i < nWall; i++) {
      let u = R() * per, x, z;
      if (u < w) { x = x1 + u; z = z1; } else if ((u -= w) < d) { x = x2; z = z1 + u; }
      else if ((u -= d) < w) { x = x2 - u; z = z2; } else { u -= w; x = x1; z = z2 - u; }
      add(x + (R() - 0.5) * 0.04, Math.pow(R(), 1.35) * H, z + (R() - 0.5) * 0.04);
    }
    const nBox = 2 + Math.floor(R() * 4);
    for (let b = 0; b < nBox; b++) {
      const bw = 0.4 + R() * 1.6, bd = 0.4 + R() * 1.0, bh = 0.4 + R() * 1.4;
      let bx = x1 + 0.2 + R() * Math.max(0.1, w - bw - 0.4), bz = z1 + 0.2 + R() * Math.max(0.1, d - bd - 0.4);
      if (R() < 0.7) { if (R() < 0.5) bz = R() < 0.5 ? z1 + 0.05 : z2 - bd - 0.05; else bx = R() < 0.5 ? x1 + 0.05 : x2 - bw - 0.05; }
      const n = Math.round((bw * bd + 2 * bh * (bw + bd)) * P.pointsPerSquareMeter * 0.5);
      for (let i = 0; i < n; i++) {
        const f = Math.floor(R() * 5), u = R(), v = R();
        if (f === 0) add(bx + u * bw, bh, bz + v * bd);
        else if (f === 1) add(bx + u * bw, v * bh, bz);
        else if (f === 2) add(bx + u * bw, v * bh, bz + bd);
        else if (f === 3) add(bx, v * bh, bz + u * bd);
        else add(bx + bw, v * bh, bz + u * bd);
      }
    }
    return { pos, lum: [] };
  });
}

/**
 * Abstrakt und echt Punkt fuer Punkt zusammenfuehren (gleiche Anzahl je Raum).
 * @param {Content} content @param {RoomPoints[]} A @param {RoomPoints[]} B @param {boolean} hasScans
 * @returns {Omit<HouseCloudData, 'scanMeshes'> & {offset: THREE.Vector3}}
 */
function combine(content, A, B, hasScans) {
  const ids = content.haus.rooms.map((r) => r.id);
  const J = rng(99);
  /** @type {number[]} */ const pa = [], pr = [], lum = [], room = [];
  ids.forEach((_, ri) => {
    const a = A[ri].pos, b = B[ri].pos, bl = B[ri].lum;
    const na = a.length / 3, nb = b.length / 3;
    const n = nb || na;
    if (!na || !n) return;
    for (let i = 0; i < n; i++) {
      const ia = (i % na) * 3, ib = (i % Math.max(nb, 1)) * 3;
      const extra = i >= na ? 0.12 : 0; // wiederverwendete abstrakte Punkte leicht versetzen
      pa.push(a[ia] + (J() - 0.5) * extra, a[ia + 1] + (J() - 0.5) * extra, a[ia + 2] + (J() - 0.5) * extra);
      if (nb) { pr.push(b[ib], b[ib + 1], b[ib + 2]); lum.push(bl.length ? bl[i % nb] : 0.8); }
      else { pr.push(a[ia], a[ia + 1], a[ia + 2]); lum.push(0.8); }
      room.push(ri);
    }
  });
  const positions = new Float32Array(pa), real = new Float32Array(pr);
  // gemeinsam zentrieren
  const box = new THREE.Box3().setFromArray(positions).union(new THREE.Box3().setFromArray(real));
  const c = box.getCenter(new THREE.Vector3()); c.y = 0;
  for (const arr of [positions, real]) for (let i = 0; i < arr.length; i += 3) { arr[i] -= c.x; arr[i + 2] -= c.z; }
  box.translate(new THREE.Vector3(-c.x, 0, -c.z));
  const boxes = ids.map(() => new THREE.Box3());
  const sums = ids.map(() => new THREE.Vector3()), counts = ids.map(() => 0);
  const v = new THREE.Vector3();
  for (let k = 0; k < room.length; k++) {
    const r = room[k];
    v.set(real[k * 3], real[k * 3 + 1], real[k * 3 + 2]);
    boxes[r].expandByPoint(v); sums[r].add(v); counts[r]++;
  }
  return {
    positions, real, lum: new Float32Array(lum), hasScans, room: new Float32Array(room), roomIds: ids,
    roomCenters: sums.map((s, i) => (counts[i] ? s.multiplyScalar(1 / counts[i]) : s)), roomBoxes: boxes, bounds: box,
    offset: c,
  };
}

// ---------------------------------------------------------------------------
// Echte Scans (Lade Logik wie im alten Mockup: Tests Projektion/gemeinsam.js)
// ---------------------------------------------------------------------------
const texCache = new Map();
/** @param {any} tex */
function texPixels(tex) {
  if (!tex || !tex.image) return null;
  if (texCache.has(tex)) return texCache.get(tex);
  const S = 512, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const cx = /** @type {CanvasRenderingContext2D} */ (cv.getContext('2d', { willReadFrequently: true }));
  cx.drawImage(tex.image, 0, 0, S, S);
  const d = { S, px: cx.getImageData(0, 0, S, S).data };
  texCache.set(tex, d);
  return d;
}

/** @param {Content} content @param {(p: number) => void} onProgress @returns {Promise<{points: RoomPoints[], groups: THREE.Group[]}>} */
async function scanRooms(content, onProgress) {
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { MeshSurfaceSampler } = await import('three/addons/math/MeshSurfaceSampler.js');
  const cfg = content.haus.scans;
  const res = await fetch(cfg.layoutUrl);
  if (!res.ok) throw new Error('Kein Scan Grundriss (NG_SCAN_DIR gesetzt?)');
  const layout = await res.json();
  const loader = new GLTFLoader();
  const rooms = content.haus.rooms;
  const ids = rooms.map((r) => r.id);
  /** @type {RoomPoints[]} */ const out = rooms.map(() => ({ pos: [], lum: [] }));
  // die echten Modelle bleiben erhalten, damit man sie spaeter sehen und durchfliegen kann
  const groups = rooms.map(() => new THREE.Group());
  const P = new THREE.Vector3(), N = new THREE.Vector3(), UV = new THREE.Vector2();
  let done = 0;
  await Promise.all(layout.map(async (/** @type {any} */ L) => {
    const id = String(L.file).startsWith('Nicht') ? 'N01' : L.file;
    const ri = ids.indexOf(id);
    if (ri < 0) return;
    const g = await loader.loadAsync(cfg.baseUrl + encodeURIComponent(L.file) + '.glb');
    const holder = new THREE.Group(), inner = g.scene;
    inner.position.y = -L.floor; holder.add(inner);
    holder.rotation.y = -L.rot * Math.PI / 180; holder.position.set(L.x, 0, L.z);
    holder.updateMatrixWorld(true);
    // wie in VISITOR MODE: jeder Scan wird an seiner Raumgrenze abgeschnitten (sonst sieht man mitgescannte
    // Stuecke der Nachbarraeume doppelt und verschoben), dazu die Ecke (cut) und das Loch (hole) aus layout.json
    const C4 = (/** @type {number[] | undefined} */ v, /** @type {number[]} */ d) => new THREE.Vector4(...(v ? v.slice(0, 4) : d));
    const clipU = { uClip: { value: C4(L.clip, [-1e9, -1e9, 1e9, 1e9]) }, uCut: { value: C4(L.cut, [0, 0, 0, 0]) },
      uHole: { value: C4(L.hole, [0, 0, 0, 0]) }, uHoleY: { value: L.hole ? L.hole[4] : 0 } };
    holder.userData.clipU = clipU;
    /** @type {THREE.Mesh[]} */ const meshes = [];
    inner.traverse((o) => { if (/** @type {any} */ (o).isMesh) meshes.push(/** @type {THREE.Mesh} */ (o)); });
    const counts = meshes.map((m) => m.geometry.attributes.position.count);
    const tot = counts.reduce((a, b) => a + b, 0) || 1;
    const dst = out[ri];
    meshes.forEach((m, mi) => {
      const want = Math.round(cfg.pointsPerRoom * counts[mi] / tot);
      const s = new MeshSurfaceSampler(m).build();
      const px = texPixels(/** @type {any} */ (m.material).map);
      let got = 0, tries = 0;
      while (got < want && tries++ < want * 4) {
        s.sample(P, N, null, UV); P.applyMatrix4(m.matrixWorld);
        if (!inRoom(rooms[ri], P.x, P.z)) continue;
        dst.pos.push(P.x, P.y, P.z);
        if (px) {
          const u = Math.min(px.S - 1, Math.max(0, Math.floor(UV.x * px.S))), v = Math.min(px.S - 1, Math.max(0, Math.floor(UV.y * px.S)));
          const o = (v * px.S + u) * 4;
          dst.lum.push((0.3 * px.px[o] + 0.59 * px.px[o + 1] + 0.11 * px.px[o + 2]) / 255);
        } else dst.lum.push(0.8);
        got++;
      }
      // unbeleuchtet zeigen: die Scans haben ihr Licht schon in der Textur
      const old = /** @type {any} */ (m.material);
      m.material = new THREE.MeshBasicMaterial({ map: old.map || null, color: old.map ? 0xffffff : (old.color || 0xffffff),
        side: THREE.DoubleSide, transparent: true, opacity: 0, depthWrite: false });
      clipMaterial(/** @type {THREE.MeshBasicMaterial} */ (m.material), clipU);
      old.dispose && old.dispose();
    });
    groups[ri].add(holder);
    onProgress(++done / layout.length);
  }));
  if (!out.some((r) => r.pos.length)) throw new Error('Keine Scan Punkte');
  return { points: out, groups };
}

/**
 * Scan nur innerhalb seines Raums zeigen (Weltkoordinaten): ausserhalb von uClip, in uCut und im Loch uHole verwerfen.
 * @param {THREE.MeshBasicMaterial} mat @param {any} clipU
 */
/** Taschenlampe als echtes Licht in den Scans (gemeinsam fuer alle Raeume, jedes Bild neu gesetzt). */
export const lamp = {
  uLampPos: { value: new THREE.Vector3() }, uLampDir: { value: new THREE.Vector3(0, 0, -1) },
  uLampAmt: { value: 0 }, uLampF: { value: 1 }, uLampAmb: { value: 0.12 },
};

function clipMaterial(mat, clipU) {
  mat.userData.clipU = clipU;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, clipU, lamp);
    shader.vertexShader = 'varying vec3 vNgW;\n' + shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vNgW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = 'varying vec3 vNgW;\nuniform vec4 uClip, uCut, uHole;\nuniform float uHoleY;\nuniform vec3 uLampPos, uLampDir;\nuniform float uLampAmt, uLampF, uLampAmb;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `
  // Taschenlampe: Kegel aus der Hand, hell in der Naehe, nach hinten schnell dunkel; Scan nie heller als im Original
  if (uLampAmt > 0.0) {
    vec3 L = vNgW - uLampPos; float d = length(L); L /= max(d, 1e-4);
    float c = dot(L, uLampDir);
    float cone = smoothstep(.94, .985, c), spill = smoothstep(.84, .95, c);
    vec3 n = normalize(cross(dFdx(vNgW), dFdy(vNgW)));
    float face = .55 + .45 * abs(dot(n, L));
    float att = 1.0 / (1.0 + d * d * .32); // nach 2 m nur noch ein Drittel, weiter hinten fast dunkel
    float lit = uLampAmb + min((cone * 2.4 + spill * .28) * att * face * uLampF, 1.15 - uLampAmb);
    outgoingLight *= mix(1.0, lit, uLampAmt);
  }
  #include <opaque_fragment>`).replace('void main() {', `void main() {
  if (vNgW.x < uClip.x || vNgW.z < uClip.y || vNgW.x > uClip.z || vNgW.z > uClip.w) discard;
  if (vNgW.x > uCut.x && vNgW.z > uCut.y && vNgW.x < uCut.z && vNgW.z < uCut.w) discard;
  if (vNgW.x > uHole.x && vNgW.z > uHole.y && vNgW.x < uHole.z && vNgW.z < uHole.w && vNgW.y > 0.04 && vNgW.y < uHoleY) discard;`);
  };
}
