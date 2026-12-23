// Catoptron 3D — UI, state, camera, render loop.
//
// DESIGN CONSTRAINTS HONOURED HERE (they make presets / keyframes / audio cheap later):
//  1. All state lives in one flat, JSON-serialisable object of numbers, plus `stack`.
//  2. renderScene(w, h) is the single draw entry point — every export path will call it.
//  3. Every slider declares its real min/max in the DOM, so audio targets can be auto-derived.
//  4. BUILD is logged at init, so "am I looking at the new code?" is one glance at the console.

import { BUILD } from './engine/prelude.js?v=2.1.0';
import { bundleFromProgram, downloadFieldBundle } from './engine/fieldcraft-export.js?v=2.1.0';
import { OPS, discIdx, bankCount, defaults } from './engine/ops.js?v=2.1.0';
import { PRIMS, PRIM_STYLES, MARCH_STEPS, MAX_OPS, signature } from './engine/assemble.js?v=2.1.0';
import { createProgramCache } from './engine/glcache.js?v=2.1.0';
import { capture, apply as applyPreset, encode, decode, parseAny,
         PRESET_VERSION } from './engine/preset.js?v=2.1.0';
import { ALL, lookGroups, breedLook, surpriseLook } from './engine/evolve.js?v=2.1.0';
import { OnPicture, pixels } from './ui/onpicture.js?v=2.1.0';
import { buildField } from './engine/voxel.js?v=2.1.0';
import { sampleTimeline, EASINGS, STEP_KEYS } from './engine/anim.js?v=2.1.0';
import { muxMP4 } from './engine/mp4.js?v=2.1.0';
import { inverseFloor, projectedScale } from './engine/flame.js?v=2.1.0';
import { renderMarkdown } from './engine/markdown.js?v=2.1.0';
import { parseFlame, resolveFlame, resolveXform, identityXform, MAX_XFORMS,
         FLAME_VARIATIONS, flameVars, VP_SLOTS, defaultVP, xaosIsTrivial } from './engine/flame.js?v=2.1.0';

console.log('%c[catoptron3d] build ' + BUILD, 'color:#8ab8ff');

/* ── palettes (cosine: a + b*cos(TAU*(c*t+d))) ─────────────────────────────────────────── */
const DARK  = [[.045, .055, .075], [.012, .014, .020]];
const DAY   = [[.58, .72, .92],     [.86, .90, .95]];
const CLAY  = [[.80, .86, .94],     [.94, .95, .96]];
const LIT   = [[.16, .24, .38],     [.04, .06, .10]];

const PALETTES = [
  { name: 'Mirror dimension', a: [.42, .44, .52], b: [.38, .36, .44], c: [1, 1, 1],    d: [.62, .70, .82], bg: DARK },
  { name: 'Sanctum gold',     a: [.48, .38, .26], b: [.44, .36, .22], c: [1, 1, .8],   d: [.10, .18, .32], bg: DARK },
  { name: 'Cold glass',       a: [.36, .44, .52], b: [.32, .38, .44], c: [1, 1, 1],    d: [.55, .60, .68], bg: DARK },
  { name: 'Ember',            a: [.50, .28, .20], b: [.46, .26, .18], c: [1, .9, .7],  d: [.02, .12, .22], bg: DARK },
  { name: 'Spectral',         a: [.50, .50, .50], b: [.50, .50, .50], c: [1, 1, 1],    d: [0, .33, .67],   bg: DARK },
  { name: 'Bone',             a: [.62, .60, .56], b: [.32, .32, .30], c: [1, 1, 1],    d: [.30, .32, .35], bg: DARK },
  { name: 'Clay white',       a: [.84, .84, .85], b: [.11, .11, .12], c: [1, 1, 1],    d: [.20, .24, .28], bg: CLAY },
  { name: 'Daylight city',    a: [.58, .59, .61], b: [.26, .25, .24], c: [1, 1, 1],    d: [.45, .48, .54], bg: DAY },
  { name: 'Glacier glass',    a: [.40, .50, .60], b: [.30, .34, .38], c: [1, 1, 1],    d: [.55, .60, .68], bg: LIT },
  // A second bank, weighted toward gradients that survive REPEATS: their ends are close in value
  // and hue, so a mirrored or repeated walk meets itself without an obvious seam.
  { name: 'Verdigris',        a: [.34, .46, .44], b: [.30, .34, .28], c: [1, 1, 1],    d: [.35, .52, .62], bg: DARK },
  { name: 'Oxide',            a: [.44, .28, .22], b: [.36, .22, .16], c: [1, .95, .9], d: [.00, .10, .20], bg: DARK },
  { name: 'Ink and salt',     a: [.50, .52, .58], b: [.48, .48, .52], c: [1, 1, 1],    d: [.00, .10, .20], bg: DARK },
  { name: 'Sodium',           a: [.56, .42, .18], b: [.42, .32, .12], c: [1, 1, .85],  d: [.18, .12, .05], bg: DARK },
  { name: 'Cyanotype',        a: [.24, .34, .50], b: [.24, .32, .44], c: [1, 1, 1],    d: [.55, .62, .72], bg: DARK },
  { name: 'Tarnish',          a: [.46, .44, .38], b: [.26, .28, .24], c: [1, 1.2, .9], d: [.10, .20, .35], bg: DARK },
  { name: 'Aubergine',        a: [.38, .28, .44], b: [.34, .24, .38], c: [1, 1, 1],    d: [.20, .05, .35], bg: DARK },
  { name: 'Sea ice',          a: [.52, .60, .62], b: [.30, .34, .34], c: [1, 1, 1],    d: [.45, .55, .60], bg: LIT },
  { name: 'Foundry',          a: [.42, .32, .28], b: [.40, .28, .20], c: [1, .85, .6], d: [.05, .25, .45], bg: DARK },
  { name: 'Chalk and slate',  a: [.62, .63, .64], b: [.28, .29, .31], c: [1, 1, 1],    d: [.55, .58, .62], bg: CLAY }
];

/* ── state — flat and serialisable ─────────────────────────────────────────────────────── */
const state = {
  // camera
  tgtX: 0, tgtY: 0, tgtZ: 0,
  camMode: 0,                      // 0 = orbit around the target, 1 = free flight
  flyX: 0, flyY: 0, flyZ: 5.2, flyYaw: -1.5708, flyPitch: 0, flySpeed: 1.0,
  camDist: 5.2, camAzim: 0.9, camElev: 0.35, fov: 1.3, autoSpin: 0.0,
  // structure
  prim: 0, primStyle: 0, primSize: 1.0, primRound: 0.06, primAux: 0.35, primThick: 0.03,
  iters: 8, ifsScale: 1.9, ifsRotX: 0, ifsRotY: 0, ifsRotZ: 0,
  ifsCx: 1.0, ifsCy: 1.0, ifsCz: 1.0,
  feedback: 0, bailout: 6.0, juliaCx: 0.0, juliaCy: 0.0, juliaCz: 0.0,
  // march
  aa: 1, aaExport: 2, idleRefine: 0, flameVoxel: 0, voxelGrid: 128, flameBeam: 1,
  bestDepth: 0, scaleCap: 0,
  boxTrim: 1.0,
  animTime: 0, animEase: 1, animFlame: 0, animCamera: 1,  animLoop: 1,
  animLength: 10,
  vidFps: 30, vidSize: 1, vidQuality: 1,
  crop: 0, cropCx: 0, cropCy: 0, cropCz: 0, cropSx: 2, cropSy: 2, cropSz: 2, normEps: 1.0,
  steps: 128, stepScale: 0.85, maxDist: 40, eps: 0.0009,
  // light
  lightAzim: 55, lightElev: 42, ambient: 0.30, ao: 0.75, aoRadius: 0.2, shadow: 0.0,
  spec: 0.55, rim: 0.9, fog: 0.35, reflect: 0.55, fresnel: 0.6, metal: 0.0, bounces: 0,
  transp: 0.0, ior: 1.48, absorb: 0.6, disp: 0.0,
  // colour
  seamSurf: 0,
  flame: null,
  seed: 1337,
  xShards: 9, xFacets: 6, xLen: 1.3, xRad: 0.045, xTip: 1.15, xSpread: 1.0, xVary: 0.85,
  cityStreet: 0.28, cityHeight: 0.9, cityVar: 0.7, cityDetail: 0.0,
  sun: 0.0, haze: 0.0,
  palette: 0, iris: '', irisName: '', trapScale: 0.55, trapShift: 0.12, trapChan: 0, selBlend: 0.35,
  colSrc: 0, colRepeat: 1, colMirror: 0, colRev: 0, colGamma: 1,
  glow: 0.0, exposure: 1.25, sat: 1.0,
  // user image
  envAmt: 0.0, envGain: 1.0, envRot: 0.0, texAmt: 0.0, texScale: 0.35,
  // framing + export
  aspect: 0, exportSize: 1,
  // quality
  renderScale: 0.75,
  stack: []
};

// Pristine defaults, snapshotted before anything touches state. Presets store only what differs
// from this and reset to it on load, which is what makes loading deterministic.
const DEFAULT_STATE = JSON.parse(JSON.stringify(state));

/* ── control schema — drives the panel AND declares ranges ─────────────────────────────── */
const GROUPS = [
  ['Camera', [
    ['camDist',  'Distance',    1.2, 40,  0.05, 2, 'orbit'],
    ['fov',      'FOV',         0.5, 3.0, 0.01, 2],
    ['autoSpin', 'Auto-spin',  -1.5, 1.5, 0.01, 2, 'orbit'],
    ['tgtX',     'Target X',   -8, 8, 0.005, 3, 'orbit'],
    ['tgtY',     'Target Y',   -8, 8, 0.005, 3, 'orbit'],
    ['tgtZ',     'Target Z',   -8, 8, 0.005, 3, 'orbit']
  ]],
  ['IFS recursion', [
    ['iters',    'Iterations',  1, 24,   1,     0],
    ['ifsScale', 'Scale/pass',  0.3, 3.0, 0.005, 3],
    ['ifsRotX',  'Rot X\u00b0', -180, 180, 0.5, 1],
    ['ifsRotY',  'Rot Y\u00b0', -180, 180, 0.5, 1],
    ['ifsRotZ',  'Rot Z\u00b0', -180, 180, 0.5, 1],
    ['ifsCx',    'Fixed X',   -3, 3, 0.005, 3],
    ['ifsCy',    'Fixed Y',   -3, 3, 0.005, 3],
    ['ifsCz',    'Fixed Z',   -3, 3, 0.005, 3],
    ['bailout',  'Bailout',    1.5, 24, 0.1,  1],
    ['juliaCx',  'Julia C x', -2, 2, 0.005, 3],
    ['juliaCy',  'Julia C y', -2, 2, 0.005, 3],
    ['juliaCz',  'Julia C z', -2, 2, 0.005, 3]
  ]],
  ['Primitive', [
    ['primSize',  'Size',   0.05, 3,   0.01,  2],
    ['primRound', 'Round',  0.0,  0.6, 0.005, 3],
    ['primAux',   'Aux',    0.02, 1.5, 0.01,  2],
    ['primThick', 'Shell / frame thickness', 0.002, 0.4, 0.002, 3]
  ]],
  ['Lighting', [
    ['lightAzim', 'Light azim\u00b0', 0, 360, 1,    0],
    ['lightElev', 'Light elev\u00b0', -20, 90, 1,   0],
    ['ambient',   'Ambient',   0, 1,   0.005, 3],
    ['ao',        'AO',        0, 3,   0.01,  2],
    ['aoRadius',  'AO radius', 0.01, 3, 0.005, 3],
    ['shadow',    'Shadows',   0, 1,   0.01,  2],
    ['spec',      'Specular',  0, 2,   0.01,  2],
    ['rim',       'Rim',       0, 3,   0.01,  2],
    ['fog',       'Fog',       0, 3,   0.01,  2]
  ]],
  ['Crystal', [
    ['seed',    'Seed',      1, 9999, 1,   0],
    ['xShards', 'Shards',    1, 14,  1,     0],
    ['xFacets', 'Facets',    3, 12,  1,     0],
    ['xLen',    'Length',    0.1, 4, 0.01,  2],
    ['xRad',    'Radius',    0.004, 0.4, 0.002, 3],
    ['xTip',    'Point length', 0, 1.45, 0.005, 3],
    ['xSpread', 'Spread',    0, 1,   0.01,  2],
    ['xVary',   'Variation', 0, 1,   0.01,  2]
  ]],
  ['City', [
    ['cityStreet', 'Street width',    0.02, 0.9, 0.005, 3],
    ['cityHeight', 'Building height', 0.05, 4,   0.01,  2],
    ['cityVar',    'Height variance', 0,    1,   0.01,  2],
    ['cityDetail', 'Facade detail',   0,    1,   0.01,  2]
  ]],
  ['Sky', [
    ['sun',  'Sun', 0, 2, 0.01, 2],
    ['haze', 'Haze', 0, 2, 0.01, 2]
  ]],
  ['Image', [
    ['envAmt',   'Environment',   0, 1,   0.01,  2],
    ['envGain',  'Env brightness',0, 3,   0.01,  2],
    ['envRot',   'Env rotate',    0, 1,   0.005, 3],
    ['texAmt',   'Surface texture', 0, 1, 0.01,  2],
    ['texScale', 'Texture scale', 0.02, 3, 0.01, 2]
  ]],
  ['Colour', [
    ['trapScale', 'Trap scale', 0, 3,   0.005, 3],
    ['trapShift', 'Trap shift', 0, 1,   0.005, 3],
    ['glow',      'Glow',       0, 2,   0.01,  2],
    ['exposure',  'Exposure',   0.2, 3, 0.01,  2],
    ['sat',       'Saturation', 0, 2,   0.01,  2]
  ]],
  ['Quality', [
    ['stepScale',   'Step scale', 0, 1.0, 0.005, 3],
    ['maxDist',     'Max distance', 4, 120, 0.5,  1],
    ['eps',         'Hit epsilon', 0.0002, 0.006, 0.0001, 4],
    ['normEps',     'Normal smoothing', 0.5, 4, 0.05, 2],
    ['renderScale', 'Resolution',  0.25, 1.5, 0.05, 2]
  ]]
];

/* Groups that belong on the STRUCTURE panel (right). Everything else is look and output, and
   stays on the left. The split is "what am I building" vs "how is it presented". */
const RIGHT_GROUPS = new Set(['Primitive', 'IFS recursion', 'City', 'Crystal']);

/* ── GL bootstrap ──────────────────────────────────────────────────────────────────────── */
const cv = document.getElementById('c');
const gl = cv.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false });
if(!gl){
  document.body.innerHTML =
    '<p style="color:#8ab8ff;font:13px ui-monospace,monospace;padding:40px">' +
    'WebGL 2 required — Chrome, Firefox, or Safari 15+.</p>';
  throw new Error('no webgl2');
}

let vao = null, buf = null;
function makeQuad(){
  vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
}
makeQuad();

let cache = createProgramCache(gl, { max: 24 });
let cur = null, curSig = '', wantSig = '', wantSince = 0;

const $ = id => document.getElementById(id);
const setStat = s => { const e = $('stat'); if(e) e.textContent = s; };

/* ── config derived from state (the only thing that can trigger a recompile) ───────────── */
function currentCfg(){
  return {
    stack:  state.stack.map(sl => ({ type: sl.type, p: sl.p.slice() })),
    prim:   state.prim,
    flameN: resolveFlame(state.flame).length,
    flameVars: flameVars(state.flame),
    // NOT a ternary: this is a three-way mode, and coercing it to 0/1 silently turned
    // `image box` into `nearest fixed point`. The exact rule never reached the shader.
    flameSelect: (state.flame && state.flame.select) | 0,
    flameXaos: resolveFlame(state.flame).xaos || null,
    voxel: !!(state.flameVoxel && state.flame && voxField),
    flameBeam: state.flameBeam,
    bestDepth: !!state.bestDepth,
    scaleCap: state.scaleCap,
    crop: !!state.crop,
    primStyle: Math.round(state.primStyle),
    iters:  Math.round(state.iters),
    steps:  Math.round(state.steps),
    ao:     state.ao > 0.001,
    shadow: state.shadow > 0.001,
    glow:   state.glow > 0.001,
    seamSurf: state.seamSurf > 0.5,
    aa: renderAA,
    transp: state.transp > 0.005 && state.bounces > 0,
    disp:   state.transp > 0.005 && state.bounces > 0 && state.disp > 0.005,
    feedback: Math.round(state.feedback),
    env:      imgReady && state.envAmt > 0.001,
    tex:      imgReady && state.texAmt > 0.001,
    bounces: Math.round(state.bounces)
  };
}

/* ── confirm shader rebuilds ─────────────────────────────────────────────────────────────
   Controls tagged 'baked' compile into the shader. A rebuild can take seconds on a phone,
   so with "Confirm shader rebuilds" on (the default) the old shader keeps rendering and an
   Apply button appears; Enter or Apply builds once. Uniform sliders stay live. */
let confirmBuild = true;
try { const v = localStorage.getItem('c3d.confirm'); if(v !== null) confirmBuild = v === '1'; } catch(_){}
let heldSig = null, approvedSig = null, approveNext = false;
function holdSig(sig){
  heldSig = sig;
  const b = document.getElementById('applyBtn');
  if(b) b.hidden = !sig;
}
function approveHeld(){ if(heldSig){ approveNext = true; } }
// nothing may wait for a switch that the setup in use doesn't show
const confirmShown = () => !window.__kit || window.__kit.itemShown('confirmBuild');

function syncProgram(now){
  const cfg = currentCfg();
  const sig = signature(cfg);
  if(approveNext){ approvedSig = sig; approveNext = false; }   // Apply / preset / undo: take whatever is current now
  if(sig === curSig){ if(heldSig) holdSig(null); return; }
  if(cache.has(cfg)){
    const r = cache.request(cfg);
    if(r.ready){ cur = r.entry; curSig = sig; if(heldSig) holdSig(null); setStat('cached \u00b7 ' + cache.size() + ' programs'); return; }
  }
  // Confirm mode: a change that needs a new shader ('baked' controls) waits for Apply / Enter.
  // The first build, presets, starters, undo/redo and .flame imports go straight through.
  if(confirmBuild && curSig && sig !== approvedSig && confirmShown()){
    if(heldSig !== sig) holdSig(sig);
    return;
  }
  if(heldSig) holdSig(null);
  if(wantSig !== sig){ wantSig = sig; wantSince = now; setStat('building\u2026'); }
  if(now - wantSince < 140) return;          // debounce: dragging past a threshold shouldn't
  const r = cache.request(cfg);              // kick off a build every frame
  if(r.error){
    console.error('[catoptron3d] shader build failed\n' + r.error);
    setStat('build failed \u2014 see console');
    curSig = sig;                            // don't retry in a loop
    return;
  }
  if(r.ready){
    cur = r.entry; curSig = sig;
    setStat('shader ' + Math.round(r.entry.ms) + ' ms \u00b7 ' +
            Math.round(r.entry.src.length / 1024) + ' KB' + (cache.parallel ? '' : ' \u00b7 sync'));
    $('boot')?.classList.add('done');
  }
}

/* ── uniform push ──────────────────────────────────────────────────────────────────────── */
const u1 = (L, n, v) => { if(L[n]) gl.uniform1f(L[n], v); };
const u2 = (L, n, a, b) => { if(L[n]) gl.uniform2f(L[n], a, b); };
const u3 = (L, n, a, b, c) => { if(L[n]) gl.uniform3f(L[n], a, b, c); };
const u4 = (L, n, a, b, c, d) => { if(L[n]) gl.uniform4f(L[n], a, b, c, d); };

function camPos(){
  if(state.camMode) return [state.flyX, state.flyY, state.flyZ];
  // Orbit AROUND the target, not around the origin. Imported flames are rarely centred on the
  // origin — a Jerusalem cube occupies [0,1]^3 — so without this they sit off to one side and
  // orbiting swings them out of frame.
  const ce = Math.cos(state.camElev), se = Math.sin(state.camElev);
  return [state.tgtX + Math.cos(state.camAzim) * ce * state.camDist,
          state.tgtY + se * state.camDist,
          state.tgtZ + Math.sin(state.camAzim) * ce * state.camDist];
}

// Where the camera looks. In orbit that is the target; in flight it is one unit ahead, which is
// all the shader needs since it only uses the DIRECTION.
function flyFwd(){
  const cp = Math.cos(state.flyPitch);
  return [Math.cos(state.flyYaw) * cp, Math.sin(state.flyPitch), Math.sin(state.flyYaw) * cp];
}

function camTgt(){
  if(!state.camMode) return [state.tgtX, state.tgtY, state.tgtZ];
  const f = flyFwd();
  return [state.flyX + f[0], state.flyY + f[1], state.flyZ + f[2]];
}

// Switching modes must not move the picture. Going INTO flight, the fly camera takes the orbit
// camera's exact position and heading; coming OUT, the target is placed ahead along the current
// heading at the orbit distance. Without this the view jumps and the mode is unusable for
// composing, which is the whole point of having it.
function syncCameraMode(toFly){
  if(toFly){
    const p = camPos();
    state.flyX = p[0]; state.flyY = p[1]; state.flyZ = p[2];
    const d = [state.tgtX - p[0], state.tgtY - p[1], state.tgtZ - p[2]];
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    state.flyPitch = Math.asin(Math.max(-1, Math.min(1, d[1] / len)));
    state.flyYaw = Math.atan2(d[2], d[0]);
  } else {
    const f = flyFwd();
    state.tgtX = state.flyX + f[0] * state.camDist;
    state.tgtY = state.flyY + f[1] * state.camDist;
    state.tgtZ = state.flyZ + f[2] * state.camDist;
    state.camElev = Math.max(-1.5, Math.min(1.5, -state.flyPitch));
    state.camAzim = Math.atan2(-f[2], -f[0]);
  }
}

// Supersampling is compile-time, so switching it swaps the PROGRAM. The viewport stays at 1 and
// exports use the higher count: paying 4x or 9x per frame while orbiting would be miserable,
// paying it once for a saved image is free.
let renderAA = 1;

// Render once with a different sample count.
//
// Setting renderAA alone is not enough and quietly did nothing: `cur` is only swapped by
// syncProgram, which runs in the FRAME LOOP. Export and quick render call renderScene directly,
// so they kept using the program built for the viewport — every save came out at 1x1 however
// the control was set. The program has to be requested here, and waited for, because a parallel
// compile is not ready on the same tick.
// Wait for a program WITHOUT blocking the main thread.
//
// The previous version spun on cache.request in a while loop. That cannot work: a parallel
// shader compile reports completion through the GL driver, and the driver generally needs the
// main thread to return to the event loop before it will. Busy-waiting blocks the very thing it
// is waiting for, so the loop ran its full 8-second timeout with the tab frozen and then gave up
// and fell back to 1x1 — which is exactly what "the browser freezes and the image will not save"
// looks like from outside.
function awaitProgram(cfg, ms = 10000){
  return new Promise(resolve => {
    const t0 = performance.now();
    const tick = () => {
      const r = cache.request(cfg);
      if(r.ready || r.error || performance.now() - t0 > ms) return resolve(r);
      requestAnimationFrame(tick);            // yield, so the link can actually finish
    };
    tick();
  });
}

// True while an export owns the canvas. The frame loop must not resize or draw over it.
let exporting = false;

async function withSamples(n, draw){
  const want = Math.max(1, Math.min(4, Math.round(n)));
  const prevAA = renderAA, prevCur = cur, prevSig = curSig;
  let entry = cur, used = 1, ok = true;

  if(want !== 1){
    renderAA = want;
    const cfg = currentCfg();
    renderAA = prevAA;
    const r = await awaitProgram(cfg);
    if(r.ready){ entry = r.entry; used = want; }
    else ok = false;
  }
  renderAA = used; cur = entry;
  // AWAIT the draw. It is allowed to be async — the tiled export yields between tiles — and
  // without this the finally below runs the moment the callback hits its first await: the
  // supersampled program and the sample count are restored while the tiles are still rendering,
  // and the caller carries on and encodes a half-drawn canvas. That is not a subtle degradation,
  // it is the wrong image.
  try { await draw(used, ok); }
  finally { renderAA = prevAA; cur = prevCur; curSig = prevSig; }
}



function renderScene(w, h){
  if(!cur || !cur.locs) return;
  const L = cur.locs;
  gl.useProgram(cur.prog);
  gl.bindVertexArray(vao);
  gl.viewport(0, 0, w, h);

  u2(L, 'uRes', tileFullW || w, tileFullH || h);
  u2(L, 'uTileOrigin', tileOx, tileOy);
  u1(L, 'uTime', animTime);

  const cp = camPos();
  u3(L, 'uCamPos', cp[0], cp[1], cp[2]);
  { const t = camTgt(); u3(L, 'uCamTgt', t[0], t[1], t[2]); }
  u1(L, 'uFov', state.fov);

  u1(L, 'uMinDist', 0.001);
  u1(L, 'uMaxDist', state.maxDist);
  u1(L, 'uStepScale', state.stepScale);
  u1(L, 'uEps', state.eps);
  u1(L, 'uNormEps', state.normEps);

  u3(L, 'uIfsCenter', state.ifsCx, state.ifsCy, state.ifsCz);
  u1(L, 'uIfsScale', state.ifsScale);
  u3(L, 'uIfsRot', state.ifsRotX, state.ifsRotY, state.ifsRotZ);
  u1(L, 'uBailout', state.bailout);
  u3(L, 'uJuliaC', state.juliaCx, state.juliaCy, state.juliaCz);

  u1(L, 'uPrimSize', state.primSize);
  u1(L, 'uPrimRound', state.primRound);
  u1(L, 'uPrimAux', state.primAux);
  u1(L, 'uPrimThick', state.primThick);

  const la = state.lightAzim * Math.PI / 180, le = state.lightElev * Math.PI / 180;
  u3(L, 'uLightDir', Math.cos(la) * Math.cos(le), Math.sin(le), Math.sin(la) * Math.cos(le));
  u1(L, 'uAmbient', state.ambient);
  u1(L, 'uAoStr', state.ao);
  u1(L, 'uAoRadius', state.aoRadius);
  u1(L, 'uSpec', state.spec);
  u1(L, 'uReflect', state.reflect);
  u1(L, 'uFresnel', state.fresnel);
  u1(L, 'uMetal', state.metal);
  u1(L, 'uTransp', state.transp);
  u1(L, 'uIOR', state.ior);
  u1(L, 'uAbsorb', state.absorb);
  u1(L, 'uDisp', state.disp);
  u1(L, 'uRim', state.rim);
  u1(L, 'uFog', state.fog);

  const P = PALETTES[state.palette] || PALETTES[0];
  const useIris = state.palette === IRIS_PAL && syncIrisTex();
  u1(L, 'uPalLut', useIris ? 1 : 0);
  if(L['uPalTex'] && irisTex){
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, irisTex);
    gl.uniform1i(L['uPalTex'], 5);
    gl.activeTexture(gl.TEXTURE0);
  }
  u3(L, 'uPal0', P.a[0], P.a[1], P.a[2]);
  u3(L, 'uPal1', P.b[0], P.b[1], P.b[2]);
  u3(L, 'uPal2', P.c[0], P.c[1], P.c[2]);
  u3(L, 'uPal3', P.d[0], P.d[1], P.d[2]);
  const bg = P.bg || DARK;
  u3(L, 'uBgTop', bg[0][0], bg[0][1], bg[0][2]);
  u3(L, 'uBgBot', bg[1][0], bg[1][1], bg[1][2]);
  // Uniform ARRAYS are uploaded whole, at the [0] location, and at exactly their ACTIVE length.
  //
  // Two traps here, both silent. WebGL enumerates an array as a single active uniform named
  // "uFlameMi[0]" — the other indices are not in the list at all, so a per-index location lookup
  // would upload transform 1 and quietly drop the rest. And the driver trims each array
  // INDEPENDENTLY to the highest index that array is actually indexed with, so uFlameFp can come
  // back shorter than uFlameMi; uploading more than that is an error, not a harmless overrun.
  const fm = resolveFlame(state.flame);
  if(fm.length){
    const sizes = cur.sizes || {};
    const put = (nm, per, pick, setter) => {
      const loc = L[nm + '[0]'];
      if(!loc) return;
      const n = sizes[nm + '[0]'] || fm.length;
      const buf = new Float32Array(n * per);
      for(let i = 0; i < Math.min(n, fm.length); i++) buf.set(pick(fm[i]), i * per);
      setter(loc, buf);
    };
    put('uFlameMi', 9, m => {
      const I = m.Mi;                                  // row-major -> column-major
      return [I[0], I[3], I[6], I[1], I[4], I[7], I[2], I[5], I[8]];
    }, (loc, b) => gl.uniformMatrix3fv(loc, false, b));
    put('uFlameTi', 3, m => m.Ti, (loc, b) => gl.uniform3fv(loc, b));
    put('uFlameFp', 3, m => m.fp, (loc, b) => gl.uniform3fv(loc, b));
    put('uFlameEx', 1, m => [m.expand], (loc, b) => gl.uniform1fv(loc, b));
    put('uFlameVAmt', 1, m => [m.vamt], (loc, b) => gl.uniform1fv(loc, b));
    // 12 parameter slots per xform, across three vec4 arrays
    put('uFlameVP', 4, m => m.vp.slice(0, 4),  (loc, b) => gl.uniform4fv(loc, b));
    put('uFlameVQ', 4, m => m.vp.slice(4, 8),  (loc, b) => gl.uniform4fv(loc, b));
    put('uFlameVR', 4, m => m.vp.slice(8, 12), (loc, b) => gl.uniform4fv(loc, b));
    put('uFlameBLo', 3, m => m.blo || [0, 0, 0], (loc, b) => gl.uniform3fv(loc, b));
    put('uFlameBHi', 3, m => m.bhi || [0, 0, 0], (loc, b) => gl.uniform3fv(loc, b));
    const hull = fm.hull || { lo: [-1, -1, -1], hi: [1, 1, 1] };
    u3(L, 'uHullLo', hull.lo[0], hull.lo[1], hull.lo[2]);
    u3(L, 'uHullHi', hull.hi[0], hull.hi[1], hull.hi[2]);
  }
  u1(L, 'uSeed', state.seed);
  u1(L, 'uXShards', state.xShards);
  u1(L, 'uXFacets', state.xFacets);
  u1(L, 'uXLen', state.xLen);
  u1(L, 'uXRad', state.xRad);
  u1(L, 'uXTip', state.xTip);
  u1(L, 'uXSpread', state.xSpread);
  u1(L, 'uXVary', state.xVary);
  u1(L, 'uCityStreet', state.cityStreet);
  u1(L, 'uCityHeight', state.cityHeight);
  u1(L, 'uCityVar', state.cityVar);
  u1(L, 'uCityDetail', state.cityDetail);
  u1(L, 'uSun', state.sun);
  u1(L, 'uEnvAmt', state.envAmt);
  u1(L, 'uEnvGain', state.envGain);
  u1(L, 'uEnvRot', state.envRot);
  u1(L, 'uTexAmt', state.texAmt);
  u1(L, 'uTexScale', state.texScale);
  if(L['uSdf'] && voxTex){
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, voxTex);
    gl.uniform1i(L['uSdf'], 3);
    u3(L, 'uSdfLo', voxField.lo[0], voxField.lo[1], voxField.lo[2]);
    u3(L, 'uSdfHi', voxField.hi[0], voxField.hi[1], voxField.hi[2]);
    u1(L, 'uSdfRange', voxField.range);
  }
  if(L['uImg'] && imgTex){
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.uniform1i(L['uImg'], 0);
  }
  u1(L, 'uHaze', state.haze);
  u1(L, 'uTrapScale', state.trapScale);
  u1(L, 'uTrapChan', state.trapChan);
  u1(L, 'uColSrc', state.colSrc);
  u1(L, 'uColRepeat', state.colRepeat);
  u1(L, 'uColMirror', state.colMirror);
  u1(L, 'uColRev', state.colRev);
  u1(L, 'uColGamma', state.colGamma);
  u1(L, 'uSelBlend', state.selBlend);
  u1(L, 'uBoxTrim', state.boxTrim);
  u3(L, 'uCropLo', state.cropCx - state.cropSx * 0.5,
                   state.cropCy - state.cropSy * 0.5,
                   state.cropCz - state.cropSz * 0.5);
  u3(L, 'uCropHi', state.cropCx + state.cropSx * 0.5,
                   state.cropCy + state.cropSy * 0.5,
                   state.cropCz + state.cropSz * 0.5);
  u1(L, 'uTrapShift', state.trapShift);
  u1(L, 'uGlow', state.glow);
  u1(L, 'uExposure', state.exposure);
  u1(L, 'uSat', state.sat);

  state.stack.forEach((sl, i) => {
    const op = OPS[sl.type];
    for(let b = 0; b < bankCount(op); b++){
      u4(L, `uP${i}_${b}`,
        sl.p[b * 4 + 0] ?? 0, sl.p[b * 4 + 1] ?? 0,
        sl.p[b * 4 + 2] ?? 0, sl.p[b * 4 + 3] ?? 0);
    }
    u3(L, `uO${i}`, sl.o[0], sl.o[1], sl.o[2]);
    u3(L, `uR${i}`, sl.r[0], sl.r[1], sl.r[2]);
  });

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}


/* ── starters ──────────────────────────────────────────────────────────────────────────────
   Mirror folds are isometries, so they want IFS contraction at 1.0 — iterating then reaches
   further out through the tiling instead of shrinking. The fractal default of 1.9 collapses
   them, which makes mirror mode nearly undiscoverable without these.                        */
const STARTERS = {
  // The boot state. Listed FIRST and used by both startup and New, so the thing the app opens
  // with is always reachable again — it used to be hand-built at boot and existed nowhere in
  // this table, which meant loading any other starter lost it for good.
  'Folded frames': {
    stack: [{ t: 8, p: [0.42] }, { t: 5, p: [1.0] }],
    set: { iters: 8, ifsScale: 1.9, ifsCx: 1, ifsCy: 1, ifsCz: 1,
           prim: 0, primStyle: 0, primSize: 1.0, primRound: 0.06,
           aa: 1, aaExport: 2, idleRefine: 0, flameVoxel: 0, voxelGrid: 128, flameBeam: 1,
  bestDepth: 0, scaleCap: 0,
  boxTrim: 1.0,
  animTime: 0, animEase: 1, animFlame: 0, animCamera: 1,  animLoop: 1,
  crop: 0, cropCx: 0, cropCy: 0, cropCz: 0, cropSx: 2, cropSy: 2, cropSz: 2, normEps: 1.0,
  steps: 128, stepScale: 0.85, eps: 0.0009, maxDist: 40,
           bounces: 0, reflect: 0.55, fresnel: 0.6, metal: 0,
           ao: 1.0, shadow: 0, fog: 0.35, haze: 0, sun: 0,
           ambient: 0.30, spec: 0.55, rim: 0.9,
           tgtX: 0, tgtY: 0, tgtZ: 0,
  camMode: 0,                      // 0 = orbit around the target, 1 = free flight
  flyX: 0, flyY: 0, flyZ: 5.2, flyYaw: -1.5708, flyPitch: 0, flySpeed: 1.0,
  camDist: 5.2, fov: 1.3, camAzim: 0.9, camElev: 0.35,
           palette: 0, trapScale: 0.55, trapShift: 0.12, glow: 0,
           sat: 1.0, exposure: 1.25, renderScale: 0.75 }
  },
  'Mirror room': {
    stack: [{ t: 13, p: [2, 2, 2] }, { t: 14, p: [0.9, 0.9, 0.9] }],
    set: { iters: 2, ifsScale: 1.0, prim: 0, primSize: 0.62, primRound: 0.05, steps: 192,
           bounces: 2, reflect: 0.62, ao: 0.8, fog: 0.18, camDist: 3.4, fov: 1.5,
           camAzim: 0.9, camElev: 0.35, palette: 2, trapScale: 0.5, exposure: 1.35 }
  },
  'Kaleidoscope tube': {
    stack: [{ t: 4, p: [6, 0, 2] }, { t: 12, p: [2, 1.5, 0] }, { t: 0, p: [0.95, 0, 0] }],
    set: { iters: 2, ifsScale: 1.0, prim: 4, primSize: 0.42, primRound: 0.10, primAux: 0.13,
           steps: 192, bounces: 2, reflect: 0.55, ao: 0.9, fog: 0.16, camDist: 2.6, fov: 1.7,
           camAzim: 1.5708, camElev: 0.02, palette: 1, trapScale: 0.8, exposure: 1.35 }
  },
  'Hex mirror hall': {
    stack: [{ t: 16, p: [0, 1.1, 1] }, { t: 12, p: [1, 1.8, 0] }],
    set: { iters: 3, ifsScale: 1.0, prim: 0, primSize: 0.45, primRound: 0.05, steps: 256,
           bounces: 2, reflect: 0.72, ao: 0.7, fog: 0.16, camDist: 2.4, fov: 1.6,
           camAzim: 0.9, camElev: 0.02, palette: 0, trapScale: 0.55, exposure: 1.45 }
  },
  'Mirror shells': {
    stack: [{ t: 15, p: [2.0, 0.0] }, { t: 13, p: [2.6, 2.6, 2.6] }],
    set: { iters: 2, ifsScale: 1.0, prim: 0, primSize: 0.9, primRound: 0.05, steps: 256,
           bounces: 2, reflect: 0.6, ao: 0.9, fog: 0.18, camDist: 6.0, fov: 1.2,
           camAzim: 0.9, camElev: 0.24, palette: 3, trapScale: 0.55, exposure: 1.35 }
  },
  'Folded city': {
    stack: [{ t: 17, p: [90, -90, 0] }],
    set: { iters: 1, ifsScale: 1.0, prim: 5, primSize: 0.42, primRound: 0.03, steps: 192,
           bounces: 0, reflect: 0.0, ao: 1.0, fog: 0.055, haze: 0.45, sun: 1.0,
           cityStreet: 0.34, cityHeight: 2.6, cityVar: 0.9, cityDetail: 0.0,
           camDist: 27, fov: 1.15, camAzim: -1.5708, camElev: 0.26,
           ambient: 0.42, spec: 0.2, rim: 0.3, palette: 7, trapScale: 0.4, trapShift: 0.25,
           sat: 0.8, exposure: 1.12, renderScale: 0.6 }
  },
  'Wire city': {
    stack: [{ t: 17, p: [90, -90, 0] }],
    set: { iters: 1, ifsScale: 1.0, prim: 5, primStyle: 2, primThick: 0.022,
           primSize: 0.42, steps: 256, bounces: 0, reflect: 0,
           ao: 1.0, fog: 0.05, haze: 0.35, sun: 1.0,
           cityStreet: 0.34, cityHeight: 2.6, cityVar: 0.9, cityDetail: 0.0,
           camDist: 24, fov: 1.15, camAzim: -1.5708, camElev: 0.24,
           ambient: 0.42, spec: 0.25, rim: 0.35, palette: 6, trapScale: 0.4, trapShift: 0.25,
           sat: 0.8, exposure: 1.15, renderScale: 0.6 }
  },
  'Clay corner': {
    stack: [{ t: 17, p: [90, -90, 0] }, { t: 17, p: [0, -90, 2] }],
    set: { iters: 1, ifsScale: 1.0, prim: 5, primSize: 0.42, primRound: 0.03, steps: 192,
           bounces: 0, reflect: 0.0, ao: 1.0, fog: 0.055, haze: 0.35, sun: 1.0,
           cityStreet: 0.34, cityHeight: 2.4, cityVar: 0.9, cityDetail: 0.0,
           camDist: 26, fov: 1.25, camAzim: -2.356, camElev: 0.35,
           ambient: 0.42, spec: 0.2, rim: 0.3, palette: 6, trapScale: 0.4, trapShift: 0.25,
           sat: 0.8, exposure: 1.12, renderScale: 0.6 }
  },
  'City vortex': {
    stack: [{ t: 18, p: [0.55, 1] }],
    set: { iters: 2, ifsScale: 1.0, prim: 5, primSize: 0.6, primRound: 0.03, steps: 192,
           bounces: 0, reflect: 0.0, ao: 1.0, fog: 0.09, haze: 0.4, sun: 1.0,
           cityStreet: 0.34, cityHeight: 1.4, cityVar: 0.9, cityDetail: 0.0,
           camDist: 20, fov: 1.25, camAzim: -1.5708, camElev: 0.78,
           ambient: 0.42, spec: 0.2, rim: 0.3, palette: 7, trapScale: 0.4, trapShift: 0.25,
           sat: 0.8, exposure: 1.12, renderScale: 0.6 }
  },
  'Crystal cluster': {
    stack: [{ t: 8, p: [0.0] }],
    set: { iters: 3, ifsScale: 0.8, ifsCx: 0, ifsCy: 0, ifsCz: 0, prim: 6, primStyle: 0,
           steps: 256, stepScale: 0.85, eps: 0.00035, seed: 1337,
           xShards: 10, xFacets: 6, xLen: 1.0, xRad: 0.035, xTip: 1.25, xSpread: 0.75, xVary: 0.85,
           bounces: 1, reflect: 0.6, fresnel: 0.9, metal: 0,
           ao: 1.1, fog: 0.08, haze: 0, sun: 0, ambient: 0.14, spec: 1.3, rim: 1.8,
           camDist: 2.8, fov: 1.2, camAzim: 0.9, camElev: 0.20,
           palette: 2, trapScale: 0.9, trapShift: 0.10, sat: 1.0, exposure: 1.6,
           renderScale: 0.7 }
  },
  'Crystal glass': {
    stack: [{ t: 8, p: [0.0] }],
    set: { iters: 3, ifsScale: 0.8, ifsCx: 0, ifsCy: 0, ifsCz: 0, prim: 6, primStyle: 0,
           steps: 256, stepScale: 0.85, eps: 0.00035, seed: 1337,
           xShards: 10, xFacets: 6, xLen: 1.0, xRad: 0.035, xTip: 1.25, xSpread: 0.75, xVary: 0.85,
           bounces: 4, reflect: 0.55, fresnel: 0.9, metal: 0,
           transp: 0.95, ior: 1.48, absorb: 1.2, disp: 0.0,
           ao: 1.0, fog: 0.05, haze: 0, sun: 0, ambient: 0.16, spec: 1.4, rim: 1.6,
           glow: 1.4, camDist: 2.8, fov: 1.2, camAzim: 0.9, camElev: 0.20,
           palette: 8, trapScale: 0.9, trapShift: 0.10, sat: 1.0, exposure: 1.6,
           renderScale: 0.55 }
  },
  'Crystal field': {
    stack: [{ t: 11, p: [2.6, 2.6, 2.6] }],
    set: { iters: 1, ifsScale: 1.0, prim: 6, primStyle: 0,
           steps: 256, stepScale: 0.85, eps: 0.00035, seed: 1337,
           xShards: 12, xFacets: 6, xLen: 1.1, xRad: 0.030, xTip: 1.25, xSpread: 1.0, xVary: 0.85,
           bounces: 1, reflect: 0.6, fresnel: 0.9, metal: 0,
           ao: 1.1, fog: 0.08, haze: 0, sun: 0, ambient: 0.14, spec: 1.3, rim: 1.8,
           camDist: 5.5, fov: 1.2, camAzim: 0.9, camElev: 0.14,
           palette: 2, trapScale: 0.9, trapShift: 0.10, sat: 1.0, exposure: 1.6,
           renderScale: 0.6 }
  },
  'Crystal lattice': {
    stack: [{ t: 19, p: [7, 1.2] }],
    set: { iters: 1, ifsScale: 1.0, prim: 4, primSize: 0.24, primRound: 0.04, primAux: 0.075,
           steps: 256, bounces: 0, reflect: 0.0, ao: 1.0, fog: 0.10, haze: 0, sun: 0,
           camDist: 13, fov: 0.95, camAzim: 0.85, camElev: 0.55,
           ambient: 0.32, spec: 0.5, rim: 0.6, palette: 5, trapScale: 0.6, trapShift: 0.15,
           sat: 1.0, exposure: 1.3, renderScale: 0.7 }
  },
  'Icosahedral': {
    stack: [{ t: 20, p: [2, 0.0] }, { t: 0, p: [0.0, 0.0, -1.0] }],
    set: { iters: 3, ifsScale: 1.0, prim: 2, primSize: 0.30, primRound: 0.05, steps: 256,
           bounces: 1, reflect: 0.55, fresnel: 0.45, metal: 0, ao: 1.0, fog: 0.15,
           haze: 0, sun: 0, camDist: 3.4, fov: 1.3, camAzim: 0.9, camElev: 0.28,
           ambient: 0.32, spec: 0.5, rim: 0.6, palette: 2, trapScale: 0.7, trapShift: 0.15,
           sat: 1.0, exposure: 1.3, renderScale: 0.7 }
  },
  'Hyperbolic': {
    stack: [{ t: 21, p: [2, 1.35] }, { t: 0, p: [0.0, 0.0, -0.8] }],
    set: { iters: 2, ifsScale: 1.0, prim: 2, primSize: 0.22, primRound: 0.05, steps: 256,
           bounces: 1, reflect: 0.55, fresnel: 0.45, metal: 0, ao: 1.0, fog: 0.15,
           haze: 0, sun: 0, camDist: 2.8, fov: 1.3, camAzim: 0.9, camElev: 0.26,
           ambient: 0.32, spec: 0.5, rim: 0.6, palette: 2, trapScale: 0.7, trapShift: 0.15,
           sat: 1.0, exposure: 1.3, renderScale: 0.7 }
  },
  'Mandelbox': {
    stack: [{ t: 5, p: [1.0] }, { t: 6, p: [0.5, 1.0] }],
    set: { iters: 12, ifsScale: 2.0, ifsCx: 0, ifsCy: 0, ifsCz: 0, feedback: 1, bailout: 20,
           prim: 2, primSize: 0.0, steps: 768, stepScale: 0.85, eps: 0.00006, maxDist: 120,
           bounces: 0, reflect: 0, ao: 1.0, fog: 0.02,
           camDist: 22, fov: 1.1, camAzim: 0.9, camElev: 0.28,
           ambient: 0.30, spec: 0.5, rim: 0.5, palette: 4, trapScale: 0.10, trapShift: 0.15,
           exposure: 1.3, renderScale: 0.55 }
  },
  'Mandelbulb': {
    stack: [{ t: 25, p: [8] }],
    set: { iters: 10, ifsScale: 1.0, ifsCx: 0, ifsCy: 0, ifsCz: 0, feedback: 1, bailout: 4,
           prim: 2, primSize: 0.0, steps: 512, stepScale: 0.85, eps: 0.00018, maxDist: 40,
           bounces: 0, reflect: 0, ao: 1.0, fog: 0.10,
           camDist: 2.5, fov: 1.2, camAzim: 0.9, camElev: 0.30,
           ambient: 0.30, spec: 0.5, rim: 0.5, palette: 5, trapScale: 1.1, trapShift: 0.15,
           exposure: 1.3, renderScale: 0.6 }
  },
  'Menger sponge': {
    stack: [{ t: 24, p: [3, 2] }],
    set: { iters: 4, ifsScale: 1.0, ifsCx: 0, ifsCy: 0, ifsCz: 0, feedback: 0,
           prim: 1, primSize: 1.0, primRound: 0.02, steps: 256, stepScale: 0.85,
           eps: 0.0005, maxDist: 40, bounces: 0, reflect: 0, ao: 1.0, fog: 0.10,
           camDist: 4.2, fov: 1.2, camAzim: 0.9, camElev: 0.30,
           ambient: 0.30, spec: 0.5, rim: 0.5, palette: 5, trapScale: 0.4, trapShift: 0.15,
           exposure: 1.3, renderScale: 0.7 }
  }
};

const STARTER_RESET = { tgtX: 0, tgtY: 0, tgtZ: 0, primStyle: 0, primThick: 0.03, seed: 1337,
                        transp: 0, ior: 1.48, absorb: 0.6, disp: 0,
                        xShards: 9, xFacets: 6, xLen: 1.3, xRad: 0.045, xTip: 1.15,
                        xSpread: 1.0, xVary: 0.85, feedback: 0, bailout: 6.0, stepScale: 0.85, eps: 0.0009, maxDist: 40,
                        primRound: 0.06, primAux: 0.35, juliaCx: 0, juliaCy: 0, juliaCz: 0, seamSurf: 0, fresnel: 0.6, metal: 0.0, sun: 0, haze: 0, cityDetail: 0, ambient: 0.30, spec: 0.55,
                        rim: 0.9, sat: 1.0, renderScale: 0.75, trapShift: 0.12 };

// Boot and New both come through here, and so does picking a factory entry from the list — one
// path, one format. The former Starters table is now engine/factory.js, generated from it by
// tools/gen-factory.mjs and verified to reproduce every starter exactly.
function applyStarter(name){
  const p = FACTORY_BY_NAME.get(name);
  if(!p) return;
  loadPreset(p);
  const nb = $('presetName');
  if(nb && !nb.value) nb.value = name;
  const sel = $('presetList');
  if(sel && [...sel.options].some(o => o.value === 'f:' + name)) sel.value = 'f:' + name;
  pushHistory();
  setStat('loaded \u201c' + name + '\u201d');
}




/* ── flame import ──────────────────────────────────────────────────────────────────────────
   A JWildfire .flame renders by chaos game, which a distance estimator cannot do. What it can
   do is run a contractive affine IFS BACKWARDS. So the LINEAR subset imports exactly and
   anything carrying a nonlinear variation is reported and skipped rather than approximated.  */

// Flames that ship with the app. They live as real .flame files in examples/ so they double as
// import test material; the panel just fetches them.
// Each entry may carry the view settings that make it look right on load. Without them an
// import lands on generic defaults and a perfectly good flame can render as a speck.
const EXAMPLE_FLAMES = [
  ['Flame IFS base', 'examples/flame-ifs-base.flame', {
    prim: 7, primSize: 0.6, iters: 12, ifsScale: 1.0, ifsCx: 0, ifsCy: 0, ifsCz: 0,
    tgtX: 0, tgtY: 0, tgtZ: 0,
  camMode: 0,                      // 0 = orbit around the target, 1 = free flight
  flyX: 0, flyY: 0, flyZ: 5.2, flyYaw: -1.5708, flyPitch: 0, flySpeed: 1.0,
    camDist: 1.2, camAzim: 0.388, camElev: 0.275, fov: 1.86,
    aaExport: 3, normEps: 1.6, steps: 384, stepScale: 0.175, maxDist: 118.5, eps: 0.0002,
    ao: 1.0, spec: 0.6, rim: 0.7, fog: 0.05, reflect: 0.74, bounces: 4,
    trapScale: 1.23, selBlend: 0.595, exposure: 1.3, renderScale: 1.5
  }, { select: 3, op: [0.2] }],
  ['Jerusalem cube (20 xforms)', 'examples/jerusalem-cube.flame', {
    iters: 7, bounces: 1, reflect: 0.35, ao: 1.0, fog: 0.05,
    ambient: 0.30, spec: 0.6, rim: 0.7,
    camAzim: 0.78, camElev: 0.42, palette: 5, exposure: 1.3, renderScale: 0.6
  }],
  // Originals: 3x3x3 cell selections, all axis-aligned so the image boxes stay disjoint and
  // the exact selection rule applies.
  ['Corner shell (original)', 'examples/corner-shell.flame', {
    iters: 5, bounces: 1, reflect: 0.35, renderScale: 0.6, camAzim: 0.78, camElev: 0.42 }],
  ['Checker sponge (original)', 'examples/checker-sponge.flame', {
    iters: 5, bounces: 1, reflect: 0.35, renderScale: 0.6, camAzim: 0.78, camElev: 0.42 }],
  ['Checker weave (xaos)', 'examples/checker-weave.flame', {
    iters: 5, bounces: 1, reflect: 0.35, renderScale: 0.6, camAzim: 0.78, camElev: 0.42 }],
  ['Beam lattice (original)', 'examples/beam-lattice.flame', {
    iters: 6, bounces: 1, reflect: 0.35, renderScale: 0.6, camAzim: 0.78, camElev: 0.42 }],
  ['Vicsek cross (original)', 'examples/vicsek-cross.flame', {
    iters: 6, bounces: 1, reflect: 0.35, renderScale: 0.65, camAzim: 0.78, camElev: 0.35 }],
  ['Sierpinski tetrahedron', 'examples/sierpinski-tetrahedron.flame', {
    iters: 9, camAzim: 0.9, camElev: 0.28, bounces: 1, reflect: 0.3, renderScale: 0.65
  }],
  ['Square corners (linear3D)', 'examples/square-corners-linear3d.flame', {
    iters: 9, camAzim: 0.9, camElev: 0.9, bounces: 1, reflect: 0.3, renderScale: 0.65
  }]
];

// Opening the Flame tab with nothing loaded shows an empty editor, which reads as broken. So
// the first visit loads the default example — ONCE per session, tracked by a flag rather than
// by "is there a flame", so that deliberately clearing it and coming back leaves it cleared.
let flameAutoTried = false;

function autoLoadFlame(){
  if(flameAutoTried || state.flame) return;
  flameAutoTried = true;
  const e = EXAMPLE_FLAMES[0];
  loadExampleFlame(e[1], e[0], e[2], e[3]);
}

async function loadExampleFlame(path, label, settings, extra){
  try {
    const r = await fetch('./' + path, { cache: 'no-cache' });
    if(!r.ok) throw new Error('HTTP ' + r.status);
    loadFlameText(await r.text(), label, settings, extra);
  } catch(e){
    console.error(e);
    setStat('could not load example (' + e.message + ') \u2014 serve the folder over http');
  }
}

// The picker lists the exact rule first because it is the right default; the stored ids keep
// their original meaning so old presets still mean what they meant.
const SEL_UI = [2, 3, 0, 1];

function refreshFlameLabel(){
  const e = $('flameName');
  if(!e) return;
  const n = resolveFlame(state.flame).length;
  const w = (state.flame && state.flame.warnings) ? state.flame.warnings.length : 0;
  e.textContent = state.flame
    ? state.flame.name + ' \u00b7 ' + n + ' active of ' + state.flame.maps.length +
      (w ? '  \u26a0 ' + w + ' warning' + (w > 1 ? 's' : '') + ' (console)' : '')
    : 'no flame \u2014 import one, or add a transform to build by hand';
  e.style.color = w ? 'var(--warn1)' : '';
}


/* ── keyframes ──────────────────────────────────────────────────────────────────────────────
   Each key is a full preset plus a time, so the format, the loader and its tolerance are reused
   rather than reinvented — and a saved preset can carry the whole animation.

   Playback samples the timeline and assigns the result to state. Baked parameters STEP, because
   interpolating one asks for a new shader every frame; that is checked in engine/anim.js and
   asserted in the tests. Sampling happens in the frame loop only while playing, so a still
   viewport costs nothing.                                                                      */
let timeline = [];                     // [{ t, preset }]
let playing = false, playTime = 0, playFrom = 0;

function tlSorted(){ return timeline.slice().sort((a, b) => a.t - b.t); }
function tlDuration(){ const k = tlSorted(); return k.length ? k[k.length - 1].t : 0; }

function addKey(){
  const t = +state.animTime.toFixed(3);
  const preset = capture(state, DEFAULT_STATE, OPS, 'key');
  const at = timeline.findIndex(k => Math.abs(k.t - t) < 1e-4);
  if(at >= 0) timeline[at] = { t, preset };            // replace, so re-keying a time works
  else timeline.push({ t, preset });
  if(t > state.animLength) state.animLength = Math.ceil(t);
  renderTimeline();
  setStat((at >= 0 ? 'replaced' : 'added') + ' key at ' + t.toFixed(2) + ' s');
}

function delKeyAt(t){
  timeline = timeline.filter(k => Math.abs(k.t - t) > 1e-4);
  renderTimeline();
}

// Adopt a sampled stack WITHOUT replacing the slot objects, whenever the shape allows.
//
// Every fold control closes over its slot: `v => { sl.p[pi] = v; }`. Assigning a fresh array to
// state.stack leaves those controls writing into objects that are no longer part of the state, so
// the slider moves, the readout updates, and nothing happens. It looks like the panel has died,
// and it happened the moment the timeline was scrubbed or played even once.
//
// Mutating in place keeps every binding valid. Only a genuine change of SHAPE — a different
// operator count or order — needs new objects, and that is the case where the panel has to be
// rebuilt anyway.
function adoptStack(next){
  const cur = state.stack;
  const same = Array.isArray(next) && Array.isArray(cur) && cur.length === next.length &&
               cur.every((sl, i) => sl.type === next[i].type);
  if(!same){ state.stack = next; return true; }
  cur.forEach((sl, i) => {
    const n = next[i];
    for(let k = 0; k < sl.p.length; k++) if(n.p[k] !== undefined) sl.p[k] = n.p[k];
    for(let k = 0; k < 3; k++){
      if(n.o[k] !== undefined) sl.o[k] = n.o[k];
      if(n.r[k] !== undefined) sl.r[k] = n.r[k];
    }
  });
  return false;
}

// The flame panel binds to its transform objects in the same way, so it needs the same treatment.
function adoptFlame(next){
  const cur = state.flame;
  if(!next){ if(cur){ state.flame = null; return true; } return false; }
  const same = cur && cur.maps && next.maps && cur.maps.length === next.maps.length &&
               (cur.select | 0) === (next.select | 0) &&
               cur.maps.every((m, i) => (m.vari | 0) === (next.maps[i].vari | 0));
  if(!same){ state.flame = next; return true; }
  cur.maps.forEach((m, i) => {
    const n = next.maps[i];
    ['M', 'T', 'rot', 'tr', 'vp'].forEach(f => {
      if(Array.isArray(m[f]) && Array.isArray(n[f]))
        for(let k = 0; k < m[f].length; k++) if(n[f][k] !== undefined) m[f][k] = n[f][k];
    });
    ['scale', 'vamt', 'weight'].forEach(f => { if(n[f] !== undefined) m[f] = n[f]; });
  });
  return false;
}

function gotoTime(t){
  state.animTime = t;
  const st = sampleTimeline(timeline, t, applyPreset, DEFAULT_STATE, OPS,
                            { easing: state.animEase, blendFlame: !!state.animFlame });
  if(!st) return;
  const keepKeys = state.animCamera ? [] : CAM_KEYS;   // optionally leave the camera alone
  for(const k in st){
    if(k === 'stack' || k === 'flame' || k === 'animTime') continue;
    if(keepKeys.includes(k)) continue;
    if(typeof st[k] === 'number') state[k] = st[k];
  }
  const rebuiltStack = adoptStack(st.stack);
  const rebuiltFlame = adoptFlame(st.flame || null);
  if(rebuiltStack) renderStack();
  if(rebuiltFlame){ renderXforms(); renderXaos(); refreshFlameLabel(); }
  renderEpoch++;
}

/* ── voxel field ────────────────────────────────────────────────────────────────────────────
   The flame estimator has to guess which map's image a point came from; the chaos game does not
   guess, because it IS the attractor's definition. Building the attractor and distance
   transforming it turns the flame into an ordinary signed distance field, which the existing
   marcher, normals, AO and reflections consume unchanged.

   The cost is a rebuild whenever the flame changes, and a hard detail ceiling at one voxel. It is
   a mode, not a replacement.                                                                   */
let voxField = null, voxTex = null, voxKey = '';

function voxSignature(){
  const fm = resolveFlame(state.flame);
  if(!fm.length) return '';
  return state.voxelGrid + ':' + fm.map(m =>
    m.M.map(v => v.toFixed(6)).join(',') + '|' + m.T.map(v => v.toFixed(6)).join(',')).join(';');
}

function disposeVox(){
  renderEpoch++;
  if(voxTex){ gl.deleteTexture(voxTex); voxTex = null; }
  voxField = null; voxKey = '';
}

function ensureVoxField(){
  if(!state.flameVoxel || !state.flame){ if(voxTex) disposeVox(); return; }
  const key = voxSignature();
  if(!key){ disposeVox(); return; }
  if(key === voxKey && voxTex) return;

  const fm = resolveFlame(state.flame);
  const G = Math.max(32, Math.min(256, Math.round(state.voxelGrid)));
  const samples = Math.min(8e6, G * G * G * 1.6);
  setStat('building voxel field \u2026 ' + G + '\u00b3');
  let f;
  try { f = buildField(fm, G, samples); }
  catch(e){
    console.warn('[catoptron3d] voxel build failed', e);
    setStat('voxel field could not be built \u2014 staying on the estimator');
    state.flameVoxel = 0;
    disposeVox();
    return;
  }
  if(voxTex) gl.deleteTexture(voxTex);
  voxTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_3D, voxTex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, G, G, G, 0, gl.RED, gl.UNSIGNED_BYTE, f.bytes);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  voxField = f; voxKey = key; renderEpoch++;
  setStat('voxel field ' + G + '\u00b3 \u00b7 ' + (100 * f.filled / f.total).toFixed(1)
          + '% occupied \u00b7 voxel ' + f.voxel.toFixed(4));
}

/* ── xaos ──────────────────────────────────────────────────────────────────────────────────
   A grid of toggles: row i, column j is "may xform i be followed by xform j".

   Only the on/off state is kept, not the magnitude, and that is a measured decision rather than
   a shortcut. Over a five-million-point chaos game, changing the WEIGHTS leaves the attractor's
   support identical — the difference shrinks to nothing as sampling improves, because weight
   shapes DENSITY and density is not geometry. A single xaos ZERO changes the support
   permanently. A surface renderer can only show the first thing, so that is all it stores.     */
function renderXaos(){
  const host = $('xaosGrid');
  if(!host) return;
  host.innerHTML = '';
  const fl = state.flame;
  const n = fl ? fl.maps.length : 0;
  if(!n){ host.innerHTML = '<p class="empty">No transforms.</p>'; return; }

  const tbl = document.createElement('table');
  tbl.className = 'xaos';
  const head = document.createElement('tr');
  head.append(document.createElement('th'));
  for(let j = 0; j < n; j++){
    const th = document.createElement('th');
    th.textContent = String(j + 1);
    head.append(th);
  }
  tbl.append(head);

  for(let i = 0; i < n; i++){
    const tr = document.createElement('tr');
    const rh = document.createElement('th');
    rh.textContent = 'T' + (i + 1);
    tr.append(rh);
    if(!fl.maps[i].chaos) fl.maps[i].chaos = Array.from({ length: n }, () => 1);
    while(fl.maps[i].chaos.length < n) fl.maps[i].chaos.push(1);
    for(let j = 0; j < n; j++){
      const td = document.createElement('td');
      const b = document.createElement('button');
      b.className = 'xa' + (fl.maps[i].chaos[j] ? ' on' : '');
      b.title = 'T' + (i + 1) + ' \u2192 T' + (j + 1);
      b.onclick = () => {
        fl.maps[i].chaos[j] = fl.maps[i].chaos[j] ? 0 : 1;
        renderXaos(); refreshFlameLabel(); pushHistory();
      };
      td.append(b);
      tr.append(td);
    }
    tbl.append(tr);
  }
  host.append(tbl);

  const note = document.createElement('p');
  note.className = 'note';
  const A = resolveFlame(state.flame).xaos || [];
  note.textContent = xaosIsTrivial(A)
    ? 'All transitions allowed \u2014 costs nothing and emits no extra code.'
    : 'Restricted: this is a graph-directed IFS, and each transform gets its own bounding box.';
  host.append(note);
}

/* ── flame transform editor ────────────────────────────────────────────────────────────────
   One card per xform. Each keeps its IMPORTED affine untouched and layers scale / rotate /
   translate on top, so "reset edits" restores the file exactly and a preset records the edits
   rather than a flattened matrix. The matrices are uniforms, so none of these sliders rebuild
   the shader — only adding, removing or disabling a transform does, because the COUNT is
   compiled in.                                                                              */
function renderXforms(){
  const host = $('xforms');
  if(!host) return;
  host.innerHTML = '';
  const fl = state.flame;
  if(!fl || !fl.maps.length){
    host.innerHTML = '<p class="empty">No transforms. Import a .flame, or press ' +
                     '<b>+ transform</b> to start from a plain 0.5 contraction.</p>';
    return;
  }

  fl.maps.forEach((x, i) => {
    const r = resolveXform(x);
    const card = document.createElement('div');
    const live = x.on !== false && !(isFinite(x.weight) && x.weight <= 0);
    card.className = 'xf' + (live ? '' : ' off');

    const head = document.createElement('div');
    head.className = 'xfhead';
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = 'T' + (i + 1);
    const sc = document.createElement('span');
    sc.className = 'sc';
    // a map at or above 1.0 cannot converge; say so rather than let it render as noise
    sc.textContent = !live ? 'inactive'
                   : r ? (r.scale < 0.999 ? '\u00d7' + r.scale.toFixed(3)
                                          : '\u00d7' + r.scale.toFixed(3) + ' not contractive')
                       : 'singular';
    if(live && r && r.scale >= 0.999) sc.style.color = 'var(--warn1)';
    head.append(nm, sc);
    head.append(
      mkBtn(x.on === false ? '\u25cb' : '\u25c9', () => {
        x.on = x.on === false; renderXforms(); refreshFlameLabel(); pushHistory();
      }),
      mkBtn('\u29c9', () => {
        if(fl.maps.length >= MAX_XFORMS){ setStat('8 transforms is the limit'); return; }
        fl.maps.splice(i + 1, 0, JSON.parse(JSON.stringify(x)));
        renderXforms(); refreshFlameLabel(); pushHistory();
      }),
      mkBtn('\u00d7', () => {
        fl.maps.splice(i, 1);
        fl.maps.forEach(y => { if(y.chaos) y.chaos.splice(i, 1); });
        if(!fl.maps.length) state.flame = null;
        renderXforms(); renderXaos(); refreshFlameLabel(); pushHistory();
      })
    );
    card.append(head);

    // Variation selector — the flame-editor move: swap linear3D for spherical on one xform.
    // Marked baked because the variation TYPE compiles in (each emits different inverse code);
    // its amount and parameter are uniforms and stay live.
    // Weight: the file's own value. In a chaos game it sets how often this xform is chosen,
    // which paints DENSITY; a distance-estimated surface has no density to paint, so above zero
    // it does not change what you see here. ZERO is different — the xform is then never chosen
    // and drops out of the attractor entirely, which is a real geometric change.
    card.append(mkSlider('Weight', 0, 5, 0.005,
                         isFinite(x.weight) ? x.weight : 1,
                         v => {
                           const was = (isFinite(x.weight) ? x.weight : 1) > 0;
                           x.weight = v;
                           if(was !== (v > 0)){ renderXforms(); renderXaos(); pushHistory(); }
                           else touchXform();
                         }, 3));
    card.append(mkSelect('Variation', FLAME_VARIATIONS.map(v => v.name), x.vari,
                         v => { x.vari = v; renderXforms(); touchXform(); pushHistory(); }, true));
    card.append(mkSlider('Var amount', -3, 3, 0.005, x.vamt,
                         v => { x.vamt = v; touchXform(); }, 3));
    // only the selected variation's own parameters are shown; slots are fixed, so a value set
    // for one variation is still there if you switch back
    const spec = FLAME_VARIATIONS[x.vari];
    (spec ? spec.params : []).forEach(([slot, label, mn, mx, st]) => {
      card.append(mkSlider(label, mn, mx, st, x.vp[slot],
                           v => { x.vp[slot] = v; touchXform(); }, 3));
    });
    card.append(mkSlider('Scale', 0.05, 2, 0.005, x.scale, v => { x.scale = v; touchXform(); }, 3));
    ['X', 'Y', 'Z'].forEach((ax, k) => card.append(
      mkSlider('Rotate ' + ax + '\u00b0', -180, 180, 0.5, x.rot[k],
               v => { x.rot[k] = v; touchXform(); }, 1)));
    // Move shows the TOTAL translation — the file's own offset plus any edit — because a panel
    // that reads 0 for an xform the file gives as (1, -1) is simply lying about the flame.
    // The edit is still stored separately, so `reset edits` restores the file exactly.
    ['X', 'Y', 'Z'].forEach((ax, k) => card.append(
      mkSlider('Move ' + ax, -4, 4, 0.005, x.T[k] + x.tr[k],
               v => { x.tr[k] = v - x.T[k]; touchXform(); }, 3)));
    host.append(card);
  });
}

// A slider edit changes uniforms only; just refresh the contraction readouts.
function touchXform(){
  const fl = state.flame;
  if(!fl) return;
  document.querySelectorAll('#xforms .xf .sc').forEach((el, i) => {
    const x = fl.maps[i];
    if(x.on === false || (isFinite(x.weight) && x.weight <= 0)){
      el.textContent = 'inactive'; el.style.color = ''; return;
    }
    const r = resolveXform(x);
    if(!r){ el.textContent = 'singular'; return; }
    el.textContent = '\u00d7' + r.scale.toFixed(3) + (r.scale < 0.999 ? '' : ' not contractive');
    el.style.color = r.scale < 0.999 ? '' : 'var(--warn1)';
  });
}

function addXform(){
  if(!state.flame) state.flame = { name: 'hand-built', maps: [] };
  if(state.flame.maps.length >= MAX_XFORMS){ setStat('8 transforms is the limit'); return; }
  state.flame.maps.push(identityXform());
  ensureFlameOp();
  renderXforms(); renderXaos(); rebuildGlobals(); refreshFlameLabel(); pushHistory();
}

function resetXformEdits(){
  if(!state.flame) return;
  state.flame.maps.forEach(x => { x.scale = 1; x.rot = [0, 0, 0]; x.tr = [0, 0, 0]; x.on = true; });
  renderXforms(); refreshFlameLabel(); pushHistory();
  setStat('edits reset to the imported flame');
}

// A flame with no Flame IFS fold in the stack renders nothing, which reads as a broken import.
// Every import gets a viewable setup, not just the first. This used to return early once any
// Flame IFS op existed, so loading a second flame kept the previous primitive, iteration count
// and epsilon — the new attractor rendered through the old settings and looked broken.
// Aim the orbit camera at the imported attractor and back off far enough to see all of it.
// Imported flames are rarely centred on the origin, and without this the object sits off frame.
function frameFlame(){
  const fm = resolveFlame(state.flame);
  if(!fm.length || !fm.hull) return;
  const { lo, hi } = fm.hull;
  state.tgtX = (lo[0] + hi[0]) * 0.5;
  state.tgtY = (lo[1] + hi[1]) * 0.5;
  state.tgtZ = (lo[2] + hi[2]) * 0.5;
  const r = 0.5 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  state.camDist = Math.max(1.2, r / Math.max(0.2, Math.tan(state.fov * 0.5)) * 1.15);
}

function ensureFlameOp(){
  if(!state.stack.some(sl => OPS[sl.type].name === 'Flame IFS')){
    state.stack = [newSlot(OPS.findIndex(o => o.name === 'Flame IFS'))];
  }
  state.iters = 8;
  state.ifsScale = 1.0;
  state.ifsCx = 0; state.ifsCy = 0; state.ifsCz = 0;
  state.prim = PRIMS.findIndex(p => p.name === 'Flame hull');
  state.primStyle = 0;
  state.eps = 0.0004;
  state.steps = 384;
  state.stepScale = 0.85;
  renderStack();
}

function loadFlameText(text, label, settings, extra){
  approveNext = true;
  try {
    const f = parseFlame(text);
    flameAutoTried = true;
    state.flame = f;
    // an example may pin its own selection rule; a bare import still defaults to the exact one
    f.select = (extra && extra.select !== undefined) ? extra.select : 2;
    ensureFlameOp();
    frameFlame();                              // point the camera at the attractor's own centre
    if(extra && extra.op){                     // Flame IFS op parameters, e.g. the selection bias
      const sl = state.stack.find(x => OPS[x.type].name === 'Flame IFS');
      if(sl) extra.op.forEach((v, i) => { sl.p[i] = v; });
      renderStack();
    }
    if(settings) Object.assign(state, settings);
    home = camNow();
    renderXforms(); renderXaos(); rebuildGlobals(); refreshFlameLabel(); pushHistory();
    if(f.warnings.length){
      console.warn('[catoptron3d] flame import:\n  ' + f.warnings.join('\n  '));
      setStat(f.maps.length + ' maps \u00b7 ' + f.warnings.length + ' skipped \u2014 see console');
    } else {
      setStat('imported ' + label + ' \u00b7 ' + f.maps.length + ' transforms');
    }
    showTab('flame');
  } catch(e){
    console.error(e);
    setStat('flame import failed: ' + e.message);
  }
}

function clearFlame(){
  flameAutoTried = true;
  state.flame = null;
  state.stack = state.stack.filter(sl => OPS[sl.type].name !== 'Flame IFS');
  renderStack(); renderXforms(); renderXaos(); rebuildGlobals(); refreshFlameLabel(); pushHistory();
  setStat('flame cleared');
}

function showTab(which){
  const fold = which === 'fold';
  $('paneFold').style.display  = fold ? '' : 'none';
  $('paneFlame').style.display = fold ? 'none' : '';
  $('tabFold').classList.toggle('on', fold);
  $('tabFlame').classList.toggle('on', !fold);
}


/* ── quick render ──────────────────────────────────────────────────────────────────────────
   The viewport is deliberately undersampled — Resolution defaults below 1, and it drops further
   while you are dragging — so the live image is softer and noisier than a save will be. This
   renders ONE frame at the exact dimensions the exporter would use and holds it on screen, so
   what you are looking at is the saved image, just scaled to fit.

   It is the export path minus the encode, which is the point: if the preview looks right the
   file will too, because the same call produced both. */
let previewHold = false;

async function quickRender(){
  if(!cur){ setStat('shader still building\u2026'); return; }
  if(exporting){ setStat('already rendering\u2026'); return; }
  const [sw, sh] = exportDims();
  const pw = cv.width, ph = cv.height;

  exporting = true;
  cv.width = sw; cv.height = sh;
  if(cv.width !== sw || cv.height !== sh){
    cv.width = pw; cv.height = ph; W = 0; H = 0;
    exporting = false;
    setStat('that size was refused by the browser');
    return;
  }
  let usedAA = 1;
  await withSamples(state.aaExport, (n, ok) => {
    usedAA = n;
    if(!ok) setStat('supersampled program would not build \u2014 rendering at 1\u00d71');
    renderScene(cv.width, cv.height);
  });
  if(gl.isContextLost()){
    exporting = false;
    setStat('context lost \u2014 reload and try a smaller window');
    return;
  }
  exporting = false;                     // the preview hold keeps the frame, not the export lock
  previewHold = true;
  $('quickBtn').classList.add('on');
  setStat('preview ' + sw + '\u00d7' + sh + ' at ' + usedAA + '\u00d7' + usedAA +
          ' \u2014 this is the save. Any change resumes live.');
}

// IDLE REFINEMENT.
//
// The viewport renders one ray per pixel, below full resolution, and drops further while you
// drag. That is right for interactivity and wrong for judging an image: a fractal has detail
// below one pixel, so a single ray per pixel turns cell structure into blocky static, and
// watching the viewport gives the impression the renderer is broken when the saved file is
// clean. There was previously no way to see a good image without explicitly pressing Render.
//
// So once the camera has been still for a moment, redraw the SAME frame at the export sample
// count and hold it. Any interaction drops straight back to the live path.
let refined = false;

function tryRefine(){
  if(refined || previewHold || paused) return;
  const n = Math.max(1, Math.min(4, Math.round(state.aaExport)));
  if(n <= 1 || !cur) return;

  // NON-BLOCKING. Ask for the supersampled program and give up for this frame if it is not
  // linked yet; the next idle frame asks again. Waiting here instead was the whole cost of
  // this feature — a stall for the full link time on every settle, after every parameter
  // change, because the sample count is part of the shader signature and so each change needs
  // a fresh program for BOTH the live and the refined pass.
  const prevAA = renderAA;
  renderAA = n;
  const cfg = currentCfg();
  renderAA = prevAA;

  const r = cache.request(cfg);
  if(r.error){ refined = true; return; }      // never retry a program that will not build
  if(!r.ready) return;                        // try again next idle frame

  refined = true;
  const prevCur = cur, prevSig = curSig;
  renderAA = n;
  cur = r.entry;
  try { renderScene(cv.width, cv.height); }
  finally { renderAA = prevAA; cur = prevCur; curSig = prevSig; }
}


// Anything that changes the image drops the hold, so the preview can never go quietly stale.
function releasePreview(){
  renderEpoch++;
  if(!previewHold) return;
  previewHold = false;
  W = 0; H = 0;                       // force the loop to resize and redraw
  $('quickBtn').classList.remove('on');
}

/* ── top bar ───────────────────────────────────────────────────────────────────────────────
   New / pause / undo / redo / panels / fullscreen / help / theme, mirroring the 2D tool.      */

let paused = false;
let pic = null;                        // the controls on the picture
let panelsHidden = false;

/* undo / redo.
   History entries are captured presets, which is the same pure snapshot the preset system
   already produces — so undo cannot drift from what a save would record. One entry per GESTURE
   rather than per frame: sliders push on `change` (pointer released), not on `input`. */
let hist = [], histAt = -1;
let homes = [];                        // where each entry's look is seen from (Reset view)
let histLast = '';

function pushHistory(){
  const snap = JSON.stringify(capture(state, DEFAULT_STATE, OPS));
  if(snap === histLast) return;
  histLast = snap;
  hist = hist.slice(0, histAt + 1); homes = homes.slice(0, histAt + 1);
  hist.push(snap); homes.push(home);
  if(hist.length > 80){ hist.shift(); homes.shift(); }
  histAt = hist.length - 1;
  syncHistButtons();
}

function stepHistory(dir){
  const n = histAt + dir;
  if(n < 0 || n >= hist.length) return;
  histAt = n;
  histLast = hist[n];
  const seat = homes[n];
  loadPreset(JSON.parse(hist[n]));
  home = seat;
  syncHistButtons();
  setStat(dir < 0 ? 'undo' : 'redo');
}

function syncHistButtons(){
  const u = $('undoBtn'), r = $('redoBtn');
  if(u) u.disabled = histAt <= 0;
  if(r) r.disabled = histAt >= hist.length - 1;
  if(window.__kit) window.__kit.syncHistory();
}

const BOOT_STARTER = 'Folded frames';

function newProject(){
  if(!confirm('Start from defaults? This clears the current look.')) return;
  Object.keys(DEFAULT_STATE).forEach(k => { if(k !== 'stack') state[k] = DEFAULT_STATE[k]; });
  state.flame = null;
  applyStarter(BOOT_STARTER);
  const nb = $('presetName'); if(nb) nb.value = '';
  history.replaceState(null, '', location.pathname);
  relayout(); pushHistory();
  setStat('new project');
}

function setPaused(v){
  paused = v;
  $('pauseBtn').classList.toggle('on', paused);
  $('pauseBtn').innerHTML = paused ? '&#9654;' : '&#10074;&#10074;';
}

function setPanels(hidden){
  panelsHidden = hidden;
  $('panel').classList.toggle('hidden', hidden);
  $('panelR').classList.toggle('hidden', hidden);
  $('panelsBtn').classList.toggle('on', hidden);
  relayout();
}

function setTheme(name){
  document.body.classList.remove('theme-grey', 'theme-light');
  if(name !== 'dark') document.body.classList.add('theme-' + name);
  try { localStorage.setItem('catoptron3d.theme', name); } catch(e){}
}

/* Help shows README.md itself rather than a second copy that would drift out of date. */
let helpLoaded = false;
async function toggleHelp(force){
  const el = $('help');
  const show = force !== undefined ? force : !el.classList.contains('show');
  el.classList.toggle('show', show);
  $('helpClose').style.display = show ? '' : 'none';
  $('helpBtn').classList.toggle('on', show);
  if(show && !helpLoaded){
    helpLoaded = true;
    $('helpDoc').innerHTML = '<p>loading README\u2026</p>';
    try {
      const r = await fetch('./README.md', { cache: 'no-cache' });
      if(!r.ok) throw new Error(r.status);
      $('helpDoc').innerHTML = renderMarkdown(await r.text());
    } catch(e){
      helpLoaded = false;
      $('helpDoc').innerHTML = '<h2>Guide unavailable</h2><p>README.md could not be loaded ' +
        '(' + String(e.message || e) + '). Serving the folder over http rather than opening ' +
        'the file directly will fix it \u2014 ES modules need that anyway.</p>';
    }
  }
  if(show) el.scrollTop = 0;
}

function wireTopBar(){
  $('quickBtn').onclick  = () => (previewHold ? releasePreview() : quickRender());
  $('newBtn').onclick    = newProject;
  $('pauseBtn').onclick  = () => setPaused(!paused);
  $('undoBtn').onclick   = () => stepHistory(-1);
  $('redoBtn').onclick   = () => stepHistory(1);
  $('panelsBtn').onclick = () => setPanels(!panelsHidden);
  $('helpBtn').onclick   = () => toggleHelp();
  $('helpClose').onclick = () => toggleHelp(false);
  $('fsBtn').onclick     = () => {
    if(document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  };
  setTheme('dark');   // UI theme now comes from the shared snicker-ui.js picker

  // one history entry per gesture: `change` fires when a slider is released
  ['panel', 'panelR'].forEach(id => {
    $(id).addEventListener('input', releasePreview);
    $(id).addEventListener('change', releasePreview);
    $(id).addEventListener('change', pushHistory);
    $(id).addEventListener('pointerup', () => setTimeout(pushHistory, 0));
  });
  // snicker-kit moves the controls out of the two panels, so listen for them where they are now
  const field = e => window.__kit && e.target.closest && !e.target.closest('#stage, .sk-top, #panel, #panelR');
  document.addEventListener('input',  e => { if(field(e)) releasePreview(); });
  document.addEventListener('change', e => { if(field(e)){ releasePreview(); setTimeout(pushHistory, 0); } });
  document.addEventListener('pointerup', e => { if(field(e)) setTimeout(pushHistory, 0); });

  addEventListener('keydown', e => {
    if(/input|select|textarea/i.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if(k === 'r' && !e.ctrlKey && !e.metaKey && !e.altKey){
      e.preventDefault();
      return previewHold ? releasePreview() : quickRender();
    }
    releasePreview();
    if((e.ctrlKey || e.metaKey) && k === 'z'){ e.preventDefault(); stepHistory(e.shiftKey ? 1 : -1); return; }
    if(e.ctrlKey || e.metaKey || e.altKey) return;
    if(k === ' '){ e.preventDefault(); setPaused(!paused); }
    else if(k === 'h'){ e.preventDefault(); setPanels(!panelsHidden); }
    else if(k === 'f'){ e.preventDefault(); $('fsBtn').click(); }
    else if(k === '?' || (k === '/' && e.shiftKey)){ e.preventDefault(); toggleHelp(); }
    else if(k === 'escape'){ toggleHelp(false); }
  });
}

/* ── presets ───────────────────────────────────────────────────────────────────────────────
   Storage and UI only; the format lives in engine/preset.js and is tested headlessly by
   tools/test-presets.mjs. Three routes out of the tool:
     - named slots in localStorage (fast, this machine only)
     - a .json file (portable, archivable)
     - a URL hash (a look becomes a link)
   The loaded image is NOT part of a preset: a photo cannot go in a URL, and silently baking one
   into a file would make presets unpredictably large. Reload the image after loading a preset. */
const LS_KEY = 'catoptron3dPresets';
const LS_KEY_OLD = 'catoptron3d.presets';        // pre-0.44 slots, migrated on first read

// Factory presets are ordinary presets — same format, same loader, same list — that happen to be
// read-only. They replace the old Starters buttons, which were a stopgap for not having a preset
// layer: a second way to load a look, with its own storage, its own UI and no export path.
const FACTORY_BY_NAME = new Map(ALL.map(p => [p.name, p]));
function isFactory(name){ return FACTORY_BY_NAME.has(name); }

function lsRead(){
  try {
    const cur = localStorage.getItem(LS_KEY);
    if(cur) return JSON.parse(cur) || {};
    const old = localStorage.getItem(LS_KEY_OLD);   // one-time migration, never destructive
    if(old){
      const parsed = JSON.parse(old) || {};
      try { localStorage.setItem(LS_KEY, JSON.stringify(parsed)); } catch(e){}
      return parsed;
    }
    return {};
  }
  catch(e){ return {}; }                       // private mode, quota, corrupt entry — all fine
}
function lsWrite(obj){
  try { localStorage.setItem(LS_KEY, JSON.stringify(obj)); return true; }
  catch(e){ setStat('could not save \u2014 storage unavailable'); return false; }
}

function currentPreset(name){ return withTimeline(capture(state, DEFAULT_STATE, OPS, name)); }

// KEEP CAMERA lets a geometry preset be viewed from where you already are. The camera is the one
// part of a preset you are most likely to have already set by hand, and reloading a preset to
// compare two fold stacks is useless if it also teleports you.
const CAM_KEYS = ['camDist', 'camAzim', 'camElev', 'fov', 'tgtX', 'tgtY', 'tgtZ',
                  // the flight camera counts as the camera too, and the MODE with it: keeping the
                  // orbit values while snapping back to orbit, or holding the mode while the
                  // position jumps, are both worse than not keeping anything
                  'camMode', 'flyX', 'flyY', 'flyZ', 'flyYaw', 'flyPitch', 'flySpeed'];

const camNow = () => Object.fromEntries(CAM_KEYS.map(k => [k, state[k]]));
let home = camNow();

function loadPreset(p, keepCamera){
  approveNext = true;                 // a whole new look: build it without asking
  const r = applyPreset(p, DEFAULT_STATE, OPS);
  adoptTimeline(p);
  if(keepCamera) CAM_KEYS.forEach(k => { r.state[k] = state[k]; });
  Object.assign(state, r.state);
  state.stack = r.stack;
  state.flame = r.flame || null;
  home = camNow();
  renderXforms();
  renderXaos();
  refreshFlameLabel();
  renderStack();
  rebuildGlobals();
  relayout();
  if(r.warnings.length){
    console.warn('[catoptron3d] preset loaded with warnings:\n  ' + r.warnings.join('\n  '));
    setStat('loaded with ' + r.warnings.length + ' warning(s) \u2014 see console');
  } else {
    setStat('loaded' + (p.name ? ' \u201c' + p.name + '\u201d' : ''));
  }
}

/* ── video export ──────────────────────────────────────────────────────────────────────────
   WebCodecs encodes the frames; the container is written by engine/mp4.js, because the browser
   has no MP4 writer and a muxer library would be a dependency this project does not take.

   Frames are rendered one at a time off the timeline and handed straight to the encoder. It is
   deliberately NOT real-time capture: MediaRecorder would record whatever the page managed to
   draw, so a frame that took 400 ms would either stutter or be dropped. Rendering frame by frame
   means a heavy scene simply takes longer to export and the result is still exactly right.      */
const VID_SIZES = [['720p', 1280, 720], ['1080p', 1920, 1080], ['1440p', 2560, 1440],
                   ['2160p', 3840, 2160]];
const VID_QUALITY = [['draft', 4e6], ['good', 12e6], ['high', 32e6], ['very high', 80e6]];

function videoSupported(){
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

async function exportVideo(){
  if(!timeline.length){ setStat('no keys to export'); return; }
  if(exporting){ setStat('already exporting\u2026'); return; }
  if(!videoSupported()){
    setStat('this browser has no WebCodecs \u2014 MP4 export needs Chrome or Edge');
    return;
  }
  // Coerce everything the encoder is given. A missing state key made `fps` NaN once, and the
  // failure surfaced as "the provided double value is non-finite" from deep inside WebCodecs —
  // a long way from the cause. The encoder should never be the thing that discovers a bad number.
  const num = (v, fallback) => (Number.isFinite(+v) ? +v : fallback);
  const [, vw, vh] = VID_SIZES[num(state.vidSize, 1) | 0] || VID_SIZES[1];
  const fps = Math.max(1, Math.min(60, Math.round(num(state.vidFps, 30))));
  const bitrate = (VID_QUALITY[num(state.vidQuality, 1) | 0] || VID_QUALITY[1])[1];
  if(!Number.isFinite(vw) || !Number.isFinite(vh) || !Number.isFinite(fps)){
    setStat('video settings are not valid numbers');
    return;
  }
  const dur = tlDuration();
  if(dur <= 0){ setStat('the timeline has no length \u2014 add a key at a later time'); return; }
  const frames = Math.max(1, Math.round(dur * fps));

  // 90k is the conventional video timescale and divides evenly for common rates
  const TIMESCALE = 90000;
  const perFrame = Math.round(TIMESCALE / fps);

  let enc = null, desc = null;
  const chunks = [];
  try {
    const cfg = { codec: 'avc1.640028', width: vw, height: vh, bitrate,
                  framerate: fps, avc: { format: 'avc' } };
    const sup = await VideoEncoder.isConfigSupported(cfg);
    if(!sup || !sup.supported) throw new Error('H.264 not supported at that size');
    enc = new VideoEncoder({
      output: (chunk, meta) => {
        if(meta && meta.decoderConfig && meta.decoderConfig.description)
          desc = new Uint8Array(meta.decoderConfig.description);
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        chunks.push({ data: buf, duration: perFrame, key: chunk.type === 'key' });
      },
      error: e => { console.error('[catoptron3d] encoder', e); setStat('encoder error \u2014 see console'); }
    });
    enc.configure(cfg);
  } catch(e){
    setStat('could not start the encoder: ' + (e && e.message ? e.message : e));
    return;
  }

  const wasPlaying = playing, wasTime = state.animTime;
  playing = false;
  exporting = true;
  const pw = cv.width, ph = cv.height;
  cv.width = vw; cv.height = vh;
  let okSize = (cv.width === vw && cv.height === vh);

  if(okSize){
    for(let i = 0; i < frames; i++){
      if(gl.isContextLost()){ okSize = false; break; }
      gotoTime(dur * (i / Math.max(frames - 1, 1)));
      syncProgram(performance.now());
      renderScene(vw, vh);
      const frame = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / fps),
                                         duration: Math.round(1e6 / fps) });
      // a keyframe every second keeps the file seekable in an editor
      enc.encode(frame, { keyFrame: i % fps === 0 });
      frame.close();
      if((i & 3) === 0 || i === frames - 1)
        setStat('encoding frame ' + (i + 1) + ' of ' + frames + ' \u00b7 ' + vw + '\u00d7' + vh);
      await nextFrame();
    }
  }

  try { await enc.flush(); } catch(e){ /* reported by the error callback */ }
  try { enc.close(); } catch(e){}

  cv.width = pw; cv.height = ph; W = 0; H = 0;
  exporting = false;
  state.animTime = wasTime; playing = wasPlaying;
  gotoTime(wasTime);

  if(!okSize){ setStat('that video size was refused \u2014 try smaller'); return; }
  if(!chunks.length || !desc){ setStat('the encoder produced nothing'); return; }

  let bytes;
  try {
    bytes = muxMP4({ width: vw, height: vh, timescale: TIMESCALE, samples: chunks, description: desc });
  } catch(e){
    setStat('could not write the MP4: ' + (e && e.message ? e.message : e));
    return;
  }
  const blob = new Blob([bytes], { type: 'video/mp4' });
  const url = URL.createObjectURL(blob);
  offerSaveLink(url, 'catoptron3d_' + vw + 'x' + vh + '_' + Date.now() + '.mp4');
  setStat('wrote ' + frames + ' frames \u00b7 ' + (bytes.length / 1048576).toFixed(1) + ' MB');
}

function renderTimeline(){
  tlMarked = tlSorted().findIndex(k => Math.abs(k.t - state.animTime) < 1e-3);
  const host = $('tlKeys');
  if(!host) return;
  host.innerHTML = '';
  const ks = tlSorted();
  if(!ks.length){
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = 'No keys. Set up a view, then "+ key here" \u2014 each key stores the WHOLE '
      + 'state, so anything you can change is animatable. Move the time, change things, key '
      + 'again. Baked settings (iterations, primitive, bounces) STEP at the key rather than '
      + 'blending, because interpolating one would rebuild the shader every frame.';
    host.append(p);
    collapseNotes(host);
    return;
  }
  ks.forEach(k => {
    const b = document.createElement('button');
    b.textContent = k.t.toFixed(2) + 's';
    if(Math.abs(k.t - state.animTime) < 1e-3) b.classList.add('at');
    b.title = 'click to go there, shift-click to delete';
    b.onclick = e => {
      if(e.shiftKey){ delKeyAt(k.t); setStat('deleted key at ' + k.t.toFixed(2) + ' s'); return; }
      gotoTime(k.t); syncTimelineUI(); pushHistory();
    };
    host.append(b);
  });
}

let tlMarked = -1;

function syncTimelineUI(){
  const b = $('tlPlay');
  if(b) b.textContent = playing ? 'pause' : 'play';
  // Only rebuild the key buttons when the highlighted one actually changes. This runs every
  // frame during playback, and rebuilding that DOM sixty times a second makes the panel flicker
  // and fights anything the pointer is doing in it.
  const now = tlSorted().findIndex(k => Math.abs(k.t - state.animTime) < 1e-3);
  if(now !== tlMarked){ tlMarked = now; renderTimeline(); }
  const o = $('tlOpts');
  if(o && o.dataset.t !== String(Math.round(state.animTime * 100))){
    o.dataset.t = String(Math.round(state.animTime * 100));
  }
}

function buildVideoOpts(){
  const o = $('tlVidOpts');
  if(!o) return;
  o.innerHTML = '';
  o.append(mkSelect('Video size', VID_SIZES.map(v => v[0]), state.vidSize,
                    v => { state.vidSize = v; }, false));
  o.append(mkSelect('Frame rate', ['24', '25', '30', '48', '60'],
                    ['24','25','30','48','60'].indexOf(String(state.vidFps)) < 0 ? 2
                      : ['24','25','30','48','60'].indexOf(String(state.vidFps)),
                    v => { state.vidFps = +['24','25','30','48','60'][v]; }, false));
  o.append(mkSelect('Quality', VID_QUALITY.map(q => q[0]), state.vidQuality,
                    v => { state.vidQuality = v; }, false));
  const n = document.createElement('p');
  n.className = 'note';
  n.textContent = videoSupported()
    ? 'H.264 in MP4, encoded by WebCodecs and written into the container by hand \u2014 the '
      + 'browser has no MP4 writer and a muxer library would be a dependency. Frames are '
      + 'rendered ONE AT A TIME and handed to the encoder, not captured in real time: recording '
      + 'the canvas live would drop or stutter any frame that took longer than its slot, whereas '
      + 'this just takes as long as it takes and comes out exactly right. A keyframe every second '
      + 'keeps it seekable in an editor.'
    : 'MP4 export needs WebCodecs, which this browser does not have \u2014 Chrome or Edge. The '
      + 'button will say so rather than produce a broken file.';
  o.append(n);
  collapseNotes(o);
}

function buildTimelineOpts(){
  const o = $('tlOpts');
  if(!o) return;
  o.innerHTML = '';
  // TIMELINE LENGTH sets how far the Time slider reaches, and it has to be its own control.
  // The slider used to span the timeline's own duration, which is zero until a key exists — so
  // it clamped to one second and there was no way to scrub far enough to place a later key.
  // The length could never grow past the keys, and the keys could never be placed past the
  // length.
  o.append(mkSlider('Timeline length (s)', 1, 300, 0.5, state.animLength,
                    v => { state.animLength = Math.max(v, tlDuration());
                           if(state.animTime > v) gotoTime(v);
                           buildTimelineOpts(); }, 1));
  o.append(mkSlider('Time', 0, Math.max(state.animLength, tlDuration(), 1), 0.01, state.animTime,
                    v => { gotoTime(v); renderTimeline(); }, 2));
  o.append(mkSelect('Easing', EASINGS, state.animEase, v => { state.animEase = v; }, false));
  o.append(mkSelect('Loop', ['once', 'loop'], state.animLoop ? 1 : 0,
                    v => { state.animLoop = v; }, false));
  o.append(mkSelect('Animate camera', ['no \u2014 keep the live camera', 'yes'],
                    state.animCamera ? 1 : 0, v => { state.animCamera = v; }, false));
  o.append(mkSelect('Blend the flame', ['no \u2014 step at keys', 'yes \u2014 morph transforms'],
                    state.animFlame ? 1 : 0, v => { state.animFlame = v; }, false));
  const n = document.createElement('p');
  n.className = 'note';
  n.textContent = 'Blending the flame morphs the transforms between keys, which is the good bit '
    + '\u2014 but it re-resolves the attractor every frame, and that is the expensive part of a '
    + 'flame (hulls, image boxes, ambiguity). Expect it to cost more than the render does. It '
    + 'only blends when the two keys have the same transform COUNT, the same variations and the '
    + 'same selection rule; anything else changes the shader or the meaning of the numbers, so '
    + 'it steps instead.';
  o.append(n);
  collapseNotes(o);
}

function refreshPresetList(){
  const sel = $('presetList');
  if(!sel) return;
  const keep = sel.value;
  const all = lsRead();
  const names = Object.keys(all).sort((a, b) => a.localeCompare(b));
  sel.innerHTML = '';

  const grp = (label, items, factory) => {
    if(!items.length) return;
    const g = document.createElement('optgroup');
    g.label = label;
    items.forEach(n => {
      const o = document.createElement('option');
      o.value = (factory ? 'f:' : 'u:') + n;
      o.textContent = n;
      g.append(o);
    });
    sel.append(g);
  };
  grp('Factory', ALL.map(p => p.name), true);
  grp('Saved', names, false);
  if(!sel.options.length){
    const o = document.createElement('option');
    o.textContent = '(none saved)'; o.value = '';
    sel.append(o);
  }
  if(keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
}

// A list entry is prefixed so a user preset may share a name with a factory one without either
// shadowing the other.
function selectedPreset(){
  const v = ($('presetList') || {}).value || '';
  if(v.startsWith('f:')) return { name: v.slice(2), preset: FACTORY_BY_NAME.get(v.slice(2)), factory: true };
  if(v.startsWith('u:')){
    const n = v.slice(2);
    return { name: n, preset: lsRead()[n], factory: false };
  }
  return { name: '', preset: null, factory: false };
}

// A preset carries its timeline under `a`. An animation is part of a look, and saving the look
// without it would mean rebuilding the keys by hand every time.
function withTimeline(p){
  const out = { ...p };
  if(timeline.length) out.a = { ease: state.animEase, loop: state.animLoop ? 1 : 0,
                                len: state.animLength,
                                flame: state.animFlame ? 1 : 0, cam: state.animCamera ? 1 : 0,
                                keys: tlSorted().map(k => ({ t: k.t, p: k.preset })) };
  return out;
}

function adoptTimeline(p){
  timeline = [];
  const a = p && p.a;
  if(a && Array.isArray(a.keys)){
    timeline = a.keys.filter(k => k && k.p && Array.isArray(k.p.k))
                     .map(k => ({ t: +k.t || 0, preset: k.p }));
    if(a.ease !== undefined)  state.animEase   = a.ease | 0;
    if(a.loop !== undefined)  state.animLoop   = a.loop | 0;
    if(a.flame !== undefined) state.animFlame  = a.flame | 0;
    if(a.cam !== undefined)   state.animCamera = a.cam | 0;
    if(a.len !== undefined)   state.animLength  = Math.max(1, +a.len || 1);
    state.animLength = Math.max(state.animLength, tlDuration());
  }
  playing = false;
  renderTimeline();
  buildTimelineOpts();
}

function savePreset(){
  const name = ($('presetName').value || '').trim();
  if(!name){ setStat('name the preset first'); return; }
  const all = lsRead();
  if(all[name] && !confirm('Overwrite preset \u201c' + name + '\u201d?')) return;
  all[name] = currentPreset(name);
  if(lsWrite(all)){
    refreshPresetList();
    $('presetList').value = name;
    setStat('saved \u201c' + name + '\u201d');
  }
}

function deletePreset(){
  const sel = selectedPreset();
  if(!sel.name) return;
  if(sel.factory){ setStat('factory presets cannot be deleted \u2014 save a copy instead'); return; }
  if(!confirm('Delete preset \u201c' + sel.name + '\u201d?')) return;
  const all = lsRead();
  delete all[sel.name];
  lsWrite(all);
  refreshPresetList();
  setStat('deleted \u201c' + sel.name + '\u201d');
}

function renamePreset(){
  const sel = selectedPreset();
  if(!sel.name) return;
  if(sel.factory){ setStat('factory presets cannot be renamed \u2014 save a copy instead'); return; }
  const to = (prompt('Rename \u201c' + sel.name + '\u201d to:', sel.name) || '').trim();
  if(!to || to === sel.name) return;
  const all = lsRead();
  if(all[to] && !confirm('Overwrite preset \u201c' + to + '\u201d?')) return;
  all[to] = { ...all[sel.name], name: to };
  delete all[sel.name];
  if(lsWrite(all)){
    refreshPresetList();
    $('presetList').value = 'u:' + to;
    $('presetName').value = to;
    setStat('renamed to \u201c' + to + '\u201d');
  }
}

// LIBRARY export/import. A single preset is one object; a library is { v, presets: [...] }, so a
// reader can tell them apart without guessing. Import merges rather than replaces, and asks
// before overwriting a name that already exists.
function exportLibrary(){
  const all = lsRead();
  const presets = Object.keys(all).sort((a, b) => a.localeCompare(b)).map(n => ({ ...all[n], name: n }));
  if(!presets.length){ setStat('no saved presets to export'); return; }
  const blob = new Blob([JSON.stringify({ v: PRESET_VERSION, presets }, null, 1)],
                        { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'catoptron3d-presets.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  setStat('exported ' + presets.length + ' preset' + (presets.length > 1 ? 's' : ''));
}

function importLibraryText(text){
  let obj;
  try { obj = JSON.parse(text); }
  catch(e){ setStat('that file is not valid JSON'); return; }

  // accept a library, a bare array, or a single preset — all three are things someone may have
  const list = Array.isArray(obj) ? obj
             : (obj && Array.isArray(obj.presets)) ? obj.presets
             : (obj && obj.k) ? [obj] : null;
  if(!list || !list.length){ setStat('no presets found in that file'); return; }

  const all = lsRead();
  let added = 0, skipped = 0;
  list.forEach((p, i) => {
    const nm = (p && p.name ? String(p.name) : 'imported ' + (i + 1)).trim();
    if(!p || !p.k){ skipped++; return; }
    if(all[nm] && !confirm('Overwrite preset \u201c' + nm + '\u201d?')){ skipped++; return; }
    all[nm] = { ...p, name: nm };
    added++;
  });
  if(added && lsWrite(all)) refreshPresetList();
  setStat('imported ' + added + (skipped ? ', skipped ' + skipped : ''));
}

function exportPreset(){
  const name = ($('presetName').value || 'catoptron3d').trim();
  const blob = new Blob([JSON.stringify(currentPreset(name), null, 1)],
                        { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name.replace(/[^\w\-]+/g, '_') + '.json';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function importPresetFile(file){
  if(!file) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const p = JSON.parse(rd.result);
      loadPreset(p);
      if(p.name) $('presetName').value = p.name;
      pushHistory();
    } catch(e){
      console.error(e);
      setStat('not a valid preset file');
    }
  };
  rd.readAsText(file);
}

async function copyText(text, what){
  try {
    await navigator.clipboard.writeText(text);
    setStat(what + ' copied \u00b7 ' + text.length + ' chars');
    return true;
  } catch(e){
    // Clipboard write needs a secure context and a user gesture, and can still be refused.
    // Fall back to the paste box, pre-filled and selected, so the copy is one keystroke away.
    showPasteBox(text, true);
    setStat('press Ctrl+C \u2014 the ' + what + ' is selected below');
    return false;
  }
}

function copyPreset(){
  const name = ($('presetName').value || '').trim();
  copyText(JSON.stringify(currentPreset(name), null, 1), 'preset');
}

async function pastePreset(){
  // Firefox does not expose readText to page scripts at all, and Safari only grants it inside a
  // gesture, so a paste box is not a fallback for an error case — for some browsers it is the
  // only path. Try the API, then offer the box.
  let text = null;
  try {
    if(navigator.clipboard && navigator.clipboard.readText) text = await navigator.clipboard.readText();
  } catch(e){ text = null; }
  if(text && text.trim()){ applyPastedText(text); return; }
  showPasteBox('', false);
  setStat('paste into the box, then press load');
}

function applyPastedText(text){
  try {
    const p = parseAny(text);
    loadPreset(p);
    if(p.name) $('presetName').value = p.name;
    pushHistory();
    hidePasteBox();
  } catch(e){
    setStat(e.message);
  }
}

function showPasteBox(fill, selectAll){
  const box = $('pasteBox');
  box.style.display = '';
  const ta = $('pasteText');
  ta.value = fill || '';
  ta.focus();
  if(selectAll) ta.select();
}
function hidePasteBox(){ $('pasteBox').style.display = 'none'; $('pasteText').value = ''; }

async function copyLink(){
  const name = ($('presetName').value || '').trim();
  const hash = encode(currentPreset(name));
  const url = location.origin + location.pathname + '#p=' + hash;
  history.replaceState(null, '', '#p=' + hash);
  try {
    await navigator.clipboard.writeText(url);
    setStat('link copied \u00b7 ' + url.length + ' chars');
  } catch(e){
    setStat('link is in the address bar \u2014 copy it from there');
  }
}

function loadFromHash(){
  const m = /[#&]p=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
  if(!m) return false;
  try {
    const p = decode(m[1]);
    loadPreset(p);
    if(p.name && $('presetName')) $('presetName').value = p.name;
    return true;
  } catch(e){
    console.error('[catoptron3d] bad preset link', e);
    setStat('that link is not a valid preset');
    return false;
  }
}

/* ── stack ─────────────────────────────────────────────────────────────────────────────── */
function newSlot(type){
  return { type, p: defaults(OPS[type]), o: [0, 0, 0], r: [0, 0, 0] };
}

function addOp(type){
  if(state.stack.length >= MAX_OPS){ setStat('stack is full (' + MAX_OPS + ')'); return; }
  state.stack.push(newSlot(type));
  renderStack();
}

function renderStack(){
  const host = $('stack');
  host.innerHTML = '';
  state.stack.forEach((sl, i) => {
    const op = OPS[sl.type];
    const card = document.createElement('div');
    card.className = 'card';

    const head = document.createElement('div');
    head.className = 'cardhead';
    const lipTag = { exact: 'exact', bound: 'bound', repeat: 'cell' }[op.lip];
    head.innerHTML = `<span class="cname">${i + 1}. ${op.name}</span>` +
                     `<span class="lip lip-${op.lip}" title="DE scale factor: ${op.lip}">${lipTag}</span>`;
    const btns = document.createElement('span');
    btns.className = 'cbtns';
    btns.append(
      mkBtn('\u2191', () => { if(i > 0){ swap(i, i - 1); } }),
      mkBtn('\u2193', () => { if(i < state.stack.length - 1){ swap(i, i + 1); } }),
      mkBtn('\u00d7', () => { state.stack.splice(i, 1); renderStack(); })
    );
    head.append(btns);
    card.append(head);

    if(op.lip === 'repeat'){
      const w = document.createElement('div');
      w.className = 'warn';
      w.textContent = 'Domain repeat is only distance-correct while the primitive fits inside one cell.';
      card.append(w);
    }

    const disc = discIdx(op);
    op.params.forEach((spec, pi) => {
      const [label, min, max, step, , names] = spec;
      if(names){
        card.append(mkSelect(label, names, sl.p[pi], v => { sl.p[pi] = v; renderStack(); },
                             disc.includes(pi)));
      } else {
        card.append(mkSlider(label, min, max, step, sl.p[pi], v => { sl.p[pi] = v; }));
      }
    });

    const place = document.createElement('details');
    place.className = 'place';
    place.innerHTML = '<summary>placement</summary>';
    ['X', 'Y', 'Z'].forEach((ax, k) => {
      place.append(mkSlider('Origin ' + ax, -3, 3, 0.005, sl.o[k], v => { sl.o[k] = v; }));
    });
    ['X', 'Y', 'Z'].forEach((ax, k) => {
      place.append(mkSlider('Rotate ' + ax + '\u00b0', -180, 180, 0.5, sl.r[k], v => { sl.r[k] = v; }));
    });
    card.append(place);
    host.append(card);
  });
  if(!state.stack.length){
    host.innerHTML = '<p class="empty">No folds yet. Add one above — ' +
                     'Octahedral fold or Box fold is the place to start.</p>';
  }
}

function swap(a, b){
  const t = state.stack[a]; state.stack[a] = state.stack[b]; state.stack[b] = t;
  renderStack();
}

/* ── widget factories (every slider carries its real min/max in the DOM) ───────────────── */
function mkBtn(txt, fn){
  const b = document.createElement('button');
  b.className = 'mini'; b.textContent = txt; b.onclick = fn;
  return b;
}

function mkSlider(label, min, max, step, val, onInput, dp){
  const row = document.createElement('div');
  row.className = 'ctrl';
  const digits = dp ?? (String(step).includes('.') ? String(step).split('.')[1].length : 0);
  const lab = document.createElement('label');
  const out = document.createElement('span');
  out.textContent = Number(val).toFixed(digits);
  lab.append(document.createTextNode(label), out);
  const inp = document.createElement('input');
  inp.dataset.label = label;
  inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = val;
  inp.addEventListener('input', () => {
    const v = parseFloat(inp.value);
    out.textContent = v.toFixed(digits);
    onInput(v);
    bumpInteract();
  });
  row.append(lab, inp);
  return row;
}

// Every explanatory note is folded away behind a disclosure arrow. They earn their keep when
// something is wrong and are noise the rest of the time, so the default is closed — except a
// warning, whose first words stay on the summary line so it is not hidden by being tidied away.
function collapseNotes(root){
  if(!root) return;
  root.querySelectorAll('p.note').forEach(p => {
    if(p.parentElement && p.parentElement.classList.contains('notewrap')) return;
    const warn = p.style.color && p.style.color !== '';
    const d = document.createElement('details');
    d.className = 'notewrap' + (warn ? ' warn' : '');
    const sm = document.createElement('summary');
    const txt = (p.textContent || '').trim();
    sm.textContent = warn ? txt.split(/(?<=[.\u2014])\s/)[0].slice(0, 90) : 'why?';
    if(warn) sm.style.color = p.style.color;
    d.append(sm);
    p.replaceWith(d);
    d.append(p);
  });
}

/* ── Iris gradients ──────────────────────────────────────────────────────────────────────────
   A gradient from the shared snicker02 Iris library replaces the cosine palette when
   state.palette is IRIS_PAL. It is stored exactly (state.iris: base64 RGB x256, so it travels in
   presets and undo) and sampled from a 256x1 texture on unit 5, linearised to match the shading. */
const IRIS_PAL = -1;
let irisTex = null, irisTexSrc = null;
function irisBytes(b64){
  try { const s = atob(b64 || ''); if(s.length === 768) return Uint8Array.from(s, c => c.charCodeAt(0)); } catch(_){}
  return null;
}
function syncIrisTex(){
  if(irisTexSrc !== state.iris){
    const b = irisBytes(state.iris);
    irisTexSrc = state.iris;
    if(!irisTex) irisTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, irisTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, b ? 256 : 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, b || new Uint8Array(3));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    irisTex.ok = !!b;
  }
  return irisTex.ok;
}
function paletteColours(){
  const out = [];
  if(state.palette === IRIS_PAL){
    const b = irisBytes(state.iris);
    if(b){ for(let i = 0; i < 256; i++) out.push([b[i * 3], b[i * 3 + 1], b[i * 3 + 2]]); return out; }
  }
  const P = PALETTES[state.palette] || PALETTES[0];
  for(let i = 0; i < 256; i++){
    const t = i / 255;   // palette() is read on [0,1]; values are linear light, shown through gamma 2.2
    out.push([0, 1, 2].map(c => Math.round(255 * Math.pow(Math.min(1, Math.max(0,
      P.a[c] + P.b[c] * Math.cos(2 * Math.PI * (P.c[c] * t + P.d[c])))), 1 / 2.2))));
  }
  return out;
}
function buildIrisRow(){
  const SG = window.SnickerGradients;
  if(!SG || !SG.buttons) return null;
  const row = document.createElement('div');
  row.className = 'ctrl irisrow'; row.dataset.item = 'pal.iris'; row.dataset.itemLabel = 'Iris gradients';
  const [pick, rand] = SG.buttons({
    title: 'Surface palette',
    onPick: rec => {
      let bin = '';
      for(const c of SG.rgb(rec)) bin += String.fromCharCode(c[0], c[1], c[2]);
      state.iris = btoa(bin); state.irisName = rec.name; state.palette = IRIS_PAL;
      bumpInteract(); pushHistory(); rebuildGlobals();
    },
    onError: e => setStat(e.message)
  });
  const save = document.createElement('button');
  save.type = 'button'; save.textContent = 'Save to Iris';
  save.title = 'Put the current palette in your shared Iris gradient library';
  save.addEventListener('click', () => {
    const nm = state.palette === IRIS_PAL ? (state.irisName || 'Iris') : (PALETTES[state.palette] || PALETTES[0]).name;
    try { SG.saveLut('Catoptron 3D · ' + nm, paletteColours(), ['catoptron3d']); save.textContent = 'Saved ✓'; }
    catch(_){ save.textContent = 'Save failed'; }
    setTimeout(() => { save.textContent = 'Save to Iris'; }, 1800);
  });
  row.append(pick, rand, save);
  return row;
}

function mkSelect(label, names, val, onChange, isDiscrete){
  const row = document.createElement('div');
  row.className = 'ctrl';
  const lab = document.createElement('label');
  lab.append(document.createTextNode(label));
  if(isDiscrete){
    const t = document.createElement('span');
    t.className = 'baked'; t.textContent = 'baked';
    t.title = 'Compile-time literal — changing this rebuilds the shader';
    lab.append(t);
  }
  const sel = document.createElement('select');
  names.forEach((n, i) => {
    const o = document.createElement('option');
    o.value = i; o.textContent = n; if(i === Math.round(val)) o.selected = true;
    sel.append(o);
  });
  sel.addEventListener('change', () => onChange(parseInt(sel.value, 10)));
  row.append(lab, sel);
  return row;
}

/* ── panel build ───────────────────────────────────────────────────────────────────────── */
function rebuildGlobals(){
  $('globals').innerHTML = '';
  $('globalsR').innerHTML = '';
  buildGlobals();
  collapseNotes(document.body);            // covers notes the rebuild just created
  nameControls();
}

// A steady name for every slider and list (section and label), so My setup keeps finding them however often the
// panel is built again.
function nameControls(){
  const slug = t => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  document.querySelectorAll('.sk-body .ctrl, .group .ctrl, #flameGlobals .ctrl').forEach(row => {
    const c = row.querySelector('input, select'), l = row.querySelector('label'); if(!c || !l || c.dataset.lv) return;
    const h = row.closest('#flameGlobals') ? 'flame' : ((row.closest('.group') || row).querySelector(':scope > h2') || {}).textContent || 'more';
    c.dataset.lv = slug(h) + '.' + slug(l.firstChild.textContent);
  });
}

function buildGlobals(){
  const host  = $('globals');
  const hostR = $('globalsR');
  const fg = $('flameGlobals');
  if(fg){
    fg.innerHTML = '';
    fg.append(mkSelect('Map selection',
                       ['image box (exact for affine)', 'blend (box \u2194 image)',
                        'nearest image', 'nearest fixed point'],
                       SEL_UI.indexOf((state.flame && state.flame.select) | 0),
                       v => { if(state.flame) state.flame.select = SEL_UI[v]; rebuildGlobals(); }, true));
    if((state.flame && state.flame.select) === 3){
      fg.append(mkSlider('Selection blend', 0, 1, 0.005, state.selBlend,
                         v => { state.selBlend = v; }, 3));
      const bn = document.createElement('p');
      bn.className = 'note';
      bn.textContent = '0 is image box, 1 orders exactly as nearest image. Both terms are '
        + 'lengths on the same scale, so this is a true interpolation. Measured against a '
        + 'chaos-game ground truth: 0.00 misses 5 attractor cells with 309 phantom, 0.35 misses '
        + '1 with 420, 0.70 misses NONE with 462, 1.00 misses 84 with 465. A little blend '
        + 'actually recalls MORE real structure than pure box \u2014 it is past about 0.8 that '
        + 'it starts burying detail.';
      fg.append(bn);
    }
    // Say plainly whether the exact rule applies to THIS flame. It is exact only while the image
    // boxes are disjoint; a rotated map's AABB is far bigger than its image, and once the boxes
    // overlap the choice inside the overlap is arbitrary — phantom surface, and terracing on it.
    const rf = resolveFlame(state.flame);
    if(rf.affine === false){
      const na = document.createElement('p');
      na.className = 'note';
      na.style.color = 'var(--warn1)';
      na.textContent = 'This flame uses a VARIATION, so its transforms are not affine. The hull '
        + 'and image boxes are measured by chaos game rather than derived from the matrices \u2014 '
        + 'they used to be built from the affine part alone, which ignored the variation entirely '
        + 'and could collapse the hull to a point. Attractor span is '
        + (Math.max(rf.hull.hi[0] - rf.hull.lo[0], rf.hull.hi[1] - rf.hull.lo[1],
                    rf.hull.hi[2] - rf.hull.lo[2])).toFixed(4) + ' units; if that is far from '
        + 'your camera distance, press New\u2019s framing or set Camera distance to match.';
      fg.append(na);
    }
    const proj = projectedScale(rf, state.iters);
    if(proj > 1e9){
      const worst = rf.map((m, i) => [inverseFloor(m) * (m.expand || 1), i])
                      .sort((a, b) => b[0] - a[0])[0];
      const ps = document.createElement('p');
      ps.className = 'note';
      ps.style.color = 'var(--warn1)';
      ps.textContent = 'RUNAWAY SCALE. After ' + state.iters + ' iterations the accumulated '
        + 'expansion reaches about ' + proj.toExponential(1) + '. Past roughly 1e12 the estimate '
        + 'is zero everywhere and the frame fills with false surface. The largest contributor is '
        + 'T' + (worst[1] + 1) + ' at ' + worst[0].toFixed(1) + ' per pass \u2014 raise its '
        + 'Var amount away from zero, drop Iterations, or set a Scale ceiling in Quality.';
      fg.append(ps);
    }
    fg.append(mkSlider('Overlap trim', 0.5, 1.0, 0.005, state.boxTrim,
                       v => { state.boxTrim = v; }, 3));
    const tn = document.createElement('p');
    tn.className = 'note';
    tn.textContent = 'Shrinks each transform\u2019s SELECTION region toward its centre. Where two '
      + 'images share volume a point has several valid preimages and the walk is guessing; '
      + 'trimming gives it something to separate them by. It does NOT change the flame \u2014 the '
      + 'maps, the attractor and the hull are untouched \u2014 only which branch the walk commits '
      + 'to, and every branch was valid anyway. Measured on a 21%-ambiguous flame, flat-sheet area '
      + 'fell 31% to 27% between 1.0 and 0.75. Below about 0.7 it starts eroding: a point in the '
      + 'trimmed-away rim gets assigned to a map whose image it is not in, and the surface thins. '
      + 'Only affects the image-box and blend rules.';
    fg.append(tn);

    // Search width, render mode and the crop box were lost when the ambiguity message replaced
    // the old box-overlap block: the slice ran from one marker to another and took the controls
    // sitting between them with it. The control lint caught all ten keys.
    if(!state.flameVoxel){
      fg.append(mkSelect('Search width',
                         ['1 \u2014 greedy, fast', '2 \u2014 4.5\u00d7 slower', '4 \u2014 30\u00d7 slower'],
                         [1,2,4].indexOf(state.flameBeam) < 0 ? 0 : [1,2,4].indexOf(state.flameBeam),
                         v => { state.flameBeam = [1,2,4][v]; }, true));
      const bn = document.createElement('p');
      bn.className = 'note';
      bn.textContent = 'The walk normally commits to ONE branch per level. Where the images '
        + 'genuinely overlap that commitment is a guess, and a wrong guess returns an estimate '
        + 'that is too large: the marcher steps past the surface and the detail is missing. '
        + 'Following several branches and taking the smallest recovers it \u2014 against a '
        + '22.8-million-point ground truth at 20 iterations, cells wrongly reported empty fell '
        + 'from 313 to 81 at width 2 and to 9 at width 4. This is THE lever for a flame whose '
        + 'ambiguity is above zero. Use width 1 to navigate and raise it for the save.';
      fg.append(bn);
    }
    fg.append(mkSelect('Crop box', ['off', 'on'], state.crop ? 1 : 0,
                       v => { state.crop = v; rebuildGlobals(); }, true));
    if(state.crop){
      fg.append(mkSlider('Crop centre X', -4, 4, 0.01, state.cropCx, v => { state.cropCx = v; }, 2));
      fg.append(mkSlider('Crop centre Y', -4, 4, 0.01, state.cropCy, v => { state.cropCy = v; }, 2));
      fg.append(mkSlider('Crop centre Z', -4, 4, 0.01, state.cropCz, v => { state.cropCz = v; }, 2));
      fg.append(mkSlider('Crop size X', 0.02, 8, 0.01, state.cropSx, v => { state.cropSx = v; }, 2));
      fg.append(mkSlider('Crop size Y', 0.02, 8, 0.01, state.cropSy, v => { state.cropSy = v; }, 2));
      fg.append(mkSlider('Crop size Z', 0.02, 8, 0.01, state.cropSz, v => { state.cropSz = v; }, 2));
      const cn = document.createElement('p');
      cn.className = 'note';
      cn.textContent = 'Intersects the attractor with a box: the maximum of two distance '
        + 'functions, applied once where every path sees it, so the shadow and the reflections '
        + 'are of the CROPPED object rather than the whole one.';
      fg.append(cn);
    }
    fg.append(mkSelect('Render mode', ['distance estimator', 'voxel field (exact, capped)'],
                       state.flameVoxel ? 1 : 0,
                       v => { state.flameVoxel = v; if(!v) disposeVox(); rebuildGlobals(); }, true));
    if(state.flameVoxel){
      fg.append(mkSelect('Voxel grid', ['64\u00b3 fast', '128\u00b3', '192\u00b3', '256\u00b3 slow'],
                         [64,128,192,256].indexOf(state.voxelGrid) < 0 ? 1
                           : [64,128,192,256].indexOf(state.voxelGrid),
                         v => { state.voxelGrid = [64,128,192,256][v]; voxKey = ''; }, false));
      const vn = document.createElement('p');
      vn.className = 'note';
      vn.textContent = 'The attractor is built by CHAOS GAME and distance-transformed, so there '
        + 'is no estimator to guess with: no containers, no phantom surface, no terraces. The '
        + 'cost is a hard detail ceiling at one voxel and a rebuild whenever a transform changes.';
      fg.append(vn);
    }
    const ov = rf.boxOverlap;
    if(ov && ov.pairs){
      const amb = rf.ambiguity || 0;
      const ex = document.createElement('p');
      ex.className = 'note';
      if(amb < 0.005){
        ex.textContent = 'The transforms\u2019 images are DISJOINT (' + ov.pairs + ' pairs '
          + 'checked, ambiguity ' + (100 * amb).toFixed(1) + '%), so a point has exactly one '
          + 'preimage and \u201cimage box\u201d is the exact rule here. This is the well-behaved '
          + 'case; artifacts in it are settings, not the flame.';
      } else {
        ex.style.color = 'var(--warn1)';
        ex.textContent = 'OVERLAPPING IMAGES: ' + (100 * amb).toFixed(0) + '% of the attractor is '
          + 'covered by more than one transform, so a point there genuinely HAS several valid '
          + 'preimages and NO selection rule can be exact \u2014 this is a property of the flame, '
          + 'not a setting. A tighter container does not help; it was measured. The only correct '
          + 'estimate is the smallest over branches, which is what SEARCH WIDTH approximates, so '
          + 'that is the lever. Bundled flames read 0%; ones that render badly read 20 to 38%.';
      }
      fg.append(ex);
    }
    const sm = document.createElement('p');
    sm.className = 'note';
    sm.textContent = 'IMAGE BOX is the accurate rule. NEAREST IMAGE often looks cleaner, and it '
      + 'is worth knowing why: it does not remove fine structure, it BURIES it. Measured against '
      + 'a chaos-game ground truth on a 5-xform flame, image box missed 5 attractor cells of '
      + '1388 with 309 phantom; nearest image missed 84 and had 465 phantom, painting 98% of the '
      + 'frame solid against 57%. The extra false surface is smooth, so it covers the real detail. '
      + 'A legitimate choice for the look \u2014 just not a more correct picture.';
    fg.append(sm);
    const sn = document.createElement('p');
    sn.className = 'note';
    sn.textContent = 'Inversive variations (spherical3D, mobius3D) want NEAREST FIXED POINT. '
      + 'Under nearest image they collapse distant points onto the inversion centre, the same '
      + 'map always wins, and the parameters stop having any visible effect.';
    fg.append(sn);
    fg.append(mkSlider('Iterations', 1, 24, 1, state.iters, v => { state.iters = v; }, 0));
    fg.append(mkSlider('Primitive size', 0.002, 0.6, 0.002, state.primSize,
                       v => { state.primSize = v; }, 3));
  }

  // primitive + march steps + palette (discrete: they rebuild)
  const g0 = section('Renderer');
  g0.append(mkSelect('Primitive', PRIMS.map(p => p.name), state.prim,
                     v => { state.prim = v; }, true));
  g0.append(mkSelect('March steps', MARCH_STEPS.map(s => String(s)),
                     MARCH_STEPS.indexOf(state.steps),
                     v => { state.steps = MARCH_STEPS[v]; }, true));
  g0.append(mkSelect('Style', PRIM_STYLES, state.primStyle,
                     v => { state.primStyle = v; }, true));
  g0.append(mkSelect('Fold membrane', ['off', 'show seams'], state.seamSurf,
                     v => { state.seamSurf = v; }, true));
  g0.append(mkSelect('Mirror bounces', ['0 \u2014 off', '1', '2', '3', '4', '5', '6'],
                     state.bounces, v => { state.bounces = v; }, true));
  g0.append(mkSlider('Reflectivity', 0, 1, 0.01, state.reflect, v => { state.reflect = v; }, 2));
  g0.append(mkSlider('Fresnel edge', 0, 1, 0.01, state.fresnel, v => { state.fresnel = v; }, 2));
  g0.append(mkSlider('Metal tint', 0, 1, 0.01, state.metal, v => { state.metal = v; }, 2));
  g0.append(mkSlider('Transparency', 0, 1, 0.01, state.transp, v => { state.transp = v; }, 2));
  g0.append(mkSlider('Refractive index', 1.0, 2.6, 0.005, state.ior, v => { state.ior = v; }, 3));
  g0.append(mkSlider('Absorption', 0, 6, 0.02, state.absorb, v => { state.absorb = v; }, 2));
  g0.append(mkSlider('Dispersion', 0, 1, 0.01, state.disp, v => { state.disp = v; }, 2));
  const rn = document.createElement('p');
  rn.className = 'note';
  rn.textContent = 'Reflection and transparency both need bounces > 0. Dispersion traces three paths.  0.85 is a strong mirror; 1.00 with Fresnel 0 is perfect. '
    + 'Enclosed mirror rooms blow out at high values \u2014 drop Exposure to compensate.';
  g0.append(rn);
  place(hostR, g0);

  GROUPS.forEach(([title, rows]) => {
    const g = section(title);
    if(title === 'IFS recursion'){
      g.append(mkSelect('Feedback',
        ['off \u2014 pure IFS', 'orbit (Mandelbrot)', 'constant (Julia)'],
        state.feedback, v => { state.feedback = v; }, true));
      const n = document.createElement('p');
      n.className = 'note';
      n.textContent = 'Feedback re-adds a point each pass, turning the attractor into an '
        + 'escape-time set \u2014 Mandelbox, Mandelbulb, Julia. Needs iterations > 1.';
      g.append(n);
    }
    if(title === 'Colour'){
      const palRow = mkSelect('Palette', PALETTES.map(p => p.name), state.palette,
                              v => { state.palette = v; }, false);
      if(state.iris){
        const o = document.createElement('option');
        o.value = IRIS_PAL; o.textContent = 'Iris \u00b7 ' + (state.irisName || 'gradient');
        o.selected = state.palette === IRIS_PAL;
        palRow.querySelector('select').append(o);
      }
      g.append(palRow);
      const irisRow = buildIrisRow();
      if(irisRow) g.append(irisRow);
      g.append(mkSelect('Colour source',
                        ['orbit trap', 'depth', 'facing', 'height', 'occlusion', 'slope'],
                        state.colSrc, v => { state.colSrc = v; rebuildGlobals(); }, false));
      const cs = document.createElement('p');
      cs.className = 'note';
      cs.textContent = 'What drives the palette. The ORBIT TRAP is a property of the fold, which '
        + 'is why it bands along the structure \u2014 but on a shape whose interest is its '
        + 'silhouette or its depth it is the least informative choice available. DEPTH separates '
        + 'near from far, FACING lights the rim against the front, HEIGHT cuts horizontal bands, '
        + 'OCCLUSION darkens what is enclosed and reads like dirt in the crevices, SLOPE splits '
        + 'floors from walls. Trap channel below only applies to the orbit trap.';
      g.append(cs);
      g.append(mkSlider('Gradient repeat', 0.1, 12, 0.05, state.colRepeat,
                        v => { state.colRepeat = v; }, 2));
      g.append(mkSelect('Repeat style', ['wrap', 'mirror'], state.colMirror ? 1 : 0,
                        v => { state.colMirror = v; }, false));
      g.append(mkSlider('Gradient gamma', 0.15, 6, 0.01, state.colGamma,
                        v => { state.colGamma = v; }, 2));
      g.append(mkSelect('Gradient direction', ['forward', 'reversed'], state.colRev ? 1 : 0,
                        v => { state.colRev = v; }, false));
      const gs = document.createElement('p');
      gs.className = 'note';
      gs.textContent = 'REPEAT walks the palette more than once across the range. On WRAP each '
        + 'repeat snaps back at the seam, which is the hard banding that reads as a fault; on '
        + 'MIRROR the repeats meet themselves and the bands look deliberate. GAMMA decides where '
        + 'the gradient spends its range \u2014 below 1 pushes detail into the dark end, above 1 '
        + 'into the light.';
      g.append(gs);
      g.append(mkSelect('Trap channel',
                        ['radius \u2014 concentric rings', 'X axis', 'Y axis', 'Z axis',
                         'min of X,Y,Z \u2014 cell edges'],
                        Math.round(state.trapChan),
                        v => { state.trapChan = v; }, false));
      const tn = document.createElement('p');
      tn.className = 'note';
      tn.textContent = 'The radius channel bands in concentric rings, which on a flat panel look '
        + 'like contour lines and are often mistaken for a rendering fault. Axis or cell-edge '
        + 'channels band along the structure instead. Trap scale sets how many bands: above '
        + 'about 1 the palette wraps more than once across one face.';
      g.append(tn);
    }
    if(title === 'Camera'){
      // The mode select is built here rather than in the schema because switching it has to hand
      // the view over between two different parameterisations, and rebuild the group so the
      // irrelevant half of the controls goes away.
      g.append(mkSelect('Mode', ['orbit a target', 'free flight'], state.camMode ? 1 : 0,
                        v => { syncCameraMode(!!v); state.camMode = v; rebuildGlobals(); }, false));
      if(state.camMode){
        g.append(mkSlider('Fly speed', 0.002, 20, 0.002, state.flySpeed,
                          v => { state.flySpeed = v; }, 3));
        g.append(mkSlider('Fly X', -20, 20, 0.005, state.flyX, v => { state.flyX = v; }, 3));
        g.append(mkSlider('Fly Y', -20, 20, 0.005, state.flyY, v => { state.flyY = v; }, 3));
        g.append(mkSlider('Fly Z', -20, 20, 0.005, state.flyZ, v => { state.flyZ = v; }, 3));
        g.append(mkSlider('Yaw', -3.15, 3.15, 0.002, state.flyYaw, v => { state.flyYaw = v; }, 3));
        g.append(mkSlider('Pitch', -1.55, 1.55, 0.002, state.flyPitch, v => { state.flyPitch = v; }, 3));
        const fn = document.createElement('p');
        fn.className = 'note';
        fn.textContent = 'W and S along the view, A and D strafe, Q and E down and up along WORLD '
          + 'up \u2014 tumbling while you climb is disorienting. Drag to look. The WHEEL sets '
          + 'speed here rather than distance, because there is no distance to change and speed is '
          + 'what you actually reach for: an imported attractor can span 0.03 units or 30, so a '
          + 'fixed rate is useless at one end or the other. Hold shift for a quarter speed. '
          + 'Switching modes hands the view over without moving it, so you can orbit to find a '
          + 'composition and then fly into it. Auto-spin only applies to orbit.';
        g.append(fn);
      }
    }
    if(title === 'Lighting'){
      const an2 = document.createElement('p');
      an2.className = 'note';
      an2.textContent = 'If flat faces look mottled, turn AO down. It samples the distance '
        + 'estimate along the normal, and on a deep IFS that estimate is a weak bound at every '
        + 'offset, so the occlusion varies across a face that is genuinely flat. Measured on one '
        + 'such flame the mottling was almost entirely AO; no radius removes it.';
      g.append(an2);
    }
    if(title === 'Quality'){
      // Reach = how far a ray can travel before the budget runs out. With a small step scale a
      // ray creeps: it never arrives, the pixel falls back to background, and the result is
      // missing chunks and flat slabs that look exactly like an estimator fault. Measured on one
      // flame at step scale 0.07 with 384 steps, 20.5% of rays starved; at 0.15 it was 0.6%.
      const est = state.stepScale > 0.001
        ? state.steps * state.stepScale * 0.5     // rough mean advance per step, in scene units
        : 0;
      if(state.stepScale > 0.001 && est < state.camDist * 1.5){
        const w = document.createElement('p');
        w.className = 'note';
        w.style.color = 'var(--warn1)';
        w.textContent = 'Step scale ' + state.stepScale.toFixed(3) + ' with ' + state.steps
          + ' steps may not reach across the scene: rays run out of budget and the pixel falls '
          + 'back to background, which shows up as MISSING chunks and flat slabs, not as noise. '
          + 'Raise Step scale or March steps.';
        g.append(w);
      }
      const nn = document.createElement('p');
      nn.className = 'note';
      nn.textContent = 'Normal smoothing widens the probe used for shading normals. Past about '
        + '2 it stops hiding noise and starts SMEARING real geometry \u2014 thin fins and combs '
        + 'blur into smooth fan-shaped arcs that look like a rendering fault but are the '
        + 'structure itself, averaged away. Leave it at 1 unless a surface is visibly noisy.';
      g.append(nn);
      const sn = document.createElement('p');
      sn.className = 'note';
      sn.textContent = 'Step scale 0 turns the marcher into fixed-step: it advances one hit '
        + 'epsilon per step instead of a safe distance. That is the most robust setting against '
        + 'thin sheets and by far the slowest \u2014 with a normal step budget the ray never '
        + 'reaches anything and the frame comes out empty, so raise March steps a long way '
        + '(or lower Max distance) if you use it.';
      g.append(sn);
      // Anti-aliasing is compile-time, so this is a select with the 'baked' tag rather than a
      // slider: picking a new count swaps the program. It applies to SAVES and quick renders,
      // never to the live viewport — 4x or 9x per frame while orbiting would be unusable.
      g.append(mkSelect('Scale ceiling',
                        ['off', '1e4', '1e5', '1e6', '1e8', '1e10'],
                        [0,1e4,1e5,1e6,1e8,1e10].indexOf(state.scaleCap) < 0 ? 0
                          : [0,1e4,1e5,1e6,1e8,1e10].indexOf(state.scaleCap),
                        v => { state.scaleCap = [0,1e4,1e5,1e6,1e8,1e10][v]; }, true));
      const sc = document.createElement('p');
      sc.className = 'note';
      sc.textContent = 'THE restraint on a runaway flame. Each pass multiplies the accumulated '
        + 'expansion, and a variation whose inverse divides by a small amount multiplies it hard '
        + '\u2014 past about 1e12 the estimate is zero for every point and the frame reads as '
        + 'solid. Stopping the walk at a ceiling keeps the last depth that still meant something: '
        + 'a coarse picture of the right object instead of a fine wash of noise. The Flame tab '
        + 'reports the projected scale so the value is not a guess.';
      g.append(sc);
      g.append(mkSelect('Estimate depth', ['final only', 'best of all depths'],
                        state.bestDepth ? 1 : 0, v => { state.bestDepth = v; }, true));
      const bd = document.createElement('p');
      bd.className = 'note';
      bd.textContent = 'prim(q)/s is a valid bound at EVERY depth, not only the last, so the '
        + 'largest of them is the tightest. It costs one primitive evaluation per iteration and '
        + 'helps when the accumulated scale runs away \u2014 a variation whose inverse has a big '
        + 'Lipschitz factor can drive s past 1e20, at which point the final-depth estimate is '
        + 'zero everywhere and the frame fills with false surface.';
      g.append(bd);
      g.append(mkSelect('Refine when still', ['off', 'on'], state.idleRefine ? 1 : 0,
                        v => { state.idleRefine = v; refined = false; }, false));
      const rn = document.createElement('p');
      rn.className = 'note';
      rn.textContent = 'The viewport draws one ray per pixel below full resolution, so a fractal '
        + 'with detail finer than a pixel turns into blocky static while you navigate. That is '
        + 'the viewport, not the render \u2014 measured on one flame, pixel-to-pixel variation '
        + 'falls 8.2 to 4.2 at 2\u00d72 and 3.0 at 4\u00d74. With this ON, the frame is redrawn '
        + 'at the Export samples count once the view has been still for a moment \u2014 which '
        + 'costs a visible pause on every settle, since a supersampled pass is several times a '
        + 'normal frame and needs its own compiled program. OFF by default for that reason; '
        + 'pressing R gives the same picture on demand.';
      g.append(rn);
      g.append(mkSelect('Export samples',
                        ['1\u00d71 \u2014 off', '2\u00d72', '3\u00d73', '4\u00d74'],
                        Math.max(1, Math.round(state.aaExport)) - 1,
                        v => { state.aaExport = v + 1; }, true));
      const an = document.createElement('p');
      an.className = 'note';
      an.textContent = 'Supersampling for Render and Save PNG. A fractal has detail below one '
        + 'pixel, so one ray per pixel sparkles. 2\u00d72 removes about a third of it for under '
        + '3\u00d7 the cost; 3\u00d73 buys little more for twice that again.';
      g.append(an);
    }
    rows.forEach(([key, label, min, max, step, dp, only]) => {
      // a row tagged 'orbit' is meaningless in flight — distance, target and auto-spin all
      // describe orbiting something — so it is left out rather than shown doing nothing
      if(only === 'orbit' && state.camMode) return;
      g.append(mkSlider(label, min, max, step, state[key], v => { state[key] = v; }, dp));
    });
    place(RIGHT_GROUPS.has(title) ? hostR : host, g);
  });

}

function buildPanel(){
  buildGlobals();
  const gi = section('Image', 'image-output');
  gi.append(mkSelect('Aspect', ASPECTS.map(a => a[0]), state.aspect,
                     v => { state.aspect = v; W = 0; H = 0; }, false));
  gi.append(mkSelect('Export size', EXPORT_SIZES.map(a => a[0]), state.exportSize,
                     v => { state.exportSize = v; }, false));
  $('imgpanel').append(gi);
  collapseNotes(document.body); nameControls();
  $('imgFile').addEventListener('change', e => loadImageFile(e.target.files[0]));
  $('imgBtn').onclick = () => $('imgFile').click();
  $('imgClear').onclick = clearImage;
  refreshImgLabel();

  $('tabFold').onclick    = () => showTab('fold');
  $('tabFlame').onclick   = () => { showTab('flame'); autoLoadFlame(); };
  $('flameBtn').onclick   = () => $('flameFile').click();
  $('flameClear').onclick = clearFlame;
  $('flameAdd').onclick   = addXform;
  $('flameReset').onclick = resetXformEdits;
  const exSel = $('flameExample');
  EXAMPLE_FLAMES.forEach(([nm], i) => {
    const o = document.createElement('option');
    o.value = String(i); o.textContent = nm;
    exSel.append(o);
  });
  $('flameLoadEx').onclick = () => {
    const e = EXAMPLE_FLAMES[parseInt(exSel.value, 10) || 0];
    if(e) loadExampleFlame(e[1], e[0], e[2], e[3]);
  };
  $('flameFile').addEventListener('change', e => {
    const f = e.target.files[0];
    if(!f) return;
    const rd = new FileReader();
    rd.onload = () => loadFlameText(rd.result, f.name);
    rd.readAsText(f);
  });
  renderXforms();
  renderXaos();
  refreshFlameLabel();

  $('tlAdd').onclick   = () => { addKey(); buildTimelineOpts(); pushHistory(); };
  $('tlPlay').onclick  = () => {
    if(!timeline.length){ setStat('no keys to play'); return; }
    playing = !playing;
    if(playing){ playFrom = state.animTime >= tlDuration() ? 0 : state.animTime; playTime = 0; }
    syncTimelineUI();
    bumpInteract();
  };
  $('tlStop').onclick  = () => { playing = false; gotoTime(0); syncTimelineUI(); };
  $('tlClear').onclick = () => {
    if(timeline.length && !confirm('Delete all ' + timeline.length + ' keys?')) return;
    timeline = []; playing = false; renderTimeline(); buildTimelineOpts();
  };
  $('tlFirst').onclick = () => { const k = tlSorted()[0]; if(k){ gotoTime(k.t); syncTimelineUI(); } };
  $('tlLast').onclick  = () => { const k = tlSorted().pop(); if(k){ gotoTime(k.t); syncTimelineUI(); } };
  // Touching ANY control while the timeline is playing stops it. Playback assigns the whole
  // state every frame, so an edit made during it is overwritten before the next repaint — the
  // control looks broken when it is merely being outvoted.
  ['panel', 'panelR'].forEach(id => {
    const host = $(id);
    if(!host) return;
    host.addEventListener('pointerdown', () => {
      if(!playing) return;
      playing = false;
      syncTimelineUI();
      setStat('playback stopped \u2014 the timeline was overwriting your edits');
    }, true);
  });

  $('tlVideo').onclick = exportVideo;
  renderTimeline();
  buildTimelineOpts();
  buildVideoOpts();

  $('presetSave').onclick   = savePreset;
  $('presetLoad').onclick   = () => {
    const sel = selectedPreset();
    if(!sel.preset) return;
    loadPreset(sel.preset, $('keepCam') && $('keepCam').checked);
    $('presetName').value = sel.name;
    pushHistory();
    setStat('loaded \u201c' + sel.name + '\u201d');
  };
  $('presetList').ondblclick = () => $('presetLoad').click();
  $('presetRename').onclick = renamePreset;
  $('presetDelete').onclick = deletePreset;
  $('libExport').onclick    = exportLibrary;
  $('libImport').onclick    = () => $('libFile').click();
  $('libFile').onchange     = e => {
    const f = e.target.files && e.target.files[0];
    if(!f) return;
    const rd = new FileReader();
    rd.onload = () => importLibraryText(String(rd.result || ''));
    rd.onerror = () => setStat('could not read that file');
    rd.readAsText(f);
    e.target.value = '';
  };
  $('presetExport').onclick = exportPreset;
  $('presetImport').onclick = () => $('presetFile').click();
  $('presetFile').addEventListener('change', e => importPresetFile(e.target.files[0]));
  $('presetLink').onclick   = copyLink;
  $('presetCopy').onclick   = copyPreset;
  $('presetPaste').onclick  = pastePreset;
  $('pasteLoad').onclick    = () => applyPastedText($('pasteText').value);
  $('pasteCancel').onclick  = hidePasteBox;
  refreshPresetList();

  const addSel = $('addOp');
  OPS.forEach((op, i) => {
    const o = document.createElement('option');
    o.value = i; o.textContent = op.name;
    addSel.append(o);
  });
  $('addBtn').onclick = () => addOp(parseInt(addSel.value, 10));
  $('clearBtn').onclick = () => { state.stack = []; renderStack(); };
  $('pngBtn2').onclick = savePNG;
  $('fieldBtn').onclick = exportField;
  $('toggle').onclick  = () => { $('panel').classList.toggle('hidden'); relayout(); };
  $('toggleR').onclick = () => { $('panelR').classList.toggle('hidden'); relayout(); };
}

// ── Fieldcraft field export ─────────────────────────────────────────────────────────────
// Writes the current estimator out as a field bundle. Catoptron knows nothing about what
// reads it: this hands over GLSL, uniform values and a box, and nothing comes back.
//
// The uniform VALUES are read off the live program rather than out of `state`, because the
// fold parameters live in the per-slot bank uniforms (uP0_0, uO0, uR0) rather than in the
// baked source. Rebuilding that mapping here would be a second description of the same
// thing, and the first time an op gained a bank it would silently go stale.
const FIELD_MATERIAL = `int material(vec3 p, vec3 n, vec4 trap){
  // Orbit trap to material id, the same quantity that drives the palette on screen.
  return 2 + int(mod(floor(trap.w * uTrapScale * 12.0 + uTrapShift * 6.0), 6.0));
}`;

function exportField(){
  // Every path through here says something on the console. The first version of
  // this reported only through setStat, which the render loop overwrites within a
  // frame or two, so a tripped guard and a caught exception both looked exactly
  // like a dead button.
  console.log('[fieldcraft] export field: clicked');
  try {
    if(!cur) throw new Error('no program yet \u2014 wait for the first frame to build, then try again');
    if(!cur.prog) throw new Error('the current cache entry has no linked program');
    if(!cur.src) throw new Error('the current cache entry carries no shader source');
    if(state.flameVoxel) throw new Error('voxel mode samples a 3D texture, which cannot travel in a bundle \u2014 switch the flame render mode off the voxel field first');
    if(cur.error) throw new Error('the current program did not build: ' + cur.error);

    // The crop box is the user's own statement of what the object is, so it is the
    // right export volume whenever it is switched on.
    const bounds = state.crop
      ? { min: [state.cropCx - state.cropSx, state.cropCy - state.cropSy, state.cropCz - state.cropSz],
          max: [state.cropCx + state.cropSx, state.cropCy + state.cropSy, state.cropCz + state.cropSz] }
      : { min: [-2, -2, -2], max: [2, 2, 2] };
    console.log('[fieldcraft] bounds', bounds, '| source', cur.src.length, 'chars');

    const { bundle, droppedSamplers, uniformCount } = bundleFromProgram({
      name: (state.stack.map(sl => OPS[sl.type].name).join(' + ') || 'Catoptron field'),
      source: { app: 'Catoptron 3D', build: BUILD },
      shaderSource: cur.src,
      gl, program: cur.prog,
      deSignature: 'float mapT(vec3 p, out vec4 trap, out float safe)',
      trapParam: 'trap',
      materialSignature: 'int material(vec3 p, vec3 n, vec4 trap)',
      materialSource: FIELD_MATERIAL,
      bounds,
      isoOffset: 0,
      hints: { suggestedRes: 256, materialIds: [2, 3, 4, 5, 6, 7] }
    });

    console.log('[fieldcraft] bundle built \u00b7 ' + uniformCount + ' uniforms \u00b7 dropped: '
      + (droppedSamplers.join(', ') || 'nothing'));
    // A spot check worth having: the fold parameters live in the per-slot bank
    // uniforms, and a bundle whose banks are all zero renders as an empty volume.
    const banks = bundle.uniforms.filter(u => /^uP\d+_\d+$/.test(u.name));
    if(state.stack.length && banks.length && banks.every(u => u.value.every(v => v === 0))){
      console.warn('[fieldcraft] every fold bank uniform read as zero \u2014 the field will come out empty. '
        + 'Render a frame first so the uniforms are pushed, then export again.');
    }
    console.log('[fieldcraft] banks', banks.map(u => u.name + '=' + JSON.stringify(u.value)).join(' '));

    downloadFieldBundle(bundle);
    console.log('[fieldcraft] download started');
    setStat('field exported \u00b7 ' + uniformCount + ' uniforms'
      + (droppedSamplers.length ? ' \u00b7 not carried: ' + droppedSamplers.join(', ') : ''));
  } catch(e){
    console.error('[fieldcraft] export failed', e);
    setStat('field export failed \u2014 ' + e.message);
    alert('Fieldcraft export failed:\n\n' + e.message + '\n\nFull error in the browser console.');
  }
}

// Handy from the console when the button misbehaves: __fieldcraftExport()
window.__fieldcraftExport = exportField;

// One element per group title for the life of the page: a rebuild refills it, so a snicker-kit palette that holds
// it keeps it. place() only puts a group in its panel while no palette has taken it.
const SECTION_EL = new Map();
function section(title, key = title){
  let d = SECTION_EL.get(key);
  if(!d){ d = document.createElement('div'); d.className = 'group'; SECTION_EL.set(key, d); }
  const h = document.createElement('h2');
  h.textContent = title;
  d.replaceChildren(h);
  return d;
}
function place(host, g){
  if(!g.parentElement || !g.parentElement.closest('.sk-pal, .sk-sec, .sk-legacy')) host.append(g);
}

/* ── camera interaction ────────────────────────────────────────────────────────────────── */
let drag = false, lx = 0, ly = 0;
const keys = {};

cv.addEventListener('pointerdown', e => { drag = true; lx = e.clientX; ly = e.clientY; cv.setPointerCapture(e.pointerId); });
cv.addEventListener('pointerup',   e => { drag = false; });
cv.addEventListener('pointermove', e => {
  if(!drag) return;
  if(state.camMode){
    // look around. Pitch stops just short of straight up or down: at exactly +/-90 degrees the
    // camera's up vector is parallel to the view direction and the frame spins on its own.
    state.flyYaw += (e.clientX - lx) * 0.005;
    state.flyPitch = Math.max(-1.55, Math.min(1.55, state.flyPitch - (e.clientY - ly) * 0.005));
  } else {
    state.camAzim -= (e.clientX - lx) * 0.007;
    state.camElev = Math.max(-1.5, Math.min(1.5, state.camElev - (e.clientY - ly) * 0.007));
  }
  lx = e.clientX; ly = e.clientY;
  bumpInteract();
});
cv.addEventListener('wheel', e => {
  if(state.camMode){
    // in flight the wheel sets SPEED rather than distance: there is no distance to change, and
    // the speed is what you actually need to reach for when a scene turns out to be tiny or huge
    state.flySpeed = Math.max(0.002, Math.min(20, state.flySpeed * (1 - e.deltaY * 0.0015)));
    setStat('fly speed ' + state.flySpeed.toFixed(3) + ' / s');
  } else {
    state.camDist = Math.max(1.2, Math.min(40, state.camDist * (1 + e.deltaY * 0.0012)));
    syncSliderDisplay('camDist');
  }
  e.preventDefault(); bumpInteract();
}, { passive: false });

addEventListener('keydown', e => {
  if(e.key === 'Enter' && heldSig && !e.repeat && !/textarea|button/i.test(e.target.tagName) &&
     !(e.target.tagName === 'INPUT' && e.target.type === 'text')){ e.preventDefault(); approveHeld(); return; }
  if(/input|select|textarea/i.test(e.target.tagName)) return;
  keys[e.key.toLowerCase()] = true;
  if(['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(e.key.toLowerCase())) e.preventDefault();
});
addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });

function navStep(dt){
  const fine = keys['shift'] ? 0.25 : 1;
  let moved = false;

  if(state.camMode){
    // FLIGHT. W and S go along the view direction, A and D strafe, Q and E rise and fall along
    // WORLD up rather than camera up — tumbling while climbing is disorienting and nobody wants
    // it. Speed is a slider because these scenes are not one size: an imported attractor can span
    // 0.03 units or 30, and a fixed rate is useless at one end or the other.
    const f = flyFwd();
    const r = [-Math.sin(state.flyYaw), 0, Math.cos(state.flyYaw)];   // right, level with the world
    const v = state.flySpeed * dt * fine;
    let dx = 0, dy = 0, dz = 0;
    if(keys['w'] || keys['arrowup'])    { dx += f[0]; dy += f[1]; dz += f[2]; }
    if(keys['s'] || keys['arrowdown'])  { dx -= f[0]; dy -= f[1]; dz -= f[2]; }
    if(keys['d'] || keys['arrowright']) { dx += r[0]; dz += r[2]; }
    if(keys['a'] || keys['arrowleft'])  { dx -= r[0]; dz -= r[2]; }
    if(keys['e']) { dy += 1; }
    if(keys['q']) { dy -= 1; }
    if(dx || dy || dz){
      const l = Math.hypot(dx, dy, dz) || 1;     // normalise, so diagonals are not faster
      state.flyX += dx / l * v; state.flyY += dy / l * v; state.flyZ += dz / l * v;
      moved = true;
    }
  } else {
    const a = 1.1 * dt * fine, z = 4.0 * dt * fine;
    if(keys['a'] || keys['arrowleft'])  { state.camAzim -= a; moved = true; }
    if(keys['d'] || keys['arrowright']) { state.camAzim += a; moved = true; }
    if(keys['w'] || keys['arrowup'])    { state.camElev = Math.min(1.5, state.camElev + a * 0.7); moved = true; }
    if(keys['s'] || keys['arrowdown'])  { state.camElev = Math.max(-1.5, state.camElev - a * 0.7); moved = true; }
    if(keys['q']) { state.camDist = Math.min(40, state.camDist + z); moved = true; }
    if(keys['e']) { state.camDist = Math.max(1.2, state.camDist - z); moved = true; }
  }
  if(moved) bumpInteract();
}

/* ── resolution ladder: drop while the user is moving, restore when idle ───────────────── */
let lastInteract = -1e9;
function bumpInteract(){
  lastInteract = performance.now();
  refined = false;                    // back to the live path until things settle again
  if(previewHold) releasePreview();   // orbiting, dollying or navigating drops a held preview
}

function syncSliderDisplay(){ /* sliders are one-way; camera keys/wheel don't write back */ }

/* ── loop ──────────────────────────────────────────────────────────────────────────────── */
let W = 0, H = 0, animTime = 0, lastT = 0, fpsArr = [];

// Set while a tiled export is in flight: uRes reports the FULL image and uTileOrigin says where
// this tile sits in it, so the shader casts the rays it would have cast at full size.
let tileFullW = 0, tileFullH = 0, tileOx = 0, tileOy = 0;

/* ── redraw on demand ───────────────────────────────────────────────────────────────────────
   The loop used to call renderScene every animation frame whether or not anything had changed,
   so a completely static image held the GPU at full load indefinitely. On a heavy IFS that is
   the difference between a card idling and a card at 94% forever, for a picture that is not
   moving.

   Rather than tracking a dirty flag through every control — which is exactly the kind of
   bookkeeping that rots, because the one place that forgets to set it renders a stale frame —
   this hashes the state that actually reaches the shader and redraws when the hash moves.
   Hashing ~90 numbers costs microseconds against a frame that costs milliseconds.

   Anything that is NOT in state gets an explicit counter: the loaded image, the voxel field, the
   compiled program, the canvas size.                                                          */
let renderEpoch = 0;                  // bump to force a redraw for something not in state
let lastDrawKey = '';

const _rf64 = new Float64Array(1);
const _ri32 = new Int32Array(_rf64.buffer);

function renderKey(){
  let h = 0x811c9dc5;
  const mix = v => {
    _rf64[0] = (typeof v === 'number' && isFinite(v)) ? v : 0;
    h ^= _ri32[0]; h = Math.imul(h, 0x01000193) | 0;
    h ^= _ri32[1]; h = Math.imul(h, 0x01000193) | 0;
  };
  for(const k in state){
    const v = state[k];
    if(typeof v === 'number') mix(v);
  }
  state.stack.forEach(sl => {
    mix(sl.type);
    sl.p.forEach(mix); sl.o.forEach(mix); sl.r.forEach(mix);
  });
  if(state.flame){
    const fm = resolveFlame(state.flame);          // memoised, so this is a hash lookup
    mix(fm.length); mix(state.flame.select | 0);
    fm.forEach(m => {
      m.Mi.forEach(mix); m.Ti.forEach(mix); m.fp.forEach(mix);
      m.blo.forEach(mix); m.bhi.forEach(mix);
      mix(m.expand); mix(m.vamt); mix(m.vari);
      // The variation's own PARAMETERS are uniforms, so they never move the shader signature.
      // Leaving them out of this hash meant turning a variation's dial changed nothing on screen
      // — the frame was correctly judged identical because nothing the hash could see had moved.
      if(m.vp) m.vp.forEach(mix);
    });
  }
  // an Iris gradient is a string, which the numeric loop above skips; fold it in so a new pick redraws
  if(state.palette === -1 && typeof state.iris === 'string'){
    const s = state.iris;
    for(let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
  }
  mix(W); mix(H); mix(renderEpoch); mix(animTime * (usesTime() ? 1 : 0));
  // curSig directly, not a field off `cur`: the entry has no stable id, and while `cur` is null
  // a signature change would otherwise be invisible.
  return h + '|' + curSig + '|' + (cur ? 1 : 0);
}

// Only a few things actually animate. If none of them is active the frame is genuinely static
// and there is nothing to redraw.
function usesTime(){ return !!state.autoSpin; }

function frame(now){
  if(glLost || (pic && pic.open())){ lastT = now; requestAnimationFrame(frame); return; }   // nothing moves behind the pictures of looks
  const dt0 = Math.min((now - lastT) / 1000, 0.05) || 0.016;
  lastT = now;
  const dt = paused ? 0 : dt0;
  animTime += dt;
  fpsArr.push(1 / dt); if(fpsArr.length > 40) fpsArr.shift();

  navStep(dt0);                       // navigation still works while paused
  if(!state.camMode) state.camAzim += state.autoSpin * dt;

  syncProgram(now);

  if(exporting){                      // an export owns the canvas; do not resize or draw over it
    requestAnimationFrame(frame);
    return;
  }
  if(previewHold){                    // a held preview is a still; do not redraw over it
    requestAnimationFrame(frame);
    return;
  }
  // hold the refined frame rather than redrawing over it
  if(refined && !state.autoSpin){
    requestAnimationFrame(frame);
    return;
  }
  const busy = (now - lastInteract) < 220;
  const q = state.renderScale * (busy ? 0.55 : 1.0);
  const [dw, dh] = displaySize();
  const nW = Math.max(1, Math.floor(dw * q));
  const nH = Math.max(1, Math.floor(dh * q));
  if(nW !== W || nH !== H || cv.style.width !== dw + 'px'){
    W = nW; H = nH;
    cv.width = W; cv.height = H;
    cv.style.width = dw + 'px';
    cv.style.height = dh + 'px';
    cv.style.left = (padL + (availW || innerWidth) * 0.5) + 'px';
    cv.style.top  = (topOff + (availH || innerHeight - TOPBAR) * 0.5) + 'px';
  }

  if(playing){
    playTime += dt;
    const dur = Math.max(tlDuration(), 0.001);
    let t = playFrom + playTime;
    if(t > dur){ t = state.animLoop ? (t % dur) : dur; if(!state.animLoop) playing = false; }
    gotoTime(t);
    syncTimelineUI();
  }
  if(state.flameVoxel) ensureVoxField();

  const key = renderKey();
  if(key !== lastDrawKey){
    lastDrawKey = key;
    renderScene(W, H);
    if(cur) $('boot')?.classList.add('done');
  }

  // Once the view has settled, redraw this same frame with supersampling. The live pass above
  // has already produced a usable image, so this only ever improves what is on screen.
  if(state.idleRefine && !state.autoSpin && (now - lastInteract) > 600) tryRefine();

  const fps = Math.round(fpsArr.reduce((a, b) => a + b, 0) / fpsArr.length);
  $('fps').textContent = fps + ' fps \u00b7 ' + W + '\u00d7' + H;
  requestAnimationFrame(frame);
}


/* ── user image ────────────────────────────────────────────────────────────────────────────
   A photo has no obvious job in a procedural 3D scene — there is no source plane to fold. It
   gets two placements instead, and the first is the one that matters here: as an equirectangular
   ENVIRONMENT it lands in every reflection, which is what sells a mirror. As a triplanar
   SURFACE TEXTURE it paints the folded geometry directly.
   Both are compile-time flags, so an unused image emits no sampling code at all.             */
let imgTex = null, imgReady = false, imgAspect = 1, imgName = '', imgEl = null;
function uploadImgTex(im){
  imgTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, imgTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
}

/* GPU context loss (phones reclaim it when the tab is backgrounded): pause, then rebuild on restore —
   the quad, the shader cache (the current program recompiles), the gradient, voxel field and image
   textures. The scene, camera and settings are untouched. */
var glLost = false;
cv.addEventListener('webglcontextlost', e => { e.preventDefault(); glLost = true; });
cv.addEventListener('webglcontextrestored', () => {
  try {
    makeQuad();
    cache = createProgramCache(gl, { max: 24 });
    cur = null; curSig = ''; wantSig = '';
    irisTex = null; irisTexSrc = null;
    voxTex = null; voxKey = '';
    imgTex = null;
    if(imgEl) uploadImgTex(imgEl);
    refined = false; renderEpoch++;
    glLost = false;
  } catch(err){ console.error(err); setStat('could not restore WebGL: ' + err.message); }
});

function loadImageFile(file){
  if(!file) return;
  const url = URL.createObjectURL(file);
  const im = new Image();
  im.onload = () => {
    imgEl = im;
    if(!imgTex) imgTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
    // WebGL2 handles non-power-of-two with REPEAT and mipmaps, so no resize is needed.
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    imgReady = true;
    renderEpoch++;                        // the texture is not in state, so say so explicitly
    imgAspect = im.width / Math.max(im.height, 1);
    imgName = file.name;
    if(state.envAmt < 0.001 && state.texAmt < 0.001) state.envAmt = 0.85;   // show it immediately
    URL.revokeObjectURL(url);
    rebuildGlobals();
    refreshImgLabel();
    setStat('image ' + im.width + '\u00d7' + im.height);
  };
  im.onerror = () => { URL.revokeObjectURL(url); setStat('could not read that image'); };
  im.src = url;
}

function clearImage(){
  renderEpoch++;
  imgReady = false; imgEl = null;
  imgName = '';
  state.envAmt = 0; state.texAmt = 0;
  rebuildGlobals();
  refreshImgLabel();
}

function refreshImgLabel(){
  const e = $('imgName');
  if(e) e.textContent = imgReady ? imgName : 'no image loaded';
}

/* ── framing ───────────────────────────────────────────────────────────────────────────────
   Aspect letterboxes the canvas inside the window so what you frame is what you export.     */
const ASPECTS = [
  ['free (window)', 0],
  ['source image',  -1],
  ['1:1 square',    1],
  ['4:5 portrait',  4 / 5],
  ['3:4 portrait',  3 / 4],
  ['2:3 portrait',  2 / 3],
  ['9:16 reel',     9 / 16],
  ['4:3 landscape', 4 / 3],
  ['3:2 landscape', 3 / 2],
  ['16:9 wide',     16 / 9]
];

/* ── layout ────────────────────────────────────────────────────────────────────────────────
   The canvas is centred in whatever space the panels leave. Below 1180px the rails overlay
   instead of reserving width: two 300px panels plus a usable viewport does not fit on a tablet,
   and at 1024px reserving both would leave a 424px slot to work in.                           */
let padL = 0, availW = 0, availH = 0;

const TOPBAR = 44;
let topOff = TOPBAR;   // canvas offset from the top of its box (0 inside snicker-kit's view)

function relayout(){
  if(document.body.classList.contains('sk')){          // snicker-kit: fit the kit's view box
    const r = $('stage').getBoundingClientRect();
    padL = 0; topOff = 0;
    availW = Math.max(160, Math.round(r.width)); availH = Math.max(80, Math.round(r.height));
    W = 0; H = 0;
    return;
  }
  topOff = TOPBAR;
  const wide = innerWidth >= 1180;
  const lOpen = !$('panel').classList.contains('hidden');
  const rOpen = !$('panelR').classList.contains('hidden');
  padL = (wide && lOpen) ? 300 : 0;
  const padR = (wide && rOpen) ? 300 : 0;
  availW = Math.max(160, innerWidth - padL - padR);
  availH = 0;
  // Phone tab layout: the view is docked above the tabs (left of them in landscape).
  if(document.body.classList.contains('tabbed')){
    padL = 0;
    const land = matchMedia('(orientation: landscape)').matches;
    availW = Math.max(160, innerWidth - (land ? 300 : 0));
    availH = land ? (innerHeight - TOPBAR) : Math.round((innerHeight - TOPBAR) * 0.5);
    document.documentElement.style.setProperty('--c3-view', availH + 'px');
  }
  $('toggle').classList.toggle('tucked', !lOpen);
  $('toggleR').classList.toggle('tucked', !rOpen);
  // keep the readout and the boot message over the canvas, not under a panel
  const hud = $('hud'), boot = $('boot');
  if(hud) hud.style.left = (padL + 12) + 'px';
  if(boot) boot.style.left = (padL + availW * 0.5) + 'px';
  if(boot) boot.style.top = (topOff + (availH || innerHeight - TOPBAR) * 0.5) + 'px';
  W = 0; H = 0;                       // force the frame loop to resize
}

addEventListener('resize', relayout);

function aspectRatio(){
  const a = ASPECTS[state.aspect] ? ASPECTS[state.aspect][1] : 0;
  if(a === -1) return imgReady ? imgAspect : 0;
  return a;
}

// CSS pixel size of the canvas for the current aspect, fitted inside the window.
function displaySize(){
  const aw = availW || innerWidth;
  const ah = Math.max(80, availH || innerHeight - TOPBAR);
  const ar = aspectRatio();
  if(!ar) return [aw, ah];
  let w = aw, h = w / ar;
  if(h > ah){ h = ah; w = h * ar; }
  return [Math.max(1, Math.floor(w)), Math.max(1, Math.floor(h))];
}

// Sizes past 2880 only became possible with tiled export: the drawing buffer no longer has to be
// the size of the image, so the ceiling is the 2D composite canvas rather than WebGL.
const EXPORT_SIZES = [
  ['\u00d71 view',   1], ['\u00d72 view', 2], ['\u00d74 view', 4],
  ['1080 px tall', -1080], ['1440 px tall', -1440],
  ['2160 px tall', -2160], ['2880 px tall', -2880],
  ['4320 px tall', -4320], ['5760 px tall', -5760], ['8640 px tall', -8640]
];

function exportDims(){
  const [dw, dh] = displaySize();
  const spec = EXPORT_SIZES[state.exportSize] ? EXPORT_SIZES[state.exportSize][1] : 1;
  if(spec > 0) return fitExport(dw * spec, dh * spec);
  const h = -spec;
  const ar = aspectRatio() || (dw / dh);
  return fitExport(Math.round(h * ar), h);
}

/* ── PNG export ────────────────────────────────────────────────────────────────────────────
   iOS notes, learned from a real 404 report:

   1. NEVER use canvas.toDataURL() for a full-size export. A 2048x2732 PNG base64-encodes to
      tens of MB, which is far past Safari's URL length limit. Safari then fails to parse the
      string as a data: URL and falls back to treating it as a RELATIVE PATH — so the browser
      requests something like /Catoptron3D/data:image/png;base64,iVBOR... and the host answers
      404. Desktop Chrome and Firefox tolerate huge data URLs, so this only shows up on iOS.
      toBlob + createObjectURL gives a short URL and fixes it.

   2. Safari caps canvas backing-store area (~16.7 MP on iOS 12+, and a 4096 max dimension).
      Past that the allocation is silently refused or comes back blank, so clamp before
      rendering rather than after.

   3. The download attribute is unreliable on iOS. The share sheet is the real "save to Photos"
      path, so try it first — but toBlob is async and the user-gesture window can expire, so
      always leave a visible tap-to-save link as a guaranteed manual fallback.                */

const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
               (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// With tiled export the WebGL drawing buffer is never bigger than one tile, so these now bound
// the 2D COMPOSITE canvas rather than anything in GL. That is a different and looser limit — but
// it is paid in memory: the composite is 4 bytes a pixel, so 140 Mpx is about 560 MB live while
// encoding. Desktop can take it; iOS is left where it was, because it cannot.
const MAX_EXPORT_PX  = IS_IOS ? 16.0e6 : 140e6;
const MAX_EXPORT_DIM = IS_IOS ? 4096   : 16384;

function fitExport(w, h){
  let k = Math.min(1, MAX_EXPORT_DIM / Math.max(w, h));
  const px = w * k * h * k;
  if(px > MAX_EXPORT_PX) k *= Math.sqrt(MAX_EXPORT_PX / px);
  return [Math.max(1, Math.floor(w * k)), Math.max(1, Math.floor(h * k))];
}

function offerSaveLink(url, name){
  const host = $('savelink');
  host.innerHTML = '';
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = IS_IOS ? 'tap to open \u2014 then long-press to save' : 'download ' + name;
  host.append(a);
}

// TILED EXPORT.
//
// The old path resized the WebGL canvas to the full export size and drew once. That caps the
// image at whatever drawing buffer the browser will allocate — well under 16K — and it was also
// the size that made toBlob fail outright.
//
// Now the drawing buffer stays small and the image is rendered in tiles, each one reading back
// and being written into a 2D canvas at full size. The shader casts the rays it would have cast
// at full resolution: uRes reports the FULL image and uTileOrigin says where the tile sits in it,
// so the tiles line up exactly rather than each being its own little picture.
//
// Between tiles it yields. A long synchronous loop would freeze the tab, which is the bug that
// was just removed from the program wait, and there is no reason to reintroduce it here.
const TILE_MAX = 1024;

function nextFrame(){ return new Promise(r => requestAnimationFrame(r)); }

// to: { w, h, onCanvas(canvas) } renders that size and hands the composite over (snicker-kit's Export panel)
async function savePNG(to){
  if(to && typeof to.w !== 'number') to = null;   // a click event, not a request
  if(!cur){ setStat('shader still building\u2026'); return; }
  if(exporting){ setStat('already exporting\u2026'); return; }

  const [sw, sh] = to ? [to.w, to.h] : exportDims();
  const pw = cv.width, ph = cv.height;

  // The composite target is an ordinary 2D canvas, and browsers cap those by AREA as well as by
  // side. Checking first turns a silent blank export into a message.
  let out, octx;
  try {
    out = document.createElement('canvas');
    out.width = sw; out.height = sh;
    octx = out.getContext('2d', { willReadFrequently: false });
  } catch(e){ octx = null; }
  if(!octx || out.width !== sw || out.height !== sh){
    setStat(sw + '\u00d7' + sh + ' is more than this browser will allocate \u2014 try smaller');
    return;
  }

  exporting = true;
  const tw = Math.min(TILE_MAX, sw), th = Math.min(TILE_MAX, sh);
  cv.width = tw; cv.height = th;
  if(cv.width !== tw || cv.height !== th){
    cv.width = pw; cv.height = ph; W = 0; H = 0;
    exporting = false;
    setStat('tile size refused by the browser');
    return;
  }

  const cols = Math.ceil(sw / tw), rows = Math.ceil(sh / th);
  const total = cols * rows;
  let failed = false;

  await withSamples(state.aaExport, async (n, ok) => {
    if(!ok) setStat('supersampled program would not build \u2014 rendering at 1\u00d71');
    // PARTIAL TILES. The image almost never divides evenly by the tile size — 2528x1422 gives
    // a 480-wide last column and a 398-tall last row — so each tile renders only the part of
    // itself that is inside the image. Assuming whole tiles gave the bottom row a NEGATIVE
    // origin, so it rendered a band from outside the frame and pasted it over the picture.
    const buf = new Uint8ClampedArray(tw * th * 4);
    for(let ty = 0; ty < rows; ty++){
      for(let tx = 0; tx < cols; tx++){
        if(gl.isContextLost()){ failed = true; return; }
        const twA = Math.min(tw, sw - tx * tw);        // this tile's real size
        const thA = Math.min(th, sh - ty * th);
        tileFullW = sw; tileFullH = sh;
        tileOx = tx * tw;
        // GL counts rows from the BOTTOM and the 2D canvas from the top. The origin is the
        // bottom of the STRIP THIS TILE ACTUALLY COVERS, not of a full-height tile.
        tileOy = sh - (ty * th + thA);
        renderScene(twA, thA);                          // viewport is the real size, so no overrun
        const view = buf.subarray(0, twA * thA * 4);
        gl.readPixels(0, 0, twA, thA, gl.RGBA, gl.UNSIGNED_BYTE, view);
        const flip = new Uint8ClampedArray(twA * thA * 4);
        for(let y = 0; y < thA; y++){                   // flip rows into the 2D canvas' order
          const src = (thA - 1 - y) * twA * 4;
          flip.set(view.subarray(src, src + twA * 4), y * twA * 4);
        }
        octx.putImageData(new ImageData(flip, twA, thA), tx * tw, ty * th);
        const done = ty * cols + tx + 1;
        setStat('rendering tile ' + done + ' of ' + total + ' \u00b7 ' + sw + '\u00d7' + sh);
        await nextFrame();                              // yield, so the tab stays alive
      }
    }
  });
  tileFullW = 0; tileFullH = 0; tileOx = 0; tileOy = 0;

  if(failed || gl.isContextLost()){
    cv.width = pw; cv.height = ph; W = 0; H = 0; exporting = false;
    setStat('context lost during export \u2014 try a smaller export size');
    return;
  }

  if(to){
    cv.width = pw; cv.height = ph; W = 0; H = 0; exporting = false;
    setStat('rendered ' + sw + '\u00d7' + sh);
    await to.onCanvas(out);
    return;
  }
  const outW = sw, outH = sh;
  const name = 'catoptron3d_' + outW + 'x' + outH + '_' + Date.now() + '.png';
  let restored = false;
  const restore = () => {
    if(restored) return;
    restored = true;
    cv.width = pw; cv.height = ph; W = 0; H = 0; exporting = false;
  };
  const watchdog = setTimeout(() => {
    if(restored) return;
    restore();
    setStat('encoding gave up \u2014 try a smaller export size');
  }, 180000);

  if(!out.toBlob){
    restore();
    setStat('this browser cannot export PNG');
    return;
  }

  setStat('encoding ' + outW + '\u00d7' + outH + '\u2026');
  out.toBlob(async blob => {
    clearTimeout(watchdog);
    restore();
    if(!blob){ setStat('export failed \u2014 try a smaller window'); return; }

    const url = URL.createObjectURL(blob);
    offerSaveLink(url, name);                        // always available, whatever else happens

    if(IS_IOS && navigator.canShare){
      try {
        const file = new File([blob], name, { type: 'image/png' });
        if(navigator.canShare({ files: [file] })){
          await navigator.share({ files: [file], title: 'Catoptron 3D' });
          setStat('saved \u00b7 ' + outW + '\u00d7' + outH);
          setTimeout(() => URL.revokeObjectURL(url), 60000);
          return;
        }
      } catch(e){
        if(e && e.name === 'AbortError'){ setStat('export cancelled'); return; }
        // otherwise fall through to the link below
      }
    }

    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.append(a); a.click(); a.remove();
    setStat('saved ' + outW + '\u00d7' + outH + ' \u00b7 or use the link');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }, 'image/png');
}

/* ── boot ──────────────────────────────────────────────────────────────────────────────── */
buildPanel();
wireTopBar();
relayout();
// A starting stack that shows what the tool is for: octahedral mirror planes plus a box fold,
// recursed. Both are exact isometries, so this is a mathematically clean first image.
if(!loadFromHash()){
  applyStarter(BOOT_STARTER);
  const nb = $('presetName'); if(nb) nb.value = '';
}
pushHistory();
requestAnimationFrame(frame);


/* ── phone tabs ─────────────────────────────────────────────────────────────────────────
   Below 760 px (or on a landscape phone) both side panels become one tab bar under the
   docked view: the left panel's groups, "Structure" (fold stack / flame IFS), then the right
   panel's groups. Groups the current scene hides (style display:none) hide their tab. */
(function confirmToggle(){
  // "confirm shader rebuilds" toggle (top of the Image & export group)
  const c = $('confirmBuild');
  c.checked = confirmBuild;
  c.addEventListener('change', () => {
    confirmBuild = c.checked;
    try { localStorage.setItem('c3d.confirm', confirmBuild ? '1' : '0'); } catch(_){}
    if(!confirmBuild) approveHeld();
  });
  $('applyBtn').addEventListener('click', approveHeld);
})();

/* ── shared image shelf (snicker02.github.io/shared/bridge.js) ──────────────────────────────
   A shelf image arrives exactly like the Image button's file: environment + optional texture.
   preserveDrawingBuffer is on, so the current view can be read straight off the canvas.     */
/* ── looks ───────────────────────────────────────────────────────────────────────────────
   Simple's controls on the picture (ui/onpicture.js): looks as pictures, the mutation grid, Evolve and
   Surprise me. A look is a preset (engine/preset.js), so Undo, links and saved presets all speak the same
   language. A picture of one is drawn off-screen: its values go into `state` for one synchronous draw and
   come straight back out, so the live view never sees them. */
const putBack = was => { Object.assign(state, was); };
function inside(r, fn){
  const was = { ...state };
  Object.assign(state, r.state); state.stack = r.stack; state.flame = r.flame || null; state.flameVoxel = 0;
  try { return fn(); } finally { putBack(was); }
}
let small = null;
async function stillOf(p, w, h){
  const r = applyPreset(p, DEFAULT_STATE, OPS), got = await awaitProgram(inside(r, currentCfg), 60000);
  if(!got.ready) throw new Error(got.error ? 'its shader did not build' : 'its shader took too long to build');
  const k = w > 150 ? 1.5 : 1, W2 = Math.round(w * k), H2 = Math.round(h * k), px = new Uint8Array(W2 * H2 * 4);
  if(!small) small = { fbo: gl.createFramebuffer(), tex: gl.createTexture() };
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, small.tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W2, H2, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.bindFramebuffer(gl.FRAMEBUFFER, small.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, small.tex, 0);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const live = cur;
  try { inside(r, () => { cur = got.entry; renderScene(W2, H2); }); gl.readPixels(0, 0, W2, H2, gl.RGBA, gl.UNSIGNED_BYTE, px); }
  finally { cur = live; gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
  const c = pixels(px, W2, H2); if(k === 1) return c;
  const o = document.createElement('canvas'); o.width = w; o.height = h; const g = o.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, w, h); return o;
}
// a bundled flame as a look: what loading it on a fresh start would give
const flameLooks = new Map();
async function flameLook(name){
  if(flameLooks.has(name)) return flameLooks.get(name);
  const [, path, settings, extra] = EXAMPLE_FLAMES.find(e => e[0] === name), r = await fetch('./' + path); if(!r.ok) throw new Error('the flame file did not load');
  const f = parseFlame(await r.text()), was = { ...state };
  try {
    Object.assign(state, JSON.parse(JSON.stringify(DEFAULT_STATE))); state.flame = f; f.select = (extra && extra.select !== undefined) ? extra.select : 2;
    ensureFlameOp(); frameFlame(); if(extra && extra.op) extra.op.forEach((v, i) => { state.stack[0].p[i] = v; }); Object.assign(state, settings || {});
    flameLooks.set(name, capture(state, DEFAULT_STATE, OPS));
  } finally { putBack(was); renderStack(); }
  return flameLooks.get(name);
}
// a loaded photo stays in the reflections and on the surface when the look changes
const PHOTO = ['envAmt', 'envGain', 'envRot', 'texAmt', 'texScale'];
const withPhoto = p => (imgReady ? { ...p, s: { ...p.s, ...Object.fromEntries(PHOTO.map(k => [k, state[k]])) } } : p);
async function takeLook(p, seat){
  releasePreview(); pushHistory(); loadPreset(p); if(seat) home = seat; pushHistory();
  await awaitProgram(currentCfg(), 60000);
}
const shortName = n => n.replace(/ \((original|linear3D|xaos|20 xforms)\)$/, '');
const picks = lookGroups(EXAMPLE_FLAMES.map(e => ({ key: e[0], name: shortName(e[0]) })));
if(window.SnickerKit) pic = new OnPicture({
  version: '2.1.0', stage: $('stage'), toast: m => window.__kit && window.__kit.toast(m), ready: () => !!cur && !exporting && !glLost,
  looks: () => picks,
  async pick(k){ await takeLook(withPhoto(FACTORY_BY_NAME.get(k) || await flameLook(k))); },
  state: () => capture(state, DEFAULT_STATE, OPS),
  adopt: ({ fresh, ...p }) => takeLook(p, fresh ? null : home),
  draw: stillOf,
  breed: (p, s) => breedLook(p, s, DEFAULT_STATE, PALETTES.length), surprise: () => ({ ...withPhoto(surpriseLook(DEFAULT_STATE, PALETTES.length)), fresh: true }),
  moved: () => CAM_KEYS.some(k => k !== 'flySpeed' && !(k === 'camAzim' && state.autoSpin) && Math.abs(state[k] - home[k]) > 0.004),
  resetView(){ pushHistory(); Object.assign(state, home); bumpInteract(); rebuildGlobals(); pushHistory(); }
});

// for the snicker-kit glue (kit-glue.js)
window.c3dKit = {
  pic,
  shown: () => { if(heldSig && !confirmShown()) approveHeld(); },
  fit: (w, h) => fitExport(w, h),
  size: () => [cv.width, cv.height],
  exportCanvas: (w, h) => new Promise((res, rej) => { savePNG({ w, h, onCanvas: res }).then(() => { if(!exporting) setTimeout(() => rej(new Error('nothing rendered')), 0); }, rej); }),
  relayout: () => relayout(),
  section: (title) => [...document.querySelectorAll('#globals > .group, #globalsR > .group')].find(g => (g.querySelector(':scope > h2') || {}).textContent === title)
};
if(window.SnickerShelf){
  window.SnickerShelf.mount({
    app: 'Catoptron3D',
    button: $('shelfBtn'),
    onImage: file => loadImageFile(file),
    getImage: () => new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('encode failed')), 'image/png')),
    getMeta: () => ({ name: 'catoptron3d_' + cv.width + 'x' + cv.height + '_' + Date.now() + '.png' }),
  });
} else {
  $('shelfBtn').hidden = true;
}
