'use strict';
/* iPhone 5c Photos — static site, GitHub is the backend. */

const REPO = 'mrkritor-ui/IPHONE5C', BRANCH = 'main', API = 'https://api.github.com';
const TOKEN_KEY = 'iphone5c_github_token_v2', MANIFEST_KEY = 'iphone5c_manifest_v6';
const PIN_HASH = '4767a6daa6f6894e19d3d467fddefde630b7571bfbf736e4eff83fa06fbd0f59';          // sha256('iphone5c:' + pin) - the PIN itself is not in the source
const SELECT_NEEDS_ADMIN = false;       // true = only the admin can even enter Select mode (Save + Delete)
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
const TOMB_KEY = 'iphone5c_deleted_v1';
function tombs() {                                // {id: time} of photos deleted from this device; kept 30 min or until the server agrees
  let t = {};
  try { t = JSON.parse(localStorage.getItem(TOMB_KEY) || '{}'); } catch {}
  const now = Date.now(); let changed = false;
  for (const k in t) if (now - t[k] > 30 * 60000) { delete t[k]; changed = true; }
  if (changed) try { localStorage.setItem(TOMB_KEY, JSON.stringify(t)); } catch {}
  return t;
}
function saveTombs(t) { try { localStorage.setItem(TOMB_KEY, JSON.stringify(t)); } catch {} }
let lastLoad = 0;

function mk(e) {
  const n = typeof e === 'string' ? e : e.n, id = stem(n), l = local[id];
  return {n, id, w: e.w || 0, h: e.h || 0,
          full: l ? l.full : `photos/${enc(n)}`, thumb: l ? l.thumb : `thumbs/${enc(id)}.jpg`};
}

function setPhotos(entries, first) {
  const norm = entries.map(e => typeof e === 'string' ? {n: e} : e);
  const ids = new Set(norm.map(e => stem(e.n)));
  for (let i = pending.length - 1; i >= 0; i--) if (ids.has(stem(pending[i].n))) pending.splice(i, 1);
  const dead = tombs();
  raw = [...pending, ...norm].filter(e => !dead[stem(e.n)]);
  const next = raw.map(mk);
  const same = next.length === photos.length && next.every((p, i) => p.id === photos[i].id && p.w === photos[i].w);
  photos = next;
  if (same && !first) return;
  render();
  if (first) scrollBottom();
  updateScrub();
  if (!hashDone) openFromHash();
}

async function loadPhotos(first = true) {
  let cached = null;
  if (first) {
    try { cached = JSON.parse(localStorage.getItem(MANIFEST_KEY)); } catch {}
    if (Array.isArray(cached)) setPhotos(cached, true);            // instant paint from last visit
  }
  lastLoad = Date.now();
  const asList = t => { try { const j = JSON.parse(t); return Array.isArray(j) ? j : null; } catch { return null; } };
  let j = null;
  if (getToken()) {                                                 // admin device: ask GitHub directly, so a just-made change shows instantly
    try {
      const r = await fetch(`${API}/repos/${REPO}/contents/photos/photos.json?ref=${BRANCH}`, {headers: ghHeaders(null, {Accept: 'application/vnd.github.raw+json'}), cache: 'no-store'});
      if (r.ok) j = asList(await r.text());
    } catch {}
  }
  if (!j) {                                                         // everyone else (or GitHub unreachable / odd answer): the published site
    try { j = asList(await ((first && window.__manifest) || fetch(`photos/photos.json?t=${Date.now()}`, {cache: 'no-store'}).then(r => r.ok ? r.text() : null))); } catch {}
    if (!j && first && window.__manifest === null) { try { const r = await fetch(`photos/photos.json?t=${Date.now()}`, {cache: 'no-store'}); if (r.ok) j = asList(await r.text()); } catch {} }
  }
  window.__manifest = null;
  if (j) {
    const nameOf = e => stem(typeof e === 'string' ? e : e.n);
    const dead = tombs(), live = new Set(j.map(nameOf));
    let t = false; for (const id in dead) if (!live.has(id)) { delete dead[id]; t = true; }     // server no longer lists it: tombstone served its purpose
    if (t) saveTombs(dead);
    try { localStorage.setItem(MANIFEST_KEY, JSON.stringify(j.filter(e => !dead[nameOf(e)]))); } catch {}
    setPhotos(j, first && !Array.isArray(cached));
  } else if (first && !Array.isArray(cached)) setPhotos([], true);
  if (first) hashDone = true;
}
addEventListener('pageshow', e => { if (e.persisted && !busyUploading) loadPhotos(false); });   // iOS restoring the page from memory
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !busyUploading && Date.now() - lastLoad > 20000) loadPhotos(false); });

/* hard refresh: forget every cache on this device and reload */
async function hardRefresh() {
  toast('Refreshing…', 0);
  try {
    for (const k of await caches.keys()) await caches.delete(k);
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map(r => r.unregister()));
  } catch {}
  try { localStorage.removeItem(MANIFEST_KEY); } catch {}
  location.reload();
}

/* ------------------------------------------------------------------ grid */
let selecting = false;
const selected = new Set();

function scrollBottom() { scrollTo(0, document.documentElement.scrollHeight); }

let cells = new Map();   // photo id -> cell element (kept between renders so loaded thumbs never flash)
const io = new IntersectionObserver(es => {
  for (const e of es) {
    if (!e.isIntersecting) continue;
    const im = e.target.firstChild;
    if (!im.getAttribute('src')) im.src = im.dataset.src;
    io.unobserve(e.target);
  }
}, {rootMargin: '1400px 0px'});

function makeCell(p, eager) {
  const c = document.createElement('div');
  c.className = 'cell';
  const im = new Image();
  im.decoding = 'async'; im.alt = ''; im.draggable = false;
  im.dataset.src = p.thumb;
  im.onload = () => im.classList.add('ld');
  im.onerror = () => {
    if (!im.dataset.fb) { im.dataset.fb = 1; im.src = p.full; }
    else if (!im.dataset.retry) { im.dataset.retry = 1; setTimeout(() => { im.src = p.thumb + '?r=' + Date.now(); }, 25000); }   // site still deploying: try again shortly
  };
  c.append(im, Object.assign(document.createElement('span'), {className: 'chk'}));
  c._thumb = p.thumb;
  if (eager) im.src = p.thumb; else io.observe(c);
  return c;
}

function render() {
  list = photos.slice().reverse();
  const frag = document.createDocumentFragment(), next = new Map();
  list.forEach((p, i) => {
    let c = cells.get(p.id);
    if (!c || c._thumb !== p.thumb) c = makeCell(p, i >= list.length - 24);
    c.dataset.i = i;
    c.classList.toggle('on', selected.has(p.id));
    next.set(p.id, c); frag.append(c);
  });
  cells = next;
  grid.replaceChildren(frag);
  const n = list.length;
  $('count').textContent = n ? `${n} Photo${n === 1 ? '' : 's'}` : '';
  $('empty').classList.toggle('hidden', n !== 0);
  stripFor = null;
  if (V.open) { V.i = clamp(V.i, 0, Math.max(0, n - 1)); if (!n) closeViewer(); else showAt(V.i); }
}

grid.addEventListener('click', e => {
  if (selecting) return;                         // selection is handled by the pointer handlers below
  const c = e.target.closest('.cell');
  if (c) openViewer(+c.dataset.i);
});

/* --- density: pinch the grid to see more / fewer photos (like modern iOS Photos) --- */
const LEVELS = [2, 3, 4, 6, 8, 12], LV_KEY = 'iphone5c_lv';
let lv = clamp(+localStorage.getItem(LV_KEY) || 2, 0, LEVELS.length - 1);       // default: 4 across, like the 5c
const wideMul = () => Math.max(1, Math.round(innerWidth / 430));
const colsFor = l => LEVELS[l] * wideMul();
function applyCols() {
  grid.style.setProperty('--cols', colsFor(lv));
  grid.classList.toggle('tiny', lv >= 4);
}
/* switch level, keeping the photo under (cx,cy) where it was */
function changeLevel(nl, cx, cy) {
  nl = clamp(nl, 0, LEVELS.length - 1);
  if (nl === lv) return;
  const c0 = cellAt(cx, cy), rc = c0 && c0.getBoundingClientRect(), frac = rc ? (cy - rc.top) / rc.height : 0;
  lv = nl; try { localStorage.setItem(LV_KEY, lv); } catch {}
  applyCols();
  if (c0) { const r = c0.getBoundingClientRect(); scrollBy(0, r.top + r.height * frac - cy); }
  updateScrub();
}
const gp = new Map();
let pz = null;
grid.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse') return;
  gp.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (gp.size === 2 && !(pz && pz.busy)) {
    ds = null;
    const [a, b] = [...gp.values()], cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const c0 = cellAt(cx, cy), rc = c0 && c0.getBoundingClientRect();
    pz = {d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx, cy, lv0: lv, k: 1, anchor: c0, frac: rc ? (cy - rc.top) / rc.height : 0, busy: false};
    grid.style.transformOrigin = `${cx}px ${cy + scrollY}px`;
    grid.style.willChange = 'transform';
  }
});
grid.addEventListener('pointermove', e => {
  if (!gp.has(e.pointerId)) return;
  gp.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (!pz || pz.busy || gp.size < 2) return;
  const [a, b] = [...gp.values()];
  pz.k = clamp(Math.hypot(a.x - b.x, a.y - b.y) / pz.d0, 0.35, 3);
  if (!pz.raf) pz.raf = requestAnimationFrame(() => { if (pz) { pz.raf = 0; grid.style.transform = `scale(${pz.k})`; } });
});
function endPinch(e) {
  gp.delete(e.pointerId);
  if (!pz || pz.busy || gp.size >= 2) return;
  const p = pz; p.busy = true;
  const target = colsFor(p.lv0) / p.k;                    // pinch out (k>1) => fewer, bigger photos
  let best = 0;
  LEVELS.forEach((_, i) => { if (Math.abs(colsFor(i) - target) < Math.abs(colsFor(best) - target)) best = i; });
  const r = colsFor(p.lv0) / colsFor(best);               // the scale that already looks like the new layout
  grid.style.transition = 'transform .17s cubic-bezier(.2,.8,.2,1)';
  grid.style.transform = `scale(${r})`;
  setTimeout(() => {
    grid.style.transition = grid.style.transform = grid.style.willChange = grid.style.transformOrigin = '';
    lv = best; try { localStorage.setItem(LV_KEY, lv); } catch {}
    applyCols();
    if (p.anchor && p.anchor.isConnected) { const rc = p.anchor.getBoundingClientRect(); scrollBy(0, rc.top + rc.height * p.frac - p.cy); }
    pz = null; updateScrub();
  }, 180);
}
grid.addEventListener('pointerup', endPinch);
grid.addEventListener('pointercancel', endPinch);
grid.addEventListener('wheel', e => {                     // trackpad pinch / ctrl+scroll on a computer
  if (!e.ctrlKey) return;
  e.preventDefault();
  grid._acc = (grid._acc || 0) + e.deltaY;
  if (Math.abs(grid._acc) > 30) { changeLevel(lv + (grid._acc > 0 ? 1 : -1), e.clientX, e.clientY); grid._acc = 0; }
}, {passive: false});

/* --- select: tap to toggle, drag across photos to select a range (mouse, or sideways swipe on touch) --- */
let ds = null, dragRaf = 0;
const cellAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest ? el.closest('.cell') : null; };
function paintRange(lo, hi) {
  for (let k = lo; k <= hi; k++) { const c = grid.children[k]; if (c) c.classList.toggle('on', selected.has(list[k].id)); }
}
function dragTo(i) {
  const lo = Math.min(ds.a, i), hi = Math.max(ds.a, i);
  selected.clear(); ds.snap.forEach(id => selected.add(id));
  for (let k = lo; k <= hi; k++) ds.add ? selected.add(list[k].id) : selected.delete(list[k].id);
  paintRange(Math.min(lo, ds.lo), Math.max(hi, ds.hi)); ds.lo = lo; ds.hi = hi; ds.cur = i;
  updateSel();
}
function dragLoop() {                            // auto-scroll when the finger/cursor nears the top or bottom edge
  if (!ds || !ds.drag) { dragRaf = 0; return; }
  const top = 44 + 40, bot = innerHeight - 70;
  if (ds.y2 < top) scrollBy(0, -Math.min(22, (top - ds.y2) / 3 + 4));
  else if (ds.y2 > bot) scrollBy(0, Math.min(22, (ds.y2 - bot) / 3 + 4));
  const c = cellAt(ds.x2, clamp(ds.y2, 60, innerHeight - 60));
  if (c && +c.dataset.i !== ds.cur) dragTo(+c.dataset.i);
  dragRaf = requestAnimationFrame(dragLoop);
}
grid.addEventListener('pointerdown', e => {
  if (!selecting || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const c = e.target.closest('.cell');
  if (!c) return;
  const i = +c.dataset.i;
  ds = {id: e.pointerId, a: i, cur: i, lo: i, hi: i, x: e.clientX, y: e.clientY, x2: e.clientX, y2: e.clientY, drag: false,
        snap: new Set(selected), add: !selected.has(list[i].id), touch: e.pointerType !== 'mouse'};
});
grid.addEventListener('pointermove', e => {
  if (!ds || e.pointerId !== ds.id) return;
  ds.x2 = e.clientX; ds.y2 = e.clientY;
  if (!ds.drag) {
    const dx = e.clientX - ds.x, dy = e.clientY - ds.y;
    if (Math.hypot(dx, dy) < 8) return;
    if (ds.touch && Math.abs(dy) > Math.abs(dx)) { ds = null; return; }     // up/down on touch = normal scroll
    ds.drag = true;
    try { grid.setPointerCapture(e.pointerId); } catch {}
    dragTo(ds.a);
    if (!dragRaf) dragRaf = requestAnimationFrame(dragLoop);
  }
  const c = cellAt(e.clientX, e.clientY);
  if (c && +c.dataset.i !== ds.cur) dragTo(+c.dataset.i);
});
function endDrag(e) {
  if (!ds || e.pointerId !== ds.id) return;
  const d = ds; ds = null;
  if (e.type === 'pointercancel') {              // browser took over (scrolling): undo a half-made drag
    if (d.drag) { selected.clear(); d.snap.forEach(id => selected.add(id)); paintRange(d.lo, d.hi); updateSel(); }
    return;
  }
  if (!d.drag) {                                  // plain tap
    const id = list[d.a].id;
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    paintRange(d.a, d.a); updateSel();
  }
}
grid.addEventListener('pointerup', endDrag);
grid.addEventListener('pointercancel', endDrag);

/* --- fast scroll: drag the handle on the right edge, or jump straight to the newest photos --- */
const scrubEl = $('scrub'), handle = $('scrubHandle'), bubble = $('scrubBubble'), toLatest = $('toLatest');
const S_TOP = 62, S_BOT = 40, S_H = 48;
let scrubHide = 0, scrubDrag = false, scrubRaf = 0;
const maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
function updateScrub() {
  if (typeof V !== 'undefined' && V.open) return;
  const max = maxScroll(), frac = max ? clamp(scrollY / max, 0, 1) : 0;
  handle.style.transform = `translateY(${S_TOP + frac * (innerHeight - S_TOP - S_BOT - S_H)}px)`;
  const first = grid.children[0];
  if (first && list.length) {
    const rowH = first.getBoundingClientRect().height + 2, cols = colsFor(lv);
    const row = Math.max(0, Math.floor((scrollY + innerHeight * 0.45 - 46) / rowH));
    bubble.textContent = `${Math.min(list.length, row * cols + 1)} / ${list.length}`;
  }
  toLatest.classList.toggle('hidden', max - scrollY < innerHeight * 1.2);
}
addEventListener('scroll', () => {
  if (!scrubRaf) scrubRaf = requestAnimationFrame(() => { scrubRaf = 0; updateScrub(); });
  scrubEl.classList.add('show');
  clearTimeout(scrubHide);
  scrubHide = setTimeout(() => { if (!scrubDrag) scrubEl.classList.remove('show'); }, 1300);
}, {passive: true});
const scrubTo2 = y => scrollTo(0, clamp((y - S_TOP - S_H / 2) / (innerHeight - S_TOP - S_BOT - S_H), 0, 1) * maxScroll());
handle.addEventListener('pointerdown', e => {
  scrubDrag = true; scrubEl.classList.add('drag', 'show');
  handle.setPointerCapture(e.pointerId); e.preventDefault();
});
handle.addEventListener('pointermove', e => { if (scrubDrag) scrubTo2(e.clientY); });
const endScrub = () => { scrubDrag = false; scrubEl.classList.remove('drag'); clearTimeout(scrubHide); scrubHide = setTimeout(() => scrubEl.classList.remove('show'), 1300); };
handle.addEventListener('pointerup', endScrub);
handle.addEventListener('pointercancel', endScrub);
toLatest.onclick = () => scrollTo(0, maxScroll());

/* ------------------------------------------------------------------ viewer */
const V = {open: false, i: 0, x: 0, W: 0, H: 0, busy: false, closing: false};
const Z = {s: 1, x: 0, y: 0};
let pushed = false, stripFor = null;

const slides = [0, 1, 2].map(() => {
  const s = document.createElement('div');
  s.className = 'slide';
  s.innerHTML = '<div class="zw"></div>';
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
  el._load = null;
  const p = list[idx];
  if (!p) { el.style.visibility = 'hidden'; el._id = null; return; }
  el.style.visibility = '';
  const zw = zwOf(el), [w, h] = fit(p);
  zw.style.width = w + 'px'; zw.style.height = h + 'px';
  zw.style.transition = 'none'; zw.style.transform = '';
  if (el._id !== p.id) {
    // brand-new <img> elements every time: an <img> whose src changes keeps painting its OLD picture until the new one loads
    el._id = p.id;
    const ph = new Image(), fu = new Image();
    ph.className = 'ph'; fu.className = 'full';
    ph.alt = fu.alt = ''; ph.draggable = fu.draggable = false; ph.decoding = fu.decoding = 'async';
    ph.onerror = () => { if (!ph._fb) { ph._fb = 1; ph.src = p.full; } };
    ph.src = p.thumb;
    zw.replaceChildren(ph, fu);
    el._ph = ph; el._fu = fu;
  }
  const fu = el._fu;
  const load = () => {
    if (fu._started) return;
    fu._started = true;
    fu.onload = () => {
      const show = () => { if (el._id === p.id) { fu.classList.add('ld'); if (el === slides[1]) loadNeighbours(); } };
      fu.decode ? fu.decode().then(show, show) : show();
    };
    fu.src = p.full;
  };
  el._load = load;
  if (loadFull) { if (delay) el._t = setTimeout(load, delay); else load(); }
}

function loadNeighbours() { slides[0]._load && slides[0]._load(); slides[2]._load && slides[2]._load(); }

let layoutRaf = 0, zRaf = 0;
function scheduleLayout() { if (!layoutRaf) layoutRaf = requestAnimationFrame(() => { layoutRaf = 0; layout(); }); }
function scheduleZ() { if (!zRaf) zRaf = requestAnimationFrame(() => { zRaf = 0; applyZ(false); }); }
function layout() {
  slides.forEach((s, k) => { s.style.transform = `translate3d(${(k - 1) * V.W + V.x}px,0,0)`; });
}
function setAnim(on) { slides.forEach(s => s.classList.toggle('anim', on)); }

let glideRaf = 0;
const stopGlide = () => { cancelAnimationFrame(glideRaf); glideRaf = 0; };
function resetZoom() { stopGlide(); Z.s = 1; Z.x = 0; Z.y = 0; applyZ(false); }
const elastic = s => s < 1 ? Math.max(0.55, 1 - (1 - s) * 0.5) : s > 5 ? 5 + (s - 5) * 0.25 : s;
const rubber = (v, m) => v > m ? m + (v - m) * 0.35 : v < -m ? -m + (v + m) * 0.35 : v;
function bounds() {
  const [w, h] = fit(list[V.i] || {});
  return {mx: Math.max(0, (w * Z.s - V.W) / 2), my: Math.max(0, (h * Z.s - V.H) / 2)};
}
function glide(vx, vy) {                              // momentum after a pan, stops hard at the photo's edge
  stopGlide();
  let last = performance.now();
  const step = t => {
    const dt = Math.min(32, t - last); last = t;
    const f = Math.pow(0.94, dt / 16); vx *= f; vy *= f;
    const {mx, my} = bounds();
    Z.x += vx * dt; Z.y += vy * dt;
    if (Z.x > mx) { Z.x = mx; vx = 0; } else if (Z.x < -mx) { Z.x = -mx; vx = 0; }
    if (Z.y > my) { Z.y = my; vy = 0; } else if (Z.y < -my) { Z.y = -my; vy = 0; }
    applyZ(false);
    glideRaf = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
  };
  glideRaf = requestAnimationFrame(step);
}
function applyZ(anim) {
  const zw = zwOf(slides[1]);
  zw.style.transition = anim ? 'transform .32s cubic-bezier(.2,.9,.25,1)' : 'none';
  zw.style.transform = Z.s === 1 && !Z.x && !Z.y ? '' : `translate3d(${Z.x}px,${Z.y}px,0) scale(${Z.s})`;
}
function clampZ() {
  const {mx, my} = bounds();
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
  const fu = slides[1]._fu;
  if (fu && fu.classList.contains('ld')) loadNeighbours();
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

async function openViewer(i, noPush) {
  if (V.open || !list[i]) return;
  const rect = grid.children[i] && grid.children[i].getBoundingClientRect();
  V.open = true; V.closing = false;
  viewer.style.visibility = 'hidden';
  viewer.classList.remove('hidden', 'nochrome');
  V.W = viewer.clientWidth; V.H = viewer.clientHeight;
  document.documentElement.style.overflow = 'hidden';
  showAt(i);
  const id = list[i].id;
  if (!noPush && location.hash !== '#' + enc(id)) { history.pushState(null, '', '#' + enc(id)); pushed = true; }
  const from = flipFrame(rect, list[i]);
  const ph0 = slides[1]._ph;
  if (ph0 && ph0.decode) { try { await Promise.race([ph0.decode(), sleep(160)]); } catch {} }
  if (!V.open) return;
  viewer.style.visibility = '';
  setTimeout(() => { if (V.open && !V.closing) document.body.classList.add('viewing'); }, 340);   // nothing of the grid peeks through once open
  viewer.animate({backgroundColor: ['rgba(0,0,0,0)', '#000']}, {duration: 280, easing: 'ease-out'});
  viewer.querySelectorAll('.vtop,.vbottom').forEach(b => b.animate({opacity: [0, 1]}, {duration: 280}));
  if (from) zwOf(slides[1]).animate([from, {transform: 'none', clipPath: 'inset(0px 0px 0px 0px)'}], {duration: 320, easing: EASE});
  else zwOf(slides[1]).animate({opacity: [0, 1]}, {duration: 200});
}

function closeViewer(fromPop) {
  if (!V.open || V.closing) return;
  V.closing = true;
  document.body.classList.remove('viewing');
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
  stopGlide();
  pager.setPointerCapture(e.pointerId);
  pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
  startG(false);
});

pager.addEventListener('pointermove', e => {
  if (!pts.has(e.pointerId) || !g) return;
  pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
  const a = [...pts.values()], c = centroid(a), now = performance.now();
  if (g.mode === 'pinch' && a.length > 1) {
    const s = elastic(g.zs * dist(a) / g.d0);
    const ux = (g.sx - V.W / 2 - g.zx) / g.zs, uy = (g.sy - V.H / 2 - g.zy) / g.zs;
    Z.s = s; Z.x = (c.x - V.W / 2) - ux * s; Z.y = (c.y - V.H / 2) - uy * s;
    scheduleZ();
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
    V.x = nx; scheduleLayout();
  } else if (g.mode === 'pan') {
    const {mx, my} = bounds();
    Z.x = rubber(g.zx + dx, mx); Z.y = rubber(g.zy + dy, my); scheduleZ();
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
    case 'pinch': case 'pan': {
      if (Z.s < 1.03) { Z.s = 1; Z.x = 0; Z.y = 0; }
      Z.s = Math.min(Z.s, 5);
      const {mx, my} = bounds();
      const out = Math.abs(Z.x) > mx + 1 || Math.abs(Z.y) > my + 1 || Math.abs(Z.s - Math.min(Z.s, 5)) > 0;
      if (prev.mode === 'pan' && !out && Z.s > 1 && Math.hypot(prev.vx, prev.vy) > 0.12) glide(prev.vx, prev.vy);
      else { clampZ(); applyZ(true); }
      break;
    }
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
    else {                                            // zoom to fill the screen (or 2.5x), around the tapped point
      const [w, h] = fit(list[V.i]), fill = Math.max(V.W / w, V.H / h);
      Z.s = fill > 1.15 ? Math.min(fill, 4) : 2.5;
      Z.x = (x - V.W / 2) * (1 - Z.s); Z.y = (y - V.H / 2) * (1 - Z.s); clampZ();
    }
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
  clampZ(); scheduleZ();
}, {passive: false});

document.addEventListener('keydown', e => {
  if (!V.open) {
    if (e.key === '-' || e.key === '_') changeLevel(lv + 1, innerWidth / 2, innerHeight / 2);
    else if (e.key === '=' || e.key === '+') changeLevel(lv - 1, innerWidth / 2, innerHeight / 2);
    return;
  }
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowLeft') go(-1);
  else if (e.key === 'ArrowRight') go(1);
});
addEventListener('resize', () => {
  applyCols();
  if (!V.open) return;
  const W = viewer.clientWidth, H = viewer.clientHeight;
  if (W === V.W && H === V.H) return;
  const toolbarOnly = W === V.W && Math.abs(H - V.H) < 140;          // Safari's address bar collapsing, not a rotation
  V.W = W; V.H = H;
  if (toolbarOnly && Z.s > 1.01) { clampZ(); applyZ(false); layout(); } else showAt(V.i);
  updateScrub();
});

/* pinch should only ever zoom the PHOTO, never the whole page */
['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => e.preventDefault(), {passive: false}));
document.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, {passive: false});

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
  strip.scrollTo({left: i * PITCH, behavior: 'auto'});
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
function confirmSheet(title, label, onOk, neutral) {
  return new Promise(res => {
    const w = $('sheetWrap');
    $('sheetTitle').textContent = title; $('sheetOk').textContent = label;
    $('sheetOk').classList.toggle('destructive', !neutral);
    w.classList.remove('hidden');
    const end = v => { w.classList.add('hidden'); $('sheetOk').onclick = $('sheetCancel').onclick = w.onclick = null; res(v); };
    $('sheetOk').onclick = () => { if (onOk) onOk(); end(true); };       // onOk runs synchronously inside the tap
    $('sheetCancel').onclick = () => end(false);
    w.onclick = e => { if (e.target === w) end(false); };
  });
}

/* ------------------------------------------------------------------ admin gate (PIN + token) */
let unlocked = sessionStorage.getItem('iphone5c_unlocked') === '1';
const pinModal = $('pinModal'), pinInput = $('pinInput'), pinStatus = $('pinStatus');
const tokenModal = $('tokenModal'), tokenInput = $('tokenInput'), tokenStatus = $('tokenStatus');

function refreshAdmin() { document.body.classList.toggle('admin', unlocked && !!getToken()); }
const sha256 = async t => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('');
let pinGood = false, pinFails = 0, pinLockUntil = 0;
pinInput.oninput = async () => {                // hash while typing, so the OK tap can stay synchronous (iOS needs that for the file picker)
  pinGood = false;
  const v = pinInput.value.trim();
  if (v.length === 4) pinGood = (await sha256('iphone5c:' + v)) === PIN_HASH;
};
function showPin(ok) {
  pinInput.value = ''; pinStatus.textContent = ''; pinGood = false;
  pinModal.classList.remove('hidden'); setTimeout(() => pinInput.focus(), 80);
  $('pinCancel').onclick = () => pinModal.classList.add('hidden');
  $('pinButton').onclick = () => {
    const wait = Math.ceil((pinLockUntil - Date.now()) / 1000);
    if (wait > 0) { pinStatus.textContent = `Too many tries. Wait ${wait}s.`; return; }
    if (!pinGood) {
      if (++pinFails >= 5) { pinFails = 0; pinLockUntil = Date.now() + 60000; pinStatus.textContent = 'Too many tries. Wait 60s.'; }
      else pinStatus.textContent = 'Wrong PIN.';
      pinInput.select(); return;
    }
    pinFails = 0;
    pinModal.classList.add('hidden');
    unlocked = true; sessionStorage.setItem('iphone5c_unlocked', '1');
    ok();                                   // run synchronously so the file picker still counts as a tap
  };
}
pinInput.onkeydown = e => { if (e.key === 'Enter') $('pinButton').click(); };

/* "admin" = knows the PIN AND holds a GitHub token that can really write to this repo (GitHub is the real gatekeeper) */
let adminVerified = false;
async function verifyAdmin() {
  if (adminVerified) return true;
  const r = await fetch(`${API}/repos/${REPO}`, {headers: ghHeaders()});
  if (!r.ok) return false;
  const j = await r.json();
  if (j.permissions && j.permissions.push === false) return false;     // token can only read
  return (adminVerified = true);
}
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
    const info = await r.json();
    if (info.permissions && info.permissions.push === false) throw Error('That token can only read. It needs “Contents: Read and write”.');
    localStorage.setItem(TOKEN_KEY, t); adminVerified = false; refreshAdmin();
    tokenStatus.textContent = 'Saved. Tap again to continue.';
    setTimeout(() => tokenModal.classList.add('hidden'), 900);
  } catch (e) { tokenStatus.textContent = e.message; }
  $('saveToken').disabled = false;
};
$('forceRefresh').onclick = hardRefresh;
$('setupAdmin').onclick = () => (unlocked ? showToken() : showPin(() => { refreshAdmin(); showToken(); }));

/* run cb (synchronously) once PIN is OK and a token exists */
function requireAdmin(cb) {
  const next = () => { refreshAdmin(); if (!getToken()) showToken('One-time setup: paste your GitHub token.'); else cb(); };
  if (unlocked) next(); else showPin(next);
}

/* ------------------------------------------------------------------ errors you can actually read */
const dbg = [];
const note = m => { dbg.push(`${new Date().toISOString().slice(11, 19)} ${m}`); if (dbg.length > 60) dbg.shift(); };
let busyUploading = false;
function showError(title, detail) {
  note(`ERROR ${title}: ${detail}`);
  $('errTitle').textContent = title;
  $('errMsg').textContent = detail;
  $('errModal').classList.remove('hidden');
}
$('errOk').onclick = () => $('errModal').classList.add('hidden');
$('errCopy').onclick = async () => {
  const text = `${navigator.userAgent}\n${dbg.join('\n')}`;
  try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { prompt('Copy this', text); }
};
addEventListener('error', e => { note(`window.onerror ${e.message}`); if (busyUploading) showError('Something went wrong', e.message || 'Unknown error'); });
addEventListener('unhandledrejection', e => { const m = (e.reason && e.reason.message) || String(e.reason); note(`unhandled ${m}`); if (busyUploading) showError('Something went wrong', m); });
addEventListener('beforeunload', e => { if (busyUploading) { e.preventDefault(); e.returnValue = ''; } });

/* ------------------------------------------------------------------ GitHub (one commit per batch) */
function ghHeaders(t, extra) {
  return {Accept: 'application/vnd.github+json', Authorization: `Bearer ${t || getToken()}`, 'X-GitHub-Api-Version': '2022-11-28', ...extra};
}
function friendly(status, msg) {
  if (status === 401) return 'GitHub rejected the token (expired or wrong). Open “Admin settings” at the bottom and paste a fresh one.';
  if (status === 403 || status === 404) return `The token can’t write to this repo (${status}). It needs “Contents: Read and write” on ${REPO}. ${msg}`;
  return `GitHub ${status}: ${msg}`;
}
let waitNote = null;                                       // set while uploading to show "waiting…" in the title
async function gh(path, method = 'GET', body) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(API + path, {method, headers: ghHeaders(null, body ? {'Content-Type': 'application/json'} : {}), body: body && JSON.stringify(body)});
    } catch (e) {                                          // flaky mobile network: retry quietly
      note(`${method} ${path} network error ${e.message}`);
      if (attempt < 4) { await sleep(1000 * 2 ** attempt); continue; }
      throw Error('No connection to GitHub — check your signal and try again.');
    }
    note(`${method} ${path.slice(0, 60)} -> ${r.status}`);
    if (r.ok) return r.json();
    let j = {}; try { j = await r.json(); } catch {}
    const msg = j.message || 'error';
    const retryAfter = +r.headers.get('retry-after') || 0;
    const limited = r.status === 429 || (r.status === 403 && (retryAfter || /rate limit|abuse|retry later/i.test(msg)));
    if (limited && attempt < 6) {                          // GitHub asked us to slow down: wait, then carry on
      const wait = clamp(retryAfter || 20 * (attempt + 1), 1, 90);
      for (let w = wait; w > 0; w--) { if (waitNote) waitNote(w); await sleep(1000); }
      continue;
    }
    if (r.status >= 500 && attempt < 3) { await sleep(1000 * (attempt + 1)); continue; }
    const err = Error(friendly(r.status, msg)); err.status = r.status; throw err;
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0;
  await Promise.all(Array.from({length: Math.min(n, items.length)}, async () => {
    while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

/* files: [{path, blob}|{path, text}], removes: [path], mutate(manifestEntries) -> entries.
   Only binary files need their own request (text goes inline in the tree), so a batch of N photos = N*2 + ~6 requests. */
async function commitChanges({files = [], removes = [], mutate, mutateHashes, message, onBlob}) {
  const entries = [];
  const bins = files.filter(f => f.blob);
  const shas = await pool(bins, 2, async f => {
    const r = await gh(`/repos/${REPO}/git/blobs`, 'POST', {content: await toB64(f.blob), encoding: 'base64'});
    if (onBlob) onBlob();
    return r.sha;
  });
  bins.forEach((f, i) => entries.push({path: f.path, mode: '100644', type: 'blob', sha: shas[i]}));
  files.filter(f => !f.blob).forEach(f => entries.push({path: f.path, mode: '100644', type: 'blob', content: f.text}));
  for (let attempt = 0; attempt < 5; attempt++) {
    const ref = await gh(`/repos/${REPO}/git/ref/heads/${BRANCH}`);
    const head = ref.object.sha;
    const commit = await gh(`/repos/${REPO}/git/commits/${head}`);
    const rm = [];
    if (removes.length) {
      const tree = await gh(`/repos/${REPO}/git/trees/${commit.tree.sha}?recursive=1`);
      const have = new Set(tree.tree.map(t => t.path));
      removes.forEach(p => have.has(p) && rm.push({path: p, mode: '100644', type: 'blob', sha: null}));
    }
    let cur = [];
    try {
      const mr = await fetch(`${API}/repos/${REPO}/contents/photos/photos.json?ref=${head}`, {headers: ghHeaders(null, {Accept: 'application/vnd.github.raw+json'})});
      if (mr.ok) cur = JSON.parse(await mr.text()).map(e => typeof e === 'string' ? {n: e} : e);
    } catch (e) { note(`manifest read failed ${e.message}`); }
    const next = mutate(cur).map(e => ({n: e.n, w: e.w || 0, h: e.h || 0}));
    const extra = [{path: 'photos/photos.json', mode: '100644', type: 'blob', content: JSON.stringify(next)}];
    if (mutateHashes) {
      let hc = {};
      try {
        const hr = await fetch(`${API}/repos/${REPO}/contents/photos/hashes.json?ref=${head}`, {headers: ghHeaders(null, {Accept: 'application/vnd.github.raw+json'})});
        if (hr.ok) hc = JSON.parse(await hr.text());
      } catch (e) { note(`hashes read failed ${e.message}`); }
      const hn = mutateHashes(hc), sorted = {};
      Object.keys(hn).sort().forEach(k => { sorted[k] = hn[k]; });
      extra.push({path: 'photos/hashes.json', mode: '100644', type: 'blob', content: JSON.stringify(sorted)});
    }
    const tree = await gh(`/repos/${REPO}/git/trees`, 'POST', {
      base_tree: commit.tree.sha,
      tree: [...entries, ...extra, ...rm]});
    const nc = await gh(`/repos/${REPO}/git/commits`, 'POST', {message, tree: tree.sha, parents: [head]});
    try { await gh(`/repos/${REPO}/git/refs/heads/${BRANCH}`, 'PATCH', {sha: nc.sha, force: false}); return next; }
    catch (e) { if (e.status !== 422 && e.status !== 409) throw e; note('branch moved, retrying'); await sleep(400 * (attempt + 1)); }   // someone else pushed
  }
  throw Error('GitHub kept changing under us — try again');
}

/* ------------------------------------------------------------------ upload (compress on the phone) */
const BATCH = 10;                       // photos per commit: bounds memory and keeps progress if something fails later
const sharePage = (id, n) =>
  '<!DOCTYPE html><meta charset="utf-8"><title>iPhone 5c</title>' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<meta property="og:title" content="iPhone 5c"><meta property="og:type" content="website">' +
  `<meta property="og:image" content="${BASE}photos/${enc(n)}">` +
  '<meta name="twitter:card" content="summary_large_image">' +
  `<meta http-equiv="refresh" content="0;url=../#${enc(id)}">` +
  `<body style="background:#000"><script>location.replace("../#${enc(id)}")</script>`;

const dataUrlToBlob = u => { const [h, b] = u.split(','), bin = atob(b), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], {type: h.match(/:(.*?);/)[1]}); };
const toBlob = (c, q) => new Promise(r => c.toBlob(b => r(b || dataUrlToBlob(c.toDataURL('image/jpeg', q))), 'image/jpeg', q));
const toB64 = blob => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result.split(',')[1]); f.onerror = () => rej(Error('could not read photo')); f.readAsDataURL(blob); });
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

/* "Looks like" fingerprint, for refusing duplicates. MUST match dhash() in scripts/build.py:
   luma -> area-average to 17x16 -> 256 bits, bit = (left - right) > 1. Survives resizing / re-compression. */
const DUP_CANDIDATE_BITS = 24;          // fingerprint distance under which two photos are only *candidates* for being the same picture
const DUP_PIXEL_MAD = 0.03;             // ...confirmed by comparing pixels: same photo ~0.015, even burst shots >= 0.06

/* The basic rule: a copy has the same TITLE as the photo that is already there ("IMG_0748 (1).jpg" == "IMG_0748-ab12.jpg").
   Extension, a " (1)" / " copy" tail and our own random "-ab12" id suffix are ignored. Only camera-style titles (IMG_0748) count:
   generic ones like "FullSizeRender" or "image" are shared by lots of different photos, those go by the picture check below. */
const titleKey = n => n.replace(/\.[^.]+$/, '').replace(/\s*(\(\d+\)|copy( \d+)?)\s*$/i, '').trim().toLowerCase();
const isCameraTitle = t => /\d{4}/.test(t);
const libraryTitles = ids => { const s = new Set(); for (const id of ids) { const t = titleKey(id); s.add(t); s.add(t.replace(/-[a-z0-9]{4}$/, '')); } return s; };
function dhash(cv) {
  const w = cv.width, h = cv.height, px = cv.getContext('2d').getImageData(0, 0, w, h).data;
  const xs = Array.from({length: 18}, (_, i) => Math.floor(i * w / 17)), ys = Array.from({length: 17}, (_, i) => Math.floor(i * h / 16));
  const g = new Array(17 * 16);
  for (let cy = 0; cy < 16; cy++) for (let cx = 0; cx < 17; cx++) {
    let sum = 0, n = 0;
    for (let y = ys[cy]; y < ys[cy + 1]; y++) {
      let o = (y * w + xs[cx]) * 4;
      for (let x = xs[cx]; x < xs[cx + 1]; x++, o += 4) { sum += (px[o] * 19595 + px[o + 1] * 38470 + px[o + 2] * 7471 + 32768) >> 16; n++; }
    }
    g[cy * 17 + cx] = Math.round(sum / n);
  }
  let hex = '';
  for (let y = 0; y < 16; y++) {
    let nib = 0, c = 0;
    for (let x = 0; x < 16; x++) { nib = (nib << 1) | (g[y * 17 + x] - g[y * 17 + x + 1] > 1 ? 1 : 0); if (++c === 4) { hex += nib.toString(16); nib = 0; c = 0; } }
  }
  return hex;
}
const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
function hamming(a, b) { let d = 0; for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)]; return d; }
/* 32x32 zero-mean/unit-variance luma of the (square) thumbnail: the pixel-level "same picture?" check */
const sigCv = document.createElement('canvas'); sigCv.width = sigCv.height = 32;
function sigOf(src) {
  const x = sigCv.getContext('2d', {willReadFrequently: true});
  x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, 32, 32);
  const d = x.getImageData(0, 0, 32, 32).data, g = new Float64Array(1024);
  let m = 0;
  for (let i = 0; i < 1024; i++) { g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114; m += g[i]; }
  m /= 1024;
  let v = 0; for (let i = 0; i < 1024; i++) v += (g[i] - m) ** 2;
  const sd = Math.sqrt(v / 1024) || 1;
  for (let i = 0; i < 1024; i++) g[i] = (g[i] - m) / sd;
  return g;
}
function sigDist(a, b) { let s = 0; for (let i = 0; i < 1024; i++) s += Math.abs(a[i] - b[i]); return s / 1024; }

const storedSigs = {};
async function storedSig(id) {                          // signature of a photo that is already in the library (its thumbnail)
  if (storedSigs[id]) return storedSigs[id];
  try {
    const url = local[id] ? local[id].thumb : `thumbs/${enc(id)}.jpg`;
    const r = await fetch(url);
    if (!r.ok) return null;
    return (storedSigs[id] = sigOf(await createImageBitmap(await r.blob())));
  } catch { return null; }
}
/* id of the photo this one duplicates (already in the library, or earlier in this same upload), else null */
async function findDuplicate(r, known, session) {
  for (const id in known) {
    const bits = hamming(r.hash, known[id]);
    if (bits > DUP_CANDIDATE_BITS) continue;
    const s = await storedSig(id);
    if (s ? sigDist(r.sig, s) <= DUP_PIXEL_MAD : bits <= 3) return id;
  }
  for (const o of session) if (hamming(r.hash, o.hash) <= DUP_CANDIDATE_BITS && sigDist(r.sig, o.sig) <= DUP_PIXEL_MAD) return o.id;
  return null;
}
async function fetchHashes() {                          // fresh copy from GitHub (other people may have uploaded meanwhile)
  try {
    const r = await fetch(`${API}/repos/${REPO}/contents/photos/hashes.json?ref=${BRANCH}`, {headers: ghHeaders(null, {Accept: 'application/vnd.github.raw+json'})});
    if (r.ok) return JSON.parse(await r.text());
    note(`hashes.json -> ${r.status}`);
  } catch (e) { note(`hashes.json failed ${e.message}`); }
  return {};
}

/* <img> applies the EXIF rotation everywhere; createImageBitmap is only the fallback */
async function decode(file) {
  const u = URL.createObjectURL(file), im = new Image();
  try {
    im.src = u;
    if (im.decode) await im.decode(); else await new Promise((res, rej) => { im.onload = res; im.onerror = rej; });
    if (!im.naturalWidth) throw Error('empty');
    return {src: im, w: im.naturalWidth, h: im.naturalHeight, free() { im.src = BLANK; URL.revokeObjectURL(u); }};
  } catch (e) {
    im.src = BLANK; URL.revokeObjectURL(u);
    let bm;                                                // huge photo (48MP) or odd format: let the browser shrink while decoding
    try { bm = await createImageBitmap(file, {resizeWidth: 2400, resizeQuality: 'medium'}); }
    catch { bm = await createImageBitmap(file); }
    return {src: bm, w: bm.width, h: bm.height, free() { bm.close && bm.close(); }};
  }
}

const cvFull = document.createElement('canvas'), cvThumb = document.createElement('canvas');
async function compress(file) {
  const d = await decode(file);
  try {
    const k = Math.min(1, FULL_MAX / Math.max(d.w, d.h));
    const w = Math.max(1, Math.round(d.w * k)), h = Math.max(1, Math.round(d.h * k));
    cvFull.width = w; cvFull.height = h;
    const x = cvFull.getContext('2d', {alpha: false});
    x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
    x.imageSmoothingQuality = 'high';
    x.drawImage(d.src, 0, 0, w, h);
    const hash = dhash(cvFull);
    const full = await toBlob(cvFull, FULL_Q);
    // thumb is cut from the already-small canvas (cheap, and no second decode of the huge original)
    const sq = Math.min(w, h);
    cvThumb.width = cvThumb.height = THUMB_PX;
    const tx = cvThumb.getContext('2d', {alpha: false});
    tx.imageSmoothingQuality = 'high';
    tx.drawImage(cvFull, (w - sq) / 2, (h - sq) / 2, sq, sq, 0, 0, THUMB_PX, THUMB_PX);
    const sig = sigOf(cvThumb);
    const thumb = await toBlob(cvThumb, THUMB_Q);
    if (!full || !full.size || !thumb || !thumb.size) throw Error('compression produced nothing');
    return {full, thumb, w, h, hash, sig};
  } finally {
    d.free();
    cvFull.width = cvFull.height = cvThumb.width = cvThumb.height = 1;   // release canvas memory (iOS is stingy)
  }
}

btnUpload.onclick = () => {
  if (selecting) {                                   // in select mode this button is "Select All"
    if (selected.size === list.length) selected.clear(); else list.forEach(p => selected.add(p.id));
    paintRange(0, list.length - 1); updateSel(); return;
  }
  requireAdmin(() => photoInput.click());
};

photoInput.onchange = async () => {
  const files = [...photoInput.files].filter(f => f.type.startsWith('image/') || /\.(heic|heif|jpe?g|png)$/i.test(f.name));
  photoInput.value = '';
  if (!files.length) return;
  btnUpload.disabled = true; btnSelect.disabled = true; busyUploading = true;
  let wake = null;
  try { wake = navigator.wakeLock && await navigator.wakeLock.request('screen'); } catch {}   // keep the screen on while uploading
  const total = files.length, skipped = [], dups = [], session = [];
  let uploaded = 0, before = 0, after = 0;
  let known = {};
  waitNote = s => status(`GitHub is busy — waiting ${s}s…`, null);
  note(`upload start: ${total} files`);
  try {
    status('Checking for duplicates…', 0.02);
    known = await fetchHashes();
    const titles = libraryTitles([...Object.keys(known), ...raw.map(e => stem(e.n)), ...Object.keys(local)]);
    for (let b = 0; b < total; b += BATCH) {
      const ok = [];
      for (const f of files.slice(b, b + BATCH)) {                      // one at a time: a 12MP decode is ~50MB
        status(`Compressing ${files.indexOf(f) + 1}/${total}…`, files.indexOf(f) / total * 0.4);
        const key = titleKey(f.name), byTitle = isCameraTitle(key);
        if (byTitle && titles.has(key)) { note(`duplicate title ${f.name}`); dups.push({name: f.name, of: key}); continue; }   // same title = a copy: no go
        try {
          const r = await compress(f);
          const twin = await findDuplicate(r, known, session);       // already in the Camera Roll (or picked twice)? ignore it
          if (twin) { note(`duplicate ${f.name} == ${twin}`); dups.push({name: f.name, of: twin}); continue; }
          session.push({id: '?', hash: r.hash, sig: r.sig, r});
          before += f.size; after += r.full.size + r.thumb.size; ok.push({...r, name: f.name});
          if (byTitle) titles.add(key);                                  // picked twice in one go ("IMG_0748" + "IMG_0748 (1)")
        }
        catch (e) { note(`skip ${f.name}: ${e.message}`); skipped.push({name: f.name, b}); }
      }
      if (!ok.length) continue;
      const taken = new Set([...raw.map(e => stem(e.n)), ...Object.keys(local)]);
      const adds = [], entries = [], locals = {}, newHashes = {};
      for (const r of ok) {
        const base = (r.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_') || 'photo').slice(0, 40);
        let id; do { id = `${base}-${Math.random().toString(36).slice(2, 6)}`; } while (taken.has(id));
        taken.add(id);
        const n = id + '.jpg';
        adds.push({path: `photos/${n}`, blob: r.full}, {path: `thumbs/${id}.jpg`, blob: r.thumb}, {path: `s/${id}.html`, text: sharePage(id, n)});
        entries.push({n, w: r.w, h: r.h});
        newHashes[id] = r.hash;
        const sess = session.find(x => x.r === r); if (sess) sess.id = id;
        locals[id] = {full: URL.createObjectURL(r.full), thumb: URL.createObjectURL(r.thumb)};
      }
      const idset = new Set(entries.map(e => stem(e.n)));
      let sent = 0; const nb = ok.length * 2;
      const label = `Uploading ${Math.min(b + BATCH, total)}/${total}…`;
      status(label, 0.4 + 0.6 * (b / total));
      await commitChanges({
        files: adds, message: `Add ${entries.length} photo${entries.length === 1 ? '' : 's'}`,
        onBlob: () => status(label, 0.4 + 0.6 * ((b + BATCH * (++sent / nb)) / total)),
        mutate: cur => [...entries.slice().reverse(), ...cur.filter(e => !idset.has(stem(e.n)))],
        mutateHashes: h => ({...h, ...newHashes})
      });
      Object.assign(local, locals); Object.assign(known, newHashes);
      pending.unshift(...entries.slice().reverse());
      setPhotos(raw.filter(e => !pending.includes(e)));          // show them right away from the local copies
      scrollBottom();
      uploaded += entries.length;
    }
    if (!uploaded && !dups.length) throw Error(`None of the ${total} photos could be read.`);
    statusDone(uploaded ? `Done — ${uploaded} uploaded` : 'Nothing new');
    if (uploaded) toast(`${formatBytes(before)} → ${formatBytes(after)}`, 2500);
    const notes = [];
    if (dups.length) notes.push(`${dups.length === total ? 'All' : dups.length} ${dups.length === 1 ? 'photo is' : 'photos are'} already in the Camera Roll, so ${dups.length === 1 ? 'it was' : 'they were'} ignored:\n${dups.slice(0, 12).map(d => `• ${d.name}`).join('\n')}${dups.length > 12 ? `\n…and ${dups.length - 12} more` : ''}`);
    if (skipped.length) notes.push(`Couldn’t read: ${skipped.map(s => s.name).join(', ')}`);
    if (notes.length) showError(uploaded ? 'Some photos were skipped' : 'Nothing new to upload', notes.join('\n\n'));
  } catch (e) {
    console.error(e);
    statusDone('Upload stopped');
    showError(uploaded ? `Stopped after ${uploaded} of ${total}` : 'Upload failed',
      `${e.message}${uploaded ? `\n\n${uploaded} photo${uploaded === 1 ? ' was' : 's were'} saved. Tap Upload to send the rest.` : ''}`);
  } finally {
    waitNote = null; busyUploading = false; btnUpload.disabled = false; btnSelect.disabled = false;
    try { wake && wake.release(); } catch {}
  }
};
const formatBytes = b => b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`;

/* ------------------------------------------------------------------ select + delete (admin) */
function enterSelect() {
  selecting = true; selected.clear();
  document.body.classList.add('selecting');
  btnSelect.textContent = 'Cancel';
  $('selbar').classList.remove('hidden');
  updateSel();
}
function exitSelect() {
  selecting = false; selected.clear();
  document.body.classList.remove('selecting');
  grid.querySelectorAll('.on').forEach(c => c.classList.remove('on'));
  btnSelect.textContent = 'Select'; btnUpload.textContent = 'Upload';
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
  $('selDelete').disabled = !n; $('selSave').disabled = !n;
  btnUpload.textContent = n && n === list.length ? 'Deselect All' : 'Select All';
}
btnSelect.onclick = () => { if (selecting) exitSelect(); else if (SELECT_NEEDS_ADMIN) requireAdmin(enterSelect); else enterSelect(); };
$('selDelete').onclick = () => confirmDelete(list.filter(p => selected.has(p.id)));
$('selSave').onclick = () => saveMany(list.filter(p => selected.has(p.id)));

/* ---- save many: iPhone share sheet ("Save N Images"), or one .zip on a computer ---- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = u8 => { let c = ~0; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
async function makeZip(files) {                     // "stored" zip: jpgs are already compressed, so no deflate needed
  const enc8 = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const data = new Uint8Array(await f.arrayBuffer()), name = enc8.encode(f.name), crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
    parts.push(lh.buffer, name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    central.push(ch.buffer, name);
    off += 30 + name.length + data.length;
  }
  const csize = central.reduce((n, p) => n + (p.byteLength || p.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, csize, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end.buffer], {type: 'application/zip'});
}
function download(blob, name) {
  const a = Object.assign(document.createElement('a'), {href: URL.createObjectURL(blob), download: name});
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function saveMany(ps) {
  if (!ps.length) return;
  if (ps.length > 150) { toast('Select up to 150 at a time', 2200); return; }
  try {
    const files = new Array(ps.length); let done = 0;
    await pool(ps, 4, async (p, i) => {
      const r = await fetch(p.full);
      if (!r.ok) throw Error(`couldn’t download ${p.n}`);
      files[i] = new File([await r.blob()], p.n, {type: 'image/jpeg'});
      toast(`Preparing ${++done}/${ps.length}…`, 0);
    });
    toast();
    const touch = matchMedia('(pointer:coarse)').matches;
    if (touch && navigator.canShare && navigator.canShare({files})) {
      try { await navigator.share({files}); exitSelect(); return; }
      catch (e) {
        if (e.name === 'AbortError') return;
        // the tap's permission can expire while preparing many photos: ask for one more tap
        await confirmSheet(`${ps.length} photo${ps.length === 1 ? '' : 's'} ready`, `Save ${ps.length} Photo${ps.length === 1 ? '' : 's'}`, () => navigator.share({files}).catch(() => {}), true);
        exitSelect(); return;
      }
    }
    if (files.length === 1) download(files[0], files[0].name);
    else download(await makeZip(files), `photos-${new Date().toISOString().slice(0, 10)}-${files.length}.zip`);
    toast(files.length === 1 ? 'Saved' : `Saved ${files.length} photos (.zip)`, 2200);
    exitSelect();
  } catch (e) { console.error(e); toast(); showError('Couldn’t save', e.message); }
}

async function evictFromCache(ps) {                    // drop the deleted photos from this device's image cache too
  try {
    const c = await caches.open('img-v1');
    await Promise.all(ps.flatMap(p => [c.delete(new URL(p.thumb, location.href).href), c.delete(new URL(p.full, location.href).href)]));
  } catch {}
}
async function confirmDelete(ps) {
  if (!ps.length) return;
  if (!(unlocked && getToken())) { requireAdmin(() => confirmDelete(ps)); return; }
  try { if (!(await verifyAdmin())) { showError('Admins only', 'This device’s GitHub token can’t write to the repo, so it can’t delete photos.'); return; } }
  catch { toast('No connection', 2000); return; }
  const n = ps.length;
  const ok = await confirmSheet('This will permanently delete from the website for everyone.', n === 1 ? 'Delete Photo' : `Delete ${n} Photos`);
  if (!ok) return;
  toast('Deleting…', 0);
  try {
    const ids = new Set(ps.map(p => p.id));
    const removes = ps.flatMap(p => [`photos/${p.n}`, `thumbs/${p.id}.jpg`, `s/${p.id}.html`]);
    await commitChanges({removes, message: `Delete ${n} photo${n === 1 ? '' : 's'}`, mutate: cur => cur.filter(e => !ids.has(stem(e.n))),
      mutateHashes: h => { const o = {...h}; ids.forEach(id => delete o[id]); return o; }});
    ids.forEach(id => delete storedSigs[id]);
    const dead = tombs(); ids.forEach(id => { dead[id] = Date.now(); }); saveTombs(dead);
    evictFromCache(ps);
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
    setTimeout(() => loadPhotos(false), 1500);        // re-sync with GitHub (admin devices read it directly)
  } catch (e) { console.error(e); toast(); showError('Delete failed', e.message); }
}

/* ------------------------------------------------------------------ boot */
history.scrollRestoration = 'manual';
applyCols(); refreshAdmin();
loadPhotos();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
