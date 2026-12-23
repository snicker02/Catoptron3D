/* Catoptron 3D on snicker-kit, the shared snicker02 desktop controls (its own copy in kit/, with the Simple / My setup / Full setups). Every panel group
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
  // what Simple and My setup show: controls carry their own names (main.js, nameControls); buttons, cards and lists get one here
  const G = C.pic, B = G.btn, on = 'On the picture', TOP = 'Top bar';
  const looks = document.createElement('div'); looks.className = 'row'; for (const [t, fn] of [['looks as pictures…', () => G.openLooks()], ['mutation grid…', () => G.openGrid(false)]]) { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.addEventListener('click', fn); looks.append(b); }
  $('presetName').before(looks);
  const item = (n, id, label) => { if (n) { n.dataset.item = id; n.dataset.itemLabel = label; } }, row = (id) => $(id).closest('.row');
  item(looks, 'looks.buttons', 'Looks as pictures, Mutation grid');
  item(row('imgBtn'), 'img.load', 'Load and clear a photo'); item($('imgName'), 'img.name', 'Name of the photo'); item(row('fieldBtn'), 'img.field', 'Export field'); item($('savelink'), 'img.link', 'Download link');
  item(row('tlAdd'), 'tl.add', 'Add a key, play, stop'); item(row('tlClear'), 'tl.jump', 'Clear, first, last'); item($('tlKeys'), 'tl.keys', 'The keys'); item(row('tlVideo'), 'tl.video', 'Export MP4');
  item($('presetName'), 'pre.name', 'Preset name'); item(row('presetSave'), 'pre.save', 'Save, copy link'); item(row('presetLoad'), 'pre.load', 'Load, rename, delete'); item(row('presetCopy'), 'pre.copy', 'Copy, paste'); item(row('presetExport'), 'pre.file', 'Export and import a preset'); item(row('libExport'), 'pre.all', 'Export and import all'); item($('pasteBox'), 'pre.box', 'Paste box');
  item(struct.querySelector('.tabs'), 'st.tabs', 'Fold stack or Flame IFS'); item(row('addBtn'), 'st.add', 'Add a fold'); item($('stack'), 'st.stack', 'The folds'); item(row('clearBtn'), 'st.clear', 'Clear the stack');
  item(row('flameBtn'), 'fl.load', 'Import and clear a flame'); item(row('flameAdd'), 'fl.add', 'Add a transform, reset edits'); item(row('flameLoadEx'), 'fl.examples', 'Example flames'); item($('flameName'), 'fl.name', 'Name of the flame'); item($('xforms'), 'fl.xforms', 'The transforms'); item($('xaosGrid'), 'fl.xaos', 'Xaos');
  $('presetList').dataset.lv = 'pre.list'; $('presetList').dataset.label = 'Preset'; $('confirmBuild').dataset.lv = 'confirmBuild'; $('keepCam').dataset.lv = 'keepCam';
  const levels = {
    simple: ['top.undo', 'top.export', 'bar.looks', 'bar.more', 'bar.evolve', 'bar.surprise', 'bar.view'],
    labels: { export: 'Save' },
    save: async () => {
      const z = C.size(), q = 2880 / Math.max(z[0], z[1]), [w, h] = C.fit(z[0] * q, z[1] * q); kit.toast('Saving…');
      try { await skSave(await C.exportCanvas(w, h), { ext: 'png', mime: 'image/png' }, 'catoptron3d'); kit.toast('Saved ' + w + ' × ' + h); } catch (e) { kit.toast('Saving did not work: ' + e.message); }
    },
    items: [
      { id: 'bar.looks', label: 'Looks', group: on, tip: 'Every look as a picture', els: [B.looks] },
      { id: 'bar.more', label: 'More like this', group: on, tip: 'Eight variations to pick from', els: [B.more] },
      { id: 'bar.evolve', label: 'Evolve', group: on, tip: 'Change it a little', els: [B.evolve] },
      { id: 'bar.surprise', label: 'Surprise me', group: on, tip: 'A brand-new look', els: [B.surprise] },
      { id: 'bar.view', label: 'Reset view', group: on, tip: 'Shows once you have moved', els: [B.view] },
      { id: 'hud', label: 'Speed and shader', group: on, tip: 'In the corner', els: [$('hud')] },
      { id: 'top.render', label: 'Render', group: TOP, tip: 'One frame at full export size, held on screen', els: [$('quickBtn')] },
      { id: 'top.pause', label: 'Pause', group: TOP, tip: 'Stops Auto-spin', els: [$('pauseBtn')] },
      { id: 'top.guide', label: 'Guide', group: TOP, tip: 'The full user guide', els: [$('helpBtn')] }
    ],
    note: false,   // every look sets dozens of values: "hidden in use" would always be on
    onChange: () => C.shown()
  };
  const kit = window.SnickerKit.create({
    app: 'Catoptron 3D', version: '2.1.0', levels,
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
  C.relayout(); C.shown();
  kit.syncHistory();
}
(function wait(n) { if (window.c3dKit || n > 400) start(); else setTimeout(() => wait(n + 1), 25); })(0);
