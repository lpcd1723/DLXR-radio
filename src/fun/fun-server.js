// fun-server.js: the data behind the FUN window. No database: small files in DATA_DIR/fun.
//   hearts.jsonl       one line per (listener, song), the first time they heart it. LOVED reads this.
//   notes.json         the notes wall, newest first
//   doodle.json        every stroke on the wall (one 6000×4000 board you scroll around)
//   suggestions.jsonl  songs people want added to the rotation (private: only the station reads it)
//   films.json         [{ title, by, src, year, poster, length }], kept from the admin FILMS tab
// Live bits (hearts floating, strokes, new notes) ride the chat socket.
// Heart counts are for admins only; listeners just see hearts float.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { hasSlur, SLUR_REPLY } = require('../moderation');

function createFun({ app, httpsAgent, AZURACAST_HOST, STATION_SHORTCODE, AZURACAST_API_KEY, DATA_DIR, chat }) {
  const dir = path.join(DATA_DIR, 'fun');
  fs.mkdirSync(dir, { recursive: true });
  const file = n => path.join(dir, n);
  const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch (e) { return d; } };
  const readLines = n => { try { return fs.readFileSync(file(n), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
  const timers = {};
  const saveSoon = (n, get) => { clearTimeout(timers[n]); timers[n] = setTimeout(() => fs.promises.writeFile(file(n), JSON.stringify(get())).catch(() => {}), 1500); };
  const append = (n, obj) => {
    let size = 0;
    try { size = fs.statSync(file(n)).size; } catch (e) {}
    if (size < 5e6) fs.promises.appendFile(file(n), JSON.stringify(obj) + '\n').catch(() => {});
  };
  const clean = (s, max) => String(s || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, max);

  function az(p, { key = false } = {}) {
    return new Promise((resolve, reject) => {
      const req = https.get(`https://${AZURACAST_HOST}${p}`, {
        agent: httpsAgent,
        headers: key ? { 'X-API-Key': AZURACAST_API_KEY } : {}
      }, r => {
        let d = '';
        r.setEncoding('utf8');
        r.on('data', c => d += c);
        r.on('error', reject);
        r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      });
      req.setTimeout(8000, () => req.destroy(new Error('AzuraCast timeout')));
      req.on('error', reject);
    });
  }
  const artPath = u => (typeof u === 'string' && (u.match(/\/api\/station\/[^/]+\/art\/[^/?]+/) || [])[0]) || '';

  // ── hearts: tap as much as you like (everyone sees every tap float up),
  //    but each listener counts once per song per week (rolls with LOVED) ──
  const WEEK = 7 * 24 * 3600 * 1000;
  const hearted = new Map(); // songId -> Map(sessionId -> timestamp)
  const pruneHearts = (song) => {
    const map = hearted.get(song);
    if (!map) return null;
    const cutoff = Date.now() - WEEK;
    for (const [sid, t] of map) if (t < cutoff) map.delete(sid);
    return map;
  };
  readLines('hearts.jsonl').forEach(h => {
    if (Date.now() - h.t >= WEEK) return;
    if (!hearted.has(h.song)) hearted.set(h.song, new Map());
    hearted.get(h.song).set(h.sid, h.t);
  });
  const songNow = () => global.latestNowPlaying || {};
  const heartCount = id => (pruneHearts(id) || new Map()).size;

  const toAdmins = msg => {
    const payload = JSON.stringify(msg);
    chat.wss.clients.forEach(c => { if (c.isDJ && c.readyState === 1) c.send(payload); });
  };
  function onHeart(ws) {
    const np = songNow();
    chat.broadcast({ type: 'heart' }, ws); // everyone else: a heart floats up
    if (!np.id || !ws.sessionId) return;
    if (!hearted.has(np.id)) hearted.set(np.id, new Map());
    const map = pruneHearts(np.id);
    if (map.has(ws.sessionId)) return;
    const now = Date.now();
    map.set(ws.sessionId, now);
    append('hearts.jsonl', { t: now, song: np.id, artist: np.artist, title: np.title, sid: ws.sessionId });
    toAdmins({ type: 'heart_count', song: np.id, count: map.size });
  }
  function onHeartsGet(ws) {
    const np = songNow();
    if (ws.isDJ && np.id) ws.send(JSON.stringify({ type: 'heart_count', song: np.id, count: heartCount(np.id) }));
  }

  // LOVED: this week's most-hearted songs (one heart per listener per song). Ranked, no numbers.
  app.get('/api/fun/loved', (req, res) => {
    const since = Date.now() - WEEK, by = new Map();
    readLines('hearts.jsonl').forEach(h => {
      if (h.t < since) return;
      const s = by.get(h.song) || { artist: h.artist, title: h.title, n: 0 };
      s.n++;
      by.set(h.song, s);
    });
    res.json([...by.values()].sort((a, b) => b.n - a.n).slice(0, 20).map(({ artist, title }) => ({ artist, title })));
  });

  // ── notes: short posts, optionally pinned to the song that was playing ───
  const notes = readJson('notes.json', []);
  const publicNote = ({ sid, ...n }) => n; // who posted it (session) stays on the server
  const refuse = (ws, message) => ws.send(JSON.stringify({ type: 'fun_refused', message }));
  app.get('/api/fun/notes', (req, res) => res.json(notes.slice(0, 100).map(publicNote)));

  function onNote(ws, data) {
    if (!ws.userHandle) return ws.send(JSON.stringify({ type: 'error', code: 'handle_required', message: 'pick a handle first' }));
    if (chat.isMuted(ws.sessionId, ws.userHandle)) return;
    const text = clean(data.text, 280);
    if (!text) return;
    if (hasSlur(text)) return refuse(ws, SLUR_REPLY);
    // 5 notes a minute each, so one person can't push everyone else's notes off the board
    ws.noteTimes = (ws.noteTimes || []).filter(t => Date.now() - t < 60 * 1000);
    if (ws.noteTimes.length >= 5 && !ws.isDJ) return refuse(ws, 'slow down a sec. try again in a minute.');
    ws.noteTimes.push(Date.now());
    const np = songNow();
    const note = {
      id: `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      user: ws.userHandle,
      color: ws.userColor,
      text,
      song: data.withSong && np.title ? { artist: np.artist, title: np.title, art: np.art || '' } : null,
      t: Date.now(),
      sid: ws.sessionId || ''
    };
    notes.unshift(note);
    notes.length = Math.min(notes.length, 300);
    saveSoon('notes.json', () => notes);
    chat.broadcast({ type: 'note', note: publicNote(note) });
  }

  // the person who posted it, or an admin (notes from before sessions were kept go by handle)
  function onNoteDelete(ws, data) {
    const i = notes.findIndex(n => n.id === data.id);
    if (i < 0) return;
    const n = notes[i];
    const own = n.sid ? ws.sessionId && n.sid === ws.sessionId : ws.userHandle && n.user === ws.userHandle;
    if (!ws.isDJ && !own) return refuse(ws, 'only the person who posted it can delete it.');
    notes.splice(i, 1);
    saveSoon('notes.json', () => notes);
    chat.broadcast({ type: 'note_deleted', id: data.id });
  }

  // ── doodle wall: strokes as flat [x,y,x,y…] on a 6000×4000 board ────────
  // Anyone can erase or clear: it's a shared wall, things get drawn over.
  const doodle = readJson('doodle.json', []);
  let strokeId = doodle.reduce((m, s) => Math.max(m, s.id || 0), 0);
  app.get('/api/fun/doodle', (req, res) => res.json(doodle));

  function onStroke(ws, data) {
    if (chat.isMuted(ws.sessionId, ws.userHandle)) return;
    const p = Array.isArray(data.p) ? data.p.slice(0, 240) : [];
    if (p.length < 4 || p.length % 2 || !p.every((v, i) => Number.isInteger(v) && v >= 0 && v <= (i % 2 ? 4000 : 6000))) return;
    const stroke = { id: ++strokeId, p, w: data.w === 2 ? 2 : 1 };
    doodle.push(stroke);
    if (doodle.length > 40000) doodle.splice(0, doodle.length - 40000);
    saveSoon('doodle.json', () => doodle);
    chat.broadcast({ type: 'stroke', stroke }, ws);
    ws.send(JSON.stringify({ type: 'stroke_id', k: data.k, id: stroke.id })); // the drawer learns its id (for the eraser)
  }

  // where someone's pen is on the wall: passed straight on, never saved
  function onCursor(ws, data) {
    ws.cid = ws.cid || Math.random().toString(36).slice(2, 9);
    if (data.gone) return chat.broadcast({ type: 'cursor', c: ws.cid, gone: true }, ws);
    const x = Math.round(Number(data.x)), y = Math.round(Number(data.y));
    if (!(x >= 0 && x <= 6000 && y >= 0 && y <= 4000)) return;
    chat.broadcast({ type: 'cursor', c: ws.cid, x, y, down: !!data.down, n: ws.userHandle || '', col: ws.userColor || '' }, ws);
  }

  function onDoodleErase(ws, data) {
    if (!Array.isArray(data.ids) || chat.isMuted(ws.sessionId, ws.userHandle)) return;
    const gone = new Set(data.ids.slice(0, 500).map(Number));
    for (let i = doodle.length - 1; i >= 0; i--) if (gone.has(doodle[i].id)) doodle.splice(i, 1);
    saveSoon('doodle.json', () => doodle);
    chat.broadcast({ type: 'doodle_erased', ids: [...gone] });
  }

  // only admins can wipe the wall (people's doodles stay; the eraser still works line by line)
  function onDoodleClear(ws) {
    if (!ws.isDJ) return;
    doodle.length = 0;
    saveSoon('doodle.json', () => doodle);
    chat.broadcast({ type: 'doodle_cleared' });
  }

  // ── suggestions: songs to add to the rotation (the curation queue reads the file) ─
  const suggestTimes = new Map(); // ip -> [timestamps]
  app.post('/api/fun/suggest', (req, res) => {
    const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '';
    const recent = (suggestTimes.get(ip) || []).filter(t => Date.now() - t < 3600 * 1000);
    if (recent.length >= 10) return res.status(429).json({ error: 'too many suggestions right now. try again later.' });
    const s = {
      id: `s_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      artist: clean(req.body?.artist, 80),
      title: clean(req.body?.title, 120),
      link: /^https?:\/\//.test(req.body?.link || '') ? clean(req.body.link, 300) : '',
      user: clean(req.body?.user, 18).replace(/[^a-zA-Z0-9_\-.]/g, ''),
      t: Date.now()
    };
    if (!s.artist && !s.title) return res.status(400).json({ error: 'artist or title needed' });
    if (hasSlur(`${s.artist} ${s.title} ${s.user}`)) return res.status(400).json({ error: SLUR_REPLY });
    if (suggestTimes.size > 5000) suggestTimes.clear();
    suggestTimes.set(ip, [...recent, Date.now()]);
    append('suggestions.jsonl', s);
    res.json({ ok: true });
  });

  // ── crates: random requestable records (AzuraCast's request list, cached) ─
  let library = [], libraryAt = 0;
  async function getLibrary() {
    if (library.length && Date.now() - libraryAt < 15 * 60 * 1000) return library;
    const list = await az(`/api/station/${STATION_SHORTCODE}/requests`);
    if (Array.isArray(list)) {
      library = list.filter(x => x?.song?.title).map(x => ({
        id: x.request_id, artist: x.song.artist, title: x.song.title, album: x.song.album, art: artPath(x.song.art)
      }));
      libraryAt = Date.now();
    }
    return library;
  }
  app.get('/api/fun/crate', async (req, res) => {
    try {
      const lib = await getLibrary();
      const n = Math.min(40, Math.max(1, Number(req.query.n) || 24));
      const out = [];
      for (let i = 0; i < n && lib.length; i++) out.push(lib[Math.floor(Math.random() * lib.length)]);
      res.json(out);
    } catch (e) {
      res.status(502).json({ error: 'library unavailable' });
    }
  });
  async function onCrateRequest(ws, data) {
    const item = (await getLibrary().catch(() => [])).find(x => x.id === data.id);
    if (item) chat.submitTrackRequest(ws, { request_id: item.id, song: { artist: item.artist, title: item.title } });
  }

  // ── archive: manually curated shows (uploaded audio files OR picked AzuraCast playlists) ─
  // Nothing is auto-exposed from AzuraCast; only shows explicitly published in Admin appear.
  const archiveDir = path.join(dir, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  let archiveItems = readJson('archive.json', []);
  let archiveCache = null, archiveAt = 0;
  let playable = new Map(); // AzuraCast media id -> its path in the music folder
  const saveArchiveItems = () => {
    fs.writeFileSync(file('archive.json'), JSON.stringify(archiveItems, null, 2));
    archiveCache = null;
    archiveAt = 0;
  };
  async function getArchive() {
    if (archiveCache && Date.now() - archiveAt < 10 * 60 * 1000) return archiveCache;
    if (!archiveItems.length) {
      archiveCache = [];
      playable = new Map();
      archiveAt = Date.now();
      return archiveCache;
    }
    const nextPlayable = new Map();
    const resolved = await Promise.all(archiveItems.map(async item => {
      if (item.kind === 'file' && item.file) {
        const fp = path.join(archiveDir, path.basename(item.file));
        if (!fs.existsSync(fp)) return null;
        return {
          id: item.id,
          name: item.name,
          date: item.date || null,
          length: item.length || 0,
          cover: item.cover || '',
          tracks: [{ src: `/api/fun/play/file/${item.id}`, length: item.length || 0 }]
        };
      }
      if (item.kind === 'playlist' && item.playlistId && item.shortName) {
        // the playlist's own order (ident in, the show, ident out), not search order
        const order = await az(`/api/station/${STATION_SHORTCODE}/playlist/${Number(item.playlistId)}/order`, { key: true }).catch(() => []);
        const rows = (Array.isArray(order) ? order : []).filter(r => r.media?.id).sort((a, b) => a.weight - b.weight);
        if (!rows.length) return null;
        rows.forEach(r => nextPlayable.set(String(r.media.id), r.media.path || ''));
        return {
          id: item.id,
          name: item.name,
          date: item.date || null,
          length: rows.reduce((a, r) => a + (r.media.length || 0), 0),
          cover: item.cover || '',
          tracks: rows.map(r => ({ id: r.media.id, length: r.media.length }))
        };
      }
      return null;
    }));
    archiveCache = resolved.filter(Boolean);
    playable = nextPlayable;
    archiveAt = Date.now();
    return archiveCache;
  }
  app.get('/api/fun/archive', async (req, res) => {
    try { res.json(await getArchive()); } catch (e) { res.status(502).json({ error: 'archive unavailable' }); }
  });
  app.get('/api/fun/play/file/:id', (req, res) => {
    const id = String(req.params.id);
    if (!/^a_[a-z0-9]+$/i.test(id)) return res.status(404).end();
    const item = archiveItems.find(x => x.id === id && x.kind === 'file' && x.file);
    if (!item) return res.status(404).end();
    const fp = path.join(archiveDir, path.basename(item.file));
    if (!fs.existsSync(fp)) return res.status(404).end();
    res.sendFile(fp);
  });
  app.get('/api/fun/play/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!/^\d+$/.test(id)) return res.status(404).end();
    if (!archiveAt) await getArchive().catch(() => {});
    if (!playable.has(id)) return res.status(404).end();
    // straight off the music folder when it's mounted: seeking (−10 / +30, the bar) needs
    // range requests, and AzuraCast's /play always sends the whole file from the start
    const music = process.env.MUSIC_DIR;
    if (music && playable.get(id)) {
      const fp = path.resolve(music, playable.get(id));
      if (fp.startsWith(path.resolve(music) + path.sep) && fs.existsSync(fp)) return res.sendFile(fp);
    }
    const up = https.get(`https://${AZURACAST_HOST}/api/station/${STATION_SHORTCODE}/file/${id}/play`, {
      agent: httpsAgent,
      headers: Object.assign({ 'X-API-Key': AZURACAST_API_KEY }, req.headers.range ? { Range: req.headers.range } : {})
    }, r => {
      const h = {};
      ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach(k => { if (r.headers[k]) h[k] = r.headers[k]; });
      res.writeHead(r.statusCode, h);
      r.on('error', () => res.destroy());
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.status(502).end(); });
    req.on('close', () => up.destroy());
  });

  // ── history: the last hour on air, from AzuraCast's own log (cached a minute) ──
  let historyCache = null, historyAt = 0;
  app.get('/api/fun/history', async (req, res) => {
    if (historyCache && Date.now() - historyAt < 60000) return res.json(historyCache);
    try {
      const end = new Date(), start = new Date(end - 3600 * 1000);
      const rows = await az(`/api/station/${STATION_SHORTCODE}/history?start=${start.toISOString()}&end=${end.toISOString()}`, { key: true });
      historyCache = (Array.isArray(rows) ? rows : []).filter(r => r.song && r.is_visible !== false).map(r => ({
        t: r.played_at,
        len: r.duration || 0,
        title: r.song.title || r.song.text || '',
        artist: r.song.artist || '',
        art: artPath(r.song.art)
      }));
      historyAt = Date.now();
      res.json(historyCache);
    } catch (e) { res.status(502).json({ error: 'history unavailable' }); }
  });

  // ── films: a hand-kept list ───────────────────────────────────────────
  app.get('/api/fun/films', (req, res) => res.json(readJson('films.json', [])));

  // socket messages this module answers; returns true when it took the message
  return {
    handle(ws, data) {
      switch (data.type) {
        case 'heart': onHeart(ws); return true;
        case 'hearts_get': onHeartsGet(ws); return true;
        case 'doodle_erase': onDoodleErase(ws, data); return true;
        case 'cursor': onCursor(ws, data); return true;
        case 'note_post': onNote(ws, data); return true;
        case 'note_delete': onNoteDelete(ws, data); return true;
        case 'stroke': onStroke(ws, data); return true;
        case 'doodle_clear': onDoodleClear(ws); return true;
        case 'crate_request': onCrateRequest(ws, data); return true;
        default: return false;
      }
    },
    // Admin helpers (used by optional private modules/admin)
    getHeartStats() {
      const since = Date.now() - WEEK, by = new Map();
      let totalWeek = 0;
      readLines('hearts.jsonl').forEach(h => {
        if (h.t < since) return;
        totalWeek++;
        const s = by.get(h.song) || { song: h.song, artist: h.artist, title: h.title, count: 0 };
        s.count++;
        by.set(h.song, s);
      });
      const np = songNow();
      return {
        currentSong: np.id ? { id: np.id, artist: np.artist, title: np.title, count: heartCount(np.id) } : null,
        totalWeek,
        lovedWeek: [...by.values()].sort((a, b) => b.count - a.count).slice(0, 25)
      };
    },
    getNotes: () => notes.slice(0, 100).map(publicNote),
    deleteNote(id) {
      const i = notes.findIndex(n => n.id === id);
      if (i < 0) return false;
      notes.splice(i, 1);
      saveSoon('notes.json', () => notes);
      chat.broadcast({ type: 'note_deleted', id });
      return true;
    },
    getDoodleCount: () => doodle.length,
    clearDoodle() {
      doodle.length = 0;
      saveSoon('doodle.json', () => doodle);
      chat.broadcast({ type: 'doodle_cleared' });
    },
    getSuggestions: () => readLines('suggestions.jsonl').reverse(),
    deleteSuggestion(id) {
      const keep = readLines('suggestions.jsonl').filter(s => s.id !== id);
      fs.writeFileSync(file('suggestions.jsonl'), keep.map(s => JSON.stringify(s)).join('\n') + (keep.length ? '\n' : ''));
    },
    clearSuggestions() {
      fs.writeFileSync(file('suggestions.jsonl'), '');
    },
    archiveDir,
    getArchiveItems: () => archiveItems.slice(),
    addArchiveItem(item) {
      const id = item.id || `a_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const entry = {
        id,
        kind: item.kind === 'file' ? 'file' : 'playlist',
        name: clean(item.name, 100) || 'Untitled Show',
        date: /^\d{4}-\d{2}-\d{2}$/.test(item.date || '') ? item.date : new Date().toISOString().slice(0, 10),
        length: Math.max(0, Number(item.length) || 0)
      };
      if (entry.kind === 'file') {
        entry.file = path.basename(String(item.file || ''));
      } else {
        entry.playlistId = Number(item.playlistId);
        entry.shortName = clean(item.shortName, 120);
      }
      archiveItems.unshift(entry);
      saveArchiveItems();
      return entry;
    },
    // rename a show / change its air date
    updateArchiveItem(id, { name, date } = {}) {
      const item = archiveItems.find(x => x.id === id);
      if (!item) return null;
      if (name !== undefined) item.name = clean(name, 100) || item.name;
      if (date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date)) item.date = date;
      saveArchiveItems();
      return item;
    },
    // a show's square cover (a /media/covers/... path); returns the old one so it can be thrown away
    setArchiveCover(id, cover) {
      const item = archiveItems.find(x => x.id === id);
      if (!item) return null;
      const old = item.cover || '';
      item.cover = clean(cover, 300);
      saveArchiveItems();
      return old;
    },
    deleteArchiveItem(id) {
      const i = archiveItems.findIndex(x => x.id === id);
      if (i < 0) return false;
      const [removed] = archiveItems.splice(i, 1);
      if (removed.kind === 'file' && removed.file) {
        try { fs.unlinkSync(path.join(archiveDir, path.basename(removed.file))); } catch (e) {}
      }
      saveArchiveItems();
      return true;
    },
    async listAzuraCastPlaylists() {
      const lists = await az(`/api/station/${STATION_SHORTCODE}/playlists`, { key: true });
      return (Array.isArray(lists) ? lists : []).filter(p => p.name !== 'default').map(p => ({
        id: p.id,
        name: p.name.replace(/\s+/g, ' ').trim(),
        shortName: p.short_name,
        numSongs: p.num_songs || 0
      }));
    },
    getFilms: () => readJson('films.json', []),
    saveFilms(list) {
      const cleaned = (Array.isArray(list) ? list : []).map(f => ({
        title: clean(f.title, 120),
        by: clean(f.by, 80),
        year: clean(f.year, 10),
        src: clean(f.src, 300),
        poster: clean(f.poster, 300),
        yt: /^[\w-]{11}$/.test(f.yt || '') ? f.yt : '',
        length: Math.max(0, Math.round(Number(f.length) || 0))
      })).filter(f => f.title && f.src);
      fs.writeFileSync(file('films.json'), JSON.stringify(cleaned, null, 2));
      return cleaned;
    }
  };
}

module.exports = { createFun };
