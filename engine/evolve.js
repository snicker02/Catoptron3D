// Changed copies of a look (Evolve, More like this) and brand-new ones (Surprise me). A look is a preset as
// engine/preset.js captures it: { s: what differs from the defaults, k: the fold stack, f: a flame or null }.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { OPS, discIdx } from './ops.js?v=2.1.0';
import { FACTORY } from './factory.js?v=2.1.0';
import { LOOKS } from './looks.js?v=2.1.0';
import { any, nudge } from '../ui/onpicture.js?v=2.1.0';

export const ALL = [...FACTORY, ...LOOKS];
const CITY = 5, CRYSTAL = 6;
export function lookGroups(flames) {
  const g = { 'Mirrors': [], 'Cities': [], 'Crystals and symmetry': [], 'Fractals': [] };
  for (const p of ALL) {
    const s = p.s, names = p.k.map((k) => k.n).join(' ');
    g[s.prim === CITY ? 'Cities' : s.prim === CRYSTAL || /Space group|Polyhedral|Hyperbolic mirror/.test(names) ? 'Crystals and symmetry' : (s.iters || 8) > 3 ? 'Fractals' : 'Mirrors'].push({ key: p.name, name: p.name });
  }
  return [...Object.entries(g), ['Flames', flames]].filter((x) => x[1].length);
}
// [id, lowest, highest, step]: narrower than the sliders, where pictures stay good. Nothing here is compiled into the shader.
const TONE = [['trapScale', 0.1, 1.8, 0.005], ['trapShift', 0, 1, 0.005], ['lightAzim', 0, 360, 1], ['lightElev', 15, 75, 1], ['sat', 0.7, 1.4, 0.01], ['rim', 0.2, 1.8, 0.01], ['spec', 0.2, 1.4, 0.01], ['colGamma', 0.6, 1.8, 0.01]];
const TURNS = new Set([5, 6, 7, 8, 9, 10, 14, 24, 25]);   // folds that take a small turn well
const copy = (l) => ({ ...l, s: { ...l.s }, k: l.k.map((k) => ({ ...k, p: [...k.p], o: [...k.o], r: [...k.r] })), f: l.f ? { ...l.f, maps: l.f.maps.map((m) => ({ ...m, rot: [...m.rot], tr: [...m.tr] })) } : null });
/** s: how far, 0.1 to 1. The view stays, and so does the shader, so a changed copy draws at once. */
export function breedLook(l, s, D, pals) {
  const o = copy(l), S = o.s, now = (k) => (k in S ? S[k] : D[k]), may = (p) => Math.random() < p, prim = now('prim');
  const go = (list, p, r) => { for (const [k, lo, hi, st] of list) if (may(p)) S[k] = nudge(now(k), Math.min(lo, now(k)), Math.max(hi, now(k)), st, r); };
  const near = (k, share, lo, hi, st, r) => { const v = now(k), d = Math.abs(v) * share; S[k] = nudge(v, Math.max(lo, v - d), Math.min(hi, v + d), st, r); };
  go(TONE, 0.3 + 0.3 * s, 0.45 * s);
  if (may(0.3 + 0.5 * s)) S.palette = Math.floor(Math.random() * pals);
  if (may(0.15 * s)) S.colSrc = Math.floor(Math.random() * 6);
  if (now('reflect') > 0.05 && now('bounces') > 0 && may(0.3)) near('reflect', 0.4, 0.2, 0.9, 0.01, s);
  if (o.f) {   // a flame: its transforms turn together, a little
    if (may(0.3 + 0.5 * s)) { const ax = Math.floor(Math.random() * 3), d = (Math.random() < 0.5 ? -1 : 1) * (2 + Math.random() * 10 * s); for (const m of o.f.maps) m.rot[ax] = +(m.rot[ax] + d).toFixed(2); }
    return o;
  }
  const deep = now('iters') > 1 && now('ifsScale') !== 1;   // space shrinks each pass: a fractal
  let did = 0;
  for (const k of o.k) {
    const op = OPS[k.t], fixed = discIdx(op); if (!op) continue;
    op.params.forEach(([, min, max, step], i) => {
      if (fixed.includes(i) || !may(0.45 + 0.35 * s)) return; const v = k.p[i], round = step >= 1; did = 1;
      const reach = round ? 3 : Math.max(Math.abs(v) * 0.5, (max - min) * 0.05); k.p[i] = nudge(v, Math.max(min, v - reach), Math.min(max, v + reach), step, 0.7 * s);
    });
    if (deep && prim !== CITY && TURNS.has(k.t) && may(0.3 + 0.4 * s)) { const a = Math.floor(Math.random() * 3); k.r[a] = nudge(k.r[a], -45, 45, 0.5, 0.35 * s); did = 1; }
  }
  if (deep) {
    if (may(0.35 + 0.3 * s)) near('ifsScale', 0.12, 0.6, 2.4, 0.005, s);
    for (const k of ['ifsRotX', 'ifsRotY', 'ifsRotZ']) if (may(0.25 + 0.3 * s)) S[k] = nudge(now(k), -40, 40, 0.5, 0.3 * s);
    if (prim !== CRYSTAL && !now('feedback')) for (const k of ['ifsCx', 'ifsCy', 'ifsCz']) if (may(0.25 * s)) S[k] = nudge(now(k), 0.7, 1.3, 0.005, 0.4 * s);
  }
  if (now('primSize') > 0 && may(did ? 0.35 : 0.9)) near('primSize', 0.35, 0.1, 2, 0.01, s);
  if (prim === CITY) go([['cityStreet', 0.16, 0.55, 0.005], ['cityHeight', 0.8, 3.6, 0.01], ['cityVar', 0.3, 1, 0.01], ['haze', 0.1, 0.9, 0.01]], 0.5, 0.5 * s);
  if (prim === CRYSTAL) { go([['xLen', 0.6, 1.8, 0.01], ['xRad', 0.02, 0.07, 0.002], ['xTip', 0.5, 1.4, 0.005], ['xSpread', 0.4, 1, 0.01], ['xVary', 0.3, 1, 0.01]], 0.4, 0.5 * s); if (may(0.4 + 0.4 * s)) S.seed = 1 + Math.floor(Math.random() * 9999); }
  if (now('feedback') === 2) go([['juliaCx', -1.2, 1.2, 0.005], ['juliaCy', -1.2, 1.2, 0.005], ['juliaCz', -1.2, 1.2, 0.005]], 0.6, 0.25 * s);
  return o;
}
/** A shipped look taken far, in other colors, and sometimes with another shape or symmetry (which builds a shader). */
export function surpriseLook(D, pals) {
  const p = any(ALL), l = copy({ v: 1, name: '', s: p.s, k: p.k, f: null }), prim = 'prim' in l.s ? l.s.prim : D.prim; l.s.palette = Math.floor(Math.random() * pals);
  if (prim <= 4 && (l.s.primSize ?? D.primSize) > 0 && Math.random() < 0.4) l.s.prim = Math.floor(Math.random() * 5);
  const sg = l.k.find((k) => OPS[k.t].name === 'Space group'), ph = l.k.find((k) => /^(Polyhedral|Hyperbolic) mirror/.test(OPS[k.t].name));
  if (sg && Math.random() < 0.7) sg.p[0] = 3 + Math.floor(Math.random() * 7); if (ph && Math.random() < 0.6) ph.p[0] = Math.floor(Math.random() * 3);
  return breedLook(breedLook(l, 0.9, D, pals), 0.7, D, pals);
}
