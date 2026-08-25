// Subtitle overlay: DOM, styling hooks, and the mode pill.
//
// Kept free of chrome.* APIs and of any SVT specifics so that test/harness.html
// can drive the real rendering path without the extension or the site.
'use strict';

(() => {
  const MODES = ['both', 'en', 'off'];
  const MODE_LABELS = { both: 'SV + EN', en: 'EN', off: 'OFF' };

  function el(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  // host is the player container; the overlay is appended inside it so it
  // follows the player into fullscreen.
  function create(host, options = {}) {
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

    let mode = MODES.includes(options.mode) ? options.mode : 'both';
    let status = '';
    let lastCue = null;
    let lastKey = null;

    // Scale type to the player so it reads correctly windowed and fullscreen.
    const resize = new ResizeObserver(() => {
      const size = Math.max(14, Math.min(44, host.clientHeight * 0.042));
      root.style.setProperty('--svt-lse-size', `${size}px`);
    });
    resize.observe(host);

    const api = {
      root,
      // When set, the next pill click runs this instead of cycling modes --
      // used for the one-off "click to download the language pack" gesture.
      pendingAction: null,

      get mode() {
        return mode;
      },

      setMode(next) {
        mode = MODES.includes(next) ? next : 'both';
        lastKey = null;
        api.setStatus(status);
        api.render(lastCue);
      },

      setStatus(text) {
        status = text || '';
        pill.textContent = status || MODE_LABELS[mode];
      },

      // cue is { text, en } or null. Redraws only on an actual change, which
      // includes a translation arriving for a cue already on screen.
      render(cue) {
        lastCue = cue;
        const key = cue ? `${mode}|${cue.text}|${cue.en || ''}` : `${mode}|`;
        if (key === lastKey) return;
        lastKey = key;

        const visible = cue && mode !== 'off';
        sv.textContent = visible && mode === 'both' ? cue.text : '';
        en.textContent = visible ? cue.en || '' : '';
      },

      destroy() {
        resize.disconnect();
        root.remove();
      },
    };

    pill.addEventListener('click', () => {
      if (api.pendingAction) {
        const action = api.pendingAction;
        api.pendingAction = null;
        action();
        return;
      }
      api.setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);
      options.onModeChange?.(mode);
    });

    api.setStatus('');
    return api;
  }

  window.SvtOverlay = { create, MODES, MODE_LABELS };
})();
