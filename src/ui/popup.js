// Popup: a quick read of the current page and a button to open the side panel.

import { MSG } from '../lib/messages.js';
import { looksLikeCourtPage } from '../lib/context-parser.js';
import { getCase, getSettings } from '../lib/storage.js';
import { getProfile, resolveDeadlineRule } from '../data/court-profiles.js';
import { computeAnswerDeadline, formatFriendlyDate } from '../lib/deadlines.js';

const status = document.getElementById('status');

document.getElementById('open').addEventListener('click', async () => {
  // Must run inside the click handler: opening the side panel needs a user gesture.
  const win = await chrome.windows.getCurrent();
  await chrome.sidePanel.open({ windowId: win.id });
  window.close();
});

document.getElementById('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

async function describePage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const lines = [];

  const snapshot = tab?.id ? await chrome.runtime.sendMessage({ type: MSG.GET_SNAPSHOT, tabId: tab.id }) : null;
  if (!snapshot) {
    lines.push('Open your court\'s e-filing website, then open the helper.');
  } else if (looksLikeCourtPage(snapshot)) {
    const fields = snapshot.fields.length;
    lines.push(`This looks like a court filing page${fields ? ` with ${fields} boxes to fill in` : ''}.`);
  } else {
    lines.push('This does not look like a court filing page, but you can still ask questions about it.');
  }

  const [caseState, settings] = await Promise.all([getCase(), getSettings()]);
  if (caseState.answers.papers === 'summons') {
    const profile = getProfile(settings.courtProfile);
    const result = computeAnswerDeadline(caseState.answers.servedDate, resolveDeadlineRule(profile, caseState.answers.caseDetails || {}));
    if (result.deadline) {
      lines.push(result.status === 'passed'
        ? 'Your usual deadline may have passed — please get help today.'
        : `Estimated deadline: ${formatFriendlyDate(result.deadline)} (${result.daysLeft} days).`);
    }
  }
  if (!settings.apiKey) lines.push('The question helper needs an API key — add one in Settings.');

  status.replaceChildren(...lines.map((text) => Object.assign(document.createElement('p'), { textContent: text })));
}

describePage().catch(() => {
  status.textContent = 'Open your court\'s e-filing website, then open the helper.';
});
