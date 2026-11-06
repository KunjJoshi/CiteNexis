// Date helpers for court deadlines. Dates are handled as plain 'YYYY-MM-DD'
// strings and UTC arithmetic so time zones and daylight saving never shift a day.

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseDateInput(value) {
  if (!value) return null;
  const text = String(value).trim();

  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return makeDate(+match[1], +match[2], +match[3]);

  match = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (match) {
    let year = +match[3];
    if (year < 100) year += 2000;
    return makeDate(year, +match[1], +match[2]);
  }
  return null;
}

function makeDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  // Reject rollovers such as 02/31 becoming March 3.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return date;
}

export function toISODate(date) {
  return date.toISOString().slice(0, 10);
}

export function todayUTC(now = new Date()) {
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

export function isCourtDay(date, holidays = []) {
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  return !holidays.includes(toISODate(date));
}

function nextCourtDay(date, holidays) {
  let current = date;
  while (!isCourtDay(current, holidays)) current = new Date(current.getTime() + DAY_MS);
  return current;
}

/**
 * Count forward from the day papers were served. The day of service itself is
 * not counted. Court-day counts skip weekends and listed holidays; calendar-day
 * counts roll forward if the last day lands when the court is closed.
 */
export function addFilingDays(servedDate, { days, countType = 'court', holidays = [] }) {
  let current = servedDate;
  if (countType === 'court') {
    let counted = 0;
    while (counted < days) {
      current = new Date(current.getTime() + DAY_MS);
      if (isCourtDay(current, holidays)) counted += 1;
    }
    return current;
  }
  current = new Date(current.getTime() + days * DAY_MS);
  return nextCourtDay(current, holidays);
}

export function daysBetween(from, to) {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS);
}

/**
 * Returns the estimated response deadline and how urgent it is.
 * status: 'unknown' | 'ok' | 'soon' | 'today' | 'passed'
 */
export function computeAnswerDeadline(servedValue, rule, now = new Date()) {
  const served = parseDateInput(servedValue);
  if (!served || !rule?.days) return { status: 'unknown' };

  const deadline = addFilingDays(served, rule);
  const daysLeft = daysBetween(todayUTC(now), deadline);

  let status = 'ok';
  if (daysLeft < 0) status = 'passed';
  else if (daysLeft === 0) status = 'today';
  else if (daysLeft <= 3) status = 'soon';

  return { status, deadline: toISODate(deadline), daysLeft, served: toISODate(served) };
}

export function formatFriendlyDate(isoDate) {
  const date = parseDateInput(isoDate);
  if (!date) return isoDate || '';
  return date.toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
}
