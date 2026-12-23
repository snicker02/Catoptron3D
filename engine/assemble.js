// Shader assembler. Emits a fragment shader containing ONLY the operators in the current stack
// (straight-line, no dispatch), only the selected primitive, and only the active shading
// features. Everything discrete is baked in; every continuous slider stays a uniform and never
// triggers a rebuild.
//
// Why this is stricter than the 2D assembler: in 2D the fold stack ran ONCE per pixel. Here it
// runs inside sdf(), which the compiler instantiates ~10x (1 march + 4 normal taps + 5 AO taps)
// and the marcher calls 64-256 times per ray. A live branch inside a fold is paid for hundreds
// of thousands of times per frame and expanded ten times at compile time. So discrete choices
// become literals and join the program signature.

import { PRELUDE, VS } from './prelude.js?v=2.1.0';
import { HELPERS } from './helpers.js?v=2.1.0';
import { OPS, discIdx, fnName, bankCount } from './ops.js?v=2.1.0';
import { flameKey, resolveFlame, flameVars, FLAME_VARIATIONS, MAX_XFORMS,
         xaosIsTrivial } from './flame.js?v=2.1.0';
const FLAME_VARIATION_COUNT = FLAME_VARIATIONS.length;

export { VS };

export const MAX_OPS = 8;

// NOTE: the order of this list is part of the preset format (state.prim is an index), so new
// primitives get APPENDED and existing ones never move.
// `frame` is an optional edge-only variant; primitives without one fall back to shell.
export const PRIMS = [
  { name: 'Box frame', fn: 'sdFrame',  deps: ['sdFrame'], frame: 'sdFrame', frameDeps: ['sdFrame'] },
  { name: 'Box',       fn: 'sdBox',    deps: ['sdBox'],
    frame: 'sdBoxFrame', frameDeps: ['sdBoxFrame'] },
  { name: 'Sphere',    fn: 'sdSphere', deps: ['sdSphere'],
    frame: 'sdSphereFrame', frameDeps: ['sdSphereFrame'] },
  { name: 'Octahedron',fn: 'sdOcta',   deps: ['sdOcta'],
    frame: 'sdOctaFrame', frameDeps: ['sdOctaFrame'] },
  { name: 'Torus',     fn: 'sdTorus',  deps: ['sdTorus'],
    frame: 'sdTorusFrame', frameDeps: ['sdTorusFrame'] },
  { name: 'City',      fn: 'sdCity',   deps: ['sdCity'],
    frame: 'sdCityFrame', frameDeps: ['sdCityFrame'] },
  { name: 'Crystal',   fn: 'sdCrystal', deps: ['sdCrystal'] },
  // The imported flame's own bounding box. Paired with Flame IFS this is the classic IFS
  // estimator — distance to the attractor's hull, divided by the accumulated expansion — and it
  // renders a solid attractor instead of the dust a guessed sphere radius gives.
  { name: 'Flame hull', fn: 'sdHull', deps: ['sdHull'] }
];

export const PRIM_STYLES = ['solid', 'shell (hollow)', 'frame (edges)'];

export const MARCH_STEPS = [64, 96, 128, 192, 256, 384, 512, 768];

// transitive closure of helper deps, emitted in dependency order
function resolveHelpers(names){
  const need = new Set();
  const visit = h => {
    if(need.has(h)) return;
    if(!HELPERS[h]) throw new Error('unknown helper: ' + h);
    (HELPERS[h].deps || []).forEach(visit);
    need.add(h);
  };
  names.forEach(visit);
  return [...need].map(h => HELPERS[h].src).join('\n');
}

function opSource(slot){
  const op = OPS[slot.type];
  const d = discIdx(op).map(i => Math.round(slot.p[i]));
  return typeof op.glsl === 'function' ? op.glsl(d) : op.glsl;
}

// One fold call, wrapped in its own origin + orientation (both isometries, so s is untouched).
function foldCall(slot, i){
  const op = OPS[slot.type];
  const banks = [];
  for(let b = 0; b < bankCount(op); b++) banks.push(`uP${i}_${b}`);
  return [
    `    p -= uO${i};`,
    `    p = rotE3inv(p, uR${i});`,
    `    p = ${fnName(op, slot.p)}(p, ${banks.join(', ')}, s, trap, seam);`,
    `    p = rotE3(p, uR${i});`,
    `    p += uO${i};`
  ].join('\n');
}

export function normalizeCfg(cfg){
  return {
    stack:  (cfg.stack || []).slice(0, MAX_OPS).map(sl => ({ type: sl.type, p: sl.p.slice() })),
    prim:   cfg.prim | 0,
    iters:  Math.max(1, Math.min(24, cfg.iters | 0 || 1)),
    steps:  cfg.steps | 0 || 128,
    ao:     !!cfg.ao,
    shadow: !!cfg.shadow,
    glow:   !!cfg.glow,
    seamSurf: !!cfg.seamSurf,
    primStyle: Math.max(0, Math.min(2, cfg.primStyle | 0)),
    transp:   !!cfg.transp,
    aa:       Math.max(1, Math.min(4, cfg.aa | 0 || 1)),
    voxel:    !!cfg.voxel,
    bestDepth: !!cfg.bestDepth,
    // 0 = off. Otherwise the walk stops once the accumulated expansion passes this, because
    // beyond it prim(q)/s is zero for every point in the frame and everything reads as a hit.
    scaleCap: Math.max(0, +cfg.scaleCap || 0),
    crop:     !!cfg.crop,
    // Beam width for the flame walk. Only meaningful for a stack that is exactly one Flame IFS
    // op, because a beam has to carry its branches ACROSS iterations and the general fold stack
    // interleaves other operators between them.
    flameBeam: Math.max(1, Math.min(4, cfg.flameBeam | 0 || 1)),
    flameN:   Math.max(0, Math.min(MAX_XFORMS, cfg.flameN !== undefined
                ? cfg.flameN : resolveFlame(cfg.flame).length)),
    flameVars: cfg.flameVars || flameVars(cfg.flame),
    flameXaos: cfg.flameXaos || (resolveFlame(cfg.flame).xaos || null),
    flameSelect: Math.max(0, Math.min(3, cfg.flameSelect !== undefined
                   ? cfg.flameSelect | 0
                   : ((cfg.flame && cfg.flame.select) | 0))),
    disp:     !!cfg.disp,
    feedback: Math.max(0, Math.min(2, cfg.feedback | 0)),
    env:      !!cfg.env,
    tex:      !!cfg.tex,
    bounces: Math.max(0, Math.min(6, cfg.bounces | 0))
  };
}

// Param tweaks reuse a program; only a new type/order/discrete/feature combination compiles.
export function signature(cfg){
  const c = normalizeCfg(cfg);
  const ops = c.stack.map(sl => {
    const op = OPS[sl.type];
    const d = discIdx(op).map(i => Math.round(sl.p[i]));
    return sl.type + (d.length ? ':' + d.join('.') : '');
  }).join(',');
  return [c.prim, c.primStyle, c.iters, c.steps, c.ao ? 1 : 0, c.shadow ? 1 : 0, c.glow ? 1 : 0,
          c.seamSurf ? 1 : 0, c.feedback, c.env ? 1 : 0, c.tex ? 1 : 0,
          c.transp ? 1 : 0, c.disp ? 1 : 0, c.aa, c.voxel ? 1 : 0, c.bestDepth ? 1 : 0,
          c.scaleCap, c.crop ? 1 : 0, c.flameBeam, c.bounces,
          c.flameN, c.flameSelect, (c.flameVars || []).join(''),
          (c.flameXaos || []).map(r => r.join('')).join(''), ops].join('|');
}

export function assemble(cfgIn){
  const cfg = normalizeCfg(cfgIn);
  const prim = PRIMS[cfg.prim] || PRIMS[0];

  // ── uniform declarations, one block per fold slot ──
  const decls = cfg.stack.map((sl, i) => {
    const op = OPS[sl.type];
    let d = '';
    for(let b = 0; b < bankCount(op); b++) d += `uniform vec4 uP${i}_${b};\n`;
    return d + `uniform vec3 uO${i};\nuniform vec3 uR${i};`;
  }).join('\n');

  // ── helpers: op deps + primitive deps + always-on ──
  // frame style uses the edge variant where one exists; everything else falls back to shell,
  // which is universal and exact
  const useFrame = cfg.primStyle === 2 && !!prim.frame;
  const useShell = cfg.primStyle === 1 || (cfg.primStyle === 2 && !prim.frame);
  const primFn = useFrame ? prim.frame : prim.fn;
  const helperNames = ['rot3', 'palette',
                       ...(useFrame ? prim.frameDeps : prim.deps)];
  cfg.stack.forEach(sl => (OPS[sl.type].deps || []).forEach(h => helperNames.push(h)));
  const needTrim = (cfg.flameSelect === 2 || cfg.flameSelect === 3) && cfg.flameN;
  const TRIM_SRC = needTrim ? `
vec3 trimLo(int i){ vec3 c = (uFlameBLo[i] + uFlameBHi[i]) * 0.5; return c + (uFlameBLo[i] - c) * uBoxTrim; }
vec3 trimHi(int i){ vec3 c = (uFlameBLo[i] + uFlameBHi[i]) * 0.5; return c + (uFlameBHi[i] - c) * uBoxTrim; }
` : '';
  const helperSrc = resolveHelpers(helperNames) + TRIM_SRC;

  // ── op bodies, deduped by EMITTED name (so two slots of the same op+mode share one body,
  //    but the same op at two different discrete modes emits two distinct functions) ──
  const seen = new Set();
  const opSrc = cfg.stack.map(sl => {
    const key = fnName(OPS[sl.type], sl.p);
    if(seen.has(key)) return '';
    seen.add(key);
    return opSource(sl);
  }).filter(Boolean).join('\n\n');

  const folds = cfg.stack.map(foldCall).join('\n');

  // ── flame fold ──
  // Emitted here rather than in ops.js because the code depends on the CONFIG: each xform's
  // variation is compiled in (they emit different inverse code), while amounts and parameters
  // stay uniforms so the editor sliders remain live. The loop over xforms is fully unrolled, so
  // there is no dynamic branch and no dynamic array indexing.
  //
  // A flame xform is f(p) = V(affine(p)), and this path needs f inverse:
  //     f^-1(q) = affine^-1( V^-1(q) )
  // so each block applies the variation's inverse first and the affine inverse second.
  // slot -> uniform component, across three vec4 arrays per xform
  const VP = (k, i) => `${['uFlameVP', 'uFlameVQ', 'uFlameVR'][Math.floor(i / 4)]}[${k}].${'xyzw'[i % 4]}`;

  const V_INV = [
    // linear3D: V(p) = A*p
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        q = q / A; ve = 1.0 / abs(A); }`,
    // spherical3D: an involution, so the inverse is the same map with the same amount
    k => `      { float A = uFlameVAmt[${k}];
        float r2 = max(dot(q, q), 1e-9);
        q = q * (A / r2); ve = abs(A) / r2; }`,
    // swirl: radius is preserved (up to the amount) and the angle turns by -k*r^2, so undoing
    // it is exact — unwind the amount first, then turn the angle back by the SAME r
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        float kk = ${VP(k, 0)};
        vec3 u = q / A;
        float r2 = u.x * u.x + u.y * u.y;
        float th = kk * r2;
        float c = cos(th), sn = sin(th);
        q = vec3(c * u.x - sn * u.y, sn * u.x + c * u.y, u.z);
        float cc = 2.0 * abs(kk) * r2;
        ve = (1.0 / abs(A)) * sqrt(1.0 + cc * cc * 0.5 + cc * sqrt(1.0 + cc * cc * 0.25)); }`,
    // radial power: rho -> A*rho^n with the direction kept, so the inverse is (rho/A)^(1/n).
    // Radial and tangential eigenvalues differ, hence the max.
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        float n = ${VP(k, 1)}; n = abs(n) < 0.05 ? (n < 0.0 ? -0.05 : 0.05) : n;
        float r = max(length(q), 1e-9);
        float rin = pow(max(r / abs(A), 1e-12), 1.0 / n);
        q = q * (rin / r);
        float tang = rin / r;
        float radial = abs(rin / (n * r));
        ve = max(tang, radial); }`,
    // exp: V(p) = A*e^x*(cos y, sin y), z scaled. The inverse is the PRINCIPAL log, which is a
    // right inverse everywhere off the axis — exactly what the backward path needs, even though
    // exp is many-to-one going forward. Conformal, so the norm is 1/|q_xy|.
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        float rr = max(length(q.xy), 1e-7);
        q = vec3(log(rr / abs(A)), atan(q.y, q.x), q.z / A);
        ve = max(1.0 / rr, 1.0 / abs(A)); }`,
    // log: the mirror image of exp — its inverse IS exp.
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        float e = exp(q.x / A);
        q = vec3(e * cos(q.y / A), e * sin(q.y / A), q.z / A);
        ve = max(e / abs(A), 1.0 / abs(A)); }`,
    // unpolar: A*e^y*(sin x, cos x) — exp with the axes swapped, inverted the same way
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        float rr = max(length(q.xy), 1e-7);
        q = vec3(atan(q.x, q.y), log(rr / abs(A)), q.z / A);
        ve = max(1.0 / rr, 1.0 / abs(A)); }`,
    // polar: (A*theta/pi, A*(r-1)). Its preimage needs r > 0, so a point below that has none —
    // report a huge distance instead so the selection simply picks a different map.
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        float th = PI * q.x / A;
        float rr = q.y / A + 1.0;
        if(rr <= 1e-6){ q = vec3(1e12); ve = 1e12; }
        else {
          q = vec3(rr * cos(th), rr * sin(th), q.z / A);
          ve = max(PI * rr / abs(A), 1.0 / abs(A));
        } }`,
    // zscale: (x, y, A*z). JWildfire's zscale only WRITES z, so on its own it would collapse a
    // dimension; the standard usage pairs it with linear3D, and that pairing is what this is.
    k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        q = vec3(q.x, q.y, q.z / A);
        ve = max(1.0, 1.0 / abs(A)); }`,
    // zcone: (x, y, z + A*sqrt(x^2+y^2)) — again the linear3D pairing. A shear in z, so the
    // inverse just subtracts the cone back off.
    k => `      { float A = uFlameVAmt[${k}];
        q = vec3(q.x, q.y, q.z - A * length(q.xy));
        ve = sqrt(3.0 + A * A); }`
  ];

  // The complex-analytic family, generated from one template. Each entry is
  //   [ inverse expression, |forward derivative| expression ]
  // evaluated at w = f^-1(q/A). Because these maps are conformal the inverse's derivative is
  // just the reciprocal of the forward one, so only the FORWARD derivative has to be written —
  // twelve hand-derived inverse derivatives would have been twelve chances to be subtly wrong.
  const CX = [
    ['sin',  'casin(u)',        'ccos(w)'],
    ['cos',  'cacos(u)',        'csin(w)'],
    ['tan',  'catan(u)',        'cinv(csqr(ccos(w)))'],
    ['sinh', 'casinh(u)',       'ccosh(w)'],
    ['cosh', 'cacosh(u)',       'csinh(w)'],
    ['tanh', 'catanh(u)',       'cinv(csqr(ccosh(w)))'],
    ['sec',  'cacos(cinv(u))',  'cdiv(csin(w), csqr(ccos(w)))'],
    ['csc',  'casin(cinv(u))',  'cdiv(ccos(w), csqr(csin(w)))'],
    ['cot',  'catan(cinv(u))',  'cinv(csqr(csin(w)))'],
    ['sech', 'cacosh(cinv(u))', 'cdiv(csinh(w), csqr(ccosh(w)))'],
    ['csch', 'casinh(cinv(u))', 'cdiv(ccosh(w), csqr(csinh(w)))'],
    ['coth', 'catanh(cinv(u))', 'cinv(csqr(csinh(w)))']
  ];
  CX.forEach(([, inv, der]) => V_INV.push(k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        vec2 u = vec2(q.x, q.y) / A;
        vec2 w = ${inv};
        float dm = max(length(${der}), 1e-7);
        q = vec3(w.x, w.y, q.z / A);
        ve = max(1.0 / (abs(A) * dm), 1.0 / abs(A)); }`));

  // mobius3D: T(p) = b + lambda*R*(p-a)/|p-a|^2. The inverse undoes translate, scale and
  // rotation, then inverts about the centre again — every step closed form, and conformal, so
  // the norm is exactly 1/(lambda*|u|^2).
  V_INV.push(k => `      { float A = uFlameVAmt[${k}]; A = abs(A) < 1e-5 ? 1e-5 : A;
        vec3 ctr = vec3(${VP(k, 2)}, ${VP(k, 3)}, ${VP(k, 4)});
        vec3 mv  = vec3(${VP(k, 5)}, ${VP(k, 6)}, ${VP(k, 7)});
        float lam = ${VP(k, 8)}; lam = abs(lam) < 1e-4 ? 1e-4 : lam;
        vec3 rot = vec3(${VP(k, 9)}, ${VP(k, 10)}, ${VP(k, 11)});
        vec3 u = rotE3inv((q / A - mv) / lam, rot);
        float uu = max(dot(u, u), 1e-12);
        q = ctr + u / uu;
        ve = 1.0 / (abs(A) * abs(lam) * uu); }`);

  // V_INV is indexed by the variation id, so it must line up with FLAME_VARIATIONS exactly.
  // An off-by-one here silently gives an xform a DIFFERENT variation's inverse, which renders
  // as plausible-but-wrong geometry rather than as an error.
  if(V_INV.length !== FLAME_VARIATION_COUNT){
    throw new Error('variation table desync: ' + V_INV.length + ' inverses for ' +
                    FLAME_VARIATION_COUNT + ' variations');
  }

  // XAOS. With a non-trivial transition matrix this is a GRAPH-DIRECTED IFS: which maps may
  // follow which depends on the one just used, so the backward walk has to remember it. The
  // adjacency is baked (only its zero pattern matters — magnitudes shape density, and density
  // is not geometry), and gFlamePrev carries the last map undone across iterations.
  const XA = cfg.flameXaos;
  const useXaos = !!XA && XA.length >= cfg.flameN && !xaosIsTrivial(XA.slice(0, cfg.flameN)
                    .map(r => r.slice(0, cfg.flameN)));
  const allowSrc = useXaos ? `
const int FLAME_ALLOW[FLAME_N * FLAME_N] = int[FLAME_N * FLAME_N](
${(() => { const rows = [];
  for(let i = 0; i < cfg.flameN; i++)
    for(let j = 0; j < cfg.flameN; j++) rows.push(XA[i][j] ? 1 : 0);
  return '  ' + rows.join(', '); })()}
);
` : '';

  const flameBlocks = (cfg.flameVars || []).slice(0, cfg.flameN).map((v, k) => `
    {
      vec3 q = p;
      float ve = 1.0;
${(V_INV[v] || V_INV[0])(k)}
      q = uFlameMi[${k}] * q + uFlameTi[${k}];
      float ex = ve * uFlameEx[${k}];
${cfg.flameSelect === 2 ? `      // IMAGE BOX: for an affine IFS the exact rule is "whose image contains p", and the image
      // of the attractor's hull under an axis-aligned map IS a box, so the test is exact rather
      // than a heuristic. On a Jerusalem cube the 20 image boxes are perfectly disjoint and this
      // misses ZERO attractor cells, where nearest-image missed most of them.
      float d = sdBoxLoHi(p, trimLo(${k}), trimHi(${k})) * bias;` :
  cfg.flameSelect === 3 ? `      // BLEND. Both rules are LENGTHS on the same scale — distance from p to this map's image
      // box, and the size of the preimage q — so they interpolate directly. At 0 this is exactly
      // image box; at 1 it orders identically to nearest image, since argmin |q| and argmin |q|^2
      // agree. In between it trades accuracy for smoothness continuously.
      float d = mix(sdBoxLoHi(p, trimLo(${k}), trimHi(${k})),
                    length(q), clamp(uSelBlend, 0.0, 1.0)) * bias;` :
`      vec3 dv = ${cfg.flameSelect ? `p - uFlameFp[${k}]` : 'q'};
      float d = dot(dv, dv) * bias;`}
${useXaos ? `      // this map may only be the predecessor if xaos allows it to lead to the last one
      if(gFlamePrev < 0 || FLAME_ALLOW[${k} * FLAME_N + gFlamePrev] == 1){
        if(d < best){ best = d; bq = q; bex = ex; bsel = ${k}; }
      }` : `      if(d < best){ best = d; bq = q; bex = ex; bsel = ${k}; }`}
    }`).join('');

  // Complex arithmetic, emitted once and only when a flame is present.
  // Exactly one mapT may exist. The beam replaces the greedy walk rather than joining it.
  const useBeam = !cfg.voxel && cfg.flameBeam > 1 && cfg.flameN &&
                  cfg.stack.length === 1 && OPS[cfg.stack[0].type].name === 'Flame IFS';

  // OVERLAP TRIM. Where two transforms' images share volume a point has several valid preimages
  // and the walk is guessing; shrinking the regions it selects on gives it something to separate
  // them by. It does NOT change the flame — the maps, the attractor and the hull are untouched —
  // only which branch the walk commits to, and every branch was valid to begin with.
  //
  // The cost is at the edges: a point in the trimmed-away rim gets assigned to a map whose image
  // it is not really in, and that estimate can come back too large, which shows as thinning.

  const BOXSEL = (cfg.flameSelect === 2 || cfg.flameSelect === 3) ? `
float sdBoxLoHi(vec3 p, vec3 lo, vec3 hi){
  vec3 c = (lo + hi) * 0.5, h = (hi - lo) * 0.5;
  vec3 q = abs(p - c) - h;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}
` : '';

  const CPLX = `
vec2 cmul(vec2 a, vec2 b){ return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
vec2 cinv(vec2 a){ float d = max(dot(a, a), 1e-12); return vec2(a.x, -a.y) / d; }
vec2 cdiv(vec2 a, vec2 b){ return cmul(a, cinv(b)); }
vec2 csqr(vec2 a){ return vec2(a.x * a.x - a.y * a.y, 2.0 * a.x * a.y); }
vec2 cexpc(vec2 a){ float e = exp(a.x); return vec2(e * cos(a.y), e * sin(a.y)); }
vec2 clog(vec2 a){ return vec2(0.5 * log(max(dot(a, a), 1e-30)), atan(a.y, a.x)); }
vec2 csqrtc(vec2 a){
  float r = sqrt(max(length(a), 1e-30));
  float t = atan(a.y, a.x) * 0.5;
  return vec2(r * cos(t), r * sin(t));
}
vec2 csin(vec2 a){ return vec2(sin(a.x) * cosh(a.y), cos(a.x) * sinh(a.y)); }
vec2 ccos(vec2 a){ return vec2(cos(a.x) * cosh(a.y), -sin(a.x) * sinh(a.y)); }
vec2 csinh(vec2 a){ return vec2(sinh(a.x) * cos(a.y), cosh(a.x) * sin(a.y)); }
vec2 ccosh(vec2 a){ return vec2(cosh(a.x) * cos(a.y), sinh(a.x) * sin(a.y)); }
vec2 cmi(vec2 a){ return vec2(a.y, -a.x); }            // multiply by -i
vec2 cpi(vec2 a){ return vec2(-a.y, a.x); }            // multiply by +i
vec2 casin(vec2 z){ return cmi(clog(cpi(z) + csqrtc(vec2(1.0, 0.0) - csqr(z)))); }
vec2 cacos(vec2 z){ return cmi(clog(z + cpi(csqrtc(vec2(1.0, 0.0) - csqr(z))))); }
vec2 catan(vec2 z){ return 0.5 * cpi(clog(cdiv(vec2(0.0, 1.0) + z, vec2(0.0, 1.0) - z))); }
vec2 casinh(vec2 z){ return clog(z + csqrtc(csqr(z) + vec2(1.0, 0.0))); }
vec2 cacosh(vec2 z){ return clog(z + csqrtc(csqr(z) - vec2(1.0, 0.0))); }
vec2 catanh(vec2 z){ return 0.5 * clog(cdiv(vec2(1.0, 0.0) + z, vec2(1.0, 0.0) - z)); }
`;

  const flameSrc = `\n#define FLAME_N ${cfg.flameN}\nint gFlamePrev;` + (cfg.flameN ? allowSrc + BOXSEL + CPLX + `
vec3 flameFold(vec3 p, inout float s, inout vec4 trap, float bias){
  float best = 1e18;
  vec3 bq = p;
  float bex = 1.0;
  int bsel = -1;
${flameBlocks}
  gFlamePrev = bsel;
  s *= bex;
  trap = min(trap, vec4(abs(bq), dot(bq, bq)));
  return bq;
}` : '');

  // The IFS contraction, plus optional ESCAPE-TIME feedback.
  //
  // Without feedback this is a pure iterated function system: the attractor of the fold stack.
  // Mandelbox, Mandelbulb and the quaternion Julias are NOT that — each pass re-adds a point,
  // p = scale*p + c, which turns the attractor into an escape-time set. Two things are needed
  // and neither existed before:
  //   1. the ORIGINAL sample point p0 must survive into the loop, and
  //   2. the derivative recurrence becomes ADDITIVE: dr = dr*|scale| + 1, because d(p0)/d(p0)
  //      is 1. A purely multiplicative s cannot express that, and using one gives a DE that is
  //      wrong by a growing factor.
  // A fixed Julia constant contributes no derivative, so only the orbit mode adds the 1.
  const feedTerm = ['', '\n      p += p0;\n      s = s + 1.0;',
                        '\n      p += uJuliaC;'][cfg.feedback];
  const contraction = cfg.iters > 1 ? `
    {
      vec3 d = rotE3((p - uIfsCenter) * uIfsScale, uIfsRot);
      p = d + uIfsCenter;
      s *= uIfsScale;                 // exact: rotation is free, uniform scale is k${feedTerm}
    }` : '';

  return `${PRELUDE}
${decls}
${helperSrc}
${flameSrc}

${opSrc}

float prim(vec3 p){
  float d = ${primFn}(p);
${useShell ? `  // Shell: the signed distance to the SURFACE of a solid rather than to its interior.
  // Exact for every primitive — |grad(|d| - t)| = |grad d| = 1 away from the medial axis — so
  // this is the one hollowing operation that needs no per-shape work.
  d = abs(d) - max(uPrimThick, 1e-4);` : ''}
  return d;
}

${useBeam ? `
// ── the distance estimator, BEAM ────────────────────────────────────────────────────────
// The greedy walk commits to one branch per level, and when the image boxes overlap that
// commitment is a guess. Where the guess is wrong the estimate comes back too LARGE, the marcher
// steps past the surface, and the result is a hole — detail that is simply missing.
//
// A beam follows the best ${cfg.flameBeam} branches instead of the best one and takes the
// smallest estimate at the end, which is the distance to the union of those cells rather than to
// one guessed cell. Measured against a 22.8-million-point chaos-game ground truth at 20
// iterations: cells wrongly reported empty fall from 313 to 81 at width 2 and to 9 at width 4.
//
// It carries branches ACROSS iterations, so it only applies to a stack that is exactly one Flame
// IFS op; anything else interleaves operators between the levels and there is nothing to carry.
#define BEAM ${cfg.flameBeam}

float mapTinner(vec3 p, out vec4 trap, out float safe){
  vec3 bq[BEAM];
  float bs[BEAM];
  bq[0] = p; bs[0] = 1.0;
  int live = 1;
  trap = vec4(1e9);

  for(int it = 0; it < ${cfg.iters}; it++){
    vec3 nq[BEAM];
    float ns[BEAM];
    float nd[BEAM];
    for(int j = 0; j < BEAM; j++){ nd[j] = 1e30; nq[j] = p; ns[j] = 1.0; }
    int nlive = 0;

    for(int b = 0; b < BEAM; b++){
      if(b >= live) break;
      vec3 pb = bq[b] - uO0;
      pb = rotE3inv(pb, uR0);
${(cfg.flameVars || []).slice(0, cfg.flameN).map((v, k) => `
      {
        // Unrolled per transform, exactly as the greedy walk is, so each one gets ITS OWN
        // variation inverse. The first version of this beam ran a dynamic loop over the
        // transforms with the linear3D inverse written in by hand, which meant every variation
        // silently rendered as linear3D the moment search width went above 1.
        vec3 q = pb;
        float ve = 1.0;
${(V_INV[v] || V_INV[0])(k)}
        q = uFlameMi[${k}] * q + uFlameTi[${k}];
        float ex = ve * uFlameEx[${k}];
${cfg.flameSelect === 2 ? `        float d = sdBoxLoHi(pb, trimLo(${k}), trimHi(${k})) / bs[b];` :
  cfg.flameSelect === 3 ? `        float d = mix(sdBoxLoHi(pb, trimLo(${k}), trimHi(${k})),
                      length(q), clamp(uSelBlend, 0.0, 1.0)) / bs[b];` :
  cfg.flameSelect === 1 ? `        float d = dot(pb - uFlameFp[${k}], pb - uFlameFp[${k}]) / bs[b];` :
`        float d = dot(q, q) / bs[b];`}
        d *= uP0_0.x;
        vec3 cq = rotE3(q, uR0) + uO0;
        cq = rotE3((cq - uIfsCenter) * uIfsScale, uIfsRot) + uIfsCenter;
        float cs = bs[b] * ex * uIfsScale;
        for(int j = 0; j < BEAM; j++){
          if(d < nd[j]){
            for(int m = BEAM - 1; m > j; m--){ nd[m] = nd[m-1]; nq[m] = nq[m-1]; ns[m] = ns[m-1]; }
            nd[j] = d; nq[j] = cq; ns[j] = cs;
            break;
          }
        }
      }`).join('')}
      nlive = BEAM;
    }
    live = nlive;
    for(int j = 0; j < BEAM; j++){ bq[j] = nq[j]; bs[j] = ns[j]; }
    trap = min(trap, vec4(abs(bq[0]), dot(bq[0], bq[0])));
  }

  float d = 1e30;
  for(int j = 0; j < BEAM; j++){
    if(j >= live) break;
    d = min(d, prim(bq[j]) / bs[j]);
  }
  safe = d;
  return d;
}
` : `` }
${cfg.voxel ? `
// ── the distance FIELD ──────────────────────────────────────────────────────────────────
// No estimator, no fold stack, no selection rule. The attractor was built by chaos game and
// distance-transformed on the CPU; this samples it. That removes the whole class of artifacts
// the flame estimator produces — containers, phantom surface, terraces — at the cost of a
// detail ceiling: the field cannot resolve anything finer than one voxel.
//
// Because it is a real distance function, the marcher, normals, ambient occlusion, reflections
// and the headless Lipschitz gate all work on it unchanged.
float sdfAt(vec3 p){
  vec3 t = (p - uSdfLo) / (uSdfHi - uSdfLo);
  vec3 q = abs(t - 0.5) - 0.5;
  float outBox = length(max(q, 0.0)) * max(uSdfHi.x - uSdfLo.x,
                        max(uSdfHi.y - uSdfLo.y, uSdfHi.z - uSdfLo.z));
  if(outBox > 0.0) return outBox + uSdfRange;      // outside the grid: box distance, never a hit
  return (texture(uSdf, t).r * 2.0 - 1.0) * uSdfRange;
}

float mapTinner(vec3 p, out vec4 trap, out float safe){
  float d = sdfAt(p);
  trap = vec4(abs(p), dot(p, p));                  // position trap: the orbit no longer exists
  safe = d;
  return d;
}
` : useBeam ? `` : `
// ── the distance estimator ──────────────────────────────────────────────────────────────
// s accumulates the local linear expansion of the whole fold stack; the estimate is the
// primitive's distance in folded space divided back out by it.
float mapTinner(vec3 p, out vec4 trap, out float safe){
  vec3 p0 = p;                        // the original sample point, for escape-time feedback
  gFlamePrev = -1;                    // no map has been undone yet, so nothing is forbidden
  float s = 1.0;
  float seam = 1e9;
  trap = vec4(1e9);
${cfg.bestDepth ? `  // BEST DEPTH. prim(q_n) / s_n is a valid lower bound at EVERY depth, not only the last one,
  // so the tightest of them is the one to use — and taking the maximum can only ever help.
  //
  // It matters when s explodes. A variation whose inverse has a large Lipschitz factor drives it
  // hard: exp at amount 0.015 contributes at least 1/0.015 = 67 per iteration and up to 1e6 near
  // the origin, so after eight passes s is around 1e25 and prim(q)/s is zero for every point in
  // the frame. Every pixel then reads as a hit and the image is a wash of false surface. The
  // early depths have small s and are not crushed, so the maximum stays meaningful.
  float dbest = -1e30;` : ''}
  for(int i = 0; i < ${cfg.iters}; i++){
${cfg.feedback ? `    // Escape-time bailout. Without it a power map runs to infinity in a few passes and the
    // estimate is garbage; with it the orbit freezes at the escape point, which is what the
    // classic |p|/dr formula is evaluated at.
    if(dot(p, p) > uBailout * uBailout) break;
` : ''}${folds}
    trap = min(trap, vec4(abs(p), dot(p, p)));${contraction}
${cfg.bestDepth ? `    dbest = max(dbest, prim(p) / s);` : ''}
${cfg.scaleCap ? `    // SCALE CEILING. Every iteration multiplies s by the local expansion, and a variation
    // whose inverse has a large Lipschitz factor multiplies it hard: log at amount 0.1 contributes
    // at least 10 per pass, exp at 0.015 at least 67. Ten passes of that puts s past 1e20, where
    // prim(q)/s is zero everywhere and the whole frame reads as solid.
    //
    // Stopping the walk keeps the estimate at the last depth where it still meant something. It
    // gives up resolution — the surface is coarser than the iteration count promises — and that
    // is the trade: a coarse picture of the right object instead of a fine wash of noise.
    if(s > ${cfg.scaleCap.toExponential(3)}) break;` : ''}
  }
${cfg.bestDepth ? `  float d = max(dbest, prim(p) / s);` : `  float d = prim(p) / s;`}
  // The seam bounds how far the marcher may ADVANCE, but it is not a surface — unless you ask
  // for it. Fold membrane mode returns the clamped value as the distance, so the marcher lands
  // on the cut plane and shades it as a visible sheet. That is the accidental look this bug
  // originally produced, kept as an opt-in effect: the mirror dimension does show you its fold
  // planes. Off by default, because a phantom surface is the wrong default.
  //
  // The bug, for the record:
  //
  // Returning min(prim/s, seam) as one number was wrong: near a tear the value goes to zero, the
  // hit test d < eps*t fires, and the marcher shades a phantom surface on the cut plane. It
  // showed up as smooth contour bands that ignored iterations, IFS scale, palette, AO and step
  // scale but tracked epsilon — the signature of a false hit, not of geometry. So the distance
  // and the safe step are now separate outputs: hit-test against the true distance, advance by
  // the clamped one.
  safe = min(d, seam);
  return ${cfg.seamSurf ? 'safe' : 'd'};
}
`}

// The crop is applied HERE, once, rather than inside each estimator variant: greedy, beam and
// voxel all reach it, and so do the shadow, ambient-occlusion and reflection paths, which call
// map() rather than doing their own thing. Cropping in one estimator only would have produced an
// object whose shadow was the uncropped shape.
//
// Intersection of two distance functions is their maximum, and both sides are valid bounds, so
// the result is still a valid bound. The safe step takes the same maximum: it can only grow, and
// it stays under the true cropped distance because the inner safe step was under the inner one.
float mapT(vec3 p, out vec4 trap, out float safe){
  float d = mapTinner(p, trap, safe);
${cfg.crop ? `  vec3 cc = (uCropLo + uCropHi) * 0.5, ch = (uCropHi - uCropLo) * 0.5;
  vec3 cq = abs(p - cc) - ch;
  float cb = length(max(cq, 0.0)) + min(max(cq.x, max(cq.y, cq.z)), 0.0);
  d = max(d, cb);
  safe = max(safe, cb);` : ''}
  return d;
}

float map(vec3 p){ vec4 t; float sf; return mapT(p, t, sf); }

vec3 calcNormal(vec3 p, float t){
  // The probe offset is the hit epsilon, scaled by Normal smoothing. Deliberately plain.
  //
  // Two "improvements" were tried here and both made every scene worse, so they are recorded
  // rather than repeated. Flooring at ONE PIXEL FOOTPRINT sounded right — detail below a pixel
  // cannot be displayed — but it put a visible moiré ripple across surfaces that were clean
  // before. Flooring at the estimator's cell size 1/s was worse still: 1/s is a world-space
  // length, so on any scene with a small accumulated scale it forces a probe of a large fraction
  // of a unit and destroys the shading everywhere.
  //
  // Neither had measured a benefit on the case that motivated them before being shipped.
  float e = max(uEps * t, 1e-5) * max(uNormEps, 0.25);
  vec2 k = vec2(1.0, -1.0);
  return normalize(
    vec3( k.x, k.y, k.y) * map(p + vec3( k.x, k.y, k.y) * e) +
    vec3( k.y, k.y, k.x) * map(p + vec3( k.y, k.y, k.x) * e) +
    vec3( k.y, k.x, k.y) * map(p + vec3( k.y, k.x, k.y) * e) +
    vec3( k.x, k.x, k.x) * map(p + vec3( k.x, k.x, k.x) * e));
}
${cfg.ao ? `
float calcAO(vec3 p, vec3 n){
  // AO is the single largest source of mottling on flat surfaces of a deep IFS, and it is worth
  // being clear about why: it samples the distance ESTIMATE along the normal, and on a fractal
  // that estimate is a weak, non-smooth bound at any offset. Every probe lands on structure, so
  // the occlusion varies chaotically across a face that is genuinely flat.
  //
  // Two things reduce it. Each sample is NORMALISED by its own offset and clamped to at most 1,
  // so a single bad estimate cannot dominate the sum, and the total is divided by the weight sum
  // so the result does not depend on how many samples are taken. Measured on a flat panel of a
  // 14-iteration flame: ripple 16.5 with the old form, 13.9 with this one, 10.1 with AO off.
  //
  // That last number is the honest one. This is an improvement, not a cure — DE-based AO is
  // inherently noisy on a set with detail at every scale, and on such flames the answer is to
  // turn AO down or off.
  float o = 0.0, w = 1.0, tot = 0.0;
  float R = max(uAoRadius, 1e-4);
  for(int i = 0; i < 5; i++){
    float h = R * (0.02 + 0.24 * float(i));
    float d = max(map(p + n * h), 0.0);
    o += clamp(1.0 - d / h, 0.0, 1.0) * w;
    tot += w;
    w *= 0.7;
  }
  return clamp(1.0 - uAoStr * (o / max(tot, 1e-6)), 0.0, 1.0);
}` : ''}
${cfg.shadow ? `
float softShadow(vec3 p, vec3 l){
  float res = 1.0, t = 0.02;
  for(int i = 0; i < 24; i++){
    float h = map(p + l * t);
    if(h < 0.0008) return 0.0;
    res = min(res, 12.0 * h / t);
    t += clamp(h, 0.02, 0.4);
    if(t > 6.0) break;
  }
  return clamp(res, 0.0, 1.0);
}` : ''}

// march returns hit distance, or -1.0 on miss. glowAcc is a cheap proximity accumulator:
// rays that graze the surface without hitting pick up light, which is what makes fold seams
// and fractal filigree read as emissive rather than as noise.
// The side argument is +1 outside the solid and -1 inside it. Negating the estimate lets the same routine
// walk the INTERIOR until it reaches the surface again, which is what refraction requires: a
// transmitted ray has to be tracked through the medium, not just bent at the entry face.
float march(vec3 ro, vec3 rd, float side, out float glowAcc){
  float t = uMinDist;
  float tPrev = t, dPrev = 1e30;
  glowAcc = 0.0;
  for(int i = 0; i < ${cfg.steps}; i++){
    vec3 p = ro + rd * t;
    vec4 tr;
    float safe;
    float d = side * mapT(p, tr, safe);
    if(d < uEps * t){
      // SECANT REFINEMENT. The hit test fires as soon as the estimate drops below the epsilon,
      // so the reported distance is wherever the discrete steps happened to land — not where the
      // surface is. With a generous epsilon that quantisation is visible as concentric BANDS
      // across smooth areas, which look nothing like noise and are often mistaken for one.
      //
      // The previous sample and this one bracket the crossing, so interpolate to where the
      // estimate would reach zero. It costs no extra map() call and decouples the reported hit
      // from the step pattern, which is what removes the banding.
      float denom = dPrev - d;
      float th = (denom > 1e-20) ? (tPrev + (t - tPrev) * dPrev / denom) : t;
      return clamp(th, tPrev, t + max(d, 0.0));
    }
    ${cfg.glow ? 'glowAcc += 1.0 / (1.0 + d * d * 340.0);' : ''}
    // Step scale may be taken all the way to 0. The max() with uEps*t is what keeps the ray
    // moving at all: at 0 this stops being sphere tracing and becomes a FIXED-step marcher that
    // advances one hit-epsilon per iteration. That is the most robust setting against tunnelling
    // through thin sheets, and by far the slowest — it needs a large step budget to reach
    // anything, and uMaxDist is what stops it hanging.
    tPrev = t; dPrev = d;
    t += max(side * safe * uStepScale, uEps * t);
    if(t > uMaxDist) break;
  }
  return -1.0;
}

vec3 background(vec3 rd){
  vec3 L = normalize(uLightDir);
  float up = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 sky = mix(uBgBot, uBgTop, pow(up, 0.75));
  if(uSun > 0.001){
    float sd = max(dot(rd, L), 0.0);
    sky += vec3(1.0, 0.96, 0.88) * pow(sd, 260.0) * uSun * 3.0;   // disc
    sky += vec3(1.0, 0.90, 0.78) * pow(sd, 6.0) * uSun * 0.16;    // forward scatter
  }
${cfg.env ? `
  // Equirectangular environment map. This is the placement that matters for a mirror tool: the
  // photo lands in every reflection, which is what makes a folded plane read as real glass
  // rather than as tinted plastic.
  vec2 euv = vec2(atan(rd.z, rd.x) / TAU + 0.5 + uEnvRot,
                  acos(clamp(rd.y, -1.0, 1.0)) / PI);
  sky = mix(sky, texture(uImg, euv).rgb * uEnvGain, uEnvAmt);` : ''}
  return sky;
}

// Aerial perspective: distant geometry washes toward the sky it is seen against, which is what
// gives the reference frames their depth. Plain fog to a single flat colour cannot do that.
vec3 aerial(vec3 col, vec3 rd, float t){
  float f = clamp(1.0 - exp(-uFog * t * t * 0.01), 0.0, 1.0);
  vec3 h = mix(uBgBot, uBgTop, clamp(rd.y * 0.5 + 0.5, 0.0, 1.0));
  return mix(col, h * (1.0 + uHaze * 0.4), f);
}

vec3 shadeSurface(vec3 p, vec3 n, vec3 rd, vec4 trap, float depth, out vec3 albedo){
  // WHICH trap component drives colour is a choice, and it decides the SHAPE of the banding.
  //
  // trap.w is the squared orbit radius — a radial quantity — so on a flat panel its level sets
  // are concentric rings, and a cosine palette turns them into soft contour bands that read as a
  // rendering fault. They are not: they are the colouring doing exactly what was asked.
  // The x/y/z components band along an axis instead, and their minimum bands along cell edges,
  // which sits far more naturally on the boxy structures an affine IFS produces.
  float tw;
  if(uTrapChan < 0.5)      tw = sqrt(max(trap.w, 0.0));
  else if(uTrapChan < 1.5) tw = trap.x;
  else if(uTrapChan < 2.5) tw = trap.y;
  else if(uTrapChan < 3.5) tw = trap.z;
  else                     tw = min(trap.x, min(trap.y, trap.z));
  float raw = tw;

  // COLOUR SOURCE. The orbit trap is a property of the FOLD, which is why it bands along the
  // structure — but it is not the only thing worth colouring by, and on a shape whose interest is
  // its silhouette or its depth it is the least informative choice available.
  if(uColSrc > 0.5){
    if(uColSrc < 1.5)      raw = depth * 0.25;                      // distance from the camera
    else if(uColSrc < 2.5) raw = 1.0 - clamp(dot(n, -rd), 0.0, 1.0); // facing: rim versus front
    else if(uColSrc < 3.5) raw = p.y * 0.5 + 0.5;                   // world height
    else if(uColSrc < 4.5) raw = 1.0 - ${cfg.ao ? 'calcAO(p, n)' : '1.0'};  // how enclosed it is
    else                   raw = 1.0 - abs(n.y);                    // slope: floors versus walls
  }

  float ct = raw * uTrapScale + uTrapShift;

  // GRADIENT SHAPING. Repeat walks the palette more than once across the range; mirroring makes
  // those repeats meet seamlessly instead of snapping back at every wrap, which is the difference
  // between banding that looks deliberate and banding that looks like a fault. Gamma decides
  // where the gradient spends its range, reverse flips it.
  ct *= max(uColRepeat, 0.001);
  if(uColMirror > 0.5){
    ct = abs(fract(ct * 0.5) * 2.0 - 1.0);
  } else {
    ct = fract(ct);
    if(ct < 0.0) ct += 1.0;
  }
  ct = pow(clamp(ct, 0.0, 1.0), max(uColGamma, 0.01));
  if(uColRev > 0.5) ct = 1.0 - ct;
  vec3 base = palette(ct);
${cfg.tex ? `
  // Triplanar projection — no UVs exist on an implicit surface, so the photo is blended from
  // three axis-aligned projections weighted by the normal.
  vec3 an = abs(n);
  an /= max(an.x + an.y + an.z, 1e-4);
  vec3 tx = texture(uImg, vec2(p.y, p.z) * uTexScale).rgb * an.x
          + texture(uImg, vec2(p.x, p.z) * uTexScale).rgb * an.y
          + texture(uImg, vec2(p.x, p.y) * uTexScale).rgb * an.z;
  base = mix(base, tx, uTexAmt);` : ''}
  albedo = base;

  float aoV = ${cfg.ao ? 'calcAO(p, n)' : '1.0'};
  vec3  L   = normalize(uLightDir);
  float sha = ${cfg.shadow ? 'softShadow(p, L)' : '1.0'};
  float dif = max(dot(n, L), 0.0);
  vec3  hv  = normalize(L - rd);
  float spe = pow(max(dot(n, hv), 0.0), 34.0) * uSpec;
  float fre = pow(1.0 - max(dot(n, -rd), 0.0), 4.0) * uRim;

  vec3 col  = base * (uAmbient * aoV + dif * sha * aoV);
  col += vec3(spe) * sha * aoV;
  col += base * fre;
  return col;
}

// One light path. Pulled out of main() so that dispersion can run it three times with a
// different IOR per channel — the physically real cause of the rainbow fringing in glass.
vec3 tracePath(vec3 ro, vec3 rd, float ior, out float glowTot){
  vec3 accum = vec3(0.0);
  vec3 atten = vec3(1.0);
  float side = 1.0;                    // +1 travelling outside the solid, -1 inside it
  glowTot = 0.0;

  for(int b = 0; b < ${cfg.bounces + 1}; b++){
    float ga = 0.0;
    float t = march(ro, rd, side, ga);
    glowTot += ga * (b == 0 ? 1.0 : 0.55);

    if(t < 0.0){ accum += atten * background(rd); break; }

    vec3 p = ro + rd * t;
    vec3 gn = calcNormal(p, t);
    vec3 n  = gn * side;               // always faces the incoming ray
    vec4 trap;
    float safeIgn;
    mapT(p, trap, safeIgn);

    vec3 base;
    vec3 c = shadeSurface(p, n, rd, trap, t, base);
    c = aerial(c, rd, t);
${cfg.transp ? `
    // Beer-Lambert: light that crossed the medium is absorbed in proportion to path length,
    // and in the COMPLEMENT of the material colour — that is what makes thick glass saturate
    // toward its own hue instead of merely getting darker.
    if(side < 0.0){
      vec3 tint = base / max(max(base.r, base.g), max(base.b, 1e-4));
      atten *= exp(-uAbsorb * t * (vec3(1.0) - tint));
    }` : ''}

    float ct = clamp(dot(n, -rd), 0.0, 1.0);
    float F0 = clamp(uReflect, 0.0, 1.0);
    float F  = (F0 + (1.0 - F0) * uFresnel * pow(1.0 - ct, 5.0)) * (1.0 - clamp(1.0 - exp(-uFog * t * t * 0.01), 0.0, 1.0));
${cfg.transp ? `
    // Opaque fraction shades normally; the rest is carried through the interface.
    accum += atten * c * (1.0 - uTransp);
    vec3 thru = atten * uTransp;

    // The reflected share is approximated with the environment rather than traced. Tracing both
    // branches at every interface is exponential; refraction is the one that has to be followed
    // exactly, because it is what carries the image through the glass.
    accum += thru * F * background(reflect(rd, n));

    if(b == ${cfg.bounces}){ accum += thru * (1.0 - F) * background(rd); break; }

    atten = thru * (1.0 - F);
    float eta = (side > 0.0) ? (1.0 / max(ior, 1.0001)) : max(ior, 1.0001);
    vec3 rr = refract(rd, n, eta);
    if(dot(rr, rr) < 1e-8){
      rd = reflect(rd, n);             // total internal reflection: stay on this side
    } else {
      rd = rr;
      side = -side;                    // crossed the boundary
    }
    ro = p + rd * max(uEps * t, 1e-5) * 6.0;
    if(max(atten.r, max(atten.g, atten.b)) < 0.004) break;` :
cfg.bounces > 0 ? `
    if(b == ${cfg.bounces}){ accum += atten * c; break; }
    accum += atten * c * (1.0 - F);
    vec3 tint = base / max(max(base.r, base.g), max(base.b, 1e-4));
    atten *= F * mix(vec3(1.0), tint, uMetal);
    if(max(atten.r, max(atten.g, atten.b)) < 0.004) break;
    ro = p + n * max(uEps * t, 1e-5) * 6.0;
    rd = reflect(rd, n);` : `
    accum += atten * c;
    break;`}
  }
  return accum;
}

void main(){
  vec3 ro = uCamPos;
  vec3 fwd = normalize(uCamTgt - ro);
  vec3 upRef = abs(fwd.y) > 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 rgt = normalize(cross(fwd, upRef));
  vec3 upv = cross(rgt, fwd);

  float glowTot = 0.0;
  vec3 col = vec3(0.0);
  vec2 uv = (gl_FragCoord.xy + uTileOrigin - uRes * 0.5) / uRes.y;
${cfg.aa > 1 ? `
  // ANTI-ALIASING by supersampling. A distance-estimated fractal has detail far below one pixel,
  // so a single ray per pixel does not merely produce hard edges — it SPARKLES, because which
  // side of a feature the ray lands on changes with any tiny shift. Averaging an ordered grid of
  // sub-pixel rays is the only thing that fixes it; there is no filter that recovers detail the
  // ray never sampled.
  //
  // The average is taken in LINEAR light, before exposure and tonemapping, which is what keeps a
  // bright sub-sample from dominating its neighbours.
  const float AA = ${cfg.aa}.0;
  for(int sy = 0; sy < ${cfg.aa}; sy++){
    for(int sx = 0; sx < ${cfg.aa}; sx++){
      vec2 off = (vec2(float(sx), float(sy)) + 0.5) / AA - 0.5;
      vec2 uvs = (gl_FragCoord.xy + off + uTileOrigin - uRes * 0.5) / uRes.y;
      vec3 rd = normalize(rgt * uvs.x + upv * uvs.y + fwd * uFov);
      float g = 0.0;
${cfg.disp ? `      vec3 c3 = vec3(0.0);
      for(int ch = 0; ch < 3; ch++){
        float gg;
        float iorCh = uIOR + (float(ch) - 1.0) * uDisp * 0.06;
        c3[ch] = tracePath(ro, rd, iorCh, gg)[ch];
        g = max(g, gg);
      }
      col += c3;` : `      col += tracePath(ro, rd, uIOR, g);`}
      glowTot = max(glowTot, g);
    }
  }
  col /= AA * AA;` : `
  vec3 rd = normalize(rgt * uv.x + upv * uv.y + fwd * uFov);
${cfg.disp ? `  col = vec3(0.0);
  for(int ch = 0; ch < 3; ch++){
    float g;
    float iorCh = uIOR + (float(ch) - 1.0) * uDisp * 0.06;
    col[ch] = tracePath(ro, rd, iorCh, g)[ch];
    glowTot = max(glowTot, g);
  }` : `  col = tracePath(ro, rd, uIOR, glowTot);`}`}

  ${cfg.glow ? 'col += palette(clamp(glowTot * 0.03 + uTrapShift, 0.0, 1.0)) * glowTot * uGlow * 0.02;' : ''}

  col *= uExposure;
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(lum), col, uSat);
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);   // ACES-ish
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
  col *= 1.0 - 0.36 * pow(dot(uv * 0.8, uv * 0.8), 1.6);

  fragColor = vec4(col, 1.0);
}`;
}
