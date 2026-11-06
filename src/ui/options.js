import { getSettings, saveSettings, resetCase } from '../lib/storage.js';
import { COURT_PROFILES, getProfile } from '../data/court-profiles.js';

const court = document.getElementById('court');
const courtNote = document.getElementById('court-note');
const apiKey = document.getElementById('apiKey');
const highlight = document.getElementById('highlight');
const saved = document.getElementById('saved');

for (const profile of Object.values(COURT_PROFILES)) {
  court.append(new Option(profile.label, profile.id));
}
court.addEventListener('change', () => { courtNote.textContent = getProfile(court.value).verifyNote; });

getSettings().then((settings) => {
  court.value = settings.courtProfile;
  courtNote.textContent = getProfile(settings.courtProfile).verifyNote;
  apiKey.value = settings.apiKey;
  highlight.checked = settings.highlightOnPage;
});

document.getElementById('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveSettings({ courtProfile: court.value, apiKey: apiKey.value.trim(), highlightOnPage: highlight.checked });
  saved.textContent = 'Saved.';
  setTimeout(() => { saved.textContent = ''; }, 2500);
});

document.getElementById('wipe').addEventListener('click', async () => {
  if (!confirm('Delete your saved answers, progress, and API key from this browser?')) return;
  await chrome.storage.local.clear();
  await resetCase();
  apiKey.value = '';
  saved.textContent = 'Everything was deleted.';
});
