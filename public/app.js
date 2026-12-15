/**
 * DLXR // IADT College Radio Player & Butterchurn WebGL Visualizer
 */
(function () {
  'use strict';

  // ─── STATE ─────────────────────────────────────────────────────────────
  let visualizer = null;
  let audioContext = null;
  let sourceNode = null;
  let isPlaying = false;
  let hasStarted = false;
  let soundOn = true;   // SOUND ON/OFF only mutes: the stream and visualiser keep going
  let gainNode = null;
  let videoActive = false; // a show video is playing instead of the radio audio
  let ducked = false;      // FUN is playing an archive show or a film: radio muted, stream keeps going
  let radioConnectT = null; // when this browser last (re)connected to /stream (show-video delay)
  // WebKit (Safari, iOS) plays a live stream straight from the <audio> element: the Web Audio
  // graph only ever gets silence, so a gain of 0 mutes nothing. We listen on a tap and, if the
  // graph stays dead while the stream plays, mute the element itself instead.
  // Known up front for Safari and every iPhone/iPad browser (all WebKit), so the very first
  // SOUND OFF mutes; the live check below still catches anything else that behaves the same.
  const ua = navigator.userAgent;
  const webkitAudio = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ||
    (/AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(ua));
  let tapNode = null, tapBuf = null, graphHeard = false, graphDeaf = webkitAudio, deafSecs = 0;

  let presets = {};
  let presetKeys = [];
  let presetIndex = 0;
  let presetCycleTimer = null;
  let nowPlayingTimer = null;
  let typedDjKey = null; // a key typed into chat with /auth, until the server says yes or no
  let currentSongId = '';
  let currentPlaybackId = '';
  let streamStartTime = null;

  let visEnabled = true;
  let currentSkin = localStorage.getItem('dlxr_skin') || 'DARK';
  let highestZ = 70;
  const bridgeListeners = {};
  const bridgeEmit = (type, data) => (bridgeListeners[type] || []).forEach(fn => { try { fn(data); } catch (e) { console.warn('[fun]', e); } });

  // ─── DOM ELEMENTS ──────────────────────────────────────────────────────
  const canvas = document.getElementById('visualizer-canvas');
  const audio = document.getElementById('radio-audio');
  
  const startupOverlay = document.getElementById('startup-overlay');
  const startupBtn = document.getElementById('startup-btn');

  const btnPlayPause = document.getElementById('btn-play-pause');
  const playText = document.getElementById('play-text');
  const playerWidget = document.getElementById('player-widget');
  const albumArtImg = document.getElementById('album-art-img');
  
  const trackTitleVal = document.getElementById('track-title-val');
  const trackArtistVal = document.getElementById('track-artist-val');
  const trackBeforeVal = document.getElementById('track-before-val');
  const playerNextK = document.getElementById('player-next-k');
  const playerNextVal = document.getElementById('player-next-val');
  const showsNow = document.getElementById('shows-now');
  const onAirLabel = document.getElementById('live-indicator-text');
  const playerStationTitle = document.getElementById('player-station-title');

  const btnToggleVis = document.getElementById('btn-toggle-vis');
  const btnToggleSkin = document.getElementById('btn-toggle-skin');

  const navButtons = document.querySelectorAll('.nav-btn');
  const overlayAbout = document.getElementById('overlay-about');
  const overlayShows = document.getElementById('overlay-shows');

  const winVideo = document.getElementById('win-video');
  // WATCH (the nav's old VIDEO slot): the live show when one is on air, the films under it
  if (winVideo && !winVideo.style.height) { winVideo.style.width = 'clamp(520px, 58vw, 1000px)'; winVideo.style.height = 'min(78vh, 760px)'; }
  const winChat = document.getElementById('win-chat');
  const winBug = document.getElementById('win-bug');
  const winFun = document.getElementById('win-fun');
  const closeWinVideo = document.getElementById('close-win-video');
  const closeWinChat = document.getElementById('close-win-chat');
  const closeWinBug = document.getElementById('close-win-bug');
  const btnToggleBug = document.getElementById('btn-toggle-bug');
  const bugReportForm = document.getElementById('bug-report-form');
  const bugStatusMsg = document.getElementById('bug-status-msg');


  const progressBarTrack = document.getElementById('progress-bar-track');
  const progressBarFill = document.getElementById('progress-bar-fill');
  const timeElapsedEl = document.getElementById('time-elapsed');
  const timeTotalEl = document.getElementById('time-total');

  // ─── 1. THEMES & SKINS ──────────────────────────────────────────────────
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let dipTimer = null, washTimer = null, visFade = null;
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  // the one moment the page changes skin: the toolbar tint follows in the same step
  function setSkinAttr(skin) {
    document.documentElement.setAttribute('data-skin', skin);
    if (themeColorMeta) themeColorMeta.content = skin === 'LIGHT' ? '#edead9' : '#000000';
  }

  // Theme flip, ~480ms in step with the moon → sun morph (hand-icons.js reads data-skin-target):
  // the visualiser dips out, the skin flips underneath it, then everything fades back in.
  // Flipping it while visible snapped its colour-invert straight to bright.
  function applySkin(skin, animate = false) {
    currentSkin = skin === 'LIGHT' ? 'LIGHT' : 'DARK';
    const root = document.documentElement;
    const next = currentSkin;
    root.setAttribute('data-skin-target', next);
    clearTimeout(dipTimer);
    clearTimeout(washTimer);
    if (animate && !reduceMotion) {
      root.classList.add('skin-wash');
      const dipVis = canvas && visEnabled;
      if (visFade) visFade.cancel();
      const fadeOut = dipVis ? canvas.animate([{ opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' }) : null;
      visFade = fadeOut;
      dipTimer = setTimeout(() => {
        setSkinAttr(next);
        if (dipVis) {
          visFade = canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
          fadeOut.cancel();
        }
        washTimer = setTimeout(() => root.classList.remove('skin-wash'), 320);
      }, 160);
    } else {
      root.classList.remove('skin-wash');
      setSkinAttr(next);
    }
    try {
      localStorage.setItem('dlxr_skin', currentSkin);
    } catch (e) {}
    if (btnToggleSkin) {
      btnToggleSkin.setAttribute('aria-label', currentSkin === 'LIGHT' ? 'Switch to dark theme' : 'Switch to light theme');
    }
  }

  if (btnToggleSkin) {
    btnToggleSkin.addEventListener('click', (e) => {
      e.stopPropagation();
      applySkin(currentSkin === 'LIGHT' ? 'DARK' : 'LIGHT', true);
    });
  }

  // ─── 2. VISUALIZER TOGGLE (SMOOTH TRANSITION) ───────────────────────────
  function setVisualizerState(enabled) {
    visEnabled = enabled;
    if (visEnabled) {
      document.body.classList.remove('vis-off');
      if (btnToggleVis) {
        btnToggleVis.classList.remove('is-active');
        btnToggleVis.setAttribute('aria-pressed', 'true');
      }
    } else {
      document.body.classList.add('vis-off');
      if (btnToggleVis) {
        btnToggleVis.classList.add('is-active');
        btnToggleVis.setAttribute('aria-pressed', 'false');
      }
    }
  }

  if (btnToggleVis) {
    btnToggleVis.addEventListener('click', (e) => {
      e.stopPropagation();
      setVisualizerState(!visEnabled);
    });
  }

  // ─── 3. BUTTERCHURN VISUALIZER PRESETS ──────────────────────────────────
  function getButterchurn() {
    return window.butterchurn?.default || window.butterchurn || null;
  }

  function getButterchurnPresets() {
    return window.butterchurnPresets?.default || window.butterchurnPresets || null;
  }

  function getButterchurnPresetsExtra() {
    return window.butterchurnPresetsExtra?.default || window.butterchurnPresetsExtra || null;
  }

  function getButterchurnExtraImages() {
    return window.butterchurnExtraImages?.default || window.butterchurnExtraImages || null;
  }

  function loadPresets() {
    try {
      const bcp = getButterchurnPresets();
      if (bcp && typeof bcp.getPresets === 'function') {
        Object.assign(presets, bcp.getPresets());
      }
      const bce = getButterchurnPresetsExtra();
      if (bce && typeof bce.getPresets === 'function') {
        Object.assign(presets, bce.getPresets());
      }
      presetKeys = Object.keys(presets);
      if (presetKeys.length > 0 && presetIndex === 0) {
        presetIndex = Math.floor(Math.random() * presetKeys.length);
      }
    } catch (err) {
      console.warn('Error loading Butterchurn presets:', err);
    }
  }

  function ensurePresets() {
    if (presetKeys.length === 0) {
      loadPresets();
    }
    return presetKeys.length > 0;
  }

  function loadPresetByIndex(idx, blendSec = 2.5) {
    ensurePresets();
    if (!visualizer || presetKeys.length === 0) return;
    presetIndex = (idx + presetKeys.length) % presetKeys.length;
    const presetKey = presetKeys[presetIndex];
    const preset = presets[presetKey];
    if (preset) {
      try {
        visualizer.loadPreset(preset, blendSec);
      } catch (err) {
        console.warn('Preset load failed:', presetKey, err);
      }
    }
  }

  function nextPreset(blendSec = 2.5) {
    ensurePresets();
    if (presetKeys.length === 0) return;
    const jump = Math.floor(Math.random() * (presetKeys.length - 1)) + 1;
    loadPresetByIndex(presetIndex + jump, blendSec);
  }

  function startPresetCycle() {
    if (presetCycleTimer) clearInterval(presetCycleTimer);
    presetCycleTimer = setInterval(() => {
      if (isPlaying && visEnabled) {
        nextPreset(3.0);
      }
    }, 18000);
  }

  function resizeVisualizer() {
    if (!canvas) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = width;
    canvas.height = height;
    if (visualizer) {
      try {
        visualizer.setRendererSize(width, height);
      } catch (e) {
        console.warn('Canvas resize error:', e);
      }
    }
  }

  // ─── 4. AUDIO & WEB AUDIO ENGINE ────────────────────────────────────────
  // All synchronous on purpose: iPhone Safari only lets audio start inside the tap itself,
  // so nothing here may await before audio.play().

  // Phones never get the visualiser: Butterchurn (~1.5MB) is only fetched on desktop
  const desktopMq = window.matchMedia('(min-width: 769px)');
  const mobileMq = window.matchMedia('(max-width: 768px)');
  let butterchurnLoading = null;
  function loadButterchurn() {
    if (butterchurnLoading) return butterchurnLoading;
    const srcs = ['/js/butterchurn.min.js', '/js/butterchurnExtraImages.min.js', '/js/butterchurnPresets.min.js', '/js/butterchurnPresetsExtra.min.js'];
    butterchurnLoading = Promise.all(srcs.map(src => new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = false; // download together, run in order
      el.onload = resolve;
      el.onerror = () => reject(new Error('failed to load ' + src));
      document.head.appendChild(el);
    }))).then(() => {
      loadPresets();
      ensureContext();
      ensureVisualizer(); // idles silently behind the startup veil until the tap
      resizeVisualizer();
    }).catch(err => console.warn('Visualiser unavailable:', err));
    return butterchurnLoading;
  }

  function ensureContext() {
    // Safari 16.4+: we're a music player. Generated sounds then ignore the iPhone silent switch
    // and mix with the stream instead of being cut off by it
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!audioContext && AudioCtx) audioContext = new AudioCtx(); // suspended until the tap
    return audioContext;
  }

  function ensureSource() {
    if (sourceNode || !audio || !audioContext) return;
    try {
      sourceNode = audioContext.createMediaElementSource(audio);
      // visualiser listens to the source, speakers go through the gain, so muting keeps the visuals
      gainNode = audioContext.createGain();
      gainNode.gain.value = soundOn ? 1 : 0;
      sourceNode.connect(gainNode);
      gainNode.connect(audioContext.destination);
      tapNode = audioContext.createAnalyser();
      tapNode.fftSize = 256;
      tapBuf = new Float32Array(tapNode.fftSize);
      sourceNode.connect(tapNode);
      if (visualizer) visualizer.connectAudio(sourceNode);
    } catch (e) {
      console.warn('Audio source node connection warning:', e);
    }
  }

  function ensureVisualizer() {
    if (visualizer || !canvas || !audioContext || !desktopMq.matches) return;
    const bc = getButterchurn();
    if (!bc || typeof bc.createVisualizer !== 'function') return;
    try {
      visualizer = bc.createVisualizer(audioContext, canvas, {
        width: window.innerWidth,
        height: window.innerHeight,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2)
      });
      const extraImgs = getButterchurnExtraImages();
      if (extraImgs && typeof extraImgs.getImages === 'function') {
        visualizer.loadExtraImages(extraImgs.getImages());
      }
      ensurePresets();
      const initialPreset = presets[presetKeys[presetIndex]];
      if (initialPreset) visualizer.loadPreset(initialPreset, 0.0);
      if (sourceNode) visualizer.connectAudio(sourceNode);
    } catch (vizErr) {
      console.error('Butterchurn visualizer creation error:', vizErr);
    }
  }

  // inside a tap: wake the context, route the stream through it
  function initAudioEngine() {
    if (!ensureContext()) return;
    ensureSource();
    ensureVisualizer();
    if (audioContext.state !== 'running') audioContext.resume().catch(() => {});
  }

  // START RADIO sound: a boombox play button, synthesised (no audio file). A sharp click,
  // the low clunk of the key going down, the latch catching, then the tape motor spinning up
  // with a little hiss that fades under the stream. ~0.7s, in time with the ticks' flight.
  function playStartSound() {
    // its own short-lived context, made inside the tap: Mac Safari won't let the visualiser's
    // context (created at page load, before any tap) make a sound, but a new one made here plays
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    let ctx;
    try { ctx = new AudioCtx(); } catch (e) { return; }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    renderStartSound(ctx);
    setTimeout(() => ctx.close().catch(() => {}), 1500);
  }

  function renderStartSound(ctx) {
    try {
      const t0 = ctx.currentTime + 0.02;
      const out = ctx.createGain();
      out.gain.value = 0.55;
      out.connect(ctx.destination);
      const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.8), ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

      const burst = (at, dur, type, freq, peak, q = 0.8) => {
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const f = ctx.createBiquadFilter();
        f.type = type; f.frequency.value = freq; f.Q.value = q;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(peak, at + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        src.connect(f); f.connect(g); g.connect(out);
        src.start(at, Math.random() * 0.2); src.stop(at + dur + 0.02);
      };
      const thump = (at, from, to, dur, peak) => {
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.setValueAtTime(from, at);
        o.frequency.exponentialRampToValueAtTime(to, at + dur);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(peak, at + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        o.connect(g); g.connect(out);
        o.start(at); o.stop(at + dur + 0.02);
      };

      burst(t0, 0.012, 'highpass', 2500, 0.9);            // click: the key's plastic edge
      thump(t0 + 0.004, 140, 48, 0.13, 0.8);              // clunk: the key going down
      burst(t0 + 0.004, 0.06, 'lowpass', 500, 0.5);       // body of the clunk
      burst(t0 + 0.075, 0.008, 'highpass', 3500, 0.45);   // latch catches
      thump(t0 + 0.075, 220, 120, 0.04, 0.25);

      const motor = ctx.createOscillator();               // tape motor spinning up
      motor.type = 'sawtooth';
      motor.frequency.setValueAtTime(35, t0 + 0.09);
      motor.frequency.exponentialRampToValueAtTime(95, t0 + 0.45);
      const mf = ctx.createBiquadFilter();
      mf.type = 'lowpass'; mf.frequency.value = 380;
      const mg = ctx.createGain();
      mg.gain.setValueAtTime(0, t0 + 0.09);
      mg.gain.linearRampToValueAtTime(0.07, t0 + 0.2);
      mg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.7);
      motor.connect(mf); mf.connect(mg); mg.connect(out);
      motor.start(t0 + 0.09); motor.stop(t0 + 0.75);

      burst(t0 + 0.1, 0.6, 'bandpass', 6000, 0.06, 0.6);  // tape hiss
    } catch (e) {
      console.warn('Start sound:', e);
    }
  }

  // Radio, not a player: once started the stream always runs at the live edge.
  // SOUND ON/OFF only mutes, there is no pause and nothing to pick up where you left off,
  // so everyone hears the same moment and no client sits on a stale buffer.
  function startExperience() {
    if (hasStarted) return;
    hasStarted = true;
    isPlaying = true; // "the stream should be running"; the watchdog keeps it that way
    initAudioEngine();
    playStartSound();
    // the tape comes in under the clunk instead of on top of it
    if (gainNode && audioContext && soundOn) {
      const t = audioContext.currentTime;
      gainNode.gain.cancelScheduledValues(t);
      gainNode.gain.setValueAtTime(0, t);
      gainNode.gain.setValueAtTime(0, t + 0.12);
      gainNode.gain.linearRampToValueAtTime(1, t + 0.75);
    }
    radioConnectT = performance.now(); // first connect (preload=none: the request starts here)
    unlockShowVideo();
    audio.play().catch(e => {
      // autoplay refused even after the tap: leave SOUND OFF showing, the next tap on it rejoins live
      if (e.name === 'NotAllowedError') { updateSoundUI(); return; }
      if (e.name !== 'AbortError') scheduleReconnect('play() failed: ' + e.name);
    });
    streamStartTime = Date.now();
    startPresetCycle();
    updateSoundUI();
    playStartupTransition();
  }

  // the stream was stopped from outside (OS interruption, failed start): rejoin live, never resume
  function rejoinLive() {
    isPlaying = true;
    initAudioEngine();
    connectFresh();
    startPresetCycle();
  }

  function updateSoundUI() {
    const on = soundOn && hasStarted && (videoActive ? !videoEl.paused : (audio && !audio.paused));
    if (playText) playText.textContent = on ? 'SOUND ON' : 'SOUND OFF';
    if (btnPlayPause) btnPlayPause.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (playerWidget) playerWidget.classList.toggle('sound-off', !on);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
  }

  function applySoundOutput() {
    if (gainNode && audioContext && !graphDeaf) {
      gainNode.gain.setTargetAtTime(soundOn && !videoActive && !ducked ? 1 : 0, audioContext.currentTime, 0.04);
      if (audio) audio.muted = false; // muting the element would also starve the visualiser
    } else if (audio) {
      audio.muted = !soundOn || videoActive || ducked;
    }
    if (typeof syncVideoSound === 'function') syncVideoSound();
  }

  function setSound(on) {
    soundOn = on;
    applySoundOutput();
    updateSoundUI();
  }

  // once a second while streaming: does real signal reach the graph?
  function checkGraph() {
    if (!tapNode || graphHeard || graphDeaf || audio.paused || audio.currentTime < 1) return;
    tapNode.getFloatTimeDomainData(tapBuf);
    if (tapBuf.some(v => v !== 0)) { graphHeard = true; return; }
    if (++deafSecs >= 3) {
      graphDeaf = true;
      console.info('[sound] Web Audio gets no signal from the stream here (WebKit): muting the <audio> element instead');
      applySoundOutput();
    }
  }

  // the player's one control: mute / unmute the live stream (starting or rejoining it if needed)
  function toggleSound() {
    if (!hasStarted) { setSound(true); startExperience(); return; }
    if (audio.paused && !videoActive) { setSound(true); rejoinLive(); return; }
    setSound(!soundOn);
  }

  function listen(on) {
    if (on && hasStarted && audio.paused && !videoActive) rejoinLive();
    else if (on && !hasStarted) startExperience();
    setSound(on);
  }

  if (startupBtn) {
    startupBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      startExperience();
    });
  }

  if (startupOverlay) {
    startupOverlay.addEventListener('click', (e) => {
      if (e.target === startupOverlay) {
        startExperience();
      }
    });
  }

  if (btnPlayPause) btnPlayPause.addEventListener('click', toggleSound);

  // ─── 5. REAL-TIME BUTTERCHURN RENDER LOOP & PROGRESS ANIMATION ──────────
  let lastFrameTime = performance.now();
  function renderFrame() {
    const now = performance.now();
    const dt = Math.min((now - lastFrameTime) / 1000, 0.1);
    lastFrameTime = now;

    if (visualizer && visEnabled && (isPlaying || !hasStarted)) {
      try {
        visualizer.render();
      } catch (e) {
        // Suppress dropped frame warnings
      }
    }

    updateProgressUI(dt);

    requestAnimationFrame(renderFrame);
  }

  // ─── 6. VOLUME (no slider in v5: one SOUND ON/OFF toggle) ───────────────
  if (audio) {
    audio.volume = 1.0;
  }

  // ─── 7. NOW PLAYING & METADATA POLLER ────────────────────────────────────
  let trackProgress = {
    duration: 0,
    startTimeSec: null,
    isLive: true,
    lastFormattedElapsed: ''
  };

  function formatSeconds(secs) {
    if (isNaN(secs) || secs < 0) return '0:00';
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function updateProgressUI(dt) {
    if (!trackProgress.isLive && trackProgress.duration > 0 && trackProgress.startTimeSec !== null) {
      const nowSec = performance.now() / 1000;
      const rawElapsed = nowSec - trackProgress.startTimeSec;
      // Continuous progression clamped to duration (holds at end until next song loads)
      const currentElapsed = Math.min(trackProgress.duration, Math.max(0, rawElapsed));

      const pct = (currentElapsed / trackProgress.duration) * 100;
      const pctString = `${pct.toFixed(2)}%`;

      if (progressBarFill) progressBarFill.style.width = pctString;

      const formatted = formatSeconds(Math.floor(currentElapsed));
      if (timeElapsedEl && trackProgress.lastFormattedElapsed !== formatted) {
        trackProgress.lastFormattedElapsed = formatted;
        timeElapsedEl.textContent = formatted;
      }
      if (timeTotalEl) {
        const totalFormatted = formatSeconds(trackProgress.duration);
        if (timeTotalEl.textContent !== totalFormatted) {
          timeTotalEl.textContent = totalFormatted;
        }
      }
    } else {
      // Live stream or unknown duration
      if (progressBarFill && progressBarFill.style.width !== '100%') progressBarFill.style.width = '100%';
      if (timeTotalEl && timeTotalEl.textContent !== 'LIVE') timeTotalEl.textContent = 'LIVE';

      if (isPlaying && streamStartTime) {
        const liveSecs = Math.floor((Date.now() - streamStartTime) / 1000);
        const formattedLive = formatSeconds(liveSecs);
        if (timeElapsedEl && trackProgress.lastFormattedElapsed !== formattedLive) {
          trackProgress.lastFormattedElapsed = formattedLive;
          timeElapsedEl.textContent = formattedLive;
        }
      } else {
        if (timeElapsedEl && timeElapsedEl.textContent !== '0:00') {
          timeElapsedEl.textContent = '0:00';
          trackProgress.lastFormattedElapsed = '0:00';
        }
      }
    }
  }

  function updateMediaSession(title, artist, album, artUrl) {
    if (!('mediaSession' in navigator)) return;
    try {
      const artwork = [];
      if (artUrl) {
        artwork.push(
          { src: artUrl, sizes: '96x96', type: 'image/jpeg' },
          { src: artUrl, sizes: '128x128', type: 'image/jpeg' },
          { src: artUrl, sizes: '192x192', type: 'image/jpeg' },
          { src: artUrl, sizes: '256x256', type: 'image/jpeg' },
          { src: artUrl, sizes: '512x512', type: 'image/jpeg' }
        );
      }
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || 'DLXR Radio',
        artist: artist || 'IADT College Radio',
        album: album || 'AUTODJ 24/7',
        artwork: artwork
      });

      // Lock screen / headphone buttons say what they mean: never let "play" pause
      // lock screen / headphone buttons mute and unmute, same as the player (no pausing a radio)
      navigator.mediaSession.setActionHandler('play', () => listen(true));
      navigator.mediaSession.setActionHandler('pause', () => listen(false));
      navigator.mediaSession.setActionHandler('stop', () => listen(false));
    } catch (e) {
      console.warn('MediaSession error:', e);
    }
  }

  // ─── SHOW VIDEO ─────────────────────────────────────────────────────────
  // AzuraCast plays a show's audio on air like any track. Each listener hears the stream a few seconds
  // late (streamDelay), so at played_at + that delay the site mutes the radio and plays the show's video, which
  // carries its own audio, so lip sync is exact. The radio keeps running underneath: if the video
  // fails, stalls or the tab is backgrounded, it falls back to the radio, which is playing the show anyway.
  const videoQs = new URLSearchParams(location.search);
  // Seconds from AzuraCast's played_at until this browser plays the same audio. Every listener starts
  // behind the live edge by Icecast's burst (256KB = 10.9s at 192k), and the edge leads played_at by
  // ~4.6s (both measured 2026-11-30), so the base is ~6.3s. On top comes this browser's own startup and
  // stalls: time since it connected minus audio actually played. Same in every browser, unlike
  // audio.buffered (Chrome reports ~2s of it, Safari the whole burst). ?vbase / ?vdelay override.
  const STREAM_BASE = Number(videoQs.get('vbase')) || 6.3;
  function radioLag() {
    if (radioConnectT === null || !audio) return 0;
    return Math.min(Math.max((performance.now() - radioConnectT) / 1000 - audio.currentTime, 0), 60);
  }
  function streamDelay() {
    if (videoQs.get('vdelay')) return Number(videoQs.get('vdelay'));
    return STREAM_BASE + radioLag();
  }
  const venueMode = videoQs.has('venue'); // chapel laptop: video fullscreen over everything
  let clockOffsetMs = 0;
  let show = null; // { id, url, startAt (ms, server clock) }
  const failedShows = new Map(); // show id -> when its video failed: retried after a pause, never a reload
  const FAIL_RETRY_MS = 5000;
  const doneShows = new Set(); // shows whose video already played to the end: not picked up again
  let nextShow = null; // announced while a video is still playing (back-to-back shows): waits its turn
  // Phones pause a backgrounded video themselves, so they fall back to the radio when hidden.
  // Desktop tabs keep playing in the background, so a quick tab switch doesn't interrupt the show.
  const isMobile = window.matchMedia('(pointer: coarse)').matches;
  const videoEl = document.createElement('video');
  videoEl.playsInline = true;
  videoEl.preload = 'auto';
  videoEl.className = 'show-video';
  const videoScreen = winVideo && winVideo.querySelector('.video-screen');
  if (venueMode) document.body.appendChild(videoEl);
  else if (videoScreen) videoScreen.appendChild(videoEl);

  // The VIDEO window takes the playing show's own shape (16:9 when idle) and stays inside the screen
  function fitVideoScreen() {
    if (!videoScreen || venueMode) return;
    const w = videoEl.videoWidth, h = videoEl.videoHeight;
    videoScreen.style.aspectRatio = videoActive && w && h ? `${w} / ${h}` : '';
    winVideo.fitRatio?.();
  }
  videoEl.addEventListener('loadedmetadata', fitVideoScreen);

  // A browser that won't start a video by itself (Brave, Safari autoplay rules) gets one more go on
  // the listener's next click or key, which browsers do allow. The radio keeps playing meanwhile.
  let blockedShow = null;
  const videoLabel = videoScreen && videoScreen.querySelector('.win-label');
  const idleVideoLabel = videoLabel ? videoLabel.textContent : '';
  function setBlocked(id) {
    blockedShow = id;
    document.body.classList.toggle('video-blocked', !!id);
    if (videoLabel) videoLabel.textContent = id ? (isMobile ? 'TAP TO WATCH THE SHOW' : 'CLICK TO WATCH THE SHOW') : idleVideoLabel;
  }
  function retryBlocked() {
    if (!blockedShow) return;
    vlog('video_retry');
    setBlocked(null);
    tickShowVideo(); // inside the click, so the browser lets it play
  }
  document.addEventListener('pointerdown', retryBlocked, true);
  document.addEventListener('keydown', retryBlocked, true);
  function syncVideoSound() { videoEl.muted = !soundOn || ducked; }

  // iOS only lets a media element play with sound once a tap has played it. Play a silent clip in the
  // video element during the START tap, so the show video can start on its own later.
  let videoUnlocked = false;
  function unlockShowVideo() {
    if (videoUnlocked || videoEl.getAttribute('src')) return;
    videoUnlocked = true;
    videoEl.src = '/assets/silence.mp4';
    const p = videoEl.play(); // the call inside the tap is what unlocks it...
    videoEl.pause();          // ...but it must never actually play, or iOS pauses the radio for it
    if (p) p.then(() => vlog('video_unlocked', { how: 'played' })).catch(err => vlog('video_unlocked', { how: String(err).slice(0, 60) }));
  }
  // ?debug: telemetry to the server (data/vlog.jsonl) and hooks for sync testing
  const debugMode = videoQs.has('debug');
  const vlogDevice = Math.random().toString(36).slice(2, 8);
  let vlogBuf = [];
  function vlog(kind, data) {
    if (!debugMode) return;
    const b = audio && audio.buffered;
    vlogBuf.push(Object.assign({
      dev: vlogDevice, kind, t: Date.now() + clockOffsetMs,
      ahead: b && b.length ? +(b.end(b.length - 1) - audio.currentTime).toFixed(2) : null,
      act: +(audio ? audio.currentTime : 0).toFixed(2),
      vpos: +videoEl.currentTime.toFixed(2), active: videoActive, hidden: document.hidden, lag: +radioLag().toFixed(2)
    }, data || {}));
  }
  function vlogFlush() {
    if (!vlogBuf.length) return;
    const body = JSON.stringify(vlogBuf); vlogBuf = [];
    if (document.hidden && navigator.sendBeacon) navigator.sendBeacon('/api/vlog', new Blob([body], { type: 'application/json' }));
    else fetch('/api/vlog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  }
  if (debugMode) {
    setInterval(vlogFlush, 2000);
    // full state snapshot every 2s
    setInterval(() => vlog('state', {
      radio: { paused: audio.paused, rs: audio.readyState, ns: audio.networkState, muted: audio.muted, src: (audio.currentSrc || '').slice(-22) },
      video: { paused: videoEl.paused, rs: videoEl.readyState, muted: videoEl.muted, src: (videoEl.currentSrc || '').slice(-22), dur: videoEl.duration || null },
      soundOn, isPlaying, reconnecting, hasStarted, ui: playText ? playText.textContent : null,
      gain: gainNode ? +gainNode.gain.value.toFixed(2) : null, ctx: audioContext ? audioContext.state : null,
      est: +streamDelay().toFixed(2), show: show ? { pa: show.playedAt, startAt: show.startAt === Infinity ? null : show.startAt / 1000 } : null,
      title: trackTitleVal ? trackTitleVal.textContent.slice(0, 40) : null, winVideo: winVideo ? !winVideo.classList.contains('hidden') : null
    }), 2000);
    setInterval(() => { if (hasStarted && isPlaying && !videoActive && audio.paused && !reconnecting) vlog('radio_paused_unexpectedly'); }, 2000);
    document.addEventListener('click', e => { const el = e.target.closest('button,a,[data-nav],[data-tab]') || e.target; vlog('click', { el: (el.id || el.className || el.tagName || '').toString().slice(0, 40), text: (el.textContent || '').trim().slice(0, 30) }); }, true);
    window.addEventListener('error', e => vlog('js_error', { msg: String(e.message).slice(0, 200), src: (e.filename || '').slice(-30), line: e.lineno }));
    window.addEventListener('unhandledrejection', e => vlog('js_rejection', { msg: String(e.reason).slice(0, 200) }));
    const warn = console.warn.bind(console);
    console.warn = (...a) => { vlog('console_warn', { msg: a.map(String).join(' ').slice(0, 200) }); warn(...a); };
    document.addEventListener('visibilitychange', () => { vlog('visibility'); vlogFlush(); });
    vlog('load', { ua: navigator.userAgent.slice(0, 160), w: innerWidth, venue: venueMode });
    ['waiting', 'stalled', 'seeking', 'seeked', 'playing', 'pause', 'ended'].forEach(ev => videoEl.addEventListener(ev, () => vlog('video_' + ev)));
    if (audio) ['waiting', 'stalled', 'playing', 'pause'].forEach(ev => audio.addEventListener(ev, () => vlog('radio_' + ev)));
  }
  if (debugMode) window.__dlxrVideo = { videoEl, tap: () => tapNode, get show() { return show; }, get active() { return videoActive; }, get next() { return nextShow; }, sync: syncShowVideo, streamDelay, serverNow: () => Date.now() + clockOffsetMs };

  function stopShowVideo() {
    if (!videoActive) return;
    vlog('video_off', { reason: show ? 'fallback' : 'end' });
    videoActive = false;
    leaveVideoPage();
    videoEl.pause();
    videoEl.classList.remove('on');
    document.body.classList.remove('video-on');
    fitVideoScreen();
    // A fresh connection starts one normal stream delay behind live, i.e. right where the video ends
    if (hasStarted && isPlaying && audio.paused) { initAudioEngine(); connectFresh(); }
    applySoundOutput();
    updateSoundUI();
  }

  // The show takes the screen. Desktop: the VIDEO window opens. Phones show one page at a time, so
  // they switch to VIDEO (unless the listener is typing) and go back to where they were afterwards.
  let videoPageFrom = null;
  function showVideoWindow() {
    if (!mobileMq.matches) return openFloatingWindow('video');
    if (mPage === 'video' || /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
    videoPageFrom = mPage;
    showPage('video');
  }
  function leaveVideoPage() {
    if (videoPageFrom && mobileMq.matches && mPage === 'video') showPage(videoPageFrom);
    videoPageFrom = null;
  }

  function tickShowVideo() {
    if (!show) return stopShowVideo();
    if (!videoActive) show.startAt = (show.playedAt + streamDelay()) * 1000; // fixed once playing
    const pos = (Date.now() + clockOffsetMs - show.startAt) / 1000;
    const dur = videoEl.duration || Infinity;
    if (pos >= dur) return endShow();
    if (blockedShow === show.id) return;
    if (pos < 0 || !hasStarted || (document.hidden && isMobile)) return stopShowVideo();
    if (!videoActive) {
      videoActive = true;
      videoEl.classList.add('on');
      document.body.classList.add('video-on');
      bridgeEmit('show_video_on');
      if (!venueMode) showVideoWindow();
      fitVideoScreen();
      vlog('video_on', { pos: +pos.toFixed(2), delay: +((show.startAt / 1000) - show.playedAt).toFixed(2), playedAt: show.playedAt });
      videoEl.currentTime = pos;
      videoEl.play().then(() => {
        // only now does the show replace the radio: a video that fails never touches the radio
        if (!videoActive) return;
        audio.pause(); // reconnects fresh at the end
        applySoundOutput();
        updateSoundUI();
      }).catch(err => {
        vlog('video_blocked', { err: String(err).slice(0, 120) });
        console.warn('Show video blocked:', err);
        if (err && err.name === 'NotAllowedError' && show) { const id = show.id; stopShowVideo(); setBlocked(id); }
        else failShow();
      });
    } else if (!videoEl.seeking && Math.abs(videoEl.currentTime - pos) > 0.75) {
      vlog('video_resync', { pos: +pos.toFixed(2), drift: +(videoEl.currentTime - pos).toFixed(2) });
      videoEl.currentTime = pos; // drifted (buffering, throttled tab): jump back onto the schedule
    }
  }
  setInterval(tickShowVideo, 250);
  document.addEventListener('visibilitychange', () => { if (document.hidden && isMobile) stopShowVideo(); });
  videoEl.addEventListener('play', updateSoundUI);
  videoEl.addEventListener('pause', updateSoundUI);
  setInterval(() => { if (show) vlog('tick', { pos: +((Date.now() + clockOffsetMs - show.startAt) / 1000).toFixed(2), est: +streamDelay().toFixed(2) }); }, 1000);
  videoEl.addEventListener('ended', () => { if (videoActive) endShow(); });
  videoEl.addEventListener('error', () => { if (!show) return; vlog('video_error'); console.warn('Show video failed to load'); failShow(); });

  // The current video is done (or failed): hand over to the next announced show, if any
  function endShow() {
    if (blockedShow) setBlocked(null);
    if (show && !failedShows.has(show.id)) doneShows.add(show.id);
    show = nextShow;
    nextShow = null;
    stopShowVideo();
    if (show && videoEl.getAttribute('src') !== show.url) { videoEl.src = show.url; videoEl.load(); }
  }

  function failShow() {
    if (show) failedShows.set(show.id, Date.now());
    endShow();
  }

  function syncShowVideo(np) {
    if (!np?.video) return; // the video's own end stops it: the stream lags the API
    const id = String(np.sh_id || np.played_at);
    if ((show && show.id === id) || (nextShow && nextShow.id === id) || doneShows.has(id)) return;
    if (Date.now() - (failedShows.get(id) || 0) < FAIL_RETRY_MS) return; // a blip (venue wifi): try again shortly
    failedShows.delete(id);
    const s = { id, url: np.video, playedAt: Number(np.played_at), startAt: Infinity };
    // The push arrives before listeners hear the current show end, so never cut a playing video for it
    if (videoActive) { nextShow = s; vlog('show_queued', { playedAt: s.playedAt, id }); return; }
    show = s;
    vlog('show_seen', { playedAt: show.playedAt, est: +streamDelay().toFixed(2), id });
    if (videoEl.getAttribute('src') !== np.video || videoEl.error) { videoEl.src = np.video; videoEl.load(); } // a failed load needs a fresh one
    vlog('show_src', { pa: np.played_at });
    syncVideoSound();
  }

  // ─── SHOWS WINDOW: lineup from AzuraCast's schedule ───
  // Scheduled playlists (shows) and DJ slots come from /api/schedule.
  // NOW says what is actually on air (from now-playing): a live DJ, a show (a track
  // from a scheduled playlist), or AUTODJ. NEXT is only ever the next scheduled show.
  let schedule = [];
  const showTitles = new Set(); // every scheduled playlist seen, so an overrunning show still counts
  let nowLabel = 'AUTODJ';
  const showsNextEl = document.getElementById('shows-next');
  const showsLaterRow = document.getElementById('shows-later-row');
  const showsLaterEl = document.getElementById('shows-later');
  const showsFact = document.getElementById('shows-fact');
  const TZ = 'Europe/Dublin';

  function slotTime(ts) {
    const d = new Date(ts * 1000);
    const time = d.toLocaleTimeString('en-IE', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
    const day = o => d.toLocaleDateString('en-IE', { timeZone: TZ, ...o });
    const today = new Date().toLocaleDateString('en-IE', { timeZone: TZ });
    return day({}) === today ? time : `${day({ weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
  }

  function renderShows(label) {
    if (label) nowLabel = label;
    const now = (Date.now() + clockOffsetMs) / 1000;
    const upcoming = schedule.filter(i => i.start > now).sort((a, b) => a.start - b.start);

    if (showsNow) showsNow.textContent = nowLabel;
    if (showsNextEl) {
      showsNextEl.textContent = upcoming[0]
        ? `${slotTime(upcoming[0].start)}  ${upcoming[0].title}`
        : 'nothing scheduled';
    }
    if (showsLaterEl) {
      showsLaterEl.replaceChildren(...upcoming.slice(1, 9).map(i => {
        const li = document.createElement('li');
        li.textContent = `${slotTime(i.start)}  ${i.title}`;
        return li;
      }));
    }
    if (showsLaterRow) showsLaterRow.classList.toggle('hidden', upcoming.length < 2);
    if (showsFact) showsFact.textContent = upcoming.length ? `${upcoming.length} upcoming` : 'schedule';
  }

  async function loadSchedule() {
    try {
      const res = await fetch('/api/schedule', { cache: 'no-store' });
      const data = await res.json();
      if (Array.isArray(data)) {
        schedule = data;
        data.forEach(i => { if (i.type === 'playlist') showTitles.add(i.title); });
      }
    } catch (err) {
      console.warn('Schedule fetch error:', err); // keep the last lineup
    }
    renderShows();
  }
  loadSchedule();
  setInterval(loadSchedule, 60000);

  async function pollNowPlaying() {
    try {
      const t0 = Date.now();
      const res = await fetch('/api/nowplaying');
      const t1 = Date.now();
      if (!res.ok) return;
      const serverTime = Number(res.headers.get('X-Server-Time'));
      if (debugMode) vlog('poll', { ms: t1 - t0, cache: res.headers.get('X-Cache') });
      if (serverTime) clockOffsetMs = serverTime - (t0 + t1) / 2;
      const data = await res.json();
      syncShowVideo(data?.now_playing);
      bridgeEmit('np', data);

      const song = data?.now_playing?.song;
      const station = data?.station;
      const live = data?.live;
      const np = data?.now_playing;

      const onShow = !live?.is_live && !!np?.playlist && showTitles.has(np.playlist);
      const showName = live?.is_live ? (live.streamer_name || 'LIVE BROADCAST').toUpperCase()
        : onShow ? np.playlist.toUpperCase() : 'AUTODJ';
      if (playerStationTitle) playerStationTitle.textContent = showName;
      renderShows(live?.is_live ? `${showName} (LIVE)` : showName);

      const byLine = s => (s && (s.title || s.text)) ? (s.artist ? `${s.title || s.text} by ${s.artist}` : (s.title || s.text)) : '';
      const nextText = byLine(data?.playing_next?.song);
      if (playerNextVal) playerNextVal.textContent = nextText;
      if (playerNextK) playerNextK.classList.toggle('hidden', !nextText);
      const beforeText = byLine(data?.song_history?.[0]?.song);
      if (trackBeforeVal) trackBeforeVal.textContent = beforeText ? `before: ${beforeText}` : '';

      // Listener count lives in the nav: ON AIR · 2 LISTENING
      const listenersCount = data?.listeners?.unique ?? data?.listeners?.current ?? data?.station?.mounts?.[0]?.listeners?.unique ?? data?.station?.mounts?.[0]?.listeners?.current ?? data?.listeners?.total ?? 0;
      if (onAirLabel && !reconnecting) {
        onAirLabel.textContent = `ON AIR · ${listenersCount} LISTENING`;
      }

      if (song) {
        const title = song.title || song.text || 'IADT Radio Stream';
        const artist = song.artist || 'IADT Radio';
        const songId = song.id || `${artist}-${title}`;
        // Unique playback identifier from AzuraCast song history (sh_id increments every track)
        const playbackId = String(np?.sh_id || np?.played_at || songId);

        const duration = Number(np?.duration) || 0;
        const elapsed = Number(np?.elapsed) || 0;
        const nowSec = performance.now() / 1000;

        // Check if track title/artist/art changed
        if (songId !== currentSongId) {
          currentSongId = songId;
          if (trackTitleVal) trackTitleVal.textContent = title;
          if (trackArtistVal) trackArtistVal.textContent = artist;

          setArt(song.art);
          updateMediaSession(title, artist, showName, song.art);
        }

        // Detect new playback: sh_id changed, elapsed reset to near zero after a full track, or first load
        const isNewPlayback = (playbackId !== currentPlaybackId);
        const hasElapsedReset = (trackProgress.duration > 0 && trackProgress.startTimeSec !== null && elapsed < 15 && (nowSec - trackProgress.startTimeSec) > 30);

        if (isNewPlayback || hasElapsedReset || trackProgress.startTimeSec === null) {
          currentPlaybackId = playbackId;

          if (duration > 0) {
            trackProgress.duration = duration;
            trackProgress.startTimeSec = nowSec - elapsed;
            trackProgress.isLive = false;
          } else {
            trackProgress.duration = 0;
            trackProgress.startTimeSec = null;
            trackProgress.isLive = true;
          }
          trackProgress.lastFormattedElapsed = '';
        } else if (duration > 0 && (trackProgress.duration === 0 || trackProgress.startTimeSec === null)) {
          trackProgress.duration = duration;
          trackProgress.startTimeSec = nowSec - elapsed;
          trackProgress.isLive = false;
        }
      }
    } catch (err) {
      console.warn('Now playing fetch error:', err);
    }
  }

  function startNowPlayingPolling() {
    pollNowPlaying();
    if (nowPlayingTimer) clearInterval(nowPlayingTimer);
    nowPlayingTimer = setInterval(pollNowPlaying, 3000);
  }

  // ─── 8. OVERLAYS & NAVIGATION ───────────────────────────────────────────
  function closeAllOverlays() {
    if (overlayAbout) overlayAbout.classList.add('hidden');
    if (overlayShows) overlayShows.classList.add('hidden');
    navButtons.forEach(btn => {
      const target = btn.getAttribute('data-nav');
      if (target === 'ABOUT' || target === 'SHOWS') {
        btn.classList.remove('is-active');
      }
    });
  }

  navButtons.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = btn.getAttribute('data-nav');

      if (target === 'ABOUT' && overlayAbout) {
        const willOpen = overlayAbout.classList.contains('hidden');
        closeAllOverlays();
        if (willOpen) {
          overlayAbout.classList.remove('hidden');
          btn.classList.add('is-active');
        }
      } else if (target === 'SHOWS' && overlayShows) {
        const willOpen = overlayShows.classList.contains('hidden');
        closeAllOverlays();
        if (willOpen) {
          overlayShows.classList.remove('hidden');
          btn.classList.add('is-active');
        }
      } else if (target === 'VIDEO') {
        closeAllOverlays();
        toggleFloatingWindow('video');
      } else if (target === 'CHAT') {
        closeAllOverlays();
        toggleFloatingWindow('chat');
      } else if (target === 'FUN') {
        closeAllOverlays();
        toggleFloatingWindow('fun');
      }
    });
  });

  document.addEventListener('click', (e) => {
    if (mobileMq.matches) return; // phones: pages stay until you pick another tab
    if (!e.target.closest('.overlay-panel') && !e.target.closest('.nav-bar')) {
      closeAllOverlays();
    }
  });

  document.querySelectorAll('.overlay-panel .win-close').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllOverlays();
    });
  });

  // ─── 9. FLOATING WINDOWS (DRAGGABLE & RESIZABLE) ─────────────────────────
  let unreadChatCount = 0;
  const chatBadge = document.getElementById('chat-badge');
  const chatMessages = document.getElementById('chat-messages');
  const chatForm = document.getElementById('chat-form');
  const chatMsgInput = document.getElementById('chat-msg-input');
  const chatNickInput = document.getElementById('chat-nick-input');
  const chatOnlineCount = document.getElementById('chat-online-count');
  const chatStatusPill = document.getElementById('chat-status-pill');
  const chatStatusTxt = document.getElementById('chat-status-txt');

  function bringToFront(winEl) {
    if (!winEl) return;
    highestZ += 1;
    winEl.style.zIndex = highestZ;
  }

  function openFloatingWindow(name) {
    const win = { video: winVideo, bug: winBug, chat: winChat, fun: winFun }[name];
    if (!win) return;
    const navBtn = document.getElementById(`nav-${name}`);
    win.classList.remove('hidden');
    bridgeEmit('win_open', name);
    win.fitRatio?.();
    win.fitScreen?.();
    bringToFront(win);
    if (navBtn) navBtn.classList.add('is-active');
    if (name === 'bug' && btnToggleBug) btnToggleBug.classList.add('is-active');
    if (name === 'chat') {
      unreadChatCount = 0;
      if (chatBadge) {
        chatBadge.textContent = '0';
        chatBadge.classList.add('hidden');
      }
      scrollChatToBottom();
      // phones: don't throw the keyboard up just for opening the page
      if (chatMsgInput && !mobileMq.matches) setTimeout(() => chatMsgInput.focus(), 50);
    }
  }

  function closeFloatingWindow(name) {
    const win = { video: winVideo, bug: winBug, chat: winChat, fun: winFun }[name];
    if (!win) return;
    const navBtn = document.getElementById(`nav-${name}`);
    win.classList.add('hidden');
    bridgeEmit('win_close', name);
    if (navBtn) navBtn.classList.remove('is-active');
    if (name === 'bug' && btnToggleBug) btnToggleBug.classList.remove('is-active');
  }

  function toggleFloatingWindow(name) {
    const win = { video: winVideo, bug: winBug, chat: winChat, fun: winFun }[name];
    if (!win) return;
    if (win.classList.contains('hidden')) {
      openFloatingWindow(name);
    } else {
      closeFloatingWindow(name);
    }
  }

  if (closeWinVideo) {
    closeWinVideo.addEventListener('click', (e) => {
      e.stopPropagation();
      closeFloatingWindow('video');
    });
  }

  if (closeWinChat) {
    closeWinChat.addEventListener('click', (e) => {
      e.stopPropagation();
      closeFloatingWindow('chat');
    });
  }

  if (closeWinBug) {
    closeWinBug.addEventListener('click', (e) => {
      e.stopPropagation();
      if (mobileMq.matches) showPage(mPrevPage);
      else closeFloatingWindow('bug');
    });
  }

  if (btnToggleBug) {
    btnToggleBug.addEventListener('click', (e) => {
      e.stopPropagation();
      // phones: BUG is a page from the header icon, it marks no tab
      if (mobileMq.matches) { showPage(mPage === 'bug' ? mPrevPage : 'bug'); return; }
      closeAllOverlays();
      toggleFloatingWindow('bug');
    });
  }

  // ─── Bug report form submit ──────────────────────────────────────────────
  if (bugReportForm) {
    bugReportForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const category = bugReportForm.querySelector('input[name="bug-category"]:checked')?.value || 'General';
      const description = (document.getElementById('bug-description') || {}).value || '';
      if (!description.trim()) return;

      const submitBtn = document.getElementById('bug-submit-btn');
      if (submitBtn) submitBtn.disabled = true;
      if (bugStatusMsg) { bugStatusMsg.textContent = 'Sending…'; bugStatusMsg.classList.remove('hidden'); }

      try {
        const res = await fetch('/api/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category,
            description,
            userAgent: navigator.userAgent,
            timestamp: new Date().toISOString()
          })
        });
        const data = await res.json();
        if (bugStatusMsg) {
          bugStatusMsg.textContent = data.message || 'Report sent. Thanks!';
          bugStatusMsg.style.color = 'var(--accent)';
        }
        bugReportForm.reset();
      } catch (err) {
        if (bugStatusMsg) {
          bugStatusMsg.textContent = 'Could not send it. Try again in a bit.';
          bugStatusMsg.style.color = '#ff4444';
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  // fluid: the window can fill the screen and keeps its share of it when the browser resizes (FUN)
  function setupFloatingWindow(winEl, storageKey, minW = 320, minH = 340, ratioBox = null, fluid = false) {
    if (!winEl) return;
    const bar = winEl.querySelector('.float-bar');
    if (!bar) return;

    // Create corner resizer handle if not present
    let resizer = winEl.querySelector('.float-resizer');
    if (!resizer) {
      resizer = document.createElement('div');
      resizer.className = 'float-resizer';
      resizer.title = 'Drag to resize window';
      resizer.setAttribute('aria-label', 'Resize window');
      winEl.appendChild(resizer);
    }

    // Ratio windows (VIDEO): only the width is set and the height follows the box's shape,
    // so there is never an empty band under the video. Capped so the window stays on screen.
    const box = ratioBox && winEl.querySelector(ratioBox);
    function ratioLimits() {
      const aspect = box.offsetWidth / box.offsetHeight || 16 / 9;
      const extraW = winEl.offsetWidth - box.offsetWidth;
      const extraH = winEl.offsetHeight - box.offsetHeight;
      const maxW = Math.min(window.innerWidth - winEl.offsetLeft - 10,
        (window.innerHeight - winEl.offsetTop - 10 - extraH) * aspect + extraW);
      return { aspect, maxW };
    }
    let wantW = 0; // the width the listener chose; a tall video may shrink the window, never this
    winEl.fitRatio = () => {
      if (!box || window.innerWidth <= 640 || !box.offsetHeight) return;
      if (!wantW) wantW = winEl.offsetWidth;
      const { maxW } = ratioLimits();
      winEl.style.width = `${Math.max(minW, Math.min(wantW, maxW))}px`;
    };
    if (box) window.addEventListener('resize', winEl.fitRatio);

    function sizeRecord() {
      const rec = { w: winEl.offsetWidth, h: winEl.offsetHeight };
      if (fluid) {
        rec.fw = winEl.dataset.fw = (rec.w / window.innerWidth).toFixed(3);
        rec.fh = winEl.dataset.fh = (rec.h / window.innerHeight).toFixed(3);
      }
      return rec;
    }
    // when the browser window changes, a resized window keeps its share (fluid) and always stays on screen
    function fitScreen() {
      if (window.innerWidth <= 640 || box) return;
      // on a small screen the minimum gives way, so the window never hangs off the edge
      const mw = Math.min(minW, window.innerWidth - 20), mh = Math.min(minH, window.innerHeight - 20);
      if (fluid && winEl.dataset.fw) {
        winEl.style.width = `${Math.max(mw, winEl.dataset.fw * window.innerWidth)}px`;
        winEl.style.height = `${Math.max(mh, winEl.dataset.fh * window.innerHeight)}px`;
      }
      if (fluid && !winEl.style.height && winEl.offsetHeight > window.innerHeight - 20) winEl.style.height = `${window.innerHeight - 20}px`;
      if (winEl.style.width) winEl.style.width = `${Math.max(mw, Math.min(parseFloat(winEl.style.width), window.innerWidth - 20))}px`;
      if (winEl.style.height) winEl.style.height = `${Math.max(mh, Math.min(parseFloat(winEl.style.height), window.innerHeight - 20))}px`;
      if (!winEl.offsetWidth) return; // closed: checked again when it opens
      if (winEl.style.left || winEl.offsetLeft + winEl.offsetWidth > window.innerWidth - 10)
        winEl.style.left = `${Math.max(10, Math.min(winEl.offsetLeft, window.innerWidth - winEl.offsetWidth - 10))}px`;
      if (winEl.style.top || winEl.offsetTop + winEl.offsetHeight > window.innerHeight - 10)
        winEl.style.top = `${Math.max(10, Math.min(winEl.offsetTop, window.innerHeight - winEl.offsetHeight - 10))}px`;
    }
    window.addEventListener('resize', fitScreen);
    winEl.fitScreen = fitScreen;

    function resizeBy(dx, dy) {
      if (box) {
        const { aspect, maxW } = ratioLimits();
        wantW = Math.max(minW, Math.min(maxW, initialWidth + (dx + dy * aspect) / 2));
        winEl.style.width = `${wantW}px`;
        return;
      }
      const cap = fluid ? Infinity : 800;
      const maxW = Math.min(cap, window.innerWidth - winEl.offsetLeft - 10);
      const maxH = Math.min(cap, window.innerHeight - winEl.offsetTop - 10);
      winEl.style.width = `${Math.max(minW, Math.min(maxW, initialWidth + dx))}px`;
      winEl.style.height = `${Math.max(minH, Math.min(maxH, initialHeight + dy))}px`;
    }

    // Restore saved size if available
    if (storageKey && window.innerWidth > 640) {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        if (fluid && saved && saved.fw) {
          winEl.dataset.fw = saved.fw;
          winEl.dataset.fh = saved.fh;
          fitScreen();
        } else if (saved && saved.w && (box || saved.h)) {
          winEl.style.width = `${Math.max(minW, Math.min(saved.w, window.innerWidth - 30))}px`;
          if (!box) winEl.style.height = `${Math.max(minH, Math.min(saved.h, window.innerHeight - 60))}px`;
        }
      } catch (e) {}
    }

    let isDragging = false;
    let isResizing = false;
    let startX = 0, startY = 0;
    let initialLeft = 0, initialTop = 0;
    let initialWidth = 0, initialHeight = 0;

    winEl.addEventListener('mousedown', () => bringToFront(winEl));

    // Drag move via Title Bar
    bar.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      if (window.innerWidth <= 640) return; // Fixed bottom-sheet on mobile
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      initialLeft = winEl.offsetLeft;
      initialTop = winEl.offsetTop;
      bringToFront(winEl);
      e.preventDefault();
    });

    // Resize via Corner Grip
    resizer.addEventListener('mousedown', (e) => {
      if (window.innerWidth <= 640) return;
      isResizing = true;
      startX = e.clientX;
      startY = e.clientY;
      initialWidth = winEl.offsetWidth;
      initialHeight = winEl.offsetHeight;
      winEl.classList.add('is-resizing');
      bringToFront(winEl);
      e.preventDefault();
      e.stopPropagation();
    });

    // Touch support for resizing
    resizer.addEventListener('touchstart', (e) => {
      if (window.innerWidth <= 640) return;
      if (e.touches.length === 1) {
        isResizing = true;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        initialWidth = winEl.offsetWidth;
        initialHeight = winEl.offsetHeight;
        winEl.classList.add('is-resizing');
        bringToFront(winEl);
        e.stopPropagation();
      }
    }, { passive: true });

    window.addEventListener('mousemove', (e) => {
      if (isDragging) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const maxLeft = window.innerWidth - 60;
        const maxTop = window.innerHeight - 40;
        winEl.style.left = `${Math.max(10, Math.min(maxLeft, initialLeft + dx))}px`;
        winEl.style.top = `${Math.max(10, Math.min(maxTop, initialTop + dy))}px`;
      } else if (isResizing) {
        resizeBy(e.clientX - startX, e.clientY - startY);
      }
    });

    window.addEventListener('touchmove', (e) => {
      if (isResizing && e.touches.length === 1) {
        resizeBy(e.touches[0].clientX - startX, e.touches[0].clientY - startY);
      }
    }, { passive: true });

    window.addEventListener('mouseup', () => {
      if (isResizing && storageKey) {
        try {
          localStorage.setItem(storageKey, JSON.stringify(sizeRecord()));
        } catch (e) {}
      }
      isDragging = false;
      isResizing = false;
      winEl.classList.remove('is-resizing');
    });

    window.addEventListener('touchend', () => {
      if (isResizing && storageKey) {
        try {
          localStorage.setItem(storageKey, JSON.stringify(sizeRecord()));
        } catch (e) {}
      }
      isDragging = false;
      isResizing = false;
      winEl.classList.remove('is-resizing');
    });
  }

  setupFloatingWindow(winVideo, 'dlxr_watch_size', 380, 420, null, true);
  setupFloatingWindow(winChat, 'dlxr_chat_win_size', 360, 230);
  setupFloatingWindow(winBug, 'dlxr_bug_win_size', 360, 300);
  setupFloatingWindow(winFun, 'dlxr_fun_size_v3', 380, 420, null, true);
  document.getElementById('close-win-fun')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeFloatingWindow('fun');
  });

  // ─── 10. REAL-TIME CHAT ENGINE ───────────────────────────────────────────
  let chatSocket = null;
  let chatReconnectTimeout = null;
  let chatHeartbeatTimer = null;
  const renderedMessageIds = new Set();
  let chatMyHandle = '';
  let chatMyColor = '';
  let chatSessionId = '';
  try {
    chatMyHandle = localStorage.getItem('dlxr_chat_nick') || '';
    // Drop old auto-assigned anon_123 handles: listeners now pick their own
    if (/^anon(_\d+)?$/i.test(chatMyHandle)) {
      chatMyHandle = '';
      localStorage.removeItem('dlxr_chat_nick');
    }
    chatMyColor = localStorage.getItem('dlxr_chat_color') || '';
    chatSessionId = localStorage.getItem('dlxr_session_id') || '';
    if (!chatSessionId) {
      chatSessionId = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem('dlxr_session_id', chatSessionId);
    }
  } catch (e) {}

  const chatColorBtn = document.getElementById('chat-color-btn');
  const chatColorPopover = document.getElementById('chat-color-popover');
  const colorSwatchesContainer = document.getElementById('color-swatches');

  const COLOR_PALETTE = [
    { name: 'Sage Green',     hex: '#6DA871' },
    { name: 'Slate Teal',     hex: '#66999E' },
    { name: 'Cobalt Blue',    hex: '#3B82F6' },
    { name: 'Lavender Mist',  hex: '#8F72D5' },
    { name: 'Terminal Green', hex: '#00ff66' },
    { name: 'Electric Cyan',  hex: '#00e5ff' },
    { name: 'Solar Amber',    hex: '#ff9100' },
    { name: 'Acid Yellow',    hex: '#ffff00' },
    { name: 'Cyber Pink',     hex: '#ff007f' },
    { name: 'Pure Mono',      hex: '#f0f0f0' }
  ];

  function updateColorButton(color) {
    if (chatColorBtn) {
      chatColorBtn.style.backgroundColor = color || 'var(--accent)';
    }
  }

  function initColorPicker() {
    if (!colorSwatchesContainer) return;
    colorSwatchesContainer.innerHTML = '';

    COLOR_PALETTE.forEach(c => {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'color-swatch';
      swatch.style.backgroundColor = c.hex;
      swatch.title = c.name;
      swatch.setAttribute('aria-label', c.name);

      if (chatMyColor && chatMyColor.toLowerCase() === c.hex.toLowerCase()) {
        swatch.classList.add('is-selected');
      }

      swatch.addEventListener('click', (e) => {
        e.stopPropagation();
        selectColor(c.hex);
        if (chatColorPopover) chatColorPopover.classList.add('hidden');
      });

      colorSwatchesContainer.appendChild(swatch);
    });

    if (chatColorBtn && chatColorPopover) {
      chatColorBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        chatColorPopover.classList.toggle('hidden');
      });

      document.addEventListener('click', (e) => {
        if (!chatColorPopover.contains(e.target) && e.target !== chatColorBtn) {
          chatColorPopover.classList.add('hidden');
        }
      });
    }

    if (chatMyColor) {
      updateColorButton(chatMyColor);
    }
  }

  function selectColor(hex) {
    chatMyColor = hex;
    try { localStorage.setItem('dlxr_chat_color', hex); } catch (e) {}
    updateColorButton(hex);

    if (colorSwatchesContainer) {
      colorSwatchesContainer.querySelectorAll('.color-swatch').forEach(s => {
        const bg = s.style.backgroundColor;
        s.classList.toggle('is-selected', bg === hex || bg === hex.toLowerCase());
      });
    }

    if (chatSocket && chatSocket.readyState === WebSocket.OPEN) {
      chatSocket.send(JSON.stringify({
        type: 'set_color',
        color: hex
      }));
    }
  }

  initColorPicker();

  function scrollChatToBottom(smooth = false) {
    if (!chatMessages) return;
    if (smooth) {
      chatMessages.scrollTo({ top: chatMessages.scrollHeight, behavior: 'smooth' });
    } else {
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }
  }

  function formatTime(isoString) {
    try {
      const d = isoString ? new Date(isoString) : new Date();
      const h = String(d.getHours()).padStart(2, '0');
      const m = String(d.getMinutes()).padStart(2, '0');
      return `[${h}:${m}]`;
    } catch (e) {
      return '[--:--]';
    }
  }

  function linkifySafe(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    const escaped = div.innerHTML;
    const urlRegex = /(https?:\/\/[^\s<>"']+)/gi;
    return escaped.replace(urlRegex, (url) => {
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
    });
  }

  function appendChatMessage(msg) {
    if (!chatMessages || !msg) return;
    if (msg.id && renderedMessageIds.has(msg.id)) {
      return;
    }
    if (msg.id) {
      renderedMessageIds.add(msg.id);
    }
    
    // Check if user was near the bottom before appending
    const isNearBottom = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 60;

    const row = document.createElement('div');
    row.className = 'chat-msg-row';
    if (msg.id) row.setAttribute('data-id', msg.id);

    const timeSpan = document.createElement('span');
    timeSpan.className = 'chat-msg-time';
    timeSpan.textContent = formatTime(msg.timestamp);

    const userSpan = document.createElement('span');
    userSpan.className = 'chat-msg-user';
    userSpan.textContent = msg.user || 'anon';
    if (msg.userColor) {
      userSpan.style.color = msg.userColor;
    }

    const textSpan = document.createElement('span');
    textSpan.className = 'chat-msg-text';
    textSpan.innerHTML = linkifySafe(msg.text || '');

    // Check for @handle mentions with subtle yellow highlight
    if (chatMyHandle && msg.text && msg.user !== chatMyHandle) {
      const escapedHandle = chatMyHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const mentionRegex = new RegExp(`@${escapedHandle}\\b`, 'i');
      if (mentionRegex.test(msg.text)) {
        row.classList.add('is-mention');
      }
    }

    row.appendChild(timeSpan);
    row.appendChild(userSpan);
    row.appendChild(textSpan);
    chatMessages.appendChild(row);

    if (isNearBottom || (chatMyHandle && msg.user === chatMyHandle)) {
      scrollChatToBottom(true);
    }
  }

  function appendChatSystemMessage(text) {
    if (!chatMessages) return;
    const sys = document.createElement('div');
    sys.className = 'chat-system-msg';
    sys.textContent = text;
    chatMessages.appendChild(sys);
    scrollChatToBottom(true);
  }

  function setChatStatus(status, connected = true) {
    if (chatStatusTxt) chatStatusTxt.textContent = status;
    if (chatStatusPill) {
      chatStatusPill.classList.toggle('disconnected', !connected);
    }
  }

  function startChatHeartbeat() {
    stopChatHeartbeat();
    chatHeartbeatTimer = setInterval(() => {
      if (chatSocket && chatSocket.readyState === WebSocket.OPEN) {
        chatSocket.send(JSON.stringify({ type: 'ping' }));
      }
    }, 25000);
  }

  function stopChatHeartbeat() {
    if (chatHeartbeatTimer) {
      clearInterval(chatHeartbeatTimer);
      chatHeartbeatTimer = null;
    }
  }

  function initChatSocket() {
    if (chatSocket && (chatSocket.readyState === WebSocket.OPEN || chatSocket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${location.host}/ws/chat`;

    setChatStatus('CONNECTING', false);

    try {
      chatSocket = new WebSocket(wsUrl);
    } catch (err) {
      console.error('Failed to create WebSocket:', err);
      setChatStatus('OFFLINE', false);
      scheduleChatReconnect();
      return;
    }

    chatSocket.onopen = () => {
      setChatStatus('LIVE', true);
      startChatHeartbeat();

      if (chatMyHandle) {
        chatSocket.send(JSON.stringify({
          type: 'set_handle',
          handle: chatMyHandle,
          color: chatMyColor || undefined,
          sessionId: chatSessionId
        }));
      }

    };

    chatSocket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        bridgeEmit(data.type, data);

        if (data.type === 'pong') {
          return;
        }

        if (data.type === 'init') {
          if (chatMyHandle) {
            // Re-announce custom nickname to ensure server sync
            chatSocket.send(JSON.stringify({
              type: 'set_handle',
              handle: chatMyHandle,
              color: chatMyColor || undefined,
              sessionId: chatSessionId
            }));
          }
          if (data.userColor && !chatMyColor) {
            chatMyColor = data.userColor;
            try { localStorage.setItem('dlxr_chat_color', chatMyColor); } catch (e) {}
          }
          updateColorButton(chatMyColor || data.userColor);
          if (chatNickInput) {
            chatNickInput.value = chatMyHandle;
          }
          if (chatOnlineCount && data.online !== undefined) {
            chatOnlineCount.textContent = `${data.online} online`;
          }
          // Populate/merge history if present without wiping existing elements
          if (Array.isArray(data.history) && data.history.length > 0) {
            data.history.forEach(appendChatMessage);
            scrollChatToBottom();
          }
        } else if (data.type === 'np') {
          syncShowVideo(data.now_playing); // pushed the moment AzuraCast changes track
        } else if (data.type === 'presence') {
          if (chatOnlineCount && data.online !== undefined) {
            chatOnlineCount.textContent = `${data.online} online`;
          }
        } else if (data.type === 'handle_updated') {
          chatMyHandle = data.handle;
          if (chatNickInput) {
            chatNickInput.value = chatMyHandle;
            chatNickInput.classList.remove('needs-handle');
          }
          try { localStorage.setItem('dlxr_chat_nick', chatMyHandle); } catch (e) {}
          if (data.userColor) {
            chatMyColor = data.userColor;
            updateColorButton(chatMyColor);
            try { localStorage.setItem('dlxr_chat_color', chatMyColor); } catch (e) {}
          }
        } else if (data.type === 'color_updated') {
          chatMyColor = data.userColor;
          updateColorButton(chatMyColor);
          try { localStorage.setItem('dlxr_chat_color', chatMyColor); } catch (e) {}
        } else if (data.type === 'chat_cleared') {
          renderedMessageIds.clear();
          if (chatMessages) {
            chatMessages.innerHTML = '';
          }
        } else if (data.type === 'auth_success') {
          try { sessionStorage.setItem('dlxr_dj_verified', '1'); } catch (e) {}
          // Logged in with the key in chat: remember this device, so it's admin without /auth next time
          if (typedDjKey) fetch('/api/admin/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: typedDjKey }) }).catch(() => {});
          typedDjKey = null;
        } else if (data.type === 'requests') {
          renderRequests(data);
        } else if (data.type === 'request_ok') {
          flashQueue();
        } else if (data.type === 'message') {
          appendChatMessage(data.message);

          // If chat window is hidden, increment unread badge
          if (winChat && winChat.classList.contains('hidden')) {
            unreadChatCount++;
            if (chatBadge) {
              chatBadge.textContent = unreadChatCount > 99 ? '99+' : String(unreadChatCount);
              chatBadge.classList.remove('hidden');
            }
          }
        } else if (data.type === 'error' && data.code === 'handle_required') {
          showHandleRequired();
        } else if (data.type === 'error') {
          appendChatSystemMessage(`[!] ${data.message || 'Error sending message'}`);
        }
      } catch (err) {
        console.error('Chat payload parse error:', err);
      }
    };

    chatSocket.onclose = () => {
      stopChatHeartbeat();
      setChatStatus('OFFLINE', false);
      scheduleChatReconnect();
    };

    chatSocket.onerror = (err) => {
      console.warn('Chat socket error:', err);
      stopChatHeartbeat();
      setChatStatus('ERROR', false);
    };
  }

  // ── song requests: a QUEUE chip in the chat header (not a chat line each), and a
  // "requested by" tag on the player while one plays ──
  const queueBtn = document.getElementById('chat-queue-btn');
  const queueBox = document.getElementById('chat-queue');
  let queueLen = 0;
  const escQ = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const colorQ = c => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '');
  function renderRequests({ queue = [], on = null }) {
    if (queueBtn) {
      document.getElementById('chat-queue-n').textContent = queue.length;
      queueBtn.classList.toggle('hidden', !queue.length);
      if (queue.length > queueLen) {
        queueBtn.classList.remove('is-bump');
        void queueBtn.offsetWidth;
        queueBtn.classList.add('is-bump');
      }
      if (!queue.length) setQueueOpen(false);
      queueLen = queue.length;
      document.getElementById('chat-queue-list').innerHTML = queue.map(r =>
        `<li><span class="q-song">${escQ(r.title)}</span><span class="q-meta">${r.artist ? `${escQ(r.artist)} · ` : ''}for <span class="q-who" style="color:${colorQ(r.color)}">@${escQ(r.handle || 'someone')}</span></span></li>`).join('');
    }
    const tag = document.getElementById('track-req');
    if (tag) {
      tag.classList.toggle('hidden', !on);
      const who = document.getElementById('track-req-who');
      who.textContent = on ? `@${on.handle || 'someone'}` : '';
      who.style.color = on ? colorQ(on.color) : '';
    }
  }
  // your own request just landed: show the list for a moment, that's the confirmation
  let queueFlash = 0;
  function flashQueue() {
    if (!queueBtn) return;
    setQueueOpen(true);
    clearTimeout(queueFlash);
    queueFlash = setTimeout(() => { if (!queueBox.matches(':hover')) setQueueOpen(false); }, 2600);
  }
  function setQueueOpen(open) {
    clearTimeout(queueFlash);
    if (!queueBtn) return;
    queueBtn.setAttribute('aria-expanded', String(open));
    queueBox.classList.toggle('hidden', !open);
  }
  if (queueBtn) {
    queueBtn.addEventListener('click', e => { e.stopPropagation(); setQueueOpen(queueBox.classList.contains('hidden')); });
    queueBtn.addEventListener('pointerdown', e => e.stopPropagation()); // the header drags the window
    document.addEventListener('pointerdown', e => { if (!queueBox.contains(e.target) && e.target !== queueBtn) setQueueOpen(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !queueBox.classList.contains('hidden')) setQueueOpen(false); });
  }

  function scheduleChatReconnect() {
    if (chatReconnectTimeout) clearTimeout(chatReconnectTimeout);
    chatReconnectTimeout = setTimeout(() => {
      initChatSocket();
    }, 2000 + Math.random() * 3000); // jitter: after a restart, don't have every listener reconnect in the same instant
  }

  // No handle yet: turn the handle box red and flash a notice over the chat window
  const chatHandleNotice = document.getElementById('chat-handle-notice');
  let chatHandleNoticeTimer = null;
  function showHandleRequired() {
    if (chatNickInput) chatNickInput.classList.add('needs-handle');
    if (!chatHandleNotice) return;
    chatHandleNotice.classList.add('show');
    clearTimeout(chatHandleNoticeTimer);
    chatHandleNoticeTimer = setTimeout(() => chatHandleNotice.classList.remove('show'), 1800);
  }

  // Handle Nickname updates
  if (chatNickInput) {
    const updateNick = () => {
      const val = chatNickInput.value.trim().replace(/[^a-zA-Z0-9_\-\.]/g, '');
      if (val && val !== chatMyHandle && val.length <= 18) {
        chatMyHandle = val;
        chatNickInput.classList.remove('needs-handle');
        try { localStorage.setItem('dlxr_chat_nick', chatMyHandle); } catch (e) {}
        if (chatSocket && chatSocket.readyState === WebSocket.OPEN) {
          chatSocket.send(JSON.stringify({
            type: 'set_handle',
            handle: chatMyHandle,
            color: chatMyColor || undefined,
            sessionId: chatSessionId
          }));
        }
      } else {
        chatNickInput.value = chatMyHandle;
      }
    };

    chatNickInput.addEventListener('blur', updateNick);
    chatNickInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        chatNickInput.blur();
      }
    });
  }

  // Chat message input auto-resize & submit
  if (chatMsgInput) {
    const adjustInputHeight = () => {
      chatMsgInput.style.height = 'auto';
      const lineH = parseFloat(getComputedStyle(chatMsgInput).lineHeight) || 17;
      const newH = Math.min(85, Math.max(lineH, chatMsgInput.scrollHeight));
      chatMsgInput.style.height = `${newH}px`;
    };
    chatMsgInput.addEventListener('input', () => {
      adjustInputHeight();
      if (!chatMyHandle) showHandleRequired();
    });

    // Enter always submits message immediately
    chatMsgInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (chatForm.requestSubmit) {
          chatForm.requestSubmit();
        } else {
          chatForm.dispatchEvent(new Event('submit', { cancelable: true }));
        }
      }
    });
  }

  // Chat message submit
  if (chatForm) {
    chatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!chatMsgInput) return;
      const text = chatMsgInput.value.trim();
      if (text.toLowerCase() === '/clear') {
        renderedMessageIds.clear();
        chatMessages.innerHTML = '<div class="chat-system-msg">// CHAT VIEW CLEARED.</div>';
        chatMsgInput.value = '';
        chatMsgInput.style.height = 'auto';
        return;
      }

      if (!chatMyHandle) {
        showHandleRequired();
        return;
      }

      // Check if user is authenticating as DJ via command
      if (text.startsWith('/')) {
        const parts = text.slice(1).trim().split(/\s+/);
        const cmd = parts[0].toLowerCase();
        const args = parts.slice(1).join(' ');
        if ((cmd === 'auth' || cmd === 'dj' || cmd === 'login' || cmd === 'pass') && args) typedDjKey = args;
      }

      if (!chatSocket || chatSocket.readyState !== WebSocket.OPEN) {
        appendChatSystemMessage('[!] Chat is connecting... please wait.');
        initChatSocket();
        return;
      }

      chatSocket.send(JSON.stringify({
        type: 'message',
        handle: chatMyHandle,
        color: chatMyColor || undefined,
        sessionId: chatSessionId,
        text: text
      }));

      chatMsgInput.value = '';
      chatMsgInput.style.height = 'auto';
    });
  }

  // ─── 11. KEYBOARD SHORTCUTS & CANVAS INTERACTION ────────────────────────
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!hasStarted) {
        startExperience();
      } else {
        nextPreset(2.0);
      }
    } else if (e.key === 'f' || e.key === 'F') {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    }
  });

  if (canvas) {
    canvas.addEventListener('click', () => {
      if (!hasStarted) {
        startExperience();
      } else if (isPlaying && visEnabled) {
        nextPreset(2.0);
      }
    });
  }

  // ─── STREAM WATCHDOG ────────────────────────────────────────────────────
  // A dying live stream often just stalls without firing 'error', which left
  // listeners on silence until they refreshed. Reconnect on error/ended or when
  // the playhead stops moving; a unique URL forces a fresh connection.
  const STALL_MS = 6000;
  const CONNECT_MS = 20000; // a new connection on slow mobile data can take >6s to start
  let lastPlayhead = 0;
  let lastProgressAt = Date.now();
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let reconnecting = false;

  function scheduleReconnect(reason) {
    if (!isPlaying || reconnectTimer) return;
    reconnecting = true;
    if (onAirLabel) onAirLabel.textContent = 'ON AIR · RECONNECTING…';
    // 1s, 2s, 4s, 8s, 10s… plus up to 2s jitter, so a restart doesn't bring everyone back in the same instant
    const delay = Math.min(10000, 1000 * 2 ** reconnectAttempt++) + Math.random() * 2000;
    console.warn(`[stream] ${reason} → reconnecting in ${delay}ms`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!isPlaying) { reconnecting = false; return; }
      connectFresh();
    }, delay);
  }

  // The only place a new connection is opened. Silence the old one first and
  // drop any pending timer, so a stale stream can never play beside the new one.
  function connectFresh() {
    clearTimeout(reconnectTimer); reconnectTimer = null;
    audio.pause();
    audio.src = `/stream?r=${Date.now()}`;
    radioConnectT = performance.now();
    lastProgressAt = Date.now();
    audio.play().catch(e => { if (e.name !== 'AbortError') scheduleReconnect('play() failed: ' + e.name); });
  }

  if (audio) {
    audio.addEventListener('error', () => scheduleReconnect('error'));
    audio.addEventListener('ended', () => scheduleReconnect('stream ended'));
    audio.addEventListener('playing', () => { reconnectAttempt = 0; reconnecting = false; lastProgressAt = Date.now(); });
    audio.addEventListener('play', updateSoundUI);
    audio.addEventListener('pause', updateSoundUI);
    setInterval(() => {
      checkGraph();
      if (!isPlaying || audio.paused || reconnectTimer || audio.currentTime !== lastPlayhead) {
        lastPlayhead = audio.currentTime; lastProgressAt = Date.now(); return;
      }
      if (Date.now() - lastProgressAt > (reconnecting ? CONNECT_MS : STALL_MS)) scheduleReconnect('stalled');
    }, 1000);
  }

  window.addEventListener('resize', resizeVisualizer);
  window.addEventListener('load', () => {
    loadPresets();
    resizeVisualizer();
  });

  // ─── 12. STARTUP: the START RADIO ticks fly to the player's corners ─────
  const flyTicks = document.getElementById('fly-ticks');
  function playStartupTransition() {
    document.body.classList.add('started');
    if (reduceMotion || !flyTicks || !startupBtn) return; // reduced motion: the veil just fades (CSS)
    // where the ticks start (pulled in 3px) and where they land (the player's corner ticks)
    const b = startupBtn.getBoundingClientRect();
    const from = { l: b.left - 2, t: b.top - 2, r: b.right + 2, b: b.bottom + 2, size: 12 };
    let to;
    if (mobileMq.matches) {
      const art = document.getElementById('album-art-box');
      const a = art.getBoundingClientRect(); // the player doesn't slide on phones (no transform yet)
      to = { l: a.left - 8, t: a.top - 8, r: a.right + 8, b: a.bottom + 8, size: 12 };
    } else {
      // offsets ignore the player's fade-in slide, so this is where it comes to rest
      const w = playerWidget;
      to = { l: w.offsetLeft - 4, t: w.offsetTop - 4, r: w.offsetLeft + w.offsetWidth + 4, b: w.offsetTop + w.offsetHeight + 4, size: 10 };
    }
    const corners = { tl: ['l', 't'], tr: ['r', 't'], bl: ['l', 'b'], br: ['r', 'b'] };
    const at = (box, [x, y]) => [x === 'l' ? box.l : box.r - box.size, y === 't' ? box.t : box.b - box.size];
    document.body.classList.add('ticks-landing');
    flyTicks.classList.add('is-flying');
    const anims = [...flyTicks.children].map(el => {
      const c = corners[el.className];
      const [x0, y0] = at(from, c), [x1, y1] = at(to, c);
      const s1 = to.size / 12;
      return el.animate([
        { transform: `translate(${x0}px, ${y0}px)` },
        { transform: `translate(${x0}px, ${y0}px)`, offset: 0.12 },
        { transform: `translate(${x1}px, ${y1}px) scale(${s1})` }
      ], { duration: 820, easing: 'cubic-bezier(.55,0,.2,1)', fill: 'forwards' });
    });
    Promise.all(anims.map(a => a.finished)).then(() => {
      document.body.classList.remove('ticks-landing');
      flyTicks.classList.remove('is-flying');
      anims.forEach(a => a.cancel());
    }).catch(() => {});
  }

  // ─── 13. MISSING ART: the boombox ────────────────────────────────────────
  const artBox = document.getElementById('album-art-box');

  // no cover, a URL that fails, or before the first track → the boombox
  function setArt(url) {
    if (!albumArtImg || !artBox) return;
    if (!url) { artBox.classList.add('no-art'); albumArtImg.removeAttribute('src'); return; }
    albumArtImg.onload = () => artBox.classList.remove('no-art');
    albumArtImg.onerror = () => artBox.classList.add('no-art');
    albumArtImg.src = url;
  }

  if (startupBtn) {
    startupBtn.addEventListener('pointerdown', () => startupBtn.classList.add('is-pressed'));
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev =>
      startupBtn.addEventListener(ev, () => startupBtn.classList.remove('is-pressed')));
  }

  // ─── 14. PHONES: pages + bottom tabs ──────────────────────────────────────
  const tabButtons = document.querySelectorAll('#m-tabs [data-tab]');
  let mPage = 'listen', mPrevPage = 'listen';

  function showPage(p) {
    if (p !== 'bug') mPrevPage = p;
    mPage = p;
    document.body.dataset.page = p;
    tabButtons.forEach(b => {
      const on = b.dataset.tab === p;
      b.classList.toggle('is-active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (overlayAbout) overlayAbout.classList.toggle('hidden', p !== 'about');
    if (overlayShows) overlayShows.classList.toggle('hidden', p !== 'shows');
    ['video', 'chat', 'bug', 'fun'].forEach(n => (p === n ? openFloatingWindow(n) : closeFloatingWindow(n)));
  }

  tabButtons.forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    showPage(b.dataset.tab);
  }));

  function applyLayoutMode() {
    if (mobileMq.matches) {
      showPage('listen');
    } else {
      delete document.body.dataset.page;
      closeAllOverlays();
      ['video', 'chat', 'bug', 'fun'].forEach(closeFloatingWindow);
    }
  }
  mobileMq.addEventListener('change', applyLayoutMode);

  // ─── 15. BRIDGE: fun.js talks to the radio through this ─────────────────────
  window.DLXR = {
    on(type, fn) { (bridgeListeners[type] ||= []).push(fn); },
    send(obj) {
      if (chatSocket && chatSocket.readyState === WebSocket.OPEN) {
        chatSocket.send(JSON.stringify(Object.assign({ sessionId: chatSessionId }, obj)));
        return true;
      }
      return false;
    },
    handle: () => chatMyHandle,
    isAdmin: () => { try { return sessionStorage.getItem('dlxr_dj_verified') === '1'; } catch (e) { return false; } },
    duck(on) { ducked = !!on; applySoundOutput(); },
    openChat: () => (mobileMq.matches ? showPage('chat') : openFloatingWindow('chat')),
    mobile: () => mobileMq.matches
  };

  // ─── INITIALIZATION ON BOOT ──────────────────────────────────────────────
  if (mobileMq.matches) showPage('listen');
  if (desktopMq.matches) loadButterchurn();
  desktopMq.addEventListener('change', e => { if (e.matches) loadButterchurn(); });
  applySkin(currentSkin);
  loadPresets();
  resizeVisualizer();
  startNowPlayingPolling();
  initChatSocket();
  renderFrame();

})();
