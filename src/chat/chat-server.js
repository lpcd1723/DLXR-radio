const https = require('https');
const { WebSocketServer, WebSocket } = require('ws');
const { hasSlur, SLUR_REPLY } = require('../moderation');

const HANDLE_COLORS = [
  '#6DA871', // sage green
  '#66999E', // slate teal
  '#8F72D5', // lavender violet
  '#00cc55', // neon green
  '#00bbdd', // neon cyan
  '#ff4477', // hot pink
  '#ffaa00', // gold
  '#a855f7', // purple
  '#ff5522', // orange
  '#3b82f6', // electric blue
  '#10b981', // emerald
  '#f43f5e', // rose
  '#06b6d4'  // teal
];

function getHandleColor(name) {
  name = String(name || "");
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash << 5) - hash + name.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % HANDLE_COLORS.length;
  return HANDLE_COLORS[idx];
}

function sanitizeMessage(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
}

function createChatServer(options) {
  const {
    server,
    httpsAgent,
    AZURACAST_HOST,
    STATION_SHORTCODE,
    AZURACAST_API_KEY,
    isAdminKey
  } = options;

  // ws defaults to 100MB frames; chat messages are well under 1KB.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const MAX_HISTORY = 100;
  const chatHistory = [];
  const mutedSessions = new Map();
  const sessionRequestCooldowns = new Map();
  const REQUEST_COOLDOWN_MS = 60 * 1000; // 60s per individual session
  let extraHandler = null; // set by the FUN module: (ws, data) => handled?

  function isMuted(sessionId, handle) {
    const now = Date.now();
    if (sessionId && mutedSessions.has(sessionId)) {
      if (now < mutedSessions.get(sessionId)) return true;
      mutedSessions.delete(sessionId);
    }
    if (handle && mutedSessions.has(handle.toLowerCase())) {
      if (now < mutedSessions.get(handle.toLowerCase())) return true;
      mutedSessions.delete(handle.toLowerCase());
    }
    return false;
  }

  // except: one socket to skip (the sender already drew its own heart/stroke)
  function broadcast(data, except = null) {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    for (const client of wss.clients) {
      if (client !== except && client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  function getOnlineRoster() {
    const list = [];
    for (const client of wss.clients) {
      // Listeners without a handle stay out of the list; "N online" still counts them
      if (client.readyState === WebSocket.OPEN && client.userHandle) {
        list.push({
          handle: client.userHandle,
          color: client.userColor || '#00cc55',
          isDJ: client.isDJ || false,
          badge: client.isDJ ? (client.badge || 'ADMIN') : null
        });
      }
    }
    return list;
  }

  // Visitors only show "N online", so they get the count, and only when it changes.
  // Names stay server-side (the admin page reads getOnlineRoster() directly).
  let lastSentOnline = -1;
  function broadcastPresence() {
    const online = wss.clients.size;
    if (online === lastSentOnline) return;
    lastSentOnline = online;
    broadcast({ type: 'presence', online });
  }

  function getVirtualIp(sessionId, clientIp) {
    const seed = `${clientIp || '127.0.0.1'}_${sessionId || 'default'}`;
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = (hash << 5) - hash + seed.charCodeAt(i);
      hash |= 0;
    }
    const o1 = 10;
    const o2 = (Math.abs(hash) >> 16) & 255;
    const o3 = (Math.abs(hash) >> 8) & 255;
    const o4 = Math.max(1, Math.abs(hash) & 254);
    return `${o1}.${o2}.${o3}.${o4}`;
  }

  function checkSessionRequestLimit(sessionId, isDJ) {
    if (isDJ) return { allowed: true };
    const now = Date.now();
    const lastTime = sessionRequestCooldowns.get(sessionId) || 0;
    const elapsed = now - lastTime;
    if (elapsed < REQUEST_COOLDOWN_MS) {
      const remainingSec = Math.ceil((REQUEST_COOLDOWN_MS - elapsed) / 1000);
      return { allowed: false, remainingSec };
    }
    return { allowed: true };
  }

  function recordSessionRequest(sessionId) {
    if (!sessionId) return;
    sessionRequestCooldowns.set(sessionId, Date.now());
    if (sessionRequestCooldowns.size > 2000) {
      const cutoff = Date.now() - 3600000;
      for (const [k, v] of sessionRequestCooldowns) {
        if (v < cutoff) sessionRequestCooldowns.delete(k);
      }
    }
  }

  // ── request queue: what listeners asked for, until it plays (or 3h pass) ──
  const requestQueue = [];
  let requestOn = null; // the request playing right now
  const reqKey = (artist, title) => `${artist || ''}|${title || ''}`.toLowerCase().replace(/\s+/g, ' ').trim();
  const queuePayload = () => ({
    type: 'requests',
    queue: requestQueue.map(r => ({ title: r.title, artist: r.artist, handle: r.handle, color: r.color })),
    on: requestOn && { title: requestOn.title, artist: requestOn.artist, handle: requestOn.handle, color: requestOn.color }
  });
  function sendQueue(to) {
    if (to) to.send(JSON.stringify(queuePayload()));
    else broadcast(queuePayload());
  }
  // when a queued song comes on: everyone's player says who asked for it
  const requestTimer = setInterval(() => {
    const np = global.latestNowPlaying;
    const key = np ? reqKey(np.artist, np.title) : '';
    let changed = false;
    for (let i = requestQueue.length - 1; i >= 0; i--) {
      if (Date.now() - requestQueue[i].at > 3 * 3600 * 1000) { requestQueue.splice(i, 1); changed = true; }
    }
    if (requestOn && requestOn.key !== key) { requestOn = null; changed = true; }
    const i = key ? requestQueue.findIndex(r => r.key === key) : -1;
    if (i >= 0) {
      requestOn = requestQueue.splice(i, 1)[0];
      changed = true;
    }
    if (changed) sendQueue();
  }, 5000);
  requestTimer.unref?.();

  async function submitTrackRequest(ws, trackItem) {
    const sessionId = ws.sessionId || ws.userHandle || 'anon';
    const cooldownCheck = checkSessionRequestLimit(sessionId, ws.isDJ);

    if (!cooldownCheck.allowed) {
      ws.send(JSON.stringify({
        type: 'message',
        message: {
          id: `bot_${Date.now()}`,
          user: 'CHATGBB',
          userColor: '#00cc55',
          text: `[!] Please wait ${cooldownCheck.remainingSec}s before requesting another track.`,
          timestamp: new Date().toISOString()
        }
      }));
      return;
    }

    const reqId = trackItem.request_id;
    const trackName = `${trackItem.song?.title || 'Unknown'} by ${trackItem.song?.artist || 'Unknown'}`;
    const postUrl = `https://${AZURACAST_HOST}/api/station/${STATION_SHORTCODE}/request/${reqId}`;
    const virtualIp = getVirtualIp(sessionId, ws.clientIp);

    try {
      const postRes = await new Promise((resolve, reject) => {
        const req = https.request(postUrl, {
          method: 'POST',
          agent: httpsAgent,
          headers: Object.assign({
            'Content-Type': 'application/json',
            'X-Forwarded-For': virtualIp,
            'X-Real-IP': virtualIp,
            'CF-Connecting-IP': virtualIp
          }, // admins request as the station, which AzuraCast doesn't hold to its one-request-per-listener wait
          ws.isDJ && AZURACAST_API_KEY ? { 'X-API-Key': AZURACAST_API_KEY } : {})
        }, (r) => {
          let d = '';
          r.setEncoding('utf8');
          r.on('data', chunk => d += chunk);
          r.on('error', reject); // a dropped connection would otherwise hang the request forever
          r.on('end', () => {
            try { resolve(JSON.parse(d)); } catch (e) { resolve({ success: true }); }
          });
        });
        req.setTimeout(5000, () => req.destroy(new Error('AzuraCast timeout')));
        req.on('error', reject);
        req.end();
      });

      if (postRes && postRes.success === false) {
        ws.send(JSON.stringify({
          type: 'message',
          message: {
            id: `bot_${Date.now()}`,
            user: 'CHATGBB',
            userColor: '#00cc55',
            text: `[!] Could not queue "${trackName}": ${postRes.message || 'Request limit reached'}`,
            timestamp: new Date().toISOString()
          }
        }));
        return;
      }

      recordSessionRequest(sessionId);

      // no public chat line (it flooded the chat): the request joins the QUEUE everyone can
      // open from the chat header, and only the requester gets a line here
      requestQueue.push({
        key: reqKey(trackItem.song?.artist, trackItem.song?.title),
        title: trackItem.song?.title || 'Unknown',
        artist: trackItem.song?.artist || '',
        handle: ws.userHandle || '',
        color: ws.userColor || '',
        at: Date.now()
      });
      if (requestQueue.length > 50) requestQueue.shift();
      sendQueue();
      // no chat line: the QUEUE chip is the confirmation (it opens for a moment for the requester)
      ws.send(JSON.stringify({ type: 'request_ok', title: trackItem.song?.title || '', artist: trackItem.song?.artist || '' }));
      ws.pendingRequests = null;
    } catch (err) {
      ws.send(JSON.stringify({
        type: 'message',
        message: {
          id: `bot_${Date.now()}`,
          user: 'CHATGBB',
          userColor: '#00cc55',
          text: `[!] Error submitting request: ${err.message}`,
          timestamp: new Date().toISOString()
        }
      }));
    }
  }

  async function searchAndQueueRequest(ws, query) {
    try {
      const apiUrl = `https://${AZURACAST_HOST}/api/station/${STATION_SHORTCODE}/requests`;
      const res = await new Promise((resolve, reject) => {
        const req = https.get(apiUrl, { agent: httpsAgent }, (r) => {
          let d = '';
          r.setEncoding('utf8');
          r.on('data', chunk => d += chunk);
          r.on('error', reject);
          r.on('end', () => {
            try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
          });
        });
        req.setTimeout(5000, () => req.destroy(new Error('AzuraCast timeout')));
        req.on('error', reject);
      });

      if (!Array.isArray(res) || res.length === 0) {
        ws.send(JSON.stringify({
          type: 'message',
          message: {
            id: `bot_${Date.now()}`,
            user: 'CHATGBB',
            userColor: '#00cc55',
            text: `[!] Song requests are currently unavailable on this station.`,
            timestamp: new Date().toISOString()
          }
        }));
        return;
      }

      const q = query.toLowerCase().trim();
      const matches = res.filter(item => {
        const text = (item.song?.text || `${item.song?.artist} ${item.song?.title}`).toLowerCase();
        return text.includes(q);
      });

      if (matches.length === 0) {
        ws.send(JSON.stringify({
          type: 'message',
          message: {
            id: `bot_${Date.now()}`,
            user: 'CHATGBB',
            userColor: '#00cc55',
            text: `No tracks matching "${query}" found in station library.`,
            timestamp: new Date().toISOString()
          }
        }));
        return;
      }

      if (matches.length === 1) {
        await submitTrackRequest(ws, matches[0]);
        return;
      }

      // Multiple matches (up to 5)
      const topMatches = matches.slice(0, 5);
      ws.pendingRequests = topMatches;

      const listStr = topMatches.map((m, idx) => `${idx + 1}. ${m.song?.title || 'Unknown'} by ${m.song?.artist || 'Unknown'}`).join('\n');
      ws.send(JSON.stringify({
        type: 'message',
        message: {
          id: `bot_${Date.now()}`,
          user: 'CHATGBB',
          userColor: '#00cc55',
          text: `Found multiple matches:\n${listStr}\nType /request 1 to /request ${topMatches.length} to queue.`,
          timestamp: new Date().toISOString()
        }
      }));
    } catch (err) {
      ws.send(JSON.stringify({
        type: 'message',
        message: {
          id: `bot_${Date.now()}`,
          user: 'CHATGBB',
          userColor: '#00cc55',
          text: `[!] Failed to search library: ${err.message}`,
          timestamp: new Date().toISOString()
        }
      }));
    }
  }

  function heartbeat() {
    this.isAlive = true;
  }

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.isDJ = false;
    ws.badge = null;
    ws.pendingRequests = null;
    ws.on('pong', heartbeat);

    const ip = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
    // No handle until the listener picks one; chatting needs a handle.
    let userHandle = null;
    // Random start colour: a whole room on one venue IP shouldn't all share one colour
    let userColor = HANDLE_COLORS[Math.floor(Math.random() * HANDLE_COLORS.length)];
    ws.clientIp = ip;
    ws.userHandle = userHandle;
    ws.userColor = userColor;

    // Send initial state & recent chat history to new connection
    ws.send(JSON.stringify({
      type: 'init',
      userColor: userColor,
      online: wss.clients.size,
      history: chatHistory
    }));
    sendQueue(ws);

    // Notify everyone of the updated online count
    broadcastPresence();

    ws.on('message', async (rawData) => {
      try {
        const data = JSON.parse(rawData.toString());

        if (data.type === 'ping') {
          ws.isAlive = true;
          ws.send(JSON.stringify({ type: 'pong' }));
          return;
        }

        if (data.type === 'auth_dj') {
          const key = String(data.key || '').trim();
          if (isAdminKey(key, ws.clientIp)) {
            ws.isDJ = true;
            if (!ws.badge) ws.badge = 'ADMIN';
            ws.send(JSON.stringify({
              type: 'auth_success',
              isDJ: true,
              badge: ws.badge
            }));
            ws.send(JSON.stringify({
              type: 'message',
              message: {
                id: `bot_${Date.now()}`,
                user: 'CHATGBB',
                userColor: '#00cc55',
                text: `Verified as admin. Badge: [${ws.badge}]. /title <name> changes it.`,
                timestamp: new Date().toISOString()
              }
            }));
            broadcastPresence();
          } else {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Authentication failed: invalid passkey.'
            }));
          }
          return;
        }

        // first id wins: a connection can't swap ids to dodge a mute or heart a song twice
        if (data.sessionId && !ws.sessionId) {
          ws.sessionId = String(data.sessionId).slice(0, 40);
        }

        // FUN window messages (hearts, doodle strokes, notes, crate requests)
        if (extraHandler && extraHandler(ws, data)) return;

        if (data.type === 'set_color') {
          const color = String(data.color || '').trim();
          if (/^#[0-9a-fA-F]{6}$/.test(color)) {
            userColor = color;
            ws.userColor = userColor;
            ws.send(JSON.stringify({
              type: 'color_updated',
              userColor: userColor
            }));
            broadcastPresence();
          }
          return;
        }

        if (data.type === 'set_handle') {
          let newHandle = String(data.handle || '').trim().replace(/[^a-zA-Z0-9_\-\.]/g, '');
          if (!newHandle) return;
          if (hasSlur(newHandle)) {
            ws.send(JSON.stringify({ type: 'error', message: SLUR_REPLY }));
            return;
          }
          if (newHandle.length > 18) newHandle = newHandle.substring(0, 18);
          userHandle = newHandle;
          if (data.color && /^#[0-9a-fA-F]{6}$/.test(data.color)) {
            userColor = data.color;
          } else {
            userColor = getHandleColor(userHandle);
          }
          ws.userHandle = userHandle;
          ws.userColor = userColor;
          ws.send(JSON.stringify({
            type: 'handle_updated',
            handle: userHandle,
            userColor: userColor
          }));
          broadcastPresence();
          return;
        }

        if (data.type === 'message') {
          if (isMuted(ws.sessionId, userHandle)) {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'You are currently muted from chat by an admin.'
            }));
            return;
          }

          const rawText = String(data.text || '').trim();
          if (!rawText) return;
          if (rawText.length > 280) {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Message too long (max 280 characters)'
            }));
            return;
          }

          if (data.handle) {
            let customHandle = String(data.handle).trim().replace(/[^a-zA-Z0-9_\-\.]/g, '');
            if (customHandle && customHandle.length <= 18 && !hasSlur(customHandle)) {
              userHandle = customHandle;
              if (data.color && /^#[0-9a-fA-F]{6}$/.test(data.color)) {
                userColor = data.color;
              } else if (!ws.userColor || ws.userColor === getHandleColor(ws.userHandle)) {
                userColor = getHandleColor(userHandle);
              }
              ws.userHandle = userHandle;
              ws.userColor = userColor;
            }
          }

          if (!userHandle) {
            ws.send(JSON.stringify({
              type: 'error',
              code: 'handle_required',
              message: 'Username required to chat!'
            }));
            return;
          }

          // FAIL-SAFE COMMAND INTERCEPTION: Never broadcast any command starting with /
          if (rawText.startsWith('/')) {
            const parts = rawText.slice(1).trim().split(/\s+/);
            const cmd = parts[0].toLowerCase();
            const args = parts.slice(1).join(' ');

            // Admin / Broadcaster Authentication: /auth <key> or /dj <key> or /login <key>
            if (cmd === 'auth' || cmd === 'dj' || cmd === 'login' || cmd === 'pass' || cmd === 'ath' || cmd === 'aut') {
              if (isAdminKey(args, ws.clientIp)) {
                ws.isDJ = true;
                if (!ws.badge) ws.badge = 'ADMIN';
                ws.send(JSON.stringify({
                  type: 'auth_success',
                  isDJ: true,
                  badge: ws.badge
                }));
                ws.send(JSON.stringify({
                  type: 'message',
                  message: {
                    id: `bot_${Date.now()}`,
                    user: 'CHATGBB',
                    userColor: '#00cc55',
                    text: `Verified as admin. Badge: [${ws.badge}]. /title <name> changes it.`,
                    timestamp: new Date().toISOString()
                  }
                }));
                broadcastPresence();
              } else {
                ws.send(JSON.stringify({
                  type: 'error',
                  message: 'Authentication failed: invalid passkey.'
                }));
              }
              return;
            }

            // Custom badge title command: /title <name> or /badge <name>
            if (cmd === 'title' || cmd === 'badge' || cmd === 'role') {
              if (!ws.isDJ) {
                ws.send(JSON.stringify({
                  type: 'error',
                  message: 'Admin access required. Authenticate first with /auth <passkey>.'
                }));
                return;
              }

              if (!args) {
                ws.send(JSON.stringify({
                  type: 'message',
                  message: {
                    id: `bot_${Date.now()}`,
                    user: 'CHATGBB',
                    userColor: '#00cc55',
                    text: `Active badge: [${ws.badge || 'ADMIN'}]. Type /title <name> to change it (e.g. /title TOP DAWG, /title HOST).`,
                    timestamp: new Date().toISOString()
                  }
                }));
                return;
              }

              let cleanTitle = args.trim().replace(/[^a-zA-Z0-9_\-\. ]/g, '').slice(0, 14).toUpperCase();
              if (!cleanTitle) cleanTitle = 'ADMIN';
              ws.badge = cleanTitle;

              ws.send(JSON.stringify({
                type: 'message',
                message: {
                  id: `bot_${Date.now()}`,
                  user: 'CHATGBB',
                  userColor: '#00cc55',
                  text: `Badge is now [${ws.badge}]`,
                  timestamp: new Date().toISOString()
                }
              }));
              broadcastPresence();
              return;
            }

            // Admin Clear All Chat: /clearall or /wipe or /clearchat
            if (cmd === 'clearall' || cmd === 'wipe' || cmd === 'clearchat') {
              if (!ws.isDJ) {
                ws.send(JSON.stringify({
                  type: 'error',
                  message: 'Admin access required.'
                }));
                return;
              }

              chatHistory.length = 0;
              broadcast({
                type: 'chat_cleared'
              });
              broadcast({
                type: 'message',
                message: {
                  id: `sys_${Date.now()}`,
                  user: 'SYSTEM',
                  userColor: '#ff2277',
                  text: 'Chat was cleared by an admin.',
                  timestamp: new Date().toISOString()
                }
              });
              return;
            }

            // Admin Mute User: /mute <handle> [minutes]
            if (cmd === 'mute') {
              if (!ws.isDJ) {
                ws.send(JSON.stringify({
                  type: 'error',
                  message: 'Admin access required.'
                }));
                return;
              }

              const targetParts = args.split(/\s+/);
              const targetHandle = targetParts[0]?.replace(/^@/, '');
              const minutes = parseInt(targetParts[1], 10) || 5;

              if (!targetHandle) {
                ws.send(JSON.stringify({
                  type: 'message',
                  message: {
                    id: `bot_${Date.now()}`,
                    user: 'CHATGBB',
                    userColor: '#00cc55',
                    text: 'Usage: /mute <handle> [minutes] (e.g. /mute troll 10)',
                    timestamp: new Date().toISOString()
                  }
                }));
                return;
              }

              const unMuteTime = Date.now() + (minutes * 60 * 1000);
              mutedSessions.set(targetHandle.toLowerCase(), unMuteTime);

              for (const client of wss.clients) {
                if (client.userHandle && client.userHandle.toLowerCase() === targetHandle.toLowerCase()) {
                  if (client.sessionId) mutedSessions.set(client.sessionId, unMuteTime);
                  client.send(JSON.stringify({
                    type: 'message',
                    message: {
                      id: `bot_${Date.now()}`,
                      user: 'CHATGBB',
                      userColor: '#ff2277',
                      text: `[!] You have been muted by an admin for ${minutes} minute(s).`,
                      timestamp: new Date().toISOString()
                    }
                  }));
                }
              }

              ws.send(JSON.stringify({
                type: 'message',
                message: {
                  id: `bot_${Date.now()}`,
                  user: 'CHATGBB',
                  userColor: '#00cc55',
                  text: `Muted @${targetHandle} for ${minutes} min.`,
                  timestamp: new Date().toISOString()
                }
              }));
              return;
            }

            // Admin Unmute User: /unmute <handle>
            if (cmd === 'unmute') {
              if (!ws.isDJ) {
                ws.send(JSON.stringify({
                  type: 'error',
                  message: 'Admin access required.'
                }));
                return;
              }

              const targetHandle = args.split(/\s+/)[0]?.replace(/^@/, '');
              if (!targetHandle) {
                ws.send(JSON.stringify({
                  type: 'message',
                  message: {
                    id: `bot_${Date.now()}`,
                    user: 'CHATGBB',
                    userColor: '#00cc55',
                    text: 'Usage: /unmute <handle>',
                    timestamp: new Date().toISOString()
                  }
                }));
                return;
              }

              mutedSessions.delete(targetHandle.toLowerCase());

              for (const client of wss.clients) {
                if (client.userHandle && client.userHandle.toLowerCase() === targetHandle.toLowerCase()) {
                  if (client.sessionId) mutedSessions.delete(client.sessionId);
                  client.send(JSON.stringify({
                    type: 'message',
                    message: {
                      id: `bot_${Date.now()}`,
                      user: 'CHATGBB',
                      userColor: '#00cc55',
                      text: 'You can chat again.',
                      timestamp: new Date().toISOString()
                    }
                  }));
                }
              }

              ws.send(JSON.stringify({
                type: 'message',
                message: {
                  id: `bot_${Date.now()}`,
                  user: 'CHATGBB',
                  userColor: '#00cc55',
                  text: `Unmuted @${targetHandle}.`,
                  timestamp: new Date().toISOString()
                }
              }));
              return;
            }

            // Song request command: /request <query>
            if (cmd === 'request' || cmd === 'req') {
              if (!args) {
                ws.send(JSON.stringify({
                  type: 'message',
                  message: {
                    id: `bot_${Date.now()}`,
                    user: 'CHATGBB',
                    userColor: '#00cc55',
                    text: 'Usage: /request <song title or artist> (e.g. /request aphex twin)',
                    timestamp: new Date().toISOString()
                  }
                }));
                return;
              }

              // Check if user is picking a number from pending multiple matches
              const numChoice = parseInt(args, 10);
              if (!isNaN(numChoice) && ws.pendingRequests && Array.isArray(ws.pendingRequests)) {
                const selected = ws.pendingRequests[numChoice - 1];
                if (selected) {
                  await submitTrackRequest(ws, selected);
                  return;
                }
              }

              await searchAndQueueRequest(ws, args);
              return;
            }

            if (cmd === 'np' || cmd === 'track' || cmd === 'song') {
              const np = global.latestNowPlaying;
              const npText = np 
                ? `Now playing: ${np.title} by ${np.artist} [${np.show}]`
                : `Now playing: IADT Radio live stream`;
              ws.send(JSON.stringify({
                type: 'message',
                message: {
                  id: `bot_${Date.now()}`,
                  user: 'CHATGBB',
                  userColor: '#00cc55',
                  text: sanitizeMessage(npText),
                  timestamp: new Date().toISOString()
                }
              }));
              return;
            }

            if (cmd === 'listeners' || cmd === 'stats') {
              const np = global.latestNowPlaying;
              const statsText = `Listening: ${np?.listeners ?? '1'} · in chat: ${wss.clients.size}`;
              ws.send(JSON.stringify({
                type: 'message',
                message: {
                  id: `bot_${Date.now()}`,
                  user: 'CHATGBB',
                  userColor: '#00cc55',
                  text: sanitizeMessage(statsText),
                  timestamp: new Date().toISOString()
                }
              }));
              return;
            }

            if (cmd === 'help' || cmd === 'adminhelp' || cmd === 'ahelp') {
              let helpText = 'Commands:\n/request <song>  request a track\n/np  what is playing\n/listeners  who is tuned in\n/clear  clear your chat window\n/help  this list';
              if (ws.isDJ) {
                helpText += '\n\nAdmin:\n/title <name>  change your badge\n/clearall  wipe chat for everyone\n/mute <user> [mins]  mute someone\n/unmute <user>  unmute them';
              }
              ws.send(JSON.stringify({
                type: 'message',
                message: {
                  id: `bot_${Date.now()}`,
                  user: 'CHATGBB',
                  userColor: '#00cc55',
                  text: sanitizeMessage(helpText),
                  timestamp: new Date().toISOString()
                }
              }));
              return;
            }

            // Unrecognized command: fail-safe private response
            ws.send(JSON.stringify({
              type: 'message',
              message: {
                id: `bot_${Date.now()}`,
                user: 'CHATGBB',
                userColor: '#00cc55',
                text: `Unrecognized command "/${cmd}". Type /help to see available commands.`,
                timestamp: new Date().toISOString()
              }
            }));
            return;
          }

          // slurs never reach the room (swearing is fine); the sender is told why
          if (hasSlur(rawText)) {
            ws.send(JSON.stringify({ type: 'error', message: SLUR_REPLY }));
            return;
          }

          const msgObj = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            user: userHandle,
            userColor: userColor,
            isDJ: ws.isDJ || false,
            badge: ws.isDJ ? (ws.badge || 'ADMIN') : null,
            text: sanitizeMessage(rawText),
            timestamp: new Date().toISOString()
          };

          chatHistory.push(msgObj);
          if (chatHistory.length > MAX_HISTORY) {
            chatHistory.shift();
          }

          broadcast({
            type: 'message',
            message: msgObj
          });
        }
      } catch (err) {
        console.error('WS message parse error:', err.message);
      }
    });

    ws.on('close', () => {
      broadcastPresence();
    });

    ws.on('error', (err) => {
      console.error('WS client error:', err.message);
    });
  });

  // Periodic ping interval to clean dead connections
  const pingInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  wss.on('close', () => {
    clearInterval(pingInterval);
    clearInterval(requestTimer);
  });

  // HTTP Upgrade handler for WebSocket path /ws/chat
  server.on('upgrade', (request, socket, head) => {
    try {
      const { pathname } = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
      if (pathname === '/ws/chat') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    } catch (e) {
      socket.destroy();
    }
  });

  return {
    wss,
    chatHistory,
    mutedSessions,
    broadcast,
    getOnlineRoster,
    broadcastPresence,
    isMuted,
    submitTrackRequest,
    setExtraHandler: fn => { extraHandler = fn; }
  };
}

module.exports = { createChatServer };
