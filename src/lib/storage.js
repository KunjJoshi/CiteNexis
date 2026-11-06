// Everything is kept in chrome.storage.local on this computer only.

const DEFAULT_SETTINGS = {
  apiKey: '',
  courtProfile: 'generic',
  highlightOnPage: true,
};

const DEFAULT_CASE = {
  answers: {},        // intake answers, including caseDetails
  intakeDone: false,
  stepsDone: {},      // { [stepId]: true }
  checklist: {},      // { [docId]: true } papers the person says they have ready
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

export async function saveSettings(patch) {
  const settings = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings });
  return settings;
}

export async function getCase() {
  const { caseState } = await chrome.storage.local.get('caseState');
  return { ...DEFAULT_CASE, ...caseState };
}

export async function saveCase(patch) {
  const caseState = { ...(await getCase()), ...patch };
  await chrome.storage.local.set({ caseState });
  return caseState;
}

export async function resetCase() {
  await chrome.storage.local.set({ caseState: DEFAULT_CASE });
  return DEFAULT_CASE;
}

/** Case details used by the validators, flattened from the intake answers. */
export function caseContext(caseState, profile, deadlineRule) {
  const details = caseState.answers.caseDetails || {};
  return {
    papers: caseState.answers.papers,
    servedDate: caseState.answers.servedDate,
    fullName: details.fullName?.trim(),
    caseNumber: details.caseNumber?.trim(),
    landlordName: details.landlordName?.trim(),
    profile,
    deadlineRule,
  };
}
