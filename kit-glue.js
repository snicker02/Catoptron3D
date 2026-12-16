/* Catoptron 3D on snicker-kit, the shared snicker02 desktop controls (loaded from the site root). Every panel group
   (and the fold stack / flame IFS structure) becomes a kit section: a floating palette on desktop, a tab on phones.
   The kit turns their sliders, toggles and lists into compact fields that drive the original inputs.
   MIT License, Copyright (c) 2026 Brad Stefanov (snicker02) */
const $ = (id) => document.getElementById(id);
// shared by the kit glue files: fit a rendered canvas to the size picked in the kit's Export panel and save it
function skFit(src, w, h, smooth) {
  if (src.width === w && src.height === h) return src;
  let cur = src, cw = src.width, ch = src.height;
  if (smooth !== false) {
    while (cw / 2 >= w && ch / 2 >= h) {
      const t = document.createElement('canvas'); t.width = Math.round(cw / 2); t.height = Math.round(ch / 2);
      const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(cur, 0, 0, t.width, t.height);
      cur = t; cw = t.width; ch = t.height;
    }
  }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const g = out.getContext('2d'); g.imageSmoothingEnabled = smooth !== false; g.imageSmoothingQuality = 'high';
  g.drawImage(cur, 0, 0, w, h);
  return out;
}
function skSave(canvas, o, base) {
  return new Promise((res, rej) => canvas.toBlob((b) => {
    if (!b) { rej(new Error('encode failed')); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = base + '.' + o.ext;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); res();
  }, o.mime, o.quality));
}

function start() {
  if (!window.SnickerKit) {
    document.body.insertAdjacentHTML('afterbegin', '<p style="position:relative;z-index:999;padding:30px;font:15px system-ui;color:#ddd;background:#111;margin:0">The shared controls (snicker-kit.js) did not load from snicker02.github.io.</p>');
    return;
  }
  const C = window.c3dKit;
  // the kit's Export menu replaces Export PNG and the Export size list
  const park = document.createElement('div'); park.hidden = true; document.body.append(park);
  park.append($('pngBtn2'));
  const es = [...document.querySelectorAll('#imgpanel select')].find((s) => /view|px tall/.test(s.textContent)); if (es) park.append(es.closest('.row, .ctl, div') || es);
  const h2 = (g) => (g.querySelector(':scope > h2') || {}).textContent || '';
  const ICONS = { 'Image & export': 'open', Timeline: 'anim', Presets: 'preset', Structure: 'layers', Renderer: 'render', Camera: 'camera', 'IFS recursion': 'sparkle',
    Primitive: 'shape', Lighting: 'light', Crystal: 'shape', City: 'shape', Sky: 'light', Image: 'crop', Colour: 'color', Quality: 'detail' };
  const sec = (el, title) => ({ id: 'c3-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, icon: ICONS[title] || 'dot', el });
  const left = [...document.querySelectorAll('#panel > .group')].map((g) => sec(g, h2(g)));
  // Structure: the fold stack / flame IFS switch and both panes
  const struct = document.createElement('div'); struct.className = 'group';
  struct.append(...document.querySelectorAll('#panelR > .tabs, #paneFold, #paneFlame'));
  $('panelR').prepend(struct);
  const glob = [...document.querySelectorAll('#globals > .group')].map((g) => sec(g, h2(g)));
  const globR = [...document.querySelectorAll('#globalsR > .group')].map((g) => sec(g, h2(g)));
  const sections = [...left, sec(struct, 'Structure'), ...globR, ...glob];
  const kit = window.SnickerKit.create({
    app: 'Catoptron 3D', version: '2.0.1',
    viewer: $('stage'),
    sections,
    presets: false,
    history: { undo: () => $('undoBtn').click(), redo: () => $('redoBtn').click(), state: () => ({ undo: !$('undoBtn').disabled, redo: !$('redoBtn').disabled }), keys: false },
    actions: {
      open: () => $('imgBtn').click(),
      reset: () => $('newBtn').click(),
      shelf: window.SnickerShelf ? () => $('shelfBtn').click() : null
    },
    export: {
      formats: ['png', 'jpg', 'webp'], maxSize: 8640,
      source: () => C.size(),
      run: async (o) => {
        try { const c = await C.exportCanvas(o.w, o.h); await skSave(skFit(c, o.w, o.h), o, 'catoptron3d'); kit.toast('Saved ' + o.w + ' × ' + o.h); }
        catch (e) { kit.toast('Export failed: ' + e.message); }
      }
    },
    keys: [['Drag', 'Look / orbit'], ['W A S D', 'Move'], ['Q / E', 'Dolly'], ['R', 'Quick render'], ['Space', 'Pause / resume'], ['Shift', 'Fine adjustments'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo']],
    about: 'Folded space, raymarched: stack folds (Structure) or import a JWildfire flame, then light, colour and render the result. Guide opens the full user guide. Created with help from Claude AI.'
  });
  window.__kit = kit;
  $('helpBtn').textContent = 'Guide';
  ['applyBtn', 'quickBtn', 'pauseBtn', 'helpBtn'].forEach((id) => kit.addTop($(id)));
  $('applyBtn').classList.add('primary');
  $('topbar').hidden = true; $('panel').hidden = true; $('panelR').hidden = true;
  $('stage').append($('hud'));
  new ResizeObserver(() => C.relayout()).observe($('stage'));
  C.relayout();
  kit.syncHistory();
}
(function wait(n) { if (window.c3dKit || n > 400) start(); else setTimeout(() => wait(n + 1), 25); })(0);
