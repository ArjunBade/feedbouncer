// Service worker: makes sure the offscreen engine exists, nothing else.
// Tabs talk to the engine directly over a port, so nothing breaks when this worker sleeps.

let creating: Promise<void> | null = null;

async function ensureOffscreen(): Promise<void> {
  const existing = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  if (!existing.length) {
    creating ??= chrome.offscreen
      .createDocument({
        url: 'offscreen/offscreen.html',
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: 'Runs the on-device Gemini Nano classifier (Prompt API is unavailable in content scripts).',
      })
      .finally(() => (creating = null));
    await creating;
  }
  // The document existing doesn't mean its script is listening yet: wait for it to answer.
  for (let attempt = 0; attempt < 50; attempt++) {
    const pong = await chrome.runtime.sendMessage({ target: 'offscreen', op: 'ping' }).catch(() => undefined);
    if (pong) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('FeedBouncer engine did not start');
}

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.target !== 'sw') return;
  ensureOffscreen().then(
    () => respond({ ok: true }),
    (e) => respond({ ok: false, error: String(e) }),
  );
  return true;
});

chrome.runtime.onStartup.addListener(() => void ensureOffscreen());

chrome.runtime.onInstalled.addListener((details) => {
  void ensureOffscreen();
  if (details.reason === 'install') void chrome.tabs.create({ url: chrome.runtime.getURL('onboarding/index.html') });
});

chrome.action.onClicked.addListener(() => void chrome.runtime.openOptionsPage());
