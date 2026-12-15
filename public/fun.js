// fun.js: the FUN window (doodle wall, notes, crates, games, archive, suggest, loved, history)
// and the heart on the player. Talks to the radio through window.DLXR (app.js).
(() => {
  const R = window.DLXR;
  if (!R) return;
  const $ = id => document.getElementById(id);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const getJson = url => fetch(url).then(r => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
  const byLine = s => (s && (s.title || s.text) ? (s.artist ? `${s.title || s.text} by ${s.artist}` : s.title || s.text) : '');
  const ink = () => getComputedStyle(document.body).color;
  const hash = (a, b, c) => {
    let h = (a * 374761393 + b * 668265263 + c * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1;
  };
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  function ago(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  }
  const mins = secs => {
    const m = Math.round((secs || 0) / 60);
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
  };
  function status(el, text) {
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  }

  // ── rooms ────────────────────────────────────────────────────────────────
  const roomsNav = $('fun-rooms');
  const sections = [...document.querySelectorAll('.fun-room')];
  const loaders = {};
  const leavers = {};
  let room = null;

  function showAdminBits() {
    document.querySelectorAll('.admin-only').forEach(el => el.classList.toggle('hidden', !R.isAdmin()));
  }
  function openRoom(name) {
    if (room && leavers[room]) leavers[room]();
    room = name;
    roomsNav.classList.toggle('hidden', !!name);
    sections.forEach(s => s.classList.toggle('hidden', s.dataset.room !== name));
    $('fun-fact').textContent = name ? `/ ${name}` : '';
    $('fun-back').classList.toggle('hidden', !name);
    $('fun-body').scrollTop = 0;
    showAdminBits();
    if (name && loaders[name]) loaders[name]();
  }
  roomsNav.addEventListener('click', e => {
    const b = e.target.closest('[data-room]');
    if (b) openRoom(b.dataset.room);
  });
  $('fun-back').addEventListener('click', e => { e.stopPropagation(); openRoom(null); });
  $('fun-home').addEventListener('click', e => { e.stopPropagation(); openRoom(null); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !room || $('win-fun').classList.contains('hidden')) return;
    if (document.body.classList.contains('wall-big')) return setBigWall(false);
    openRoom(null);
  });
  R.on('auth_success', () => { showAdminBits(); askHeartCount(); });
  R.on('fun_refused', d => { if (room === 'notes') status($('note-status'), d.message); });
  // the films live in the WATCH window (the nav's video slot)
  R.on('win_close', name => {
    if (name === 'fun') setBigWall(false);
    if (name === 'video') stopFilm();
  });
  R.on('win_open', name => { if (name === 'video') loaders.films(); });
  R.on('show_video_on', () => stopFilm());

  // ── HEARTS: drawn like the icons (boiling line), float up, then burst ────
  // Tap all you like; everyone sees every heart. Counts are admins-only.
  const heartBtn = $('heart-btn');
  const heartCount = $('heart-count');
  const sky = $('heart-sky');
  const sctx = sky.getContext('2d');
  const HEART = Array.from({ length: 26 }, (_, k) => {
    const t = Math.PI * 2 * k / 26 + Math.PI;
    return [Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16];
  });
  const floaters = [];
  const bursts = [];
  let skyRunning = false;
  let seedN = 1;

  function sizeSky() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    sky.width = innerWidth * dpr;
    sky.height = innerHeight * dpr;
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  sizeSky();
  addEventListener('resize', sizeSky);

  function spawnHeart(fromEl) {
    if (reduce || floaters.length > 80) return;
    let x, y;
    if (fromEl) {
      const r = fromEl.getBoundingClientRect();
      x = r.left + r.width / 2; y = r.top + r.height / 2;
    } else {
      x = 40 + Math.random() * (innerWidth - 80); y = innerHeight + 20;
    }
    floaters.push({
      x, y,
      size: 11 + Math.random() * 9,
      rise: Math.min(y - 60, innerHeight * (0.35 + Math.random() * 0.35)),
      sway: (Math.random() * 2 - 1) * 34,
      phase: Math.random() * Math.PI * 2,
      tilt: (Math.random() * 2 - 1) * 0.35,
      life: 1500 + Math.random() * 1100,
      t0: performance.now(),
      seed: seedN++
    });
    if (!skyRunning) { skyRunning = true; requestAnimationFrame(skyFrame); }
  }

  // points of a boiling line: same jitter for 1/12 s, like hand-icons.js
  const boil = (pts, step, seed, amp) => pts.map(([x, y], i) => [x + hash(i, step, seed) * amp, y + hash(i, step, seed + 7) * amp]);
  function line(pts, closed) {
    sctx.beginPath();
    pts.forEach(([x, y], i) => (i ? sctx.lineTo(x, y) : sctx.moveTo(x, y)));
    if (closed) sctx.closePath();
    sctx.stroke();
  }

  function burst(f, x, y, rot, size) {
    // the outline breaks into 6 pieces that fly apart, plus short strokes thrown outward
    const pieces = [];
    for (let i = 0; i < 6; i++) {
      const pts = HEART.slice(Math.floor(i * HEART.length / 6), Math.floor((i + 1) * HEART.length / 6) + 1);
      const mid = pts[Math.floor(pts.length / 2)];
      const a = Math.atan2(mid[1], mid[0]);
      pieces.push({ pts, a, spin: (Math.random() * 2 - 1) * 1.4, dist: size * (0.9 + Math.random() * 0.9) });
    }
    const rays = Array.from({ length: 7 }, (_, i) => ({ a: (i / 7) * Math.PI * 2 + Math.random() * 0.5, len: size * (0.35 + Math.random() * 0.4) }));
    bursts.push({ x, y, rot, size, pieces, rays, t0: performance.now(), seed: f.seed });
  }

  function skyFrame(now) {
    sctx.clearRect(0, 0, innerWidth, innerHeight);
    const step = Math.floor(now * 12 / 1000);
    sctx.strokeStyle = ink();
    sctx.lineCap = 'round';
    sctx.lineJoin = 'round';
    sctx.lineWidth = 1.7;

    for (let i = floaters.length - 1; i >= 0; i--) {
      const f = floaters[i];
      const k = (now - f.t0) / f.life;
      const up = 1 - Math.pow(1 - Math.min(1, k), 2.2);
      const x = f.x + Math.sin(f.phase + k * Math.PI * 1.6) * f.sway * Math.min(1, k * 2);
      const y = f.y - f.rise * up;
      const rot = f.tilt * Math.sin(k * Math.PI * 1.3 + f.phase);
      // pops in, swells a touch right before it bursts
      const s = f.size * Math.min(1, k * 7) * (k > 0.82 ? 1 + (k - 0.82) * 1.6 : 1);
      if (k >= 1) { burst(f, x, y, rot, s); floaters.splice(i, 1); continue; }
      const c = Math.cos(rot), sn = Math.sin(rot);
      const pts = boil(HEART, step, f.seed, 0.09).map(([px, py]) => [x + (px * c - py * sn) * s, y + (px * sn + py * c) * s]);
      sctx.globalAlpha = 1;
      line(pts, true);
    }

    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      const k = (now - b.t0) / 520;
      if (k >= 1) { bursts.splice(i, 1); continue; }
      const out = 1 - Math.pow(1 - k, 3);
      sctx.globalAlpha = 1 - k * k;
      b.pieces.forEach((p, j) => {
        const ox = b.x + Math.cos(p.a + b.rot) * p.dist * out;
        const oy = b.y + Math.sin(p.a + b.rot) * p.dist * out + 14 * k * k; // drops a little as it fades
        const r = b.rot + p.spin * out;
        const c = Math.cos(r), sn = Math.sin(r);
        line(boil(p.pts, step, b.seed + j * 13, 0.1).map(([px, py]) => [ox + (px * c - py * sn) * b.size, oy + (px * sn + py * c) * b.size]));
      });
      b.rays.forEach((ray, j) => {
        const r0 = b.size * (0.9 + out * 0.9), r1 = r0 + ray.len * (1 - k);
        const w = hash(j, step, b.seed) * 0.8;
        line([[b.x + Math.cos(ray.a) * r0, b.y + Math.sin(ray.a) * r0 + w], [b.x + Math.cos(ray.a) * r1 + w, b.y + Math.sin(ray.a) * r1]]);
      });
    }
    sctx.globalAlpha = 1;
    if (floaters.length || bursts.length) requestAnimationFrame(skyFrame);
    else { skyRunning = false; sctx.clearRect(0, 0, innerWidth, innerHeight); }
  }

  const WEEK = 7 * 24 * 3600 * 1000;
  let songId = '';
  const rawMine = store.get('dlxr_hearted', {});
  const mine = new Map(Array.isArray(rawMine) ? rawMine.map(id => [id, Date.now()]) : Object.entries(rawMine || {}));
  function hasMyHeart(id) {
    const t = mine.get(id);
    return !!(t && Date.now() - t < WEEK);
  }
  function setHeartState() { heartBtn.classList.toggle('is-on', !!songId && hasMyHeart(songId)); }
  function askHeartCount() {
    heartCount.textContent = '';
    if (R.isAdmin()) R.send({ type: 'hearts_get' });
  }
  heartBtn.addEventListener('click', e => {
    e.stopPropagation();
    spawnHeart(heartBtn);
    R.send({ type: 'heart' });
    heartBtn.classList.remove('is-pop');
    void heartBtn.offsetWidth;
    heartBtn.classList.add('is-pop');
    if (songId && !hasMyHeart(songId)) {
      mine.set(songId, Date.now());
      const fresh = [...mine.entries()].filter(([, t]) => Date.now() - t < WEEK).slice(-500);
      store.set('dlxr_hearted', Object.fromEntries(fresh));
      setHeartState();
    }
  });
  R.on('heart', () => spawnHeart(null));
  R.on('heart_count', d => { if (d.song === songId && R.isAdmin()) heartCount.textContent = d.count || ''; });
  R.on('np', d => {
    const id = d?.now_playing?.song?.id || '';
    if (id && id !== songId) {
      songId = id;
      setHeartState();
      askHeartCount();
    }
  });

  // ── DOODLE: one shared 6000×4000 board, bigger than the screen. Scroll or drag
  //    (MOVE, two fingers, or hold space) to get around; the map jumps anywhere.
  //    Live: every stroke goes out over the chat socket the moment it's drawn. ──
  const BOARD = { w: 6000, h: 4000 };
  const frame = $('doodle-frame');
  const wall = $('doodle-wall');
  const ctx = wall.getContext('2d');
  const map = $('doodle-map');
  const mctx = map.getContext('2d');
  const mapInk = document.createElement('canvas');
  const W_PX = { 1: 1.6, 2: 4 };
  let strokes = [];
  let doodleLoaded = false;
  const view = { x: (BOARD.w - 900) / 2, y: (BOARD.h - 560) / 2, w: 0, h: 0 };
  let dpr = 1;

  function bbox(s) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < s.p.length; i += 2) {
      x0 = Math.min(x0, s.p[i]); x1 = Math.max(x1, s.p[i]);
      y0 = Math.min(y0, s.p[i + 1]); y1 = Math.max(y1, s.p[i + 1]);
    }
    s.b = [x0, y0, x1, y1];
    return s;
  }
  const clampView = () => {
    view.x = Math.max(0, Math.min(BOARD.w - view.w, view.x));
    view.y = Math.max(0, Math.min(BOARD.h - view.h, view.y));
  };
  function pathOn(c, s, scale, ox, oy) {
    const p = s.p;
    if (p.length < 4) return;
    c.beginPath();
    c.moveTo((p[0] - ox) * scale, (p[1] - oy) * scale);
    if (p.length === 4) {
      c.lineTo((p[2] - ox) * scale, (p[3] - oy) * scale);
    } else {
      for (let i = 2; i < p.length - 2; i += 2) {
        const cx = (p[i] - ox) * scale, cy = (p[i + 1] - oy) * scale;
        const mx = ((p[i] + p[i + 2]) * 0.5 - ox) * scale;
        const my = ((p[i + 1] + p[i + 3]) * 0.5 - oy) * scale;
        c.quadraticCurveTo(cx, cy, mx, my);
      }
      const n = p.length;
      c.lineTo((p[n - 2] - ox) * scale, (p[n - 1] - oy) * scale);
    }
    c.stroke();
  }
  function drawStroke(s) {
    if (!s.b) bbox(s);
    if (s.b[2] < view.x - 8 || s.b[0] > view.x + view.w + 8 || s.b[3] < view.y - 8 || s.b[1] > view.y + view.h + 8) return;
    ctx.strokeStyle = ink();
    ctx.lineWidth = (W_PX[s.w] || 1.6) * dpr;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    pathOn(ctx, s, dpr, view.x, view.y);
  }
  function drawLiveCurve(a, b, c, w) {
    ctx.strokeStyle = ink();
    ctx.lineWidth = (W_PX[w] || 1.6) * dpr;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(((a[0] + b[0]) * 0.5 - view.x) * dpr, ((a[1] + b[1]) * 0.5 - view.y) * dpr);
    ctx.quadraticCurveTo((b[0] - view.x) * dpr, (b[1] - view.y) * dpr, ((b[0] + c[0]) * 0.5 - view.x) * dpr, ((b[1] + c[1]) * 0.5 - view.y) * dpr);
    ctx.stroke();
  }
  let mapDirty = true;
  function drawMap() {
    const mw = map.width, mh = map.height, k = mw / BOARD.w;
    if (mapDirty) {
      mapDirty = false;
      mapInk.width = mw; mapInk.height = mh;
      const m = mapInk.getContext('2d');
      m.strokeStyle = ink();
      m.lineWidth = 1;
      strokes.forEach(s => pathOn(m, s, k, 0, 0));
    }
    mctx.clearRect(0, 0, mw, mh);
    mctx.drawImage(mapInk, 0, 0);
    mctx.strokeStyle = ink();
    mctx.lineWidth = 1.5;
    mctx.strokeRect(view.x * k, view.y * k, view.w * k, view.h * k);
  }
  let frameReq = 0;
  function redraw() {
    if (frameReq) return;
    frameReq = requestAnimationFrame(() => {
      frameReq = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, wall.width, wall.height);
      strokes.forEach(drawStroke);
      if (pen && pen.p && pen.p.length >= 4) drawStroke({ p: pen.p, w: pen.w });
      drawMap();
      placeCursors();
    });
  }

  // ── other people's pens: where everyone on the wall is right now ─────────
  const cursors = new Map(); // connection id -> { el, x, y, t }
  function placeCursors() {
    cursors.forEach(c => {
      const x = c.x - view.x, y = c.y - view.y;
      const out = x < -10 || y < -10 || x > view.w || y > view.h;
      c.el.classList.toggle('hidden', out);
      if (!out) c.el.style.transform = `translate(${x}px, ${y}px)`;
    });
  }
  R.on('cursor', d => {
    let c = cursors.get(d.c);
    if (d.gone) { c?.el.remove(); cursors.delete(d.c); return; }
    if (!c) {
      const el = document.createElement('div');
      el.className = 'doodle-cursor';
      el.innerHTML = '<svg viewBox="0 0 14 14" aria-hidden="true"><polyline points="1,1 1,11 4,8 7,13 9,12 6,7 10,7 1,1"/></svg><span></span>';
      frame.appendChild(el);
      c = { el };
      cursors.set(d.c, c);
    }
    c.el.querySelector('span').textContent = d.n || 'someone';
    c.el.style.color = d.col || '';
    c.el.classList.toggle('is-drawing', !!d.down);
    Object.assign(c, { x: d.x, y: d.y, t: Date.now() });
    if (room === 'doodle') placeCursors();
  });
  setInterval(() => cursors.forEach((c, k) => { if (Date.now() - c.t > 5000) { c.el.remove(); cursors.delete(k); } }), 1000);
  let cursorAt = 0;
  wall.addEventListener('pointermove', e => {
    if (Date.now() - cursorAt < 80) return; // ~12 updates a second is plenty
    cursorAt = Date.now();
    const q = pt(e);
    R.send({ type: 'cursor', x: q[0], y: q[1], down: !!(pen && pen.p) });
  });
  wall.addEventListener('pointerleave', () => R.send({ type: 'cursor', gone: true }));
  function sizeWall() {
    const r = frame.getBoundingClientRect();
    if (!r.width) return;
    dpr = Math.min(2, devicePixelRatio || 1);
    view.w = r.width; view.h = r.height;
    wall.width = Math.round(r.width * dpr);
    wall.height = Math.round(r.height * dpr);
    const mr = map.getBoundingClientRect();
    map.width = Math.round(mr.width * dpr); map.height = Math.round(mr.height * dpr);
    mapDirty = true;
    clampView();
    redraw();
  }
  new ResizeObserver(sizeWall).observe(frame);
  let mapTimer = 0;
  const mapLater = () => { clearTimeout(mapTimer); mapTimer = setTimeout(() => { mapDirty = true; drawMap(); }, 400); };

  loaders.doodle = () => {
    // on a phone a finger on the wall should look around, not draw, until a pen is picked
    if (matchMedia('(pointer: coarse)').matches) document.querySelector('input[name="doodle-pen"][value="move"]').checked = true;
    if (doodleLoaded) return sizeWall();
    getJson('/api/fun/doodle').then(list => {
      const have = new Set(list.map(s => s.id));
      strokes = list.concat(strokes.filter(s => !s.id || !have.has(s.id)));
      doodleLoaded = true; mapDirty = true; sizeWall();
    }).catch(() => {});
  };
  R.on('stroke', d => { bbox(d.stroke); strokes.push(d.stroke); if (doodleLoaded) { drawStroke(d.stroke); mapLater(); } });
  R.on('stroke_id', d => { const s = strokes.find(x => x.k === d.k); if (s) s.id = d.id; });
  R.on('doodle_cleared', () => { strokes = []; mapDirty = true; redraw(); });
  R.on('doodle_erased', d => { const gone = new Set(d.ids); strokes = strokes.filter(s => !gone.has(s.id)); mapDirty = true; redraw(); });
  new MutationObserver(() => { mapDirty = true; if (room === 'doodle') setTimeout(redraw, 200); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-skin'] });

  const tool = () => document.querySelector('input[name="doodle-pen"]:checked')?.value || '1';
  const pt = e => {
    const r = wall.getBoundingClientRect();
    return [
      Math.max(0, Math.min(BOARD.w, Math.round(view.x + e.clientX - r.left))),
      Math.max(0, Math.min(BOARD.h, Math.round(view.y + e.clientY - r.top)))
    ];
  };
  function flush(final) {
    if (!pen || !pen.p || pen.p.length < 4) return;
    const s = bbox({ p: pen.p, w: pen.w, k: Math.random().toString(36).slice(2, 9) });
    R.send({ type: 'stroke', p: s.p, w: s.w, k: s.k });
    if (final && s.p.length >= 4) {
      const n = s.p.length;
      drawStroke({ p: [(s.p[n - 4] + s.p[n - 2]) * 0.5, (s.p[n - 3] + s.p[n - 1]) * 0.5, s.p[n - 2], s.p[n - 1]], w: s.w });
    }
    strokes.push(s);
    mapLater();
    pen.p = final ? [] : pen.p.slice(-2); // the next chunk starts where this one ended
  }
  // distance from point q to the segment a-b, squared
  function segD2(q, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((q[0] - ax) * dx + (q[1] - ay) * dy) / l)) : 0;
    return (ax + t * dx - q[0]) ** 2 + (ay + t * dy - q[1]) ** 2;
  }
  function eraseAt(q) {
    const R_ = 14, r2 = R_ * R_;
    const ids = strokes.filter(s => s.id && s.b && q[0] > s.b[0] - R_ && q[0] < s.b[2] + R_ && q[1] > s.b[1] - R_ && q[1] < s.b[3] + R_
      && s.p.some((v, i) => i % 2 === 0 && segD2(q, v, s.p[i + 1], s.p[i + 2] ?? v, s.p[i + 3] ?? s.p[i + 1]) < r2)).map(s => s.id);
    if (ids.length) R.send({ type: 'doodle_erase', ids });
  }
  // a fast swipe jumps; check every few px along the way
  function eraseAlong(a, b) {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 8));
    for (let i = 1; i <= n; i++) eraseAt([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  }

  let pen = null;
  let spaceDown = false;
  const touches = new Map();
  addEventListener('keydown', e => { if (e.code === 'Space' && room === 'doodle' && e.target === document.body) { spaceDown = true; e.preventDefault(); } });
  addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });

  wall.addEventListener('pointerdown', e => {
    wall.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (touches.size === 2) { pen = { pan: true, last: null }; return; } // two fingers: move around
    }
    const q = pt(e);
    if (tool() === 'move' || spaceDown || e.button === 1) { pen = { pan: true, last: [e.clientX, e.clientY] }; return; }
    if (tool() === 'erase') { pen = { erase: true, last: q }; eraseAt(q); return; }
    pen = { p: q.slice(), w: Number(tool()), last: q };
    drawStroke({ p: [q[0], q[1], q[0] + 0.5, q[1]], w: pen.w });
  });
  wall.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
      const prev = touches.get(e.pointerId);
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (pen?.pan && touches.size >= 2) {
        view.x -= (e.clientX - prev[0]) / touches.size;
        view.y -= (e.clientY - prev[1]) / touches.size;
        clampView(); redraw();
        return;
      }
    }
    if (!pen) return;
    if (pen.pan) {
      if (!pen.last) return;
      view.x -= e.clientX - pen.last[0];
      view.y -= e.clientY - pen.last[1];
      pen.last = [e.clientX, e.clientY];
      clampView(); redraw();
      return;
    }
    const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    for (const ev of (samples.length ? samples : [e])) {
      const q = pt(ev);
      if (pen.erase) { eraseAlong(pen.last, q); pen.last = q; continue; }
      if (Math.hypot(q[0] - pen.last[0], q[1] - pen.last[1]) < 2) continue;
      const n = pen.p.length;
      if (n >= 4) drawLiveCurve([pen.p[n - 4], pen.p[n - 3]], [pen.p[n - 2], pen.p[n - 1]], q, pen.w);
      else drawStroke({ p: [pen.last[0], pen.last[1], q[0], q[1]], w: pen.w });
      pen.p.push(q[0], q[1]);
      pen.last = q;
      if (pen.p.length >= 80) flush(false);
    }
  });
  const penUp = e => {
    touches.delete(e.pointerId);
    if (pen && pen.p) { if (pen.p.length === 2) pen.p.push(pen.p[0] + 1, pen.p[1]); flush(true); }
    if (!touches.size) pen = null;
  };
  wall.addEventListener('pointerup', penUp);
  wall.addEventListener('pointercancel', penUp);
  wall.addEventListener('wheel', e => {
    e.preventDefault();
    view.x += e.deltaX; view.y += e.deltaY;
    clampView(); redraw();
  }, { passive: false });
  map.addEventListener('pointerdown', e => {
    const jump = ev => {
      const r = map.getBoundingClientRect();
      view.x = (ev.clientX - r.left) / r.width * BOARD.w - view.w / 2;
      view.y = (ev.clientY - r.top) / r.height * BOARD.h - view.h / 2;
      clampView(); redraw();
    };
    map.setPointerCapture(e.pointerId);
    jump(e);
    map.onpointermove = ev => { if (ev.buttons) jump(ev); };
  });

  function setBigWall(on) {
    document.body.classList.toggle('wall-big', on);
    $('doodle-big').textContent = on ? 'SMALL WALL' : 'BIG WALL';
  }
  $('doodle-big').addEventListener('click', () => setBigWall(!document.body.classList.contains('wall-big')));
  leavers.doodle = () => setBigWall(false);

  // ── NOTES: a pinboard. The first card is blank: write on it and pin it. ──
  const noteList = $('note-list');
  const noteNew = $('note-new');
  const noteInput = $('note-input');
  const noteStatus = $('note-status');
  const withSong = $('note-with-song');
  let notesLoaded = false;
  let nowSong = null;
  R.on('np', d => { nowSong = d?.now_playing?.song || null; showSong(); });

  const songHtml = s => `${s.art ? `<img src="${esc(s.art)}" alt="" loading="lazy" onerror="this.remove()">` : ''}<span>${esc(byLine(s))}</span>`;
  function noteEl(n) {
    const li = document.createElement('li');
    li.className = 'note ticked';
    li.dataset.id = n.id;
    const canDelete = R.isAdmin() || (R.handle() && n.user === R.handle());
    li.innerHTML = `<p class="note-text">${esc(n.text)}</p>`
      + (n.song ? `<div class="note-song">${songHtml(n.song)}</div>` : '')
      + `<div class="note-head"><span class="note-user" style="color:${esc(n.color || '')}">${esc(n.user)}</span>`
      + `<span class="note-time" data-t="${n.t}">${ago(n.t)}</span>`
      + (canDelete ? '<button class="fun-text-btn note-del" type="button">DELETE</button>' : '')
      + '</div>';
    return li;
  }
  // the blank card wears your name and, if you tick it, the song that's on
  function showSong() {
    const box = $('note-new-song');
    const on = withSong.checked && nowSong && nowSong.title;
    box.classList.toggle('hidden', !on);
    if (on) box.innerHTML = songHtml(nowSong);
  }
  function showMe() {
    const me = $('note-new-user');
    me.textContent = R.handle() || 'you';
    me.classList.toggle('is-anon', !R.handle());
  }
  withSong.addEventListener('change', showSong);
  loaders.notes = () => {
    showMe();
    noteList.querySelectorAll('.note-time').forEach(el => { el.textContent = ago(Number(el.dataset.t)); });
    if (notesLoaded) return;
    getJson('/api/fun/notes').then(list => {
      notesLoaded = true;
      noteNew.after(...list.map(noteEl));
    }).catch(() => {});
  };
  R.on('note', d => { if (notesLoaded) noteNew.after(noteEl(d.note)); });
  R.on('note_deleted', d => { noteList.querySelector(`[data-id="${CSS.escape(d.id)}"]`)?.remove(); });
  noteList.addEventListener('click', e => {
    const del = e.target.closest('.note-del');
    if (del) R.send({ type: 'note_delete', id: del.closest('.note').dataset.id });
  });
  $('note-form').addEventListener('submit', e => {
    e.preventDefault();
    const text = noteInput.value.trim();
    if (!text) { noteInput.focus(); return; }
    if (!R.handle()) { status(noteStatus, 'pick a name in CHAT first.'); R.openChat(); return; }
    if (!R.send({ type: 'note_post', text, withSong: withSong.checked })) { status(noteStatus, 'not connected. try again in a sec.'); return; }
    noteInput.value = '';
    withSong.checked = false;
    showSong();
    status(noteStatus, '');
  });
  noteInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('note-form').requestSubmit(); } });

  // ── CRATE SOUNDS: synthesised, no files. A sleeve flick per flip; a rummage
  //    and a thud when a new crate lands. The context starts on a tap (Safari). ─
  let sfx = null, noiseBuf = null;
  function sfxCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!sfx) {
      sfx = new AC();
      noiseBuf = sfx.createBuffer(1, Math.floor(sfx.sampleRate * 0.4), sfx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (sfx.state === 'suspended') sfx.resume().catch(() => {});
    return sfx;
  }
  function flick(at = 0, vol = 1) {
    const c = sfxCtx();
    if (!c || c.state !== 'running') return;
    const t = c.currentTime + at;
    // cardboard edge brushing past: a short band of noise
    const n = c.createBufferSource(); n.buffer = noiseBuf;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1600 + Math.random() * 1600; bp.Q.value = 0.8;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.2 * vol, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    n.connect(bp).connect(g).connect(c.destination);
    n.start(t, Math.random() * 0.3, 0.08);
    // the sleeve landing against the next one
    const o = c.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(150, t + 0.02); o.frequency.exponentialRampToValueAtTime(70, t + 0.08);
    const og = c.createGain();
    og.gain.setValueAtTime(0, t + 0.02);
    og.gain.linearRampToValueAtTime(0.12 * vol, t + 0.025);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(og).connect(c.destination);
    o.start(t + 0.02); o.stop(t + 0.12);
  }
  function crateSound() {
    const c = sfxCtx();
    if (!c || c.state !== 'running') return;
    let at = 0;
    for (let i = 0; i < 9; i++) { flick(at, 0.45 + Math.random() * 0.55); at += 0.035 + Math.random() * 0.04; }
    // the crate set down
    const t = c.currentTime + at + 0.04;
    const o = c.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(95, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    const g = c.createGain();
    g.gain.setValueAtTime(0.32, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.25);
    const n = c.createBufferSource(); n.buffer = noiseBuf;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500;
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.25, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    n.connect(lp).connect(ng).connect(c.destination); n.start(t, 0, 0.14);
  }

  // ── CRATES: flip through records like a real crate ───────────────────────
  const crate = $('crate');
  const crateStatus = $('crate-status');
  let records = [];
  let cur = 0;
  // sleeves grow and shrink with the window, never past it (the stack behind needs ~110px of headroom)
  new ResizeObserver(() => {
    const size = Math.max(48, Math.min(380, crate.clientWidth * 0.62, crate.clientHeight - 110));
    crate.style.setProperty('--sleeve', `${Math.round(size)}px`);
  }).observe(crate);

  function sleeveEl(rec) {
    const el = document.createElement('div');
    el.className = 'sleeve';
    el.style.setProperty('--tilt', `${(Math.random() * 2 - 1) * 1.6}deg`);
    const box = '<span class="boombox sleeve-boombox"><img src="/assets/logo-512.png" alt="" draggable="false"></span>';
    el.innerHTML = rec.art ? `<img class="sleeve-art" src="${esc(rec.art)}" alt="" draggable="false" loading="lazy">` : box;
    const img = el.querySelector('.sleeve-art');
    if (img) img.onerror = () => { el.innerHTML = box; };
    return el;
  }
  function layout() {
    [...crate.children].forEach((el, i) => {
      const d = i - cur;
      el.style.zIndex = String(100 - Math.abs(d) - (d < 0 ? 50 : 0));
      el.classList.toggle('is-front', d === 0);
      if (d < 0) el.style.transform = 'translateY(14%) rotateX(-82deg)';
      else el.style.transform = `translateY(${-d * 16}px) scale(${1 - d * 0.04}) rotate(var(--tilt))`;
      el.style.opacity = d < 0 || d > 6 ? '0' : String(1 - d * 0.06);
    });
    const r = records[cur];
    $('crate-title').textContent = r ? r.title : '';
    $('crate-artist').textContent = r ? r.artist : '';
    $('crate-album').textContent = r && r.album && r.album !== r.title ? r.album : '';
    $('crate-pos').textContent = records.length ? `${cur + 1} / ${records.length}` : '';
  }
  function flip(by) {
    const next = Math.max(0, Math.min(records.length - 1, cur + by));
    if (next === cur) return;
    for (let i = 0; i < Math.min(4, Math.abs(next - cur)); i++) flick(i * 0.05);
    cur = next;
    status(crateStatus, '');
    layout();
  }
  function dig(sound) {
    status(crateStatus, '');
    if (sound) crateSound();
    getJson('/api/fun/crate?n=24').then(list => {
      records = list;
      cur = 0;
      crate.replaceChildren(...list.map(sleeveEl));
      layout();
    }).catch(() => status(crateStatus, 'the crate is stuck. try again in a bit.'));
  }
  loaders.crates = () => { if (!records.length) dig(true); };
  let wheelAt = 0;
  crate.addEventListener('wheel', e => {
    e.preventDefault();
    if (Date.now() - wheelAt < 140) return;
    wheelAt = Date.now();
    flip(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });
  crate.addEventListener('keydown', e => {
    if (['ArrowDown', 'ArrowRight'].includes(e.key)) { e.preventDefault(); flip(1); }
    if (['ArrowUp', 'ArrowLeft'].includes(e.key)) { e.preventDefault(); flip(-1); }
  });
  crate.addEventListener('click', e => {
    const el = e.target.closest('.sleeve');
    if (!el) return;
    const i = [...crate.children].indexOf(el);
    flip(i === cur ? 1 : i - cur);
  });
  let touchY = null;
  crate.addEventListener('touchstart', e => { touchY = e.touches[0].clientY; }, { passive: true });
  crate.addEventListener('touchend', e => {
    if (touchY === null) return;
    const dy = e.changedTouches[0].clientY - touchY;
    if (Math.abs(dy) > 24) flip(dy < 0 ? 1 : -1);
    touchY = null;
  });
  $('crate-dig').addEventListener('click', () => dig(true));
  crate.addEventListener('pointerdown', sfxCtx); // a tap unlocks sound for the flips
  let waitBot = 0;
  $('crate-request').addEventListener('click', () => {
    const r = records[cur];
    if (!r) return;
    if (!R.send({ type: 'crate_request', id: r.id })) return status(crateStatus, 'not connected. try again in a sec.');
    crate.children[cur]?.classList.add('is-pulled');
    waitBot = Date.now();
    status(crateStatus, 'asking the radio...');
  });
  // queued: a quiet event (no chat line); a problem comes back as a bot line
  R.on('request_ok', d => {
    if (!waitBot) return;
    status(crateStatus, `queued: ${d.title}`);
    waitBot = 0;
  });
  R.on('message', d => {
    if (waitBot && Date.now() - waitBot < 8000 && d.message?.user === 'CHATGBB') {
      status(crateStatus, d.message.text);
      waitBot = 0;
    }
  });


  // ── ARCHIVE + FILMS: on demand, the radio mutes while they play ──────────
  const side = new Audio();
  side.preload = 'none';
  // a show plays start to finish as one thing: no track list, one progress line for the whole show
  let sideQueue = [];
  let sideIdx = 0;
  let sideShow = null;
  let seekTo = 0; // where to start in the next track loaded (a scrub into another track)
  function playSide(i, at = 0) {
    const t = sideQueue[i];
    if (!t) return stopSide();
    sideIdx = i;
    seekTo = at;
    side.src = t.src || `/api/fun/play/${t.id}`;
    side.play().catch(() => {});
    R.duck(true);
    $('side-player').classList.remove('hidden');
    document.body.classList.add('side-on');
    $('side-now').textContent = sideShow ? sideShow.name : '';
    $('side-cover').innerHTML = sideShow ? coverHtml(sideShow) : '';
    document.querySelectorAll('.archive-head').forEach(b => { b.classList.toggle('is-playing', b.dataset.id === sideShow?.id); b.classList.remove('is-paused'); });
  }
  function stopSide() {
    side.pause();
    side.removeAttribute('src');
    sideQueue = [];
    sideShow = null;
    R.duck(false);
    $('side-player').classList.add('hidden');
    document.body.classList.toggle('side-on', !$('film-screen').classList.contains('hidden'));
    document.querySelectorAll('.archive-head.is-playing').forEach(b => b.classList.remove('is-playing', 'is-paused'));
  }
  side.addEventListener('ended', () => playSide(sideIdx + 1));
  side.addEventListener('loadedmetadata', () => { if (seekTo) { side.currentTime = seekTo; seekTo = 0; } });

  // ── one seek bar for the whole show, across its tracks ──
  const clock = s => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const lenOf = t => t.length || (t === sideQueue[sideIdx] && isFinite(side.duration) ? side.duration : 0);
  const showTotal = () => sideQueue.reduce((a, t) => a + lenOf(t), 0);
  const showPos = () => sideQueue.slice(0, sideIdx).reduce((a, t) => a + lenOf(t), 0) + (seekTo || side.currentTime || 0);
  let dragging = null; // fraction while a finger or mouse holds the bar
  function drawSide(frac = null) {
    const total = showTotal();
    const pos = frac === null ? showPos() : frac * total;
    $('side-fill').style.width = total ? `${Math.min(100, (pos / total) * 100)}%` : '0%';
    $('side-time').textContent = total ? `${clock(pos)} / ${clock(total)}` : '';
    $('side-scrub').setAttribute('aria-valuenow', Math.round(pos));
    $('side-scrub').setAttribute('aria-valuemax', Math.round(total));
  }
  function seekShow(sec) {
    const total = showTotal();
    if (!total || !sideQueue.length) return;
    sec = Math.max(0, Math.min(total - 0.5, sec));
    for (let i = 0; i < sideQueue.length; i++) {
      const len = lenOf(sideQueue[i]);
      if (sec < len || i === sideQueue.length - 1) {
        if (i === sideIdx && side.readyState > 0) side.currentTime = sec;
        else playSide(i, sec);
        return drawSide();
      }
      sec -= len;
    }
  }
  side.addEventListener('timeupdate', () => { if (dragging === null) drawSide(); });
  const scrub = $('side-scrub');
  const fracAt = e => { const r = scrub.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  scrub.addEventListener('pointerdown', e => { scrub.setPointerCapture(e.pointerId); dragging = fracAt(e); drawSide(dragging); });
  scrub.addEventListener('pointermove', e => { if (dragging !== null) { dragging = fracAt(e); drawSide(dragging); } });
  const letGo = () => { if (dragging === null) return; const f = dragging; dragging = null; seekShow(f * showTotal()); };
  scrub.addEventListener('pointerup', letGo);
  scrub.addEventListener('pointercancel', () => { dragging = null; drawSide(); });
  // skip: seek, then swivel the arrow the way it went and float "+30s" off the button
  function skip(b) {
    const sec = Number(b.dataset.skip);
    seekShow(showPos() + sec);
    const cls = sec > 0 ? 'is-fwd' : 'is-back';
    b.classList.remove('is-fwd', 'is-back');
    void b.offsetWidth; // restart the swivel on quick repeat taps
    b.classList.add(cls);
    b.querySelector('.side-skip-pop')?.remove();
    const pop = document.createElement('span');
    pop.className = 'side-skip-pop';
    pop.textContent = `${sec > 0 ? '+' : '−'}${Math.abs(sec)}s`;
    pop.addEventListener('animationend', () => pop.remove());
    b.appendChild(pop);
    const time = $('side-time');
    time.classList.remove('is-jump');
    void time.offsetWidth;
    time.classList.add('is-jump');
  }
  document.querySelectorAll('.side-skip').forEach(b => {
    b.addEventListener('click', () => skip(b));
    b.addEventListener('animationend', e => { if (e.target.classList.contains('side-skip-ico')) b.classList.remove('is-fwd', 'is-back'); });
  });
  scrub.addEventListener('keydown', e => {
    const step = { ArrowRight: 15, ArrowLeft: -15 }[e.key];
    if (step) { e.preventDefault(); seekShow(showPos() + step); }
  });
  $('side-stop').addEventListener('click', stopSide);
  // pause keeps the radio muted (you paused the show, you did not ask for the radio)
  $('side-toggle').addEventListener('click', () => { if (side.paused) side.play().catch(() => {}); else side.pause(); });
  const drawToggle = () => {
    $('side-player').classList.toggle('is-paused', side.paused);
    $('side-toggle').setAttribute('aria-label', side.paused ? 'Play' : 'Pause');
    document.querySelectorAll('.archive-head.is-playing').forEach(b => b.classList.toggle('is-paused', side.paused));
  };
  side.addEventListener('play', drawToggle);
  side.addEventListener('pause', drawToggle);

  let archive = null;
  // square cover: the show's own picture, or its first letter big when it has none
  const coverHtml = show => `<span class="archive-cover">${show.cover
    ? `<img src="${esc(show.cover)}" alt="" loading="lazy">`
    : `<span class="archive-cover-letter">${esc((show.name || '?').trim().charAt(0).toUpperCase())}</span>`}</span>`;
  const fmtDate = d => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-IE', { day: 'numeric', month: 'short' }) : '');
  loaders.archive = () => {
    if (archive) return;
    getJson('/api/fun/archive').then(list => {
      archive = list;
      const ul = $('archive-list');
      if (!list.length) { ul.innerHTML = '<li class="fun-empty">no past shows yet.</li>'; return; }
      ul.replaceChildren(...list.map(show => {
        const li = document.createElement('li');
        li.className = 'archive-show';
        const meta = [fmtDate(show.date), show.length ? mins(show.length) : ''].filter(Boolean).join(' · ');
        li.innerHTML = `<button type="button" class="archive-head" data-id="${esc(String(show.id))}">${coverHtml(show)}`
          + `<span class="archive-text"><span class="archive-name">${esc(show.name)}</span>`
          + `<span class="win-fact">${esc(meta)}</span><span class="archive-play" aria-hidden="true"></span></span></button>`;
        // tap a show to play it, tap it again to stop
        li.querySelector('.archive-head').addEventListener('click', () => {
          if (sideShow && sideShow.id === String(show.id)) return stopSide();
          stopFilm();
          sideShow = { id: String(show.id), name: show.name, length: show.length, cover: show.cover };
          sideQueue = show.tracks;
          playSide(0);
        });
        return li;
      }));
    }).catch(() => { $('archive-list').innerHTML = '<li class="fun-empty">the archive is not answering. try again.</li>'; });
  };

  const film = $('film-video');
  const filmScreen = $('film-screen');
  // a YouTube film plays in an embed in the same screen; the radio is muted while it is open
  function stopFilm() {
    film.pause();
    filmScreen.querySelector('iframe')?.remove();
    film.classList.remove('hidden');
    filmScreen.classList.add('hidden');
    document.querySelectorAll('.film-item.is-playing').forEach(b => b.classList.remove('is-playing'));
    R.duck(!!sideQueue.length);
    document.body.classList.toggle('side-on', !!sideQueue.length);
  }
  film.addEventListener('play', () => { if (sideQueue.length) stopSide(); R.duck(true); document.body.classList.add('side-on'); });
  film.addEventListener('pause', () => R.duck(!!sideQueue.length));
  film.addEventListener('ended', () => R.duck(!!sideQueue.length));
  function playFilm(f, btn) {
    stopFilm();
    if (sideQueue.length) stopSide();
    filmScreen.classList.remove('hidden');
    btn.classList.add('is-playing');
    if (f.yt) {
      film.classList.add('hidden');
      film.removeAttribute('src');
      const ifr = document.createElement('iframe');
      ifr.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(f.yt)}?autoplay=1&rel=0&playsinline=1`;
      ifr.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      ifr.allowFullscreen = true;
      ifr.title = f.title;
      filmScreen.appendChild(ifr);
      R.duck(true);
      document.body.classList.add('side-on');
    } else {
      film.src = f.src;
      film.play().catch(() => {});
    }
    filmScreen.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  let filmsLoaded = false;
  loaders.films = () => {
    if (filmsLoaded) return;
    getJson('/api/fun/films').then(list => {
      filmsLoaded = true;
      const ul = $('film-list');
      if (!list.length) { ul.innerHTML = '<li class="fun-empty">no films yet.</li>'; return; }
      ul.replaceChildren(...list.map(f => {
        const li = document.createElement('li');
        // no poster: the video's own frame stands in
        const still = f.poster ? `<img src="${esc(f.poster)}" alt="" loading="lazy">`
          : f.yt ? '' : `<video muted playsinline preload="metadata" src="${esc(f.src)}#t=8"></video>`;
        li.innerHTML = `<button type="button" class="film-item"><span class="film-poster">${still}</span>`
          + `<span class="film-title">${esc(f.title)}</span>`
          + `<span class="win-fact">${esc([f.by, f.year, f.length ? mins(f.length) : ''].filter(Boolean).join(' · '))}</span></button>`;
        li.firstChild.addEventListener('click', () => {
          if (li.firstChild.classList.contains('is-playing')) return stopFilm();
          playFilm(f, li.firstChild);
        });
        return li;
      }));
    }).catch(() => {});
  };

  // ── SUGGEST: goes to the station only; you see what you sent (this device) ─
  const sent = store.get('dlxr_suggested', []);
  function renderSent() {
    $('suggest-mine').classList.toggle('hidden', !sent.length);
    $('suggest-list').replaceChildren(...sent.slice(0, 20).map(x => {
      const li = document.createElement('li');
      li.innerHTML = `<span>${esc(byLine(x))}</span><span class="win-fact">${ago(x.t)}</span>`;
      return li;
    }));
  }
  loaders.suggest = renderSent;
  $('suggest-form').addEventListener('submit', async e => {
    e.preventDefault();
    const body = { artist: $('sg-artist').value, title: $('sg-title').value, link: $('sg-link').value, user: R.handle() };
    if (!body.artist.trim() && !body.title.trim()) return;
    try {
      const r = await fetch('/api/fun/suggest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return status($('suggest-status'), data.error || 'could not send it. try again in a bit.');
      sent.unshift({ artist: body.artist.trim(), title: body.title.trim(), t: Date.now() });
      store.set('dlxr_suggested', sent.slice(0, 20));
      e.target.reset();
      status($('suggest-status'), 'sent. thanks.');
      renderSent();
    } catch (err) {
      status($('suggest-status'), 'could not send it. try again in a bit.');
    }
  });

  // ── HISTORY: the last hour on air, newest first ──
  const hhmm = t => new Date(t * 1000).toLocaleTimeString('en-IE', { hour: '2-digit', minute: '2-digit' });
  loaders.history = () => getJson('/api/fun/history').then(list => {
    const ol = $('history-list');
    if (!list.length) { ol.innerHTML = '<li class="fun-empty">nothing in the last hour.</li>'; return; }
    const now = Date.now() / 1000;
    ol.replaceChildren(...list.map(s => {
      const li = document.createElement('li');
      const onNow = s.len && s.t + s.len > now;
      li.innerHTML = (s.art ? `<img src="${esc(s.art)}" alt="" loading="lazy">` : '<span class="history-noart"></span>')
        + `<span class="history-song"><span class="history-title">${esc(s.title)}</span><span class="win-fact">${esc(s.artist)}</span></span>`
        + `<span class="history-time${onNow ? ' is-now' : ''}">${onNow ? 'NOW' : hhmm(s.t)}</span>`;
      return li;
    }));
  }).catch(() => { $('history-list').innerHTML = '<li class="fun-empty">history is not answering. try again.</li>'; });

  // ── LOVED: this week's most-hearted songs, ranked (counts stay private) ──
  loaders.loved = () => getJson('/api/fun/loved').then(list => {
    const ol = $('loved-list');
    if (!list.length) { ol.innerHTML = '<li class="fun-empty">no hearts this week yet. tap the heart on the player.</li>'; return; }
    ol.replaceChildren(...list.map(s => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="loved-song">${esc(byLine(s))}</span>`;
      return li;
    }));
  }).catch(() => {});
})();
