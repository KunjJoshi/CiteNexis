// Input verification for court e-filing forms. Runs entirely in the browser on
// the field values the content script reads; values are never sent to the AI.
//
// Each issue: { fieldKey, label, severity: 'error' | 'warning' | 'info', message, fix }

import { parseDateInput, todayUTC, daysBetween, computeAnswerDeadline } from './deadlines.js';

const KIND_RULES = [
  // Order matters: the first matching rule wins.
  { kind: 'signature', words: ['signature', 'sign here', 'e-signature', '/s/'] },
  { kind: 'caseNumber', words: ['case number', 'case no', 'case #', 'docket', 'case id', 'casenumber', 'case_number'] },
  { kind: 'email', words: ['email', 'e-mail'], types: ['email'] },
  { kind: 'phone', words: ['phone', 'telephone', 'mobile', 'cell'], types: ['tel'] },
  { kind: 'zip', words: ['zip', 'postal code', 'postcode'] },
  { kind: 'dateServed', words: ['date served', 'served on', 'date of service', 'date you were served', 'service date', 'date received'] },
  { kind: 'hearingDate', words: ['hearing date', 'trial date', 'court date'] },
  { kind: 'birthDate', words: ['birth', 'dob'] },
  { kind: 'date', words: ['date'], types: ['date'] },
  { kind: 'address', words: ['address', 'street', 'city', 'apt', 'unit'] },
  { kind: 'money', words: ['amount', 'rent owed', 'monthly rent', '$', 'income'] },
  { kind: 'partyRole', words: ['party role', 'your role', 'filing as', 'party type', 'i am the'] },
  { kind: 'plaintiffName', words: ['plaintiff', 'petitioner', 'landlord'] },
  { kind: 'defendantName', words: ['defendant', 'respondent', 'tenant'] },
  { kind: 'firstName', words: ['first name', 'given name', 'firstname', 'first_name'] },
  { kind: 'lastName', words: ['last name', 'family name', 'surname', 'lastname', 'last_name'] },
  { kind: 'fullName', words: ['full name', 'your name', 'name'] },
  { kind: 'filingCaseMode', words: ['new or existing', 'new case', 'existing case', 'filing into'] },
  { kind: 'documentType', words: ['document type', 'filing type', 'type of filing', 'type of document'] },
];

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whole-word matching, so "rent" does not match "current" and "date" does not match "update".
const WORD_PATTERNS = new Map(
  KIND_RULES.flatMap((rule) => rule.words).map((word) => [word, new RegExp(`(^|[^a-z])${escapeRegExp(word)}([^a-z]|$)`)]),
);

export function classifyField(field) {
  const haystack = [field.label, field.name, field.id, field.autocomplete, field.placeholder]
    .filter(Boolean).join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2') // caseNumber -> case Number
    .replace(/[_-]+/g, ' ')
    .toLowerCase();

  for (const rule of KIND_RULES) {
    if (rule.types?.includes(field.type)) return rule.kind;
    if (rule.words.some((word) => WORD_PATTERNS.get(word).test(haystack))) return rule.kind;
  }
  return 'other';
}

export function normalizeCaseNumber(value) {
  return String(value || '').toUpperCase().replace(/[\s\-_.#:]/g, '');
}

export function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/^\/s\/\s*/, '')
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function namesMatch(a, b) {
  const left = normalizeName(a);
  const right = normalizeName(b);
  if (!left.length || !right.length) return true;
  // Every word of the shorter name should appear in the longer one, so
  // "Maria Lopez" matches "Maria G. Lopez" but not "Mario Lopez".
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.every((word) => word.length === 1 || longer.includes(word));
}

const EMAIL_TYPOS = {
  'gmial.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com',
  'gnail.com': 'gmail.com', 'yahoo.con': 'yahoo.com', 'yaho.com': 'yahoo.com', 'hotmial.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com', 'outlook.con': 'outlook.com', 'icloud.con': 'icloud.com',
};

function isEmpty(field) {
  if (field.type === 'checkbox') return !field.checked;
  if (field.type === 'file') return !field.files?.length;
  if (field.tag === 'select') {
    const value = String(field.value ?? '').trim();
    const text = String(field.selectedText ?? '').trim().toLowerCase();
    return !value || /^(select|choose|--|please select)/.test(text);
  }
  return !String(field.value ?? '').trim();
}

function issue(field, severity, message, fix) {
  return { fieldKey: field.key, label: field.label || field.name || 'This box', severity, message, fix };
}

/**
 * Check one field. `ctx` holds the case details the user typed in the intake
 * ({ fullName, caseNumber, landlordName, servedDate }) plus the court profile.
 */
export function validateField(field, ctx = {}, now = new Date()) {
  const kind = field.kind || classifyField(field);
  const issues = [];
  const value = String(field.value ?? '');
  const trimmed = value.trim();

  if (field.required && isEmpty(field)) {
    const message = field.type === 'checkbox'
      ? 'This box needs to be checked before the court will accept the filing.'
      : 'This box is required. The court may reject the filing if it is left blank.';
    issues.push(issue(field, 'error', message));
    return issues;
  }
  if (field.type === 'file' || field.type === 'checkbox' || !trimmed) return issues;

  if (value !== trimmed && field.tag !== 'textarea') {
    issues.push(issue(field, 'info', 'There is an extra space at the start or end.', 'Remove the extra space.'));
  }

  switch (kind) {
    case 'caseNumber':
      issues.push(...checkCaseNumber(field, trimmed, ctx));
      break;
    case 'email':
      issues.push(...checkEmail(field, trimmed));
      break;
    case 'phone': {
      const digits = trimmed.replace(/\D/g, '');
      if (!(digits.length === 10 || (digits.length === 11 && digits.startsWith('1')))) {
        issues.push(issue(field, 'error', 'This phone number does not have 10 digits.', 'Include the area code, for example (555) 123-4567.'));
      }
      break;
    }
    case 'zip':
      if (!/^\d{5}(-\d{4})?$/.test(trimmed)) {
        issues.push(issue(field, 'error', 'A ZIP code should be 5 numbers (like 90210).'));
      }
      break;
    case 'dateServed':
    case 'hearingDate':
    case 'birthDate':
    case 'date':
      issues.push(...checkDate(field, trimmed, kind, ctx, now));
      break;
    case 'money':
      if (field.type !== 'number' && !/^\$?\s*\d{1,3}(,?\d{3})*(\.\d{1,2})?$/.test(trimmed)) {
        issues.push(issue(field, 'warning', 'This should be a dollar amount, like 1250.00.', 'Use numbers only — no words.'));
      } else if (parseFloat(trimmed.replace(/[$,\s]/g, '')) < 0) {
        issues.push(issue(field, 'error', 'The amount cannot be negative.'));
      }
      break;
    case 'signature':
      issues.push(...checkSignature(field, trimmed, ctx));
      break;
    case 'fullName':
    case 'defendantName':
    case 'firstName':
    case 'lastName':
      issues.push(...checkOwnName(field, trimmed, kind, ctx));
      break;
    case 'plaintiffName':
      if (ctx.fullName && namesMatch(trimmed, ctx.fullName) && normalizeName(trimmed).length > 1) {
        issues.push(issue(field, 'error',
          'Your own name is in the Plaintiff (landlord) box. In an eviction, the landlord is the Plaintiff and you are the Defendant.',
          'Put the landlord\'s name here, exactly as on the summons.'));
      } else if (ctx.landlordName && !namesMatch(trimmed, ctx.landlordName)) {
        issues.push(issue(field, 'warning',
          `This does not match the landlord name you copied from your papers ("${ctx.landlordName}").`,
          'Copy the Plaintiff name exactly as it appears on the summons.'));
      }
      break;
    case 'partyRole': {
      const chosen = `${field.selectedText || ''} ${trimmed}`.toLowerCase();
      if (/plaintiff|petitioner/.test(chosen)) {
        issues.push(issue(field, 'error',
          'You picked Plaintiff. Tenants responding to an eviction are the Defendant (or Respondent).',
          'Choose "Defendant" or "Respondent".'));
      }
      break;
    }
    case 'filingCaseMode': {
      const chosen = `${field.selectedText || ''} ${trimmed}`.toLowerCase();
      if (/new case|initiate|start a case/.test(chosen) && ctx.papers === 'summons') {
        issues.push(issue(field, 'error',
          'You chose to start a NEW case. Your landlord already started the case, so you should file into the EXISTING case.',
          'Choose "Existing case" and search with your case number.'));
      }
      break;
    }
    case 'documentType': {
      const chosen = `${field.selectedText || ''} ${trimmed}`.toLowerCase();
      if (ctx.papers === 'summons' && /complaint|petition|request for default/.test(chosen) && !/answer|response/.test(chosen)) {
        issues.push(issue(field, 'warning',
          'This filing type is usually used by the landlord. To respond to an eviction, look for "Answer" or "Response".',
          'Pick the Answer / Response option for eviction (unlawful detainer) cases.'));
      }
      break;
    }
    default:
      break;
  }

  if (field.maxLength > 0 && value.length > field.maxLength) {
    issues.push(issue(field, 'error', `This box allows at most ${field.maxLength} characters.`));
  }
  if (field.pattern && kind !== 'caseNumber') {
    try {
      if (!new RegExp(`^(?:${field.pattern})$`).test(value)) {
        issues.push(issue(field, 'warning', 'The court website expects a different format here.', field.title || undefined));
      }
    } catch {
      // Ignore patterns the page wrote that JavaScript cannot compile.
    }
  }
  return issues;
}

function checkCaseNumber(field, value, ctx) {
  const issues = [];
  const typed = normalizeCaseNumber(value);
  if (!/\d/.test(typed)) {
    issues.push(issue(field, 'error', 'A case number always has numbers in it.', 'Copy it from the top of your summons.'));
    return issues;
  }
  if (/^CASE/i.test(typed)) {
    issues.push(issue(field, 'warning', 'Type only the case number itself, not the word "Case".'));
  }
  const pattern = ctx.profile?.caseNumberPattern;
  if (pattern && !new RegExp(pattern, 'i').test(value)) {
    issues.push(issue(field, 'warning', 'This does not look like a case number from this court.', 'Double-check it against your summons.'));
  }
  if (ctx.caseNumber) {
    const expected = normalizeCaseNumber(ctx.caseNumber);
    if (typed !== expected) {
      const lookalike = typed.replace(/O/g, '0').replace(/[IL]/g, '1') === expected.replace(/O/g, '0').replace(/[IL]/g, '1');
      issues.push(issue(field, 'error',
        lookalike
          ? 'This is close to your case number, but a letter and a number look mixed up (like O and 0, or I and 1).'
          : `This does not match the case number from your papers (${ctx.caseNumber}).`,
        'A wrong case number puts your filing in someone else\'s case. Copy it exactly from the summons.'));
    }
  }
  return issues;
}

function checkEmail(field, value) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) {
    return [issue(field, 'error', 'This email address looks incomplete.', 'It should look like name@example.com.')];
  }
  const domain = value.split('@')[1].toLowerCase();
  if (EMAIL_TYPOS[domain]) {
    return [issue(field, 'warning',
      `Did you mean @${EMAIL_TYPOS[domain]}? The court sends important notices to this address.`,
      `Change "${domain}" to "${EMAIL_TYPOS[domain]}".`)];
  }
  return [];
}

function checkDate(field, value, kind, ctx, now) {
  const date = parseDateInput(value);
  if (!date) {
    return [issue(field, 'error', 'This date is not a real date or is in an unexpected format.', 'Use MM/DD/YYYY, for example 03/15/2026.')];
  }
  const today = todayUTC(now);
  const offset = daysBetween(today, date);
  const year = date.getUTCFullYear();
  if (year < 1900 || year > today.getUTCFullYear() + 5) {
    return [issue(field, 'error', `The year ${year} looks like a typo.`)];
  }

  if (kind === 'dateServed') {
    if (offset > 0) return [issue(field, 'error', 'The date you were served cannot be in the future.')];
    const rule = ctx.deadlineRule;
    if (rule) {
      const result = computeAnswerDeadline(value, rule, now);
      if (result.status === 'passed') {
        return [issue(field, 'warning',
          'Based on this date, the usual deadline to respond may have passed. File anyway as soon as you can, and contact the court self-help center or legal aid today.')];
      }
    }
    if (ctx.servedDate) {
      const expected = parseDateInput(ctx.servedDate);
      if (expected && daysBetween(expected, date) !== 0) {
        return [issue(field, 'warning', 'This is different from the served date you entered in your plan. Which one is right?')];
      }
    }
  }
  if (kind === 'birthDate' && offset > 0) {
    return [issue(field, 'error', 'A birth date cannot be in the future.')];
  }
  if (kind === 'hearingDate' && offset < 0) {
    return [issue(field, 'warning', 'This hearing date is in the past. Check that you typed the right date.')];
  }
  return [];
}

function checkSignature(field, value, ctx) {
  if (ctx.fullName && !namesMatch(value, ctx.fullName)) {
    return [issue(field, 'warning',
      `The signature does not match your name as it appears on the papers ("${ctx.fullName}").`,
      `Many courts accept a typed signature like "/s/ ${ctx.fullName}".`)];
  }
  return [];
}

function checkOwnName(field, value, kind, ctx) {
  const issues = [];
  if (/\d/.test(value)) {
    issues.push(issue(field, 'error', 'Names should not contain numbers.'));
  }
  if (kind === 'defendantName' && ctx.landlordName && namesMatch(value, ctx.landlordName) && !namesMatch(value, ctx.fullName || '')) {
    issues.push(issue(field, 'error',
      'The landlord\'s name is in the Defendant box. You (the tenant) are the Defendant.',
      'Put your own name here.'));
    return issues;
  }
  if (!ctx.fullName) return issues;

  const expectedWords = normalizeName(ctx.fullName);
  const typedWords = normalizeName(value);
  if (kind === 'firstName' || kind === 'lastName') {
    if (typedWords.length && !typedWords.every((word) => expectedWords.includes(word))) {
      issues.push(issue(field, 'warning',
        `This does not match your name as written on your court papers ("${ctx.fullName}").`,
        'Use the exact spelling from the summons, even if it is misspelled there — you can point out the error in your Answer.'));
    }
  } else if (kind === 'fullName' || kind === 'defendantName') {
    if (!namesMatch(value, ctx.fullName)) {
      issues.push(issue(field, 'warning',
        `This does not match your name as written on your court papers ("${ctx.fullName}").`,
        'Use the exact spelling from the summons.'));
    }
  }
  return issues;
}

/**
 * Validate every field on the page and add page-level checks.
 * Returns { issues, counts: { error, warning, info }, checkedFields }.
 */
export function validateForm(fields, ctx = {}, now = new Date()) {
  const issues = [];
  const checkable = fields.filter((f) => f.type !== 'hidden');
  for (const field of checkable) {
    issues.push(...validateField({ ...field, kind: field.kind || classifyField(field) }, ctx, now));
  }

  if (checkable.length === 0) {
    issues.push({
      fieldKey: null, label: 'This page', severity: 'info',
      message: 'No form boxes were found on this page. Open the court e-filing page and press "Check this page" again.',
    });
  }

  const rank = { error: 0, warning: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);

  const counts = { error: 0, warning: 0, info: 0 };
  for (const item of issues) counts[item.severity] += 1;
  return { issues, counts, checkedFields: checkable.length };
}
