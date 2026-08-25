// Fallback translation host.
//
// The built-in AI globals are not guaranteed to be exposed to content scripts,
// so content.js uses them directly when it can and falls back to this service
// worker when it cannot. The worker can be torn down at any time; the cached
// translator is rebuilt on demand.
'use strict';

const PAIR = { sourceLanguage: 'sv', targetLanguage: 'en' };

let translatorPromise = null;

function getTranslator() {
  if (!translatorPromise) {
    translatorPromise = Translator.create(PAIR).catch((err) => {
      translatorPromise = null;
      throw err;
    });
  }
  return translatorPromise;
}

async function handle(msg) {
  switch (msg.type) {
    case 'availability':
      if (typeof Translator === 'undefined') return { ok: true, value: 'unsupported' };
      return { ok: true, value: await Translator.availability(PAIR) };

    case 'prepare':
      if (typeof Translator === 'undefined') return { ok: false, error: 'Translator API unavailable' };
      await getTranslator();
      return { ok: true };

    case 'translate': {
      const translator = await getTranslator();
      const texts = [];
      for (const text of msg.texts) texts.push(await translator.translate(text));
      return { ok: true, texts };
    }

    default:
      return { ok: false, error: `unknown message: ${msg.type}` };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handle(msg).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true; // keep the channel open for the async response
});
