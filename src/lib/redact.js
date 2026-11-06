// Strip the most sensitive numbers from page text before it leaves the browser.
// Court pages can echo back what a person typed (confirmation screens, error
// summaries), so this runs on every chunk sent to the AI.

const PATTERNS = [
  { label: 'SSN', regex: /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g },
  { label: 'CARD', regex: /\b\d(?:[ -]?\d){12,18}\b/g },
  // Long runs of digits with no letters: bank/account numbers. Case numbers
  // usually mix in letters (e.g. 26UD01234), so they survive.
  { label: 'NUMBER', regex: /\b\d{9,}\b/g },
];

export function redactSensitive(text) {
  let result = String(text || '');
  for (const { label, regex } of PATTERNS) {
    result = result.replace(regex, `[${label} REMOVED]`);
  }
  return result;
}
