// Subtitle overlay: DOM, styling hooks, the mode pill, drag-to-reposition, and
// per-word lookup on hover.
//
// Kept free of chrome.* APIs and of any SVT specifics so that test/harness.html
// can drive the real rendering path without the extension or the site. It does
// use SvtVtt.tokenize, which the manifest and the harness both load first.
//
// Word lookup is injected: the caller supplies lookupWord() to resolve a word
// and onHoverChange() to react to hovering, which is how the extension pauses
// playback without this file knowing a video exists.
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

    // Inside the cue block rather than the root, so moving the pointer onto the
    // popup does not leave .svt-lse-cues and dismiss the thing being read.
    const popup = el('div', 'svt-lse-popup');
    const popupWord = el('div', 'svt-lse-popup-word');
    const popupBody = el('div', 'svt-lse-popup-body');
    popup.append(popupWord, popupBody);
    popup.hidden = true;

    cues.append(sv, en, popup);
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
        // Only Swedish is split into words: it is the line being learned from,
        // and making the translation hoverable too would just add noise.
        renderWords(visible && mode === 'both' ? cue.text : '');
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

    // --------------------------------------------------------- word lookup

    let activeWord = null;
    // Bumped on every focus and blur, so a slow lookup that resolves after the
    // pointer has moved on cannot overwrite the popup for a later word.
    let lookupToken = 0;

    function renderWords(text) {
      blurWord(); // whatever was hovered belongs to the cue being replaced
      sv.textContent = '';
      if (!text) return;

      const tokenize = window.SvtVtt && window.SvtVtt.tokenize;
      if (!tokenize) {
        sv.textContent = text;
        return;
      }

      for (const token of tokenize(text)) {
        if (!token.word) {
          sv.append(token.text);
          continue;
        }
        const span = el('span', 'svt-lse-word');
        span.textContent = token.text;
        sv.append(span);
      }
    }

    function positionPopup(span) {
      const spanBox = span.getBoundingClientRect();
      const cuesBox = cues.getBoundingClientRect();
      popup.style.left = `${spanBox.left - cuesBox.left + spanBox.width / 2}px`;
      popup.style.bottom = `${cuesBox.bottom - spanBox.top + 10}px`;
    }

    async function focusWord(span) {
      if (span === activeWord) return;
      blurWord();

      activeWord = span;
      span.classList.add('svt-lse-word-active');

      const word = span.textContent;
      popupWord.textContent = word;
      popupBody.textContent = '…';
      popup.hidden = false;
      positionPopup(span);

      // The caller pauses playback here. Without that the cue advances out from
      // under the popup while it is still being read.
      options.onHoverChange?.(word);

      if (!options.lookupWord) {
        popupBody.textContent = '';
        return;
      }

      const token = ++lookupToken;
      let result = null;
      try {
        result = await options.lookupWord(word);
      } catch (err) {
        result = null;
      }
      if (token !== lookupToken || span !== activeWord) return;
      popupBody.textContent = result || 'no translation';
    }

    function blurWord() {
      lookupToken++;
      if (!activeWord) return;
      activeWord.classList.remove('svt-lse-word-active');
      activeWord = null;
      popup.hidden = true;
      options.onHoverChange?.(null);
    }

    // Delegated, because the spans are rebuilt on every cue. mouseover rather
    // than mouseenter so it bubbles from the individual words.
    cues.addEventListener('mouseover', (event) => {
      if (drag) return;
      const span = event.target.closest && event.target.closest('.svt-lse-word');
      if (span) focusWord(span);
    });

    // Only fires when the pointer leaves the cue block entirely. Moving from a
    // word onto the popup stays inside it, which is the point of nesting it here.
    cues.addEventListener('mouseleave', blurWord);

    // The popup sits inside the drag target, so a press on it would otherwise
    // start dragging the subtitles.
    popup.addEventListener('pointerdown', (event) => event.stopPropagation());

    // ------------------------------------------------------------- dragging

    cues.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const box = host.getBoundingClientRect();
      if (!box.width || !box.height) return;
      blurWord();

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
