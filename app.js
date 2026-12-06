'use strict';
/* iPhone 5c Photos — static site, GitHub is the backend. */

const REPO = 'mrkritor-ui/IPHONE5C', BRANCH = 'main', API = 'https://api.github.com';
const TOKEN_KEY = 'iphone5c_github_token_v2', MANIFEST_KEY = 'iphone5c_manifest_v6', PIN = '1234';
const FULL_MAX = 1800, FULL_Q = 0.8, THUMB_PX = 360, THUMB_Q = 0.72;
const BASE = new URL('./', location.href).href;           // e.g. https://user.github.io/IPHONE5C/

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const enc = encodeURIComponent;
const stem = n => n.replace(/\.[^.]+$/, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getToken = () => localStorage.getItem(TOKEN_KEY) || '';

const grid = $('grid'), nav = $('nav'), navTitle = $('navTitle'), progress = $('progress');
const viewer = $('viewer'), pager = $('pager'), strip = $('strip');
const btnUpload = $('btnUpload'), btnSelect = $('btnSelect'), photoInput = $('photoInput');

/* ------------------------------------------------------------------ data */
let hashDone = false;   // opened the photo named in the URL (shared link)
let raw = [];            // manifest entries, newest first  [{n,w,h}]
let photos = [];         // same, as view objects, newest first
let list = [];           // display order: oldest first (iOS Camera Roll puts newest at the bottom)
const local = {};        // id -> {full, thumb} blob urls for photos uploaded in this session
const pending = [];      // uploaded this session, may not be on the server manifest yet
const deleted = new Set();

function mk(e) {
  const n = typeof e === 'string' ? e : e.n, id = stem(n), l = local[id];
  return {n, id, w: e.w || 0, h: e.h || 0,
          full: l ? l.full : `photos/${enc(n)}`, thumb: l ? l.thumb : `thumbs/${enc(id)}.jpg`};
}

function setPhotos(entries, first) {
  const norm = entries.map(e => typeof e === 'string' ? {n: e} : e);
  const ids = new Set(norm.map(e => stem(e.n)));
  for (let i = pending.length - 1; i >= 0; i--) if (ids.has(stem(pending[i].n))) pending.splice(i, 1);
  raw = [...pending, ...norm].filter(e => !deleted.has(stem(e.n)));
  const next = raw.map(mk);
  const same = next.length === photos.length && next.every((p, i) => p.id === photos[i].id && p.w === photos[i].w);
  photos = next;
  if (same && !first) return;
  render();
  if (first) scrollBottom();
  if (!hashDone) openFromHash();
}

async function loadPhotos() {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(MANIFEST_KEY)); } catch {}
  if (Array.isArray(cached)) setPhotos(cached, true);            // instant paint from last visit
  let text = null;
  try { text = await (window.__manifest || fetch('photos/photos.json', {cache: 'no-cache'}).then(r => r.ok ? r.text() : null)); } catch {}
  window.__manifest = null;
  try {
    const j = JSON.parse(text);
    if (!Array.isArray(j)) throw 0;
    localStorage.setItem(MANIFEST_KEY, text);
    setPhotos(j, !Array.isArray(cached));
  } catch { if (!Array.isArray(cached)) setPhotos([], true); }
  hashDone = true;
}

/* ------------------------------------------------------------------ grid */
let selecting = false;
const selected = new Set();

function updateCols() { grid.style.setProperty('--cols', Math.max(4, Math.round(innerWidth / 92))); }
function scrollBottom() { scrollTo(0, document.documentElement.scrollHeight); }

function render() {
  list = photos.slice().reverse();
  const frag = document.createDocumentFragment();
  list.forEach((p, i) => {
    const c = document.createElement('div');
    c.className = 'cell' + (selected.has(p.id) ? ' on' : '');
    c.dataset.i = i;
    const im = new Image();
    im.decoding = 'async';
    im.loading = i >= list.length - 28 ? 'eager' : 'lazy';
    im.alt = '';
    im.draggable = false;
    im.onload = () => im.classList.add('ld');
    im.onerror = () => { if (!im.dataset.fb) { im.dataset.fb = 1; im.src = p.full; } };
    im.src = p.thumb;
    if (im.complete && im.naturalWidth) im.classList.add('ld');
    c.append(im, Object.assign(document.createElement('span'), {className: 'chk'}));
    frag.append(c);
  });
  grid.replaceChildren(frag);
  const n = list.length;
  $('count').textContent = n ? `${n} Photo${n === 1 ? '' : 's'}` : '';
  $('empty').classList.toggle('hidden', n !== 0);
  stripFor = null;
  if (V.open) { V.i = clamp(V.i, 0, Math.max(0, n - 1)); if (!n) closeViewer(); else showAt(V.i); }
}

grid.addEventListener('click', e => {
  const c = e.target.closest('.cell');
  if (!c) return;
  const i = +c.dataset.i;
  if (selecting) toggleSelect(i, c);
  else openViewer(i);
});

/* ------------------------------------------------------------------ viewer */
const V = {open: false, i: 0, x: 0, W: 0, H: 0, busy: false, closing: false};
const Z = {s: 1, x: 0, y: 0};
let pushed = false, stripFor = null;

const slides = [0, 1, 2].map(() => {
  const s = document.createElement('div');
  s.className = 'slide';
  s.innerHTML = '<div class="zw"><img class="ph" alt="" draggable="false"><img class="full" alt="" draggable="false"></div>';
  pager.append(s);
  return s;
});
const zwOf = el => el.firstChild;

function fit(p) {
  if (!p.w || !p.h) return [V.W, V.H];
  const k = Math.min(V.W / p.w, V.H / p.h);
  return [p.w * k, p.h * k];
}

function setSlide(el, idx, loadFull, delay = 0) {
  clearTimeout(el._t);
  const p = list[idx];
  el._idx = idx;
  el._load = null;
  if (!p) { el.style.visibility = 'hidden'; return; }
  el.style.visibility = '';
  const zw = zwOf(el), [w, h] = fit(p), ph = zw.children[0], fu = zw.children[1];
  zw.style.width = w + 'px'; zw.style.height = h + 'px';
  zw.style.transition = 'none'; zw.style.transform = '';
  if (ph.dataset.id !== p.id) {
    ph.dataset.id = p.id;
    ph.src = p.thumb;
    ph.onerror = () => { if (ph.dataset.fb !== p.id) { ph.dataset.fb = p.id; ph.src = p.full; } };
    fu.classList.remove('ld'); fu.removeAttribute('src'); delete fu.dataset.id;
  }
  const load = () => {
    if (fu.dataset.id === p.id) return;
    fu.dataset.id = p.id;
    fu.onload = () => {
      if (fu.dataset.id !== p.id) return;
      const show = () => { if (fu.dataset.id === p.id) { fu.classList.add('ld'); if (el === slides[1]) loadNeighbours(); } };
      fu.decode ? fu.decode().then(show, show) : show();
    };
    fu.src = p.full;
  };
  el._load = load;
  if (loadFull) { if (delay) el._t = setTimeout(load, delay); else load(); }
}

function loadNeighbours() { slides[0]._load && slides[0]._load(); slides[2]._load && slides[2]._load(); }

function layout() {
  slides.forEach((s, k) => { s.style.transform = `translate3d(${(k - 1) * V.W + V.x}px,0,0)`; });
}
function setAnim(on) { slides.forEach(s => s.classList.toggle('anim', on)); }

function resetZoom() { Z.s = 1; Z.x = 0; Z.y = 0; applyZ(false); }
function applyZ(anim) {
  const zw = zwOf(slides[1]);
  zw.style.transition = anim ? 'transform .25s cubic-bezier(.2,.8,.2,1)' : 'none';
  zw.style.transform = Z.s === 1 && !Z.x && !Z.y ? '' : `translate3d(${Z.x}px,${Z.y}px,0) scale(${Z.s})`;
}
function clampZ() {
  const [w, h] = fit(list[V.i]);
  const mx = Math.max(0, (w * Z.s - V.W) / 2), my = Math.max(0, (h * Z.s - V.H) / 2);
  Z.x = clamp(Z.x, -mx, mx); Z.y = clamp(Z.y, -my, my);
}

/* show photo i in the centre slide (used on open, scrub, keyboard) */
function showAt(i, scrub = false) {
  V.i = clamp(i, 0, list.length - 1);
  V.x = 0; setAnim(false); resetZoom();
  setSlide(slides[1], V.i, true, scrub ? 140 : 0);
  setSlide(slides[0], V.i - 1, false);
  setSlide(slides[2], V.i + 1, false);
  layout();
  if (!scrub) setTimeout(() => V.open && loadNeighbours(), 700);
  syncUI(scrub);
}

function syncUI(fromStrip) {
  const p = list[V.i];
  if (!p) return;
  $('vTitle').textContent = `${V.i + 1} of ${list.length}`;
  buildStrip();
  const cur = strip.querySelector('.cur');
  if (cur) cur.classList.remove('cur');
  const el = strip.children[V.i];
  if (el) el.classList.add('cur');
  if (!fromStrip) scrubTo(V.i, true);
  clearTimeout(syncUI.t);
  syncUI.t = setTimeout(() => { if (V.open && !V.closing) history.replaceState(null, '', '#' + enc(p.id)); }, 200);
}

/* after a finished swipe: rotate the three slide elements */
function commitSwipe(d) {
  V.i += d; V.x = 0;
  setAnim(false);
  zwOf(slides[1]).style.transition = 'none';
  if (d > 0) { slides.push(slides.shift()); setSlide(slides[2], V.i + 1, false); }
  else { slides.unshift(slides.pop()); setSlide(slides[0], V.i - 1, false); }
  Z.s = 1; Z.x = 0; Z.y = 0;
  layout();
  slides[1]._load && slides[1]._load();
  const fu = zwOf(slides[1]).children[1];
  if (fu.classList.contains('ld')) loadNeighbours();
  V.busy = false;
  syncUI(false);
}
function animateTo(d) {
  V.busy = true; V.pendingD = d;
  setAnim(true);
  V.x = -d * V.W; layout();
  clearTimeout(V.at);
  V.at = setTimeout(finishAnim, 310);
}
function finishAnim() {
  if (!V.busy) return;
  clearTimeout(V.at);
  V.busy = false;
  const d = V.pendingD;
  if (d) commitSwipe(d); else setAnim(false);
}
function go(d) {
  if (V.busy || V.i + d < 0 || V.i + d >= list.length) return;
  resetZoom(); animateTo(d);
}

/* --- open / close with the iOS zoom-from-thumbnail --- */
function flipFrame(rect, p) {
  const [w, h] = fit(p);
  if (!p.w || !rect) return null;
  const sq = Math.min(w, h), sc = rect.width / sq, ix = (w - sq) / 2, iy = (h - sq) / 2;
  const tx = rect.left + rect.width / 2 - V.W / 2, ty = rect.top + rect.height / 2 - V.H / 2;
  return {transform: `translate(${tx}px,${ty}px) scale(${sc})`, clipPath: `inset(${iy}px ${ix}px ${iy}px ${ix}px)`};
}
const EASE = 'cubic-bezier(.2,.8,.2,1)';

function openViewer(i, noPush) {
  if (V.open || !list[i]) return;
  const rect = grid.children[i] && grid.children[i].getBoundingClientRect();
  V.open = true; V.closing = false;
  viewer.classList.remove('hidden', 'nochrome');
  V.W = viewer.clientWidth; V.H = viewer.clientHeight;
  document.documentElement.style.overflow = 'hidden';
  showAt(i);
  const id = list[i].id;
  if (!noPush && location.hash !== '#' + enc(id)) { history.pushState(null, '', '#' + enc(id)); pushed = true; }
  const from = flipFrame(rect, list[i]);
  viewer.animate({backgroundColor: ['rgba(0,0,0,0)', '#000']}, {duration: 280, easing: 'ease-out'});
  viewer.querySelectorAll('.vtop,.vbottom').forEach(b => b.animate({opacity: [0, 1]}, {duration: 280}));
  if (from) zwOf(slides[1]).animate([from, {transform: 'none', clipPath: 'inset(0px 0px 0px 0px)'}], {duration: 320, easing: EASE});
  else zwOf(slides[1]).animate({opacity: [0, 1]}, {duration: 200});
}

function closeViewer(fromPop) {
  if (!V.open || V.closing) return;
  V.closing = true;
  finishAnim(); clearTimeout(V.at);
  const i = V.i, p = list[i];
  resetZoom();
  let cell = grid.children[i], rect = cell && cell.getBoundingClientRect();
  if (cell && (rect.bottom < 60 || rect.top > innerHeight - 20)) {   // scroll the grid to the photo like iOS does
    cell.scrollIntoView({block: 'center'});
    rect = cell.getBoundingClientRect();
  }
  const to = p && flipFrame(rect, p);
  if (pushed && !fromPop) { pushed = false; history.back(); }
  else if (!fromPop && location.hash) history.replaceState(null, '', location.pathname + location.search);
  pushed = false;
  viewer.classList.add('nochrome');
  const done = () => {
    V.open = false; V.closing = false;
    viewer.classList.add('hidden');
    pager.style.transform = ''; viewer.style.background = '';
    document.documentElement.style.overflow = '';
  };
  const zw = zwOf(slides[1]);
  const a = to
    ? zw.animate([{transform: 'none', clipPath: 'inset(0px 0px 0px 0px)'}, to], {duration: 300, easing: EASE, fill: 'forwards'})
    : viewer.animate({opacity: [1, 0]}, {duration: 200, fill: 'forwards'});
  viewer.animate({backgroundColor: ['#000', 'rgba(0,0,0,0)']}, {duration: 300, easing: 'ease-in', fill: 'forwards'});
  a.onfinish = () => { a.cancel(); done(); viewer.getAnimations().forEach(x => x.cancel()); };
}

function toggleChrome() { viewer.classList.toggle('nochrome'); }

/* --- gestures: swipe, pinch, pan, double-tap, pull-down to dismiss --- */
const pts = new Map();
let g = null, lastTap = null, tapT = 0;
const centroid = a => ({x: a.reduce((s, p) => s + p.x, 0) / a.length, y: a.reduce((s, p) => s + p.y, 0) / a.length});
const dist = a => Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);

function startG(fromPinch) {
  const a = [...pts.values()], c = centroid(a), t = performance.now();
  g = {sx: c.x, sy: c.y, zx: Z.x, zy: Z.y, zs: Z.s, d0: a.length > 1 ? dist(a) : 0,
       mode: a.length > 1 ? 'pinch' : (fromPinch ? 'pan' : ''), t, lx: c.x, ly: c.y, lt: t, vx: 0, vy: 0, dy: 0};
}

pager.addEventListener('pointerdown', e => {
  if (V.closing) return;
  if (V.busy) finishAnim();
  pager.setPointerCapture(e.pointerId);
  pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
  startG(false);
});

pager.addEventListener('pointermove', e => {
  if (!pts.has(e.pointerId) || !g) return;
  pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
  const a = [...pts.values()], c = centroid(a), now = performance.now();
  if (g.mode === 'pinch' && a.length > 1) {
    const s = clamp(g.zs * dist(a) / g.d0, 0.7, 6);
    const ux = (g.sx - V.W / 2 - g.zx) / g.zs, uy = (g.sy - V.H / 2 - g.zy) / g.zs;
    Z.s = s; Z.x = (c.x - V.W / 2) - ux * s; Z.y = (c.y - V.H / 2) - uy * s;
    applyZ(false);
    return;
  }
  const dx = c.x - g.sx, dy = c.y - g.sy;
  if (!g.mode) {
    if (Math.hypot(dx, dy) < 8) return;
    g.mode = Z.s > 1.01 ? 'pan' : (Math.abs(dx) > Math.abs(dy) ? 'swipe' : (dy > 0 ? 'drag' : 'ignore'));
  }
  const dt = now - g.lt;
  if (dt > 0) { g.vx = 0.7 * g.vx + 0.3 * (c.x - g.lx) / dt; g.vy = 0.7 * g.vy + 0.3 * (c.y - g.ly) / dt; }
  g.lx = c.x; g.ly = c.y; g.lt = now;
  if (g.mode === 'swipe') {
    let nx = dx;
    if ((V.i === 0 && nx > 0) || (V.i === list.length - 1 && nx < 0)) nx *= 0.35;
    V.x = nx; layout();
  } else if (g.mode === 'pan') {
    Z.x = g.zx + dx; Z.y = g.zy + dy; applyZ(false);
  } else if (g.mode === 'drag') {
    g.dy = Math.max(0, dy);
    const k = 1 - Math.min(g.dy / 500, 0.4);
    pager.style.transform = `translate3d(${dx * .5}px,${g.dy}px,0) scale(${k})`;
    viewer.style.background = `rgba(0,0,0,${1 - Math.min(g.dy / 350, 0.85)})`;
    viewer.classList.add('nochrome');
  }
});

function endPointer(e) {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId);
  const prev = g;
  if (pts.size > 0) { startG(prev && prev.mode === 'pinch'); return; }
  g = null;
  if (!prev) return;
  const cancelled = e.type === 'pointercancel';
  switch (prev.mode) {
    case 'swipe': {
      const fast = Math.abs(prev.vx) > 0.35;
      let d = 0;
      if (V.x < -V.W * 0.22 || (fast && prev.vx < 0 && V.x < 0)) d = 1;
      else if (V.x > V.W * 0.22 || (fast && prev.vx > 0 && V.x > 0)) d = -1;
      if (cancelled || V.i + d < 0 || V.i + d >= list.length) d = 0;
      animateTo(d);
      break;
    }
    case 'pinch': case 'pan':
      if (Z.s < 1.03) { Z.s = 1; Z.x = 0; Z.y = 0; }
      Z.s = Math.min(Z.s, 5); clampZ(); applyZ(true);
      break;
    case 'drag':
      if (!cancelled && (prev.dy > 110 || prev.vy > 0.6)) { pager.style.transform = ''; viewer.style.background = ''; closeViewer(); }
      else {
        const a = pager.animate([{transform: pager.style.transform}, {transform: 'none'}], {duration: 220, easing: EASE});
        pager.style.transform = ''; viewer.style.background = ''; viewer.classList.remove('nochrome');
        a.onfinish = () => {};
      }
      break;
    case '':
      if (!cancelled) tap(e.clientX, e.clientY);
      break;
  }
}
pager.addEventListener('pointerup', endPointer);
pager.addEventListener('pointercancel', endPointer);

function tap(x, y) {
  const now = performance.now();
  if (lastTap && now - lastTap.t < 300 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) {
    clearTimeout(tapT); lastTap = null;
    if (Z.s > 1.05) { Z.s = 1; Z.x = 0; Z.y = 0; }
    else { Z.s = 2.5; Z.x = (x - V.W / 2) * (1 - Z.s); Z.y = (y - V.H / 2) * (1 - Z.s); clampZ(); }
    applyZ(true);
    return;
  }
  lastTap = {t: now, x, y};
  tapT = setTimeout(() => { lastTap = null; toggleChrome(); }, 290);
}

pager.addEventListener('wheel', e => {            // desktop: ctrl/pinch-wheel zoom
  if (!e.ctrlKey || !V.open) return;
  e.preventDefault();
  const s = clamp(Z.s * Math.exp(-e.deltaY * 0.01), 1, 5), k = s / Z.s;
  Z.x = (e.clientX - V.W / 2) * (1 - k) + Z.x * k; Z.y = (e.clientY - V.H / 2) * (1 - k) + Z.y * k; Z.s = s;
  if (s === 1) { Z.x = 0; Z.y = 0; }
  clampZ(); applyZ(false);
}, {passive: false});

document.addEventListener('keydown', e => {
  if (!V.open) return;
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowLeft') go(-1);
  else if (e.key === 'ArrowRight') go(1);
});
addEventListener('resize', () => {
  updateCols();
  if (V.open) { V.W = viewer.clientWidth; V.H = viewer.clientHeight; showAt(V.i); }
});

/* --- scrubber (the scrolling thumbnail strip) --- */
const PITCH = 34;
let syncing = false, scrubbing = false;

function buildStrip() {
  if (stripFor === list) return;
  stripFor = list;
  const frag = document.createDocumentFragment();
  list.forEach((p, i) => {
    const im = new Image();
    im.loading = 'lazy'; im.decoding = 'async'; im.alt = ''; im.draggable = false;
    im.src = p.thumb;
    frag.append(im);
  });
  strip.replaceChildren(frag);
  strip.scrollLeft = V.i * PITCH;
}
function scrubTo(i, smooth) {
  syncing = true;
  strip.scrollTo({left: i * PITCH, behavior: smooth && !scrubbing ? 'smooth' : 'auto'});
  clearTimeout(scrubTo.t);
  scrubTo.t = setTimeout(() => { syncing = false; }, 420);
}
const startScrub = () => { scrubbing = true; syncing = false; clearTimeout(scrubTo.t); };
strip.addEventListener('touchstart', startScrub, {passive: true});
strip.addEventListener('pointerdown', startScrub);
strip.addEventListener('scroll', () => {
  if (syncing || !V.open) return;
  const i = clamp(Math.round(strip.scrollLeft / PITCH), 0, list.length - 1);
  if (i !== V.i) { finishAnim(); showAt(i, true); }
  clearTimeout(strip._settle);
  strip._settle = setTimeout(() => {                 // snap to the nearest thumbnail when the finger/momentum stops
    scrubbing = false;
    if (V.open) { scrubTo(V.i, true); slides[1]._load && slides[1]._load(); }
  }, 160);
}, {passive: true});

/* --- viewer buttons --- */
$('vBack').onclick = () => closeViewer();
function shareUrl(p) { return `${BASE}s/${enc(p.id)}`; }
$('vShare').onclick = async () => {
  const p = list[V.i], url = shareUrl(p);
  if (navigator.share) { try { await navigator.share({title: 'iPhone 5c', url}); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Link Copied'); }
  catch { prompt('Copy this link', url); }
};
$('vSave').onclick = async () => {
  const p = list[V.i];
  try {
    toast('Saving…', 0);
    const blob = await (await fetch(p.full)).blob();
    const file = new File([blob], p.n, {type: blob.type || 'image/jpeg'});
    toast();
    if (navigator.canShare && navigator.canShare({files: [file]})) { await navigator.share({files: [file]}).catch(() => {}); return; }
    const a = Object.assign(document.createElement('a'), {href: URL.createObjectURL(blob), download: p.n});
    document.body.append(a); a.click(); a.remove();
  } catch { toast('Couldn’t Save'); }
};
$('vTrash').onclick = () => confirmDelete([list[V.i]]);

function openFromHash() {
  if (V.open) return;
  const id = decodeURIComponent(location.hash.slice(1));
  if (!id) return;
  const i = list.findIndex(p => p.id === id);
  if (i >= 0) { hashDone = true; openViewer(i, true); }
}
addEventListener('popstate', () => {
  if (!location.hash) { if (V.open) closeViewer(true); }
  else if (!V.open) openFromHash();
  else { const i = list.findIndex(p => p.id === decodeURIComponent(location.hash.slice(1))); if (i >= 0 && i !== V.i) showAt(i); }
});

/* ------------------------------------------------------------------ small UI helpers */
function toast(msg, ms = 1400) {
  const t = $('toast');
  clearTimeout(toast.t);
  if (!msg) { t.classList.add('hidden'); return; }
  t.textContent = msg; t.classList.remove('hidden');
  if (ms) toast.t = setTimeout(() => t.classList.add('hidden'), ms);
}
function status(text, frac) {
  navTitle.textContent = text;
  progress.style.width = frac == null ? '0' : `${Math.round(frac * 100)}%`;
}
function statusDone(text) {
  status(text || 'Camera Roll', text ? 1 : null);
  setTimeout(() => { if (!selecting) status('Camera Roll', null); progress.style.width = '0'; }, 1800);
}
function confirmSheet(title, label) {
  return new Promise(res => {
    const w = $('sheetWrap');
    $('sheetTitle').textContent = title; $('sheetOk').textContent = label;
    w.classList.remove('hidden');
    const end = v => { w.classList.add('hidden'); $('sheetOk').onclick = $('sheetCancel').onclick = w.onclick = null; res(v); };
    $('sheetOk').onclick = () => end(true);
    $('sheetCancel').onclick = () => end(false);
    w.onclick = e => { if (e.target === w) end(false); };
  });
}

/* ------------------------------------------------------------------ admin gate (PIN + token) */
let unlocked = sessionStorage.getItem('iphone5c_unlocked') === '1';
const pinModal = $('pinModal'), pinInput = $('pinInput'), pinStatus = $('pinStatus');
const tokenModal = $('tokenModal'), tokenInput = $('tokenInput'), tokenStatus = $('tokenStatus');

function refreshAdmin() { document.body.classList.toggle('admin', unlocked && !!getToken()); }
function showPin(ok) {
  pinInput.value = ''; pinStatus.textContent = '';
  pinModal.classList.remove('hidden'); setTimeout(() => pinInput.focus(), 80);
  $('pinCancel').onclick = () => pinModal.classList.add('hidden');
  $('pinButton').onclick = () => {
    if (pinInput.value.trim() !== PIN) { pinStatus.textContent = 'Wrong PIN.'; pinInput.select(); return; }
    pinModal.classList.add('hidden');
    unlocked = true; sessionStorage.setItem('iphone5c_unlocked', '1');
    ok();                                   // run synchronously so the file picker still counts as a tap
  };
}
pinInput.onkeydown = e => { if (e.key === 'Enter') $('pinButton').click(); };
function showToken(note) {
  tokenInput.value = getToken();
  tokenStatus.textContent = note || (getToken() ? 'Token saved on this phone.' : 'Paste your GitHub token once.');
  tokenModal.classList.remove('hidden'); setTimeout(() => tokenInput.focus(), 80);
}
$('cancelToken').onclick = () => tokenModal.classList.add('hidden');
tokenInput.onkeydown = e => { if (e.key === 'Enter') $('saveToken').click(); };
$('saveToken').onclick = async () => {
  const t = tokenInput.value.trim();
  if (!t) { tokenStatus.textContent = 'Paste the GitHub token first.'; return; }
  $('saveToken').disabled = true; tokenStatus.textContent = 'Checking token…';
  try {
    const r = await fetch(`${API}/repos/${REPO}`, {headers: ghHeaders(t)});
    if (!r.ok) { let j = {}; try { j = await r.json(); } catch {} throw Error(`Token check failed (${r.status}): ${j.message || 'rejected'}`); }
    localStorage.setItem(TOKEN_KEY, t); refreshAdmin();
    tokenStatus.textContent = 'Saved. Tap again to continue.';
    setTimeout(() => tokenModal.classList.add('hidden'), 900);
  } catch (e) { tokenStatus.textContent = e.message; }
  $('saveToken').disabled = false;
};
$('setupAdmin').onclick = () => showToken();

/* run cb (synchronously) once PIN is OK and a token exists */
function requireAdmin(cb) {
  const next = () => { refreshAdmin(); if (!getToken()) showToken('One-time setup: paste your GitHub token.'); else cb(); };
  if (unlocked) next(); else showPin(next);
}

/* ------------------------------------------------------------------ GitHub (one commit per action) */
function ghHeaders(t, extra) {
  return {Accept: 'application/vnd.github+json', Authorization: `Bearer ${t || getToken()}`, 'X-GitHub-Api-Version': '2022-11-28', ...extra};
}
async function gh(path, method = 'GET', body) {
  const r = await fetch(API + path, {method, headers: ghHeaders(null, body ? {'Content-Type': 'application/json'} : {}), body: body && JSON.stringify(body)});
  if (!r.ok) {
    let j = {}; try { j = await r.json(); } catch {}
    const err = Error(`GitHub ${r.status}: ${j.message || 'error'}`); err.status = r.status; throw err;
  }
  return r.json();
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0;
  await Promise.all(Array.from({length: Math.min(n, items.length)}, async () => {
    while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

/* files: [{path, b64|text}], removes: [path], mutate(manifestEntries) -> entries */
async function commitChanges({files = [], removes = [], mutate, message, onBlob}) {
  const blobs = await pool(files, 4, async f => {
    const r = await gh(`/repos/${REPO}/git/blobs`, 'POST', f.b64 != null ? {content: f.b64, encoding: 'base64'} : {content: f.text, encoding: 'utf-8'});
    if (onBlob) onBlob();
    return {path: f.path, mode: '100644', type: 'blob', sha: r.sha};
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    const ref = await gh(`/repos/${REPO}/git/ref/heads/${BRANCH}`);
    const head = ref.object.sha;
    const commit = await gh(`/repos/${REPO}/git/commits/${head}`);
    const rm = [];
    if (removes.length) {
      const tree = await gh(`/repos/${REPO}/git/trees/${commit.tree.sha}?recursive=1`);
      const have = new Set(tree.tree.map(t => t.path));
      removes.forEach(p => have.has(p) && rm.push({path: p, mode: '100644', type: 'blob', sha: null}));
    }
    const mr = await fetch(`${API}/repos/${REPO}/contents/photos/photos.json?ref=${head}`, {headers: ghHeaders(null, {Accept: 'application/vnd.github.raw+json'})});
    let cur = [];
    if (mr.ok) { try { cur = JSON.parse(await mr.text()).map(e => typeof e === 'string' ? {n: e} : e); } catch {} }
    const next = mutate(cur).map(e => ({n: e.n, w: e.w || 0, h: e.h || 0}));
    const mblob = await gh(`/repos/${REPO}/git/blobs`, 'POST', {content: JSON.stringify(next), encoding: 'utf-8'});
    const tree = await gh(`/repos/${REPO}/git/trees`, 'POST', {
      base_tree: commit.tree.sha,
      tree: [...blobs, {path: 'photos/photos.json', mode: '100644', type: 'blob', sha: mblob.sha}, ...rm]});
    const nc = await gh(`/repos/${REPO}/git/commits`, 'POST', {message, tree: tree.sha, parents: [head]});
    try { await gh(`/repos/${REPO}/git/refs/heads/${BRANCH}`, 'PATCH', {sha: nc.sha, force: false}); return next; }
    catch (e) { if (e.status !== 422 && e.status !== 409) throw e; await sleep(300 * (attempt + 1)); }   // someone else pushed: retry on top
  }
  throw Error('GitHub kept changing under us — try again');
}

/* ------------------------------------------------------------------ upload (compress on the phone) */
const sharePage = (id, n) =>
  '<!DOCTYPE html><meta charset="utf-8"><title>iPhone 5c</title>' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<meta property="og:title" content="iPhone 5c"><meta property="og:type" content="website">' +
  `<meta property="og:image" content="${BASE}photos/${enc(n)}">` +
  '<meta name="twitter:card" content="summary_large_image">' +
  `<meta http-equiv="refresh" content="0;url=../#${enc(id)}">` +
  `<body style="background:#000"><script>location.replace("../#${enc(id)}")</script>`;

const toBlob = (c, q) => new Promise(r => c.toBlob(r, 'image/jpeg', q));
const toB64 = blob => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result.split(',')[1]); f.onerror = rej; f.readAsDataURL(blob); });

async function decode(file) {
  try { return await createImageBitmap(file, {imageOrientation: 'from-image'}); } catch {}
  return new Promise((res, rej) => {
    const im = new Image(), u = URL.createObjectURL(file);
    im.onload = () => { URL.revokeObjectURL(u); res(im); };
    im.onerror = () => rej(Error('unsupported image'));
    im.src = u;
  });
}

async function compress(file) {
  const bm = await decode(file), sw = bm.width, sh = bm.height;
  const k = Math.min(1, FULL_MAX / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', {alpha: false});
  x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  x.imageSmoothingQuality = 'high';
  x.drawImage(bm, 0, 0, w, h);
  const full = await toBlob(c, FULL_Q);
  const t = document.createElement('canvas'); t.width = t.height = THUMB_PX;
  const tx = t.getContext('2d', {alpha: false});
  const sq = Math.min(sw, sh);
  tx.imageSmoothingQuality = 'high';
  tx.drawImage(bm, (sw - sq) / 2, (sh - sq) / 2, sq, sq, 0, 0, THUMB_PX, THUMB_PX);
  const thumb = await toBlob(t, THUMB_Q);
  if (bm.close) bm.close();
  c.width = c.height = t.width = t.height = 0;                // free canvas memory (iOS is stingy)
  if (!full || !thumb) throw Error('compress failed');
  return {full, thumb, w, h};
}

btnUpload.onclick = () => requireAdmin(() => photoInput.click());

photoInput.onchange = async () => {
  const files = [...photoInput.files].filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
  photoInput.value = '';
  if (!files.length) return;
  btnUpload.disabled = true;
  try {
    let done = 0, before = 0, after = 0;
    const res = await pool(files, 2, async f => {
      try { const r = await compress(f); before += f.size; after += r.full.size + r.thumb.size; return {...r, name: f.name}; }
      catch (e) { console.warn('skipped', f.name, e); return null; }
      finally { status(`Compressing ${++done}/${files.length}…`, (done / files.length) * 0.3); }
    });
    const ok = res.filter(Boolean);
    if (!ok.length) throw Error('No usable photos');
    const taken = new Set([...raw.map(e => stem(e.n)), ...Object.keys(local)]);
    const adds = [], entries = [];
    for (const r of ok) {
      const base = (r.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_') || 'photo').slice(0, 40);
      let id; do { id = `${base}-${Math.random().toString(36).slice(2, 6)}`; } while (taken.has(id));
      taken.add(id);
      const n = id + '.jpg';
      adds.push({path: `photos/${n}`, b64: await toB64(r.full)}, {path: `thumbs/${id}.jpg`, b64: await toB64(r.thumb)}, {path: `s/${id}.html`, text: sharePage(id, n)});
      entries.push({n, w: r.w, h: r.h});
      local[id] = {full: URL.createObjectURL(r.full), thumb: URL.createObjectURL(r.thumb)};
    }
    status(`Uploading ${formatBytes(after)} (was ${formatBytes(before)})…`, 0.35);
    let sent = 0;
    const idset = new Set(entries.map(e => stem(e.n)));
    await commitChanges({
      files: adds, message: `Add ${entries.length} photo${entries.length === 1 ? '' : 's'}`,
      onBlob: () => status(`Uploading ${formatBytes(after)} (was ${formatBytes(before)})…`, 0.35 + 0.55 * (++sent / (adds.length + 1))),
      mutate: cur => [...entries.slice().reverse(), ...cur.filter(e => !idset.has(stem(e.n)))]
    });
    pending.unshift(...entries.slice().reverse());
    setPhotos(raw.filter(e => !pending.includes(e)));
    scrollBottom();
    statusDone(`Done — ${entries.length} uploaded`);
  } catch (e) {
    console.error(e);
    statusDone(`Upload failed: ${e.message}`);
  }
  btnUpload.disabled = false;
};
const formatBytes = b => b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`;

/* ------------------------------------------------------------------ select + delete (admin) */
function enterSelect() {
  selecting = true; selected.clear();
  document.body.classList.add('selecting');
  btnSelect.textContent = 'Cancel'; btnUpload.style.visibility = 'hidden';
  $('selbar').classList.remove('hidden');
  updateSel();
}
function exitSelect() {
  selecting = false; selected.clear();
  document.body.classList.remove('selecting');
  grid.querySelectorAll('.on').forEach(c => c.classList.remove('on'));
  btnSelect.textContent = 'Select'; btnUpload.style.visibility = '';
  $('selbar').classList.add('hidden');
  status('Camera Roll', null);
}
function toggleSelect(i, cell) {
  const id = list[i].id;
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  cell.classList.toggle('on', selected.has(id));
  updateSel();
}
function updateSel() {
  const n = selected.size;
  navTitle.textContent = n ? `${n} Photo${n === 1 ? '' : 's'} Selected` : 'Select Items';
  $('selDelete').disabled = !n;
}
btnSelect.onclick = () => { if (selecting) exitSelect(); else requireAdmin(enterSelect); };
$('selDelete').onclick = () => confirmDelete(list.filter(p => selected.has(p.id)));

async function confirmDelete(ps) {
  if (!ps.length) return;
  const n = ps.length;
  const ok = await confirmSheet('This will permanently delete from the website for everyone.', n === 1 ? 'Delete Photo' : `Delete ${n} Photos`);
  if (!ok) return;
  toast('Deleting…', 0);
  try {
    const ids = new Set(ps.map(p => p.id));
    const removes = ps.flatMap(p => [`photos/${p.n}`, `thumbs/${p.id}.jpg`, `s/${p.id}.html`]);
    await commitChanges({removes, message: `Delete ${n} photo${n === 1 ? '' : 's'}`, mutate: cur => cur.filter(e => !ids.has(stem(e.n)))});
    ids.forEach(id => deleted.add(id));
    for (let i = pending.length - 1; i >= 0; i--) if (ids.has(stem(pending[i].n))) pending.splice(i, 1);
    const keep = V.i;
    const wasViewing = V.open;
    selected.clear();
    raw = raw.filter(e => !ids.has(stem(e.n)));
    try { localStorage.setItem(MANIFEST_KEY, JSON.stringify(raw)); } catch {}
    photos = raw.map(mk);
    render();
    if (selecting) exitSelect();
    if (wasViewing && list.length) showAt(Math.min(keep, list.length - 1));
    toast(n === 1 ? 'Photo Deleted' : `${n} Photos Deleted`);
  } catch (e) { console.error(e); toast(`Delete failed: ${e.message}`, 3500); }
}

/* ------------------------------------------------------------------ boot */
history.scrollRestoration = 'manual';
updateCols(); refreshAdmin();
loadPhotos();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
