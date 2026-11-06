// Content script. Stays idle until the side panel asks for something: it never
// changes what the person types and never submits anything.

import { MSG } from '../lib/messages.js';
import { takeSnapshot } from './page-snapshot.js';

// Guard against double injection (manifest + scripting.executeScript).
if (!window.__tfhLoaded) {
  window.__tfhLoaded = true;
  init();
}

function init() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message?.type) {
      case MSG.SNAPSHOT:
        takeSnapshot().then(sendResponse);
        return true;
      case MSG.HIGHLIGHT:
        showHighlights(message.issues || []);
        sendResponse({ ok: true });
        return false;
      case MSG.CLEAR_HIGHLIGHTS:
        clearHighlights();
        sendResponse({ ok: true });
        return false;
      case MSG.FOCUS_FIELD:
        sendResponse({ ok: focusField(message.key) });
        return false;
      default:
        return false;
    }
  });

  // Tell the side panel when the person edits the form, so checks stay current.
  let timer = null;
  const notify = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      chrome.runtime.sendMessage({ type: MSG.PAGE_UPDATED, url: location.href }).catch(() => {});
    }, 800);
  };
  document.addEventListener('input', notify, true);
  document.addEventListener('change', notify, true);
}

function findField(key) {
  return key ? document.querySelector(`[data-tfh-key="${CSS.escape(key)}"]`) : null;
}

function clearHighlights() {
  document.querySelectorAll('[data-tfh-ui="badge"]').forEach((el) => el.remove());
  document.querySelectorAll('[data-tfh-flag]').forEach((el) => el.removeAttribute('data-tfh-flag'));
}

function showHighlights(issues) {
  clearHighlights();
  const byField = new Map();
  for (const item of issues) {
    if (!item.fieldKey) continue;
    const current = byField.get(item.fieldKey);
    // Show the most serious issue for each box.
    if (!current || (current.severity !== 'error' && item.severity === 'error')) byField.set(item.fieldKey, item);
  }

  for (const [key, item] of byField) {
    const el = findField(key);
    if (!el) continue;
    // File inputs are often hidden; flag the visible label/button instead.
    const target = el.type === 'file' && !el.offsetParent ? (el.closest('label') || el.parentElement) : el;
    target.setAttribute('data-tfh-flag', item.severity);

    const badge = document.createElement('div');
    badge.setAttribute('data-tfh-ui', 'badge');
    badge.className = `tfh-badge tfh-badge--${item.severity}`;
    badge.setAttribute('role', 'note');
    badge.textContent = `${item.severity === 'error' ? 'Must fix: ' : 'Check: '}${item.message}`;
    target.insertAdjacentElement('afterend', badge);
  }
}

function focusField(key) {
  const el = findField(key);
  if (!el) return false;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (el.type !== 'file') el.focus({ preventScroll: true });
  el.setAttribute('data-tfh-pulse', '');
  setTimeout(() => el.removeAttribute('data-tfh-pulse'), 1600);
  return true;
}
