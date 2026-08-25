// Bilingual subtitles for SVT Play.
//
// SVT exposes each programme's subtitle track as a plain WebVTT file, listed by
// https://api.svt.se/video/<svtId> and served CORS-open from Akamai. So instead
// of scraping the player's DOM one cue at a time, we pull the whole track up
// front, translate it with Chrome's on-device Translator, and drive our own
// overlay off video.currentTime. No playback latency, no player coupling.
'use strict';

(() => {
  const VIDEO_ID = /\/video\/([A-Za-z0-9_-]+)/;
  const VIDEO_API = 'https://api.svt.se/video/';
  const PAIR = { sourceLanguage: 'sv', targetLanguage: 'en' };
  const MODES = ['both', 'en', 'off'];
  const MODE_LABELS = { both: 'SV + EN', en: 'EN', off: 'OFF' };
  const BATCH = 8;

  const state = {
    svtId: null,
    groups: null,
    video: null,
    ui: null,
    rafId: null,
    cursor: 0,
    rendered: { index: -1, en: null, mode: null },
    mode: 'both',
    status: '',
    onEnable: null,
  };

  // ---------------------------------------------------------------- translator

  const backend = {
    kind: null,
    translator: null,

    async availability() {
      if (typeof Translator !== 'undefined') {
        this.kind = 'local';
        return Translator.availability(PAIR);
      }
      this.kind = 'worker';
      return unwrap(await chrome.runtime.sendMessage({ type: 'availability' })).value;
    },

    async prepare(onProgress) {
      if (this.kind === 'local') {
        this.translator = await Translator.create({
          ...PAIR,
          monitor(m) {
            m.addEventListener('downloadprogress', (e) => onProgress(e.loaded));
          },
        });
        return;
      }
      unwrap(await chrome.runtime.sendMessage({ type: 'prepare' }));
    },

    async translate(texts) {
      if (this.kind === 'local') {
        return Promise.all(texts.map((t) => this.translator.translate(t)));
      }
      return unwrap(await chrome.runtime.sendMessage({ type: 'translate', texts })).texts;
    },
  };

  function unwrap(response) {
    if (!response) throw new Error('extension was reloaded — refresh the page');
    if (!response.ok) throw new Error(response.error);
    return response;
  }

  // ------------------------------------------------------------------ subtitles

  async function loadGroups(svtId) {
    const metaRes = await fetch(VIDEO_API + svtId);
    if (!metaRes.ok) throw new Error(`SVT API returned ${metaRes.status}`);
    const meta = await metaRes.json();

    const refs = meta.subtitleReferences || [];
    const ref =
      refs.find((r) => r.format === 'webvtt' && r.language === 'sv') ||
      refs.find((r) => r.format === 'webvtt');
    if (!ref) throw new Error('no Swedish subtitle track for this programme');

    const vttRes = await fetch(ref.url);
    if (!vttRes.ok) throw new Error(`subtitle file returned ${vttRes.status}`);

    const groups = window.SvtVtt.group(window.SvtVtt.parse(await vttRes.text()));
    if (!groups.length) throw new Error('subtitle file was empty');
    return groups;
  }

  // Translated in order and in small batches so playback can start against a
  // partially translated track — the overlay renders whatever is ready.
  async function translateGroups(groups, onProgress) {
    for (let i = 0; i < groups.length; i += BATCH) {
      const slice = groups.slice(i, i + BATCH);
      const out = await backend.translate(slice.map((g) => g.text));
      slice.forEach((group, k) => {
        group.en = out[k] || '';
      });
      onProgress(Math.min(i + BATCH, groups.length), groups.length);
    }
  }

  // ------------------------------------------------------------------- overlay

  function buildUi(video) {
    const host = video.parentElement || document.body;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

    const root = el('div', 'svt-lse-root');
    const cues = el('div', 'svt-lse-cues');
    const sv = el('div', 'svt-lse-sv');
    const en = el('div', 'svt-lse-en');
    const pill = el('button', 'svt-lse-pill');
    pill.type = 'button';

    cues.append(sv, en);
    root.append(cues, pill);
    host.append(root);

    pill.addEventListener('click', () => {
      if (state.onEnable) {
        const enable = state.onEnable;
        state.onEnable = null;
        enable();
        return;
      }
      setMode(MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]);
    });

    // Scale the type to the player, so it stays right in both windowed and
    // fullscreen playback.
    const resize = new ResizeObserver(() => {
      const size = Math.max(14, Math.min(44, host.clientHeight * 0.042));
      root.style.setProperty('--svt-lse-size', `${size}px`);
    });
    resize.observe(host);

    return { root, sv, en, pill, host, resize };
  }

  function el(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function setStatus(text) {
    state.status = text;
    if (state.ui) state.ui.pill.textContent = text || MODE_LABELS[state.mode];
  }

  function setMode(mode) {
    state.mode = mode;
    state.rendered.index = -1; // force a redraw
    chrome.storage?.local.set({ mode }).catch(() => {});
    setStatus('');
  }

  function paint() {
    const { video, groups, ui } = state;
    if (!video || !groups || !ui) return;

    if (state.mode === 'off') {
      if (state.rendered.mode !== 'off') {
        ui.sv.textContent = '';
        ui.en.textContent = '';
        state.rendered = { index: -1, en: null, mode: 'off' };
      }
      return;
    }

    const index = window.SvtVtt.findAt(groups, video.currentTime, state.cursor);
    if (index >= 0) state.cursor = index;

    const group = index >= 0 ? groups[index] : null;
    const en = group ? group.en : null;

    // Redraw only when something actually changed — including the case where a
    // cue is already on screen when its translation arrives.
    if (index === state.rendered.index && en === state.rendered.en && state.mode === state.rendered.mode) return;
    state.rendered = { index, en, mode: state.mode };

    ui.sv.textContent = group && state.mode === 'both' ? group.text : '';
    ui.en.textContent = group ? group.en || '' : '';
  }

  function startLoop() {
    if (state.rafId) return;
    const tick = () => {
      paint();
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  // The player container is re-parented on fullscreen in some layouts; keep the
  // overlay inside whatever element is actually fullscreen.
  document.addEventListener('fullscreenchange', () => {
    const fs = document.fullscreenElement;
    if (fs && state.ui && !fs.contains(state.ui.root)) fs.append(state.ui.root);
    else if (!fs && state.ui) state.ui.host.append(state.ui.root);
  });

  // ---------------------------------------------------------------- lifecycle

  function teardown() {
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.ui?.resize.disconnect();
    state.ui?.root.remove();
    Object.assign(state, {
      svtId: null, groups: null, video: null, ui: null, rafId: null,
      cursor: 0, rendered: { index: -1, en: null, mode: null }, onEnable: null,
    });
  }

  function waitForVideo() {
    return new Promise((resolve) => {
      const existing = document.querySelector('video');
      if (existing) return resolve(existing);
      const observer = new MutationObserver(() => {
        const video = document.querySelector('video');
        if (video) {
          observer.disconnect();
          resolve(video);
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });
  }

  async function run(svtId) {
    state.svtId = svtId;

    const [groups, video, stored] = await Promise.all([
      loadGroups(svtId),
      waitForVideo(),
      chrome.storage?.local.get('mode').catch(() => ({})) ?? {},
    ]);
    if (state.svtId !== svtId) return; // navigated away while loading

    state.groups = groups;
    state.video = video;
    state.mode = MODES.includes(stored.mode) ? stored.mode : 'both';
    state.ui = buildUi(video);
    startLoop();

    const availability = await backend.availability();
    if (availability === 'unsupported' || availability === 'unavailable') {
      setStatus('sv→en unavailable');
      return;
    }

    const translate = async () => {
      try {
        setStatus('Preparing…');
        // First run downloads the language pack; Chrome requires a user gesture
        // for that, which is why 'downloadable' waits on a click below.
        await backend.prepare((loaded) => setStatus(`Downloading ${Math.round(loaded * 100)}%`));
        await translateGroups(groups, (done, total) => {
          if (done < total) setStatus(`Translating ${done}/${total}`);
        });
        setStatus('');
      } catch (err) {
        setStatus('Failed');
        console.error('[learn-sv]', err);
      }
    };

    if (availability === 'downloadable') {
      setStatus('Click to enable EN');
      state.onEnable = translate;
    } else {
      translate();
    }
  }

  function sync() {
    const match = location.pathname.match(VIDEO_ID);
    const svtId = match ? match[1] : null;
    if (svtId === state.svtId) return;

    teardown();
    if (!svtId) return;

    state.svtId = svtId;
    run(svtId).catch((err) => {
      console.warn('[learn-sv]', err.message);
      if (state.ui) setStatus(err.message);
    });
  }

  // SVT Play is a SPA — history navigation swaps the programme without a reload.
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      queueMicrotask(sync);
      return result;
    };
  }
  window.addEventListener('popstate', sync);

  sync();
})();
