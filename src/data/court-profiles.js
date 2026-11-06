// Court-specific settings. Rules differ by state and county, so everything that
// varies lives here instead of in the checking logic. Prototype data: verify
// each profile against the court's own self-help pages before relying on it.

export const COURT_PROFILES = {
  generic: {
    id: 'generic',
    label: 'My court is not listed',
    answerDeadline: null, // unknown: the user reads it from their summons
    forms: {
      answer: { name: 'Answer to Eviction Complaint' },
      feeWaiver: { name: 'Request to Waive Court Fees' },
      proofOfService: { name: 'Proof of Service' },
    },
    upload: {
      maxFileMB: 25,
      allowedTypes: ['application/pdf'],
      allowedExtensions: ['.pdf'],
    },
    caseNumberPattern: null,
    holidays: [],
    verifyNote: 'Every court has its own rules. Your summons lists your deadline, and the court self-help center can confirm which forms to use.',
  },

  california: {
    id: 'california',
    label: 'California (example profile)',
    // AB 2347 (effective Jan 1, 2025) set 10 court days to respond to an
    // unlawful detainer summons that was personally served.
    answerDeadline: { days: 10, countType: 'court' },
    forms: {
      answer: { name: 'Answer—Unlawful Detainer', code: 'UD-105' },
      feeWaiver: { name: 'Request to Waive Court Fees', code: 'FW-001' },
      proofOfService: { name: 'Proof of Service' },
    },
    upload: {
      maxFileMB: 25,
      allowedTypes: ['application/pdf'],
      allowedExtensions: ['.pdf'],
    },
    caseNumberPattern: null, // formats vary by county
    holidays: [
      '2026-01-01', '2026-01-19', '2026-02-12', '2026-02-16', '2026-03-31',
      '2026-05-25', '2026-07-03', '2026-09-07', '2026-09-25', '2026-11-11',
      '2026-11-26', '2026-11-27', '2026-12-25',
    ],
    verifyNote: 'This is an example profile for the prototype. Check your summons and the California Courts Self-Help Guide (selfhelp.courts.ca.gov) to confirm.',
  },
};

export function getProfile(id) {
  return COURT_PROFILES[id] || COURT_PROFILES.generic;
}

/** The deadline rule to use: the profile's rule, or one the user typed in. */
export function resolveDeadlineRule(profile, caseInfo = {}) {
  const userDays = Number(caseInfo.deadlineDaysFromSummons);
  if (userDays > 0) {
    return { days: userDays, countType: caseInfo.deadlineCountType || 'court', holidays: profile.holidays };
  }
  if (profile.answerDeadline) return { ...profile.answerDeadline, holidays: profile.holidays };
  return null;
}
