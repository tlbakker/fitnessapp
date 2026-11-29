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

// ---------- Oplopende gewichten over een periode ----------
//
// Bij het inplannen van een periode leg je per oefening een startpunt vast (je 1RM op dat
// moment). Het geplande 1RM stijgt daarna met een klein vast percentage per week (of per
// training). Een slechte training verlaagt de planning nooit; een goede training (hoger dan
// gepland) wordt een nieuw vertrekpunt waar de lijn vanaf verder stijgt.

/** Hele dagen van a naar b (YYYY-MM-DD). */
export function daysBetween(a, b) {
  const t = (d) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd); };
  return Math.round((t(b) - t(a)) / 86400000);
}

/**
 * Gepland 1RM op `date` voor één oefening.
 * cycle: { start, rate (bijv. 0.01), per: 'week' | 'session' }
 * base: 1RM bij de start (of null), anchors: [{ date, e1rm }] = je beste set per training
 * binnen de periode, oudste eerst. sessionsBefore: aantal trainingen in de periode vóór
 * deze (alleen bij per 'session'). Geeft null als er nog niets bekend is.
 */
export function plannedOneRM(cycle, base, anchors = [], date, sessionsBefore = 0) {
  const rate = Number(cycle.rate) || 0;
  const steps = (from, idx) => (cycle.per === 'session' ? Math.max(0, sessionsBefore - idx) : Math.max(0, Math.floor(daysBetween(from, date) / 7)));
  let best = null;
  const consider = (e1rm, from, idx) => {
    if (!(e1rm > 0) || from > date) return;
    const v = e1rm * (1 + rate) ** steps(from, idx);
    if (best == null || v > best) best = v;
  };
  // Het startpunt telt als "training 0"; elke gelogde training i telt vanaf de training erna.
  consider(base, cycle.start, 0);
  anchors.forEach((a, i) => consider(a.e1rm, a.date, i + 1));
  return best;
}
