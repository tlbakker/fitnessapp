// Inplannen over een periode. Puur (geen DOM/DB), dus testbaar.

/** Datum (YYYY-MM-DD) plus een aantal dagen. */
export function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Dag van de week, maandag = 0 … zondag = 6. */
export function weekdayOf(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/**
 * Alle datums vanaf `start` op de gekozen weekdagen (0 = ma), `weeks` weken lang.
 * De periode begint op de startdatum zelf: dagen eerder in die week tellen niet mee.
 */
export function planDates(start, weekdays, weeks) {
  const days = [...new Set(weekdays)].filter((d) => d >= 0 && d <= 6);
  const n = Math.max(0, Math.min(104, Math.floor(Number(weeks) || 0)));
  if (!start || !days.length || !n) return [];
  const out = [];
  for (let i = 0; i < n * 7; i++) {
    const date = addDays(start, i);
    if (days.includes(weekdayOf(date))) out.push(date);
  }
  return out;
}
