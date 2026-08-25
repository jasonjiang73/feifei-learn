// Regression tests for content.js, run under node with a hand-stubbed browser.
//
// The bug these exist for: fetching and translating used to sit in the same
// Promise.all as waitForVideo(), and SVT Play does not create a <video> until
// playback starts. Nothing was translated until the viewer touched the player,
// which looked like "you must switch the Swedish subtitles on first".
//
//     node test/content.test.js

'use strict';

const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');

// Stand-in for a DOM element, complete enough for the diagnostics in
// content.js to describe it without throwing.
function makeElement(tagName, className) {
  return {
    tagName,
    className,
    getBoundingClientRect: () => ({ width: 960, height: 540 }),
    contains: () => true,
    append() {},
  };
}

// --------------------------------------------------------------- environment

function makeEnvironment({ pathname = '/video/abc123/rapport/idag', storage = {} } = {}) {
  const observers = [];
  const created = [];
  const stored = { ...storage };
  const writes = [];

  let videos = [];

  const env = {
    observers,
    created,
    stored,
    writes,
    rafCallbacks: [],
    intervals: [],

    // Defaults to an on-screen player; pass a zero box to model the hidden
    // <video> SVT has in the page before playback starts.
    addVideo(element) {
      const video = { getBoundingClientRect: () => ({ width: 960, height: 540 }), ...element };
      videos.push(video);
      observers.forEach((observer) => observer.callback());
      return video;
    },

    // SVT swapping the poster container for the real player: the old node and
    // the overlay inside it leave the document, and a new player appears.
    replacePlayer() {
      videos.forEach((video) => { video.isConnected = false; });
      created.forEach((overlay) => { overlay.root.isConnected = false; });
      return env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'real-player') });
    },

    runFrame() {
      env.rafCallbacks[env.rafCallbacks.length - 1]?.();
    },

    // Stand in for the SPA swapping the URL without a page load.
    setLocation(nextPathname) {
      global.location.pathname = nextPathname;
      global.location.href = `https://www.svtplay.se${nextPathname}`;
    },

    // Run the URL poller by hand instead of waiting on a real timer.
    tick() {
      env.intervals.forEach((fn) => fn());
    },
  };

  global.window = {
    addEventListener() {},
  };

  global.location = { pathname, href: `https://www.svtplay.se${pathname}` };
  global.history = { pushState() {}, replaceState() {} };

  global.document = {
    documentElement: {},
    querySelector: (selector) => (selector === 'video' ? videos[0] || null : null),
    querySelectorAll: (selector) => (selector === 'video' ? videos : []),
    addEventListener() {},
  };

  global.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      const i = observers.indexOf(this);
      if (i >= 0) observers.splice(i, 1);
    }
  };

  global.requestAnimationFrame = (fn) => {
    env.rafCallbacks.push(fn);
    return env.rafCallbacks.length;
  };
  global.cancelAnimationFrame = () => {};

  global.setInterval = (fn) => { env.intervals.push(fn); return env.intervals.length; };
  global.clearInterval = () => {};

  global.chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.map((k) => [k, stored[k]]).filter(([, v]) => v !== undefined)),
        set: async (patch) => { Object.assign(stored, patch); writes.push(patch); },
      },
    },
    runtime: {
      // Present for as long as the extension context is alive; content.js
      // reads it to notice when it has been orphaned by a reload.
      id: 'test-extension-id',
      getManifest: () => ({ version: 'test' }),
      sendMessage: async () => ({ ok: false, error: 'worker backend not used in this test' }),
    },
  };

  // Two cues that merge into one sentence, plus a standalone one.
  const VTT = [
    'WEBVTT',
    '',
    '1',
    '00:00:01.000 --> 00:00:03.000',
    'Det har varit en lang dag',
    '',
    '2',
    '00:00:03.100 --> 00:00:05.000',
    'och kvallen blir langre.',
    '',
    '3',
    '00:00:06.000 --> 00:00:08.000',
    'Vi ses i morgon.',
    '',
  ].join('\n');

  global.fetch = async (url) => {
    if (url.startsWith('https://api.svt.se/video/')) {
      return {
        ok: true,
        json: async () => ({
          subtitleReferences: [
            { url: 'https://cdn.example/text.vtt', format: 'webvtt', language: 'sv', type: 'caption-sdh' },
          ],
        }),
      };
    }
    if (url === 'https://cdn.example/text.vtt') return { ok: true, text: async () => VTT };
    throw new Error(`unexpected fetch: ${url}`);
  };

  global.Translator = {
    availability: async () => 'available',
    create: async () => ({ translate: async (text) => `EN(${text})` }),
  };

  // Minimal stand-in for overlay.js, recording what content.js asks of it.
  global.window.SvtOverlay = {
    DEFAULT_POSITION: { x: 50, y: 15 },
    create(host, options) {
      const instance = {
        host,
        options,
        root: { isConnected: true },
        statuses: [],
        rendered: [],
        pendingAction: null,
        setStatus(text) { instance.statuses.push(text); },
        setPosition() {},
        render(cue) { instance.rendered.push(cue); },
        destroy() { instance.destroyed = true; },
      };
      created.push(instance);
      return instance;
    },
  };

  delete require.cache[require.resolve(path.join(ROOT, 'vtt.js'))];
  require(path.join(ROOT, 'vtt.js'));

  return env;
}

function loadContentScript() {
  delete require.cache[require.resolve(path.join(ROOT, 'content.js'))];
  require(path.join(ROOT, 'content.js'));
}

// Let the promise chains inside content.js drain.
const settle = () => new Promise((resolve) => setImmediate(resolve));

// --------------------------------------------------------------------- tests

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('translates without a video element ever appearing', async () => {
  const env = makeEnvironment();
  loadContentScript();
  for (let i = 0; i < 20; i++) await settle();

  assert.strictEqual(env.created.length, 0, 'no overlay should be built without a player');

  const groups = window.SvtVtt.group(window.SvtVtt.parse('WEBVTT'));
  assert.ok(Array.isArray(groups), 'vtt.js is loaded');

  // The real evidence: the translator was driven to completion. Reach it
  // through the overlay that appears afterwards.
  // currentTime lands inside the first cue, which spans 1s to 5s.
  env.addVideo({ currentTime: 2, isConnected: true, parentElement: makeElement('DIV', 'video-container') });
  for (let i = 0; i < 20; i++) await settle();

  assert.strictEqual(env.created.length, 1, 'overlay attaches once the player shows up');
  const overlay = env.created[0];

  // Drive one animation frame to force a render of the first cue.
  env.rafCallbacks[env.rafCallbacks.length - 1]();
  const painted = overlay.rendered.filter(Boolean);
  assert.ok(painted.length > 0, 'a cue was painted');
  assert.ok(
    painted[0].en && painted[0].en.startsWith('EN('),
    `cue should already be translated, got ${JSON.stringify(painted[0].en)}`
  );
});

test('buffers status until the overlay exists', async () => {
  const env = makeEnvironment();
  global.Translator.availability = async () => 'unavailable';
  loadContentScript();
  for (let i = 0; i < 20; i++) await settle();

  assert.strictEqual(env.created.length, 0);

  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'player') });
  for (let i = 0; i < 20; i++) await settle();

  const overlay = env.created[0];
  assert.ok(
    overlay.statuses.includes('sv to en unavailable'),
    `status raised before the player existed should be replayed, saw ${JSON.stringify(overlay.statuses)}`
  );
});

test('restores the remembered mode and position for a new programme', async () => {
  const env = makeEnvironment({ storage: { mode: 'en', position: { x: 30, y: 40 } } });
  loadContentScript();
  for (let i = 0; i < 10; i++) await settle();

  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'player') });
  for (let i = 0; i < 20; i++) await settle();

  const { options } = env.created[0];
  assert.strictEqual(options.mode, 'en', 'mode comes from storage');
  assert.deepStrictEqual(options.position, { x: 30, y: 40 }, 'position comes from storage');
});

test('writes mode and position changes back to storage', async () => {
  const env = makeEnvironment();
  loadContentScript();
  for (let i = 0; i < 10; i++) await settle();
  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'player') });
  for (let i = 0; i < 20; i++) await settle();

  const { options } = env.created[0];
  options.onModeChange('off');
  options.onPositionChange({ x: 10, y: 20 });
  await settle();

  assert.deepStrictEqual(env.stored.mode, 'off');
  assert.deepStrictEqual(env.stored.position, { x: 10, y: 20 });
});

test('ignores a detached video left over from a previous programme', async () => {
  const env = makeEnvironment();
  loadContentScript();
  for (let i = 0; i < 10; i++) await settle();

  env.addVideo({ currentTime: 0, isConnected: false, parentElement: makeElement('DIV', 'player') });
  for (let i = 0; i < 10; i++) await settle();
  assert.strictEqual(env.created.length, 0, 'a detached player must not host the overlay');

  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'player') });
  for (let i = 0; i < 20; i++) await settle();
  assert.strictEqual(env.created.length, 1, 'the attached one does');
});

test('follows an in-page navigation to another programme', async () => {
  const env = makeEnvironment();
  loadContentScript();
  for (let i = 0; i < 10; i++) await settle();

  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'player') });
  for (let i = 0; i < 20; i++) await settle();
  assert.strictEqual(env.created.length, 1, 'first programme attaches');

  // The page swaps the URL itself. history.pushState cannot be intercepted
  // from an isolated world, so only the URL poller catches this.
  env.setLocation('/video/def456/annat/program');
  env.tick();
  for (let i = 0; i < 20; i++) await settle();

  assert.ok(env.created[0].destroyed, 'the previous overlay is torn down');
  assert.strictEqual(env.created.length, 2, 'the new programme gets its own overlay');
});

test('ignores a URL change within the same programme', async () => {
  const env = makeEnvironment();
  loadContentScript();
  for (let i = 0; i < 10; i++) await settle();
  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'player') });
  for (let i = 0; i < 20; i++) await settle();

  // Same svtId, different query/slug: must not tear down and re-attach.
  env.setLocation('/video/abc123/rapport/idag?position=42');
  env.tick();
  for (let i = 0; i < 10; i++) await settle();

  assert.strictEqual(env.created.length, 1, 'no churn for a cosmetic URL change');
  assert.ok(!env.created[0].destroyed, 'the existing overlay survives');
});

test('waits for a player that is actually on screen', async () => {
  const env = makeEnvironment();
  loadContentScript();
  for (let i = 0; i < 10; i++) await settle();

  // The pre-playback <video> has no box; mounting into its container would put
  // the overlay somewhere that is about to be thrown away.
  env.addVideo({ currentTime: 0, isConnected: true, getBoundingClientRect: () => ({ width: 0, height: 0 }), parentElement: makeElement('DIV', 'poster') });
  for (let i = 0; i < 10; i++) await settle();
  assert.strictEqual(env.created.length, 0, 'a zero-size player is not the one we want');

  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'real-player') });
  for (let i = 0; i < 20; i++) await settle();
  assert.strictEqual(env.created.length, 1, 'the on-screen player is');
  assert.strictEqual(env.created[0].host.className, 'real-player');
});

test('re-attaches after the player container is replaced', async () => {
  const env = makeEnvironment();
  loadContentScript();
  for (let i = 0; i < 10; i++) await settle();
  env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'first') });
  for (let i = 0; i < 20; i++) await settle();
  assert.strictEqual(env.created.length, 1);

  env.replacePlayer();
  env.runFrame(); // the animation loop notices the overlay left the document
  for (let i = 0; i < 20; i++) await settle();

  assert.strictEqual(env.created.length, 2, 'the overlay is mounted again');
  assert.strictEqual(env.created[1].host.className, 'real-player');
});

test('retires quietly when the extension is reloaded under it', async () => {
  const env = makeEnvironment();
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);

  try {
    loadContentScript();
    for (let i = 0; i < 10; i++) await settle();
    env.addVideo({ currentTime: 0, isConnected: true, parentElement: makeElement('DIV', 'player') });
    for (let i = 0; i < 20; i++) await settle();

    const overlay = env.created[0];
    const framesBefore = env.rafCallbacks.length;

    // Reloading the extension drops chrome.runtime.id in the orphaned script.
    delete global.chrome.runtime.id;
    env.runFrame();
    for (let i = 0; i < 5; i++) await settle();

    assert.strictEqual(errors.length, 0, 'an orphan must not file console.error against the new build');
    assert.ok(
      overlay.statuses.includes('Reload the page'),
      `the viewer should be told, saw ${JSON.stringify(overlay.statuses)}`
    );

    env.runFrame();
    assert.strictEqual(env.rafCallbacks.length, framesBefore, 'the animation loop stopped rescheduling');
  } finally {
    console.error = originalError;
  }
});

// ---------------------------------------------------------------------- run

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`PASS  ${name}`);
    } catch (err) {
      failed++;
      console.log(`FAIL  ${name}`);
      console.log(`      ${err.message}`);
    }
  }
  console.log();
  console.log(failed ? `${failed} of ${tests.length} failing` : `all ${tests.length} pass`);
  process.exit(failed ? 1 : 0);
})();
