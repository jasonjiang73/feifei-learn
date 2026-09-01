// Bilingual subtitles for SVT Play.
//
// SVT exposes each programme's subtitle track as a plain WebVTT file, listed by
// https://api.svt.se/video/<svtId> and served CORS-open from Akamai. So instead
// of scraping the player's DOM one cue at a time, we pull the whole track up
// front, translate it with Chrome's on-device Translator, and drive our own
// overlay off video.currentTime. No playback latency, no player coupling.
//
// Fetching and translating deliberately do not wait for the <video> element.
// SVT Play shows a poster until playback starts and only then creates the
// player, so gating translation on the element meant nothing was translated
// until the viewer interacted with the page.
'use strict';

(() => {
  const VIDEO_ID = /\/video\/([A-Za-z0-9_-]+)/;
  const VIDEO_API = 'https://api.svt.se/video/';
  const PAIR = { sourceLanguage: 'sv', targetLanguage: 'en' };
  const BATCH = 8;
  // Cheap enough to run forever: sync() is a regex over location.pathname and
  // returns immediately unless the programme actually changed.
  const URL_POLL_MS = 400;
  // Watching for the player to appear or become visible.
  const PLAYER_POLL_MS = 300;

  const state = {
    svtId: null,
    groups: null,
    video: null,
    overlay: null,
    rafId: null,
    cursor: 0,
    settings: {},
    // Buffered until the overlay exists, which may be long after translation
    // has started, or never if playback is never begun.
    status: '',
    pendingAction: null,
  };

  // Step-by-step tracing, so a failure says which stage it stopped at rather
  // than just showing no subtitles. Content script logs land in the page's
  // own console.
  // Off by default: a published build has no business writing to every user's
  // console. Enable for a session from an svtplay.se page with
  //   localStorage.learnSvDebug = '1'
  // then reload. Real failures still go through console.warn/error regardless.
  const DEBUG = (() => {
    try {
      return localStorage.getItem('learnSvDebug') === '1';
    } catch (err) {
      return false;
    }
  })();
  // Read from the manifest so it cannot drift from the build actually loaded.
  const VERSION = chrome.runtime?.getManifest?.().version || '?';
  function log(...args) {
    if (DEBUG) console.log(`[learn-sv ${VERSION}]`, ...args);
  }

  // Describing a node must never be able to break the caller: this runs inside
  // attachOverlay, whose rejection is swallowed, so a throw here would silently
  // cost us the overlay.
  function describe(node) {
    try {
      if (!node) return 'document.body (no parentElement)';
      const box = node.getBoundingClientRect?.();
      const size = box ? ` ${Math.round(box.width)}x${Math.round(box.height)}` : '';
      const cls = node.className ? `.${String(node.className).trim().split(/\s+/).join('.')}` : '';
      return `<${String(node.tagName || '?').toLowerCase()}>${cls}${size}`;
    } catch (err) {
      return `<unprintable: ${err.message}>`;
    }
  }

  // Reloading the extension orphans the content scripts already running in open
  // tabs: the DOM and timers survive, but every chrome.* call throws
  // "Extension context invalidated". chrome.runtime.id goes undefined at the
  // same moment, which is the cheapest way to notice.
  function contextAlive() {
    try {
      return Boolean(chrome.runtime?.id);
    } catch (err) {
      return false;
    }
  }

  function isContextInvalidated(err) {
    return !contextAlive() || /Extension context invalidated/i.test(err?.message || '');
  }

  // An orphan should stop quietly. Reporting through console.error would file
  // it on the extension's Errors page, where it reads as a fault in the build
  // that was just loaded rather than a leftover from the previous one.
  let retired = false;
  function retire() {
    if (retired) return;
    retired = true;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    if (urlTimer) clearInterval(urlTimer);
    // Pure DOM, so this still works with the extension context gone.
    state.overlay?.setStatus('Reload the page');
    log('extension was reloaded; this script is retiring');
  }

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

    get ready() {
      return this.kind === 'worker' ? true : Boolean(this.translator);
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
    log('api ok, subtitleReferences:', JSON.stringify(refs));
    const ref =
      refs.find((r) => r.format === 'webvtt' && r.language === 'sv') ||
      refs.find((r) => r.format === 'webvtt');
    if (!ref) throw new Error('no Swedish subtitles');

    const vttRes = await fetch(ref.url);
    if (!vttRes.ok) throw new Error(`subtitle file returned ${vttRes.status}`);

    const cues = window.SvtVtt.parse(await vttRes.text());
    const groups = window.SvtVtt.group(cues);
    log(`parsed ${cues.length} cues into ${groups.length} groups`);
    if (!groups.length) throw new Error('subtitle file was empty');
    return groups;
  }

  // Translated in small batches, always starting from wherever the playhead is
  // now. playheadAt is a function rather than a video element because
  // translation starts before there is a player to read: until one exists it
  // reports 0, which is the right place to start anyway.
  async function translateGroups(groups, playheadAt, onProgress) {
    const pending = new Set(groups.map((_, i) => i));

    while (pending.size) {
      const start = window.SvtVtt.indexAtOrAfter(groups, playheadAt());
      const batch = window.SvtVtt.nextBatch(groups, pending, start, BATCH);

      const out = await backend.translate(batch.map((i) => groups[i].text));
      batch.forEach((index, k) => {
        groups[index].en = out[k] || '';
        pending.delete(index);
      });
      onProgress(groups.length - pending.size, groups.length);
    }
  }

  // --------------------------------------------------------------- lookup

  const wordCache = new Map();

  // Phase one deliberately ships no dictionary: a hovered word goes through the
  // same on-device translator as the subtitles. Out of context that yields a
  // rough gloss rather than a real entry with lemma and inflections, which is
  // the trade for adding no data, no licence obligations and no package weight.
  async function lookupWord(word) {
    const key = word.toLowerCase();
    if (wordCache.has(key)) return wordCache.get(key);
    if (!backend.ready) return null;

    const [translated] = await backend.translate([word]);
    // A word the model leaves untouched tells the reader nothing.
    const result = translated && translated.toLowerCase() !== key ? translated : null;
    wordCache.set(key, result);
    return result;
  }

  // Hovering pauses, because otherwise the cue advances out from under the
  // popup while it is being read. Only ever resume playback this paused: if the
  // viewer had already stopped the video, leave it stopped.
  let pausedByHover = false;

  function onHoverChange(word) {
    const video = state.video;
    if (!video) return;

    if (word) {
      if (!video.paused) {
        video.pause();
        pausedByHover = true;
      }
      return;
    }

    if (pausedByHover) {
      pausedByHover = false;
      if (video.paused) video.play().catch(() => {});
    }
  }

  // -------------------------------------------------------------------- status

  function setStatus(text) {
    state.status = text || '';
    state.overlay?.setStatus(state.status);
  }

  function setPendingAction(action) {
    state.pendingAction = action;
    if (state.overlay) state.overlay.pendingAction = action;
  }

  // ---------------------------------------------------------------- lifecycle

  // SVT replaces the poster container with the real player when playback
  // starts, which silently lifts the overlay out of the document: it is our
  // node inside their subtree, so nothing tells us. Without this the overlay
  // was gone for good, because state.overlay stayed set and attachOverlay
  // refused to run again. A reload was the only way back.
  let urlTimer = null;
  let reattaching = false;
  function ensureAttached() {
    if (!state.overlay || reattaching) return;
    if (state.overlay.root?.isConnected && state.video?.isConnected) return;

    reattaching = true;
    log('overlay left the document; re-attaching');
    state.overlay.destroy();
    state.overlay = null;
    state.video = null;
    attachOverlay(state.svtId)
      .catch((err) => log('re-attach failed:', err.message))
      .finally(() => { reattaching = false; });
  }

  function startLoop() {
    if (state.rafId) return;
    const tick = () => {
      if (retired) return;
      if (!contextAlive()) return retire();
      ensureAttached();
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
    pausedByHover = false;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.overlay?.destroy();
    Object.assign(state, {
      svtId: null, groups: null, video: null, overlay: null, rafId: null,
      cursor: 0, status: '', pendingAction: null,
    });
  }

  // The player we want is one that is actually on screen. SVT Play has a
  // <video> in the page before playback begins, and latching onto that one
  // means mounting into a container that is torn down and replaced the moment
  // real playback starts, taking the overlay with it.
  function visiblePlayer() {
    for (const video of document.querySelectorAll('video')) {
      if (!video.isConnected) continue;
      const box = video.getBoundingClientRect?.();
      if (box && box.width > 0 && box.height > 0) return video;
    }
    return null;
  }

  function waitForVideo() {
    return new Promise((resolve) => {
      const existing = visiblePlayer();
      if (existing) return resolve(existing);

      let observer = null;
      let timer = null;

      const settle = (video) => {
        if (!video) return false;
        observer?.disconnect();
        if (timer) clearInterval(timer);
        resolve(video);
        return true;
      };

      observer = new MutationObserver(() => settle(visiblePlayer()));
      observer.observe(document.documentElement, { childList: true, subtree: true });

      // A player that is inserted hidden and later revealed changes size, not
      // child nodes, so the observer alone can miss it.
      timer = setInterval(() => settle(visiblePlayer()), PLAYER_POLL_MS);
    });
  }

  // Attaches the overlay as soon as a player exists, without holding up the
  // fetch and translate work that does not need one.
  async function attachOverlay(svtId) {
    log('waiting for a <video> element');
    const video = await waitForVideo();
    if (state.svtId !== svtId || state.overlay) return;

    log('player found; mounting overlay into', describe(video.parentElement));

    state.video = video;
    state.overlay = window.SvtOverlay.create(video.parentElement || document.body, {
      mode: state.settings.mode,
      position: state.settings.position,
      onModeChange: (mode) => {
        state.settings.mode = mode;
        chrome.storage.local.set({ mode }).catch(() => {});
      },
      lookupWord,
      onHoverChange,
      onPositionChange: (position) => {
        state.settings.position = position;
        chrome.storage.local.set({ position }).catch(() => {});
      },
    });

    // Replay whatever happened while there was nowhere to show it.
    if (state.status) state.overlay.setStatus(state.status);
    if (state.pendingAction) state.overlay.pendingAction = state.pendingAction;
    startLoop();
  }

  async function translateAll(svtId, groups) {
    const availability = await backend.availability();
    log(`translator backend=${backend.kind} availability=${availability}`);
    if (state.svtId !== svtId) return;

    if (availability === 'unsupported' || availability === 'unavailable') {
      setStatus('sv to en unavailable');
      return;
    }

    const translate = async () => {
      try {
        setStatus('Preparing');
        // First run downloads the language pack, which Chrome gates behind a
        // user gesture; that is why 'downloadable' waits for a click below.
        await backend.prepare((loaded) => setStatus(`Downloading ${Math.round(loaded * 100)}%`));
        await translateGroups(
          groups,
          () => state.video?.currentTime || 0,
          (done, total) => {
            if (done < total) setStatus(`Translating ${done}/${total}`);
          }
        );
        setStatus('');
        log('translation complete');
      } catch (err) {
        if (isContextInvalidated(err)) return retire();
        setStatus('Failed');
        console.error('[learn-sv]', err);
      }
    };

    if (availability === 'downloadable') {
      setStatus('Click to enable EN');
      setPendingAction(translate);
    } else {
      await translate();
    }
  }

  async function run(svtId) {
    // Settings are read first so the overlay can be built with the remembered
    // mode and position the moment a player appears.
    state.settings = (await chrome.storage.local.get(['mode', 'position']).catch(() => ({}))) || {};
    if (state.svtId !== svtId) return;

    attachOverlay(svtId).catch((err) => console.warn('[learn-sv]', err));

    const groups = await loadGroups(svtId);
    if (state.svtId !== svtId) return;
    state.groups = groups;

    await translateAll(svtId, groups);
  }

  function sync() {
    const match = location.pathname.match(VIDEO_ID);
    const svtId = match ? match[1] : null;
    log('path', location.pathname, '-> svtId', svtId);
    if (svtId === state.svtId) return;

    teardown();
    if (!svtId) return;

    state.svtId = svtId;
    run(svtId).catch((err) => {
      console.warn('[learn-sv]', err.message);
      // Buffered, so it still surfaces if the player appears later.
      setStatus(err.message);
    });
  }

  // SVT Play is a SPA: picking a programme swaps the URL without a reload.
  //
  // Patching history.pushState from here does NOT work. A content script runs
  // in an isolated world, so the assignment only shadows the method for our own
  // realm; the page's own calls resolve to the original in its realm and we
  // never hear about them. That left the overlay appearing only after a manual
  // reload, which is a real page load and so runs the initial sync() below.
  //
  // popstate is a DOM event and does cross worlds, so it is worth keeping for
  // an instant response to back/forward, but it does not fire for pushState.
  // Watching the URL is the one signal that catches every case.
  let lastHref = location.href;
  urlTimer = setInterval(() => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    log('url changed to', location.href);
    sync();
  }, URL_POLL_MS);

  window.addEventListener('popstate', () => {
    lastHref = location.href;
    sync();
  });

  // Keep the overlay inside whatever element is actually fullscreen.
  document.addEventListener('fullscreenchange', () => {
    if (!state.overlay || !state.video) return;
    const fs = document.fullscreenElement;
    const host = fs || state.video.parentElement;
    if (host && !host.contains(state.overlay.root)) host.append(state.overlay.root);
  });

  log('loaded on', location.href);
  sync();
})();
