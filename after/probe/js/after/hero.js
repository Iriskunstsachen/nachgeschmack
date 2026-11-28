// @ts-check
/**
 * Anfang der QR Seite: die gewohnte Punktwolke des Hauses (wie auf der Projektion),
 * dann wird kurz hineingezoomt und das Haus zerfaellt dabei in einzelne Punkte,
 * die danach ruhig weitertreiben. Kurz gehalten (etwa 4,5 Sekunden), danach
 * erscheint darunter der freiwillige Beitrag.
 * Danach verschwindet die Animation ganz (die Seite blendet sie aus, hier endet das Zeichnen).
 */
import * as THREE from 'three';
import { buildHouse } from '../display/house.js';
import { HouseCloud } from '../display/cloud.js';
import { CameraDirector } from '../display/camera.js';

const SHOW = 1.1;  // Sekunden: das ganze Haus als Punktwolke
const ZOOM = 3.4;  // Sekunden: hineinzoomen und zerfallen

/**
 * @param {HTMLCanvasElement} canvas
 * @param {any} content  { haus, einstellungen }
 * @param {{ onDone?: () => void, stop?: () => boolean }} [opts]
 */
export async function startHero(canvas, content, opts = {}) {
  const c = { ...content, haus: { ...content.haus, source: 'procedural' } };
  const data = await buildHouse(c);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.3, 400);
  const cloud = new HouseCloud(data, c);
  scene.add(cloud.points);

  // Zerfall: jeder Punkt treibt in seine eigene Richtung weg (nur hier, die Projektion bleibt unveraendert)
  const m = cloud.material;
  m.uniforms.uScatter = { value: 0 };
  m.vertexShader = m.vertexShader
    .replace('uniform float uTime,', 'uniform float uScatter;\n  uniform float uTime,')
    .replace('vec4 mv = modelViewMatrix', `{
      float sd = aSeed * 6.2831;
      vec3 dir = normalize(vec3(sin(sd * 7.13 + 1.0), cos(sd * 3.37 + .4), sin(sd * 5.71 + 2.0)) + 1e-4);
      float far = uScatter * (.6 + pow(fract(aSeed * 31.7), 1.3) * 7.5);
      p += dir * far + vec3(sin(uTime * .5 + sd * 3.0), cos(uTime * .4 + sd * 2.0), sin(uTime * .45 + sd)) * .25 * uScatter;
      alpha = min(1.3, alpha * (1.0 + uScatter * .6));
      size *= 1.0 + uScatter * .5;
    }
    vec4 mv = modelViewMatrix`);
  m.needsUpdate = true;

  const size = data.bounds.getSize(new THREE.Vector3());
  const portrait = () => canvas.clientHeight > canvas.clientWidth;
  const director = new CameraDirector(camera, data, { flights: false, flightMs: 30000, pauseMs: 16000, eyeHeight: 1.2 }, new Set());
  const center = new THREE.Vector3(0, -0.8, 0);
  const resize = () => {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    director.setExtent(Math.max(size.x, size.z) * (portrait() ? 0.72 : 0.85));
    cloud.setViewHeight(h * 2.4); // kraeftigere Punkte als auf dem iPad
  };
  resize();
  addEventListener('resize', resize);

  const ease = (/** @type {number} */ x) => x * x * (3 - 2 * x);
  const clock = new THREE.Clock();
  let last = 0, done = false;
  const frame = () => {
    if (!canvas.isConnected || opts.stop?.()) { removeEventListener('resize', resize); renderer.dispose(); return; }
    requestAnimationFrame(frame);
    const t = clock.getElapsedTime();
    const dt = Math.min(0.1, Math.max(0.001, t - last)); last = t;
    let p = Math.min(1, Math.max(0, (t - SHOW) / ZOOM));
    const g = ease(p);
    if (!done && p > 0.85) { done = true; opts.onDone?.(); }
    director.update(t + 40, dt, false, []);
    // hineinzoomen: die Kamera faehrt Richtung Mitte des Hauses, immer schneller
    camera.position.lerp(center, g * g * 0.93);
    camera.lookAt(center); // die Mitte des Hauses bleibt in der Bildmitte, die Punkte verteilen sich ueber den ganzen Schirm
    m.uniforms.uScatter.value = g * 1.4;
    cloud.update(t, dt, Math.min(1, t / 0.6));
    renderer.render(scene, camera);
  };
  frame();
}
