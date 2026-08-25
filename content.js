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
  const BATCH = 8;

  const state = {
    svtId: null,
    groups: null,
    video: null,
    overlay: null,
    rafId: null,
    cursor: 0,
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
        return Promise.all(texts.map((text) => this.translator.translate(text)));
      }
      return unwrap(await chrome.runtime.sendMessage({ type: 'translate', texts })).texts;
    },
  };

  function unwrap(response) {
    if (!response) throw new Error('extension was reloaded, refresh the page');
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
    if (!ref) throw new Error('no Swedish subtitles');

    const vttRes = await fetch(ref.url);
    if (!vttRes.ok) throw new Error(`subtitle file returned ${vttRes.status}`);

    const groups = window.SvtVtt.group(window.SvtVtt.parse(await vttRes.text()));
    if (!groups.length) throw new Error('subtitle file was empty');
    return groups;
  }

  // Translated in small batches, always starting from wherever the playhead is
  // now. The playhead is re-read before every batch, so seeking re-prioritises
  // within one batch instead of making the viewer wait out the part they
  // skipped. Groups already done are skipped, so the whole track still gets
  // covered once the current position is served.
  async function translateGroups(groups, video, onProgress) {
    const pending = new Set(groups.map((_, i) => i));

    while (pending.size) {
      const start = window.SvtVtt.indexAtOrAfter(groups, video.currentTime);
      const batch = window.SvtVtt.nextBatch(groups, pending, start, BATCH);

      const out = await backend.translate(batch.map((i) => groups[i].text));
      batch.forEach((index, k) => {
        groups[index].en = out[k] || '';
        pending.delete(index);
      });
      onProgress(groups.length - pending.size, groups.length);
    }
  }

  // ---------------------------------------------------------------- lifecycle

  function startLoop() {
    if (state.rafId) return;
    const tick = () => {
      const { video, groups, overlay } = state;
      if (video && groups && overlay) {
        const index = window.SvtVtt.findAt(groups, video.currentTime, state.cursor);
        if (index >= 0) state.cursor = index;
        overlay.render(index >= 0 ? groups[index] : null);
      }
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function teardown() {
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.overlay?.destroy();
    Object.assign(state, {
      svtId: null, groups: null, video: null, overlay: null, rafId: null, cursor: 0,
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
    const [groups, video, stored] = await Promise.all([
      loadGroups(svtId),
      waitForVideo(),
      chrome.storage.local.get(['mode', 'position']).catch(() => ({})),
    ]);
    if (state.svtId !== svtId) return; // navigated away while loading

    state.groups = groups;
    state.video = video;
    state.overlay = window.SvtOverlay.create(video.parentElement || document.body, {
      mode: stored.mode,
      position: stored.position,
      onModeChange: (mode) => chrome.storage.local.set({ mode }).catch(() => {}),
      onPositionChange: (position) => chrome.storage.local.set({ position }).catch(() => {}),
    });
    startLoop();

    const availability = await backend.availability();
    if (availability === 'unsupported' || availability === 'unavailable') {
      state.overlay.setStatus('sv to en unavailable');
      return;
    }

    const translate = async () => {
      try {
        state.overlay.setStatus('Preparing');
        // First run downloads the language pack, which Chrome gates behind a
        // user gesture; that is why 'downloadable' waits for a click below.
        await backend.prepare((loaded) =>
          state.overlay.setStatus(`Downloading ${Math.round(loaded * 100)}%`)
        );
        await translateGroups(groups, video, (done, total) => {
          if (done < total) state.overlay.setStatus(`Translating ${done}/${total}`);
        });
        state.overlay.setStatus('');
      } catch (err) {
        state.overlay.setStatus('Failed');
        console.error('[learn-sv]', err);
      }
    };

    if (availability === 'downloadable') {
      state.overlay.setStatus('Click to enable EN');
      state.overlay.pendingAction = translate;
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
      state.overlay?.setStatus(err.message);
    });
  }

  // SVT Play is a SPA: history navigation swaps the programme without a reload.
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      queueMicrotask(sync);
      return result;
    };
  }
  window.addEventListener('popstate', sync);

  // Keep the overlay inside whatever element is actually fullscreen.
  document.addEventListener('fullscreenchange', () => {
    if (!state.overlay || !state.video) return;
    const fs = document.fullscreenElement;
    const host = fs || state.video.parentElement;
    if (host && !host.contains(state.overlay.root)) host.append(state.overlay.root);
  });

  sync();
})();
