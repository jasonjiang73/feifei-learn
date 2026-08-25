// Subtitle overlay: DOM, styling hooks, the mode pill, and drag-to-reposition.
//
// Kept free of chrome.* APIs and of any SVT specifics so that test/harness.html
// can drive the real rendering path without the extension or the site.
'use strict';

(() => {
  const MODES = ['both', 'en', 'off'];
  const MODE_LABELS = { both: 'SV + EN', en: 'EN', off: 'OFF' };

  // Percentages of the player box: x is the centre of the cue block, y is its
  // distance from the bottom. Percentages so a position set in a small window
  // still looks right in fullscreen.
  // y=15 rather than flush with the bottom: players put a control bar in the
  // lower ~12%, and the old flex layout happened to clear it while absolute
  // positioning does not.
  const DEFAULT_POSITION = { x: 50, y: 15 };
  const LIMITS = { x: [6, 94], y: [1, 88] };
  const DRAG_THRESHOLD_PX = 3;

  function el(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function clamp(value, [min, max]) {
    return Math.min(Math.max(value, min), max);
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
    pill.title = 'Click to switch subtitle language. Drag the subtitles to move them.';

    cues.append(sv, en);
    root.append(cues, pill);
    host.append(root);

    let mode = MODES.includes(options.mode) ? options.mode : 'both';
    let status = '';
    let lastCue = null;
    let lastKey = null;
    let position = { ...DEFAULT_POSITION };
    let drag = null;

    function applyPosition() {
      cues.style.left = `${position.x}%`;
      cues.style.bottom = `${position.y}%`;
    }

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

      get position() {
        return { ...position };
      },

      setMode(next) {
        mode = MODES.includes(next) ? next : 'both';
        lastKey = null;
        api.setStatus(status);
        api.render(lastCue);
      },

      setPosition(next) {
        if (!next || typeof next.x !== 'number' || typeof next.y !== 'number') return;
        position = { x: clamp(next.x, LIMITS.x), y: clamp(next.y, LIMITS.y) };
        applyPosition();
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

    // ------------------------------------------------------------- dragging

    cues.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const box = host.getBoundingClientRect();
      if (!box.width || !box.height) return;

      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: position.x,
        originY: position.y,
        width: box.width,
        height: box.height,
        moved: false,
      };
      cues.setPointerCapture(event.pointerId);
      root.classList.add('svt-lse-dragging');
      // Keep the press off the player, which would otherwise toggle playback.
      event.preventDefault();
      event.stopPropagation();
    });

    cues.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;

      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) > DRAG_THRESHOLD_PX || Math.abs(dy) > DRAG_THRESHOLD_PX) drag.moved = true;

      position = {
        x: clamp(drag.originX + (dx / drag.width) * 100, LIMITS.x),
        // bottom grows upward, so dragging down reduces it
        y: clamp(drag.originY - (dy / drag.height) * 100, LIMITS.y),
      };
      applyPosition();
    });

    function endDrag(event) {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const { moved } = drag;
      drag = null;
      root.classList.remove('svt-lse-dragging');
      if (cues.hasPointerCapture(event.pointerId)) cues.releasePointerCapture(event.pointerId);
      if (moved) options.onPositionChange?.({ ...position });
    }

    cues.addEventListener('pointerup', endDrag);
    cues.addEventListener('pointercancel', endDrag);

    cues.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
      api.setPosition(DEFAULT_POSITION);
      options.onPositionChange?.({ ...position });
    });

    api.setPosition(options.position || DEFAULT_POSITION);
    api.setStatus('');
    return api;
  }

  window.SvtOverlay = { create, MODES, MODE_LABELS, DEFAULT_POSITION };
})();
