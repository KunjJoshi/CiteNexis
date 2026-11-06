// Background service worker: reads the active court page through the content
// script, builds the question context, and streams Claude's answer back to
// the side panel over a port.

import { MSG, CHAT_PORT } from '../lib/messages.js';
import { buildQuestionContext, offlineAnswer } from '../lib/rag.js';
import { getSettings } from '../lib/storage.js';
import { streamAnswer, friendlyError } from './claude.js';

chrome.runtime.onInstalled.addListener(() => {
  // The toolbar button opens the popup; the popup opens the side panel.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
});

/** Ask the tab's content script for a snapshot, injecting it if needed. */
async function getSnapshot(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: MSG.SNAPSHOT });
  } catch {
    // Tabs opened before the extension was installed have no content script yet.
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['dist/content.js'] });
      return await chrome.tabs.sendMessage(tabId, { type: MSG.SNAPSHOT });
    } catch {
      return null; // chrome:// pages, the Web Store, PDFs, etc.
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === MSG.GET_SNAPSHOT) {
    getSnapshot(message.tabId).then(sendResponse);
    return true; // keep the channel open for the async reply
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== CHAT_PORT) return;
  let controller = null;

  port.onMessage.addListener(async (request) => {
    if (request.type === 'cancel') {
      controller?.abort();
      return;
    }
    if (request.type !== 'ask') return;

    controller = new AbortController();
    const { question, history, tabId, situation } = request;

    const snapshot = tabId ? await getSnapshot(tabId) : null;
    const { prompt, sources } = buildQuestionContext({ question, snapshot, situation });
    const userTurn = { role: 'user', content: prompt };
    safePost(port, { type: 'context', userTurn, sources });

    const { apiKey } = await getSettings();
    if (!apiKey) {
      safePost(port, { type: 'offline', passages: offlineAnswer({ question, snapshot }), reason: 'no-key' });
      return;
    }

    try {
      const { message, refused, notice } = await streamAnswer({
        apiKey,
        messages: [...history, userTurn],
        signal: controller.signal,
        onText: (text) => safePost(port, { type: 'delta', text }),
      });
      safePost(port, refused
        ? { type: 'refused', notice }
        : { type: 'done', assistantTurn: { role: 'assistant', content: message.content } });
    } catch (error) {
      if (controller.signal.aborted) {
        safePost(port, { type: 'cancelled' });
        return;
      }
      console.error('Chat request failed', error);
      safePost(port, {
        type: 'error',
        message: friendlyError(error),
        passages: offlineAnswer({ question, snapshot }),
      });
    } finally {
      controller = null;
    }
  });

  port.onDisconnect.addListener(() => controller?.abort());
});

function safePost(port, message) {
  try {
    port.postMessage(message);
  } catch {
    // The side panel was closed mid-answer.
  }
}
