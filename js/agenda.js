// Agenda: maandoverzicht van uitgevoerde en geplande trainingen.
// Een geplande training telt pas als gedaan wanneer er echt sets voor gelogd zijn.
import * as db from './db.js';
import { h, fill, todayISO, fmtDate, sortSessions, toast } from './ui.js';
import { allTemplates, templateItems } from './workouts.js';
import { buildTarget, prefillSets, schemeLabel, setLabel as goalSetLabel } from './schemes.js';
import { fmt } from './calc.js';
import { planDates, weekdayOf } from './planning.js';

// Keuzes voor oplopende gewichten over een periode.
export const PROGRESSIONS = [
  { id: 'none', label: 'Niet: volg mijn laatste training', rate: 0 },
  { id: 'w05', label: '0,5% per week', rate: 0.005, per: 'week' },
  { id: 'w1', label: '1% per week', rate: 0.01, per: 'week' },
  { id: 'w2', label: '2% per week', rate: 0.02, per: 'week' },
  { id: 's05', label: '0,5% per training', rate: 0.005, per: 'session' },
  { id: 's1', label: '1% per training', rate: 0.01, per: 'session' },
];

let month = null; // 'YYYY-MM'
let selected = null; // 'YYYY-MM-DD'

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;


/**
 * Status van een planning: 'done' (gelogd), 'missed' (datum voorbij, niet gelogd) of 'planned'.
 * Gedaan = de training die vanuit deze planning is gestart heeft sets, of er is op die dag
 * een training van dezelfde workout met sets.
 */
export function planStatus(plan, sessions, setCountBySession, today = todayISO()) {
  const hasSets = (s) => s && (setCountBySession.get(s.id) || 0) > 0;
  const linked = plan.sessionId && sessions.find((s) => s.id === plan.sessionId);
  if (hasSets(linked)) return { status: 'done', session: linked };
  const sameDay = sessions.find((s) => s.date === plan.date && s.templateId === plan.templateId && hasSets(s));
  if (sameDay) return { status: 'done', session: sameDay };
  if (plan.date < today) return { status: 'missed', session: linked || null };
  return { status: 'planned', session: linked || null };
}

const STATUS_LABEL = { done: 'gedaan', missed: 'niet gedaan', planned: 'gepland' };

async function loadData() {
  const sessions = await db.getAll('sessions');
  const sets = await db.getAll('sets');
  const plans = await db.getAll('plans');
  const setCountBySession = new Map();
  for (const s of sets) if (s.reps) setCountBySession.set(s.sessionId, (setCountBySession.get(s.sessionId) || 0) + 1);
  return { sessions, sets, plans, setCountBySession };
}

/** Alle plannen van vandaag met hun status (ook al gedane). */
export async function plannedToday() {
  const { sessions, plans, setCountBySession } = await loadData();
  const today = todayISO();
  return plans
    .filter((p) => p.date === today)
    .map((p) => ({ plan: p, ...planStatus(p, sessions, setCountBySession, today) }));
}

export async function viewAgenda(ctx) {
  ctx.setTitle('Agenda');
  const today = todayISO();
  if (!month) month = today.slice(0, 7);
  if (!selected) selected = today;
  const { sessions, sets, plans, setCountBySession } = await loadData();
  const templates = new Map((await allTemplates()).map((t) => [t.id, t]));

  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const offset = (first.getUTCDay() + 6) % 7; // maandag = 0

  const byDate = new Map();
  const slot = (d) => byDate.get(d) || byDate.set(d, { done: 0, planned: 0, missed: 0 }).get(d);
  for (const s of sessions) if ((setCountBySession.get(s.id) || 0) > 0) slot(s.date).done++;
  for (const p of plans) {
    const st = planStatus(p, sessions, setCountBySession, today).status;
    if (st !== 'done') slot(p.date)[st]++;
  }

  const go = (delta) => {
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    month = d.toISOString().slice(0, 7);
    ctx.render();
  };

  const cells = [];
  for (let i = 0; i < offset; i++) cells.push(h('div', { class: 'day empty' }));
  for (let d = 1; d <= daysInMonth; d++) {
    const date = iso(y, m, d);
    const info = byDate.get(date);
    const marks = [];
    if (info?.done) marks.push(h('span', { class: 'mark done', title: 'Training gedaan' }));
    if (info?.planned) marks.push(h('span', { class: 'mark planned', title: 'Gepland' }));
    if (info?.missed) marks.push(h('span', { class: 'mark missed', title: 'Gepland, niet gedaan' }));
    cells.push(h('button', {
      class: `day${date === today ? ' today' : ''}${date === selected ? ' selected' : ''}`,
      'aria-label': `${fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long' })}${info?.done ? ', training gedaan' : ''}${info?.planned ? ', gepland' : ''}${info?.missed ? ', niet gedaan' : ''}`,
      onclick: () => {
        selected = date;
        ctx.render();
      },
    }, h('span', { class: 'num' }, String(d)), h('span', { class: 'marks' }, marks)));
  }

  const monthLabel = new Date(y, m - 1, 1).toLocaleDateString('nl-NL', { month: 'long', year: 'numeric' });

  const calendar = h('div', { class: 'card' },
    h('div', { class: 'row cal-head' },
      h('button', { class: 'icon', 'aria-label': 'Vorige maand', onclick: () => go(-1) }, '‹'),
      h('div', { class: 'grow center strong cap' }, monthLabel),
      h('button', { class: 'icon', 'aria-label': 'Volgende maand', onclick: () => go(1) }, '›'),
    ),
    h('div', { class: 'cal' },
      ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'].map((d) => h('div', { class: 'dow muted small' }, d)),
      cells,
    ),
    h('div', { class: 'legend muted small' },
      h('span', {}, h('span', { class: 'mark done' }), ' gedaan'),
      h('span', {}, h('span', { class: 'mark planned' }), ' gepland'),
      h('span', {}, h('span', { class: 'mark missed' }), ' niet gedaan'),
    ),
  );

  // Geselecteerde dag
  const daySessions = sortSessions(sessions.filter((s) => s.date === selected));
  const dayPlans = plans.filter((p) => p.date === selected);
  const dayPanel = h('div', { class: 'stack' },
    h('h2', { class: 'cap' }, fmtDate(selected, { weekday: 'long', day: 'numeric', month: 'long' })),
    dayPlans.map((p) => {
      const t = templates.get(p.templateId);
      const st = planStatus(p, sessions, setCountBySession, today);
      return h('div', { class: 'card row' },
        h('div', { class: 'grow' },
          h('div', { class: 'strong' }, t?.name ?? 'Verwijderde workout', h('span', { class: `pill status-${st.status}` }, STATUS_LABEL[st.status])),
          st.status === 'missed' ? h('div', { class: 'muted small' }, 'Telt pas als gedaan wanneer je hem logt.') : null,
        ),
        st.status === 'done'
          ? h('a', { class: 'btn small', href: `#/sessie/${st.session.id}` }, 'Bekijk')
          : t
            ? h('button', { class: 'btn small', onclick: () => ctx.startSession(t, { planId: p.id }) }, st.session ? 'Verder' : 'Start')
            : null,
        h('button', {
          class: 'icon',
          'aria-label': 'Planning verwijderen',
          onclick: async () => {
            if (!confirm('Deze planning verwijderen?')) return;
            await db.del('plans', p.id);
            ctx.render();
          },
        }, '✕'),
      );
    }),
    daySessions.filter((s) => !dayPlans.some((p) => planStatus(p, sessions, setCountBySession, today).session?.id === s.id)).map((s) => ctx.sessionRow(s, sets)),
    !dayPlans.length && !daySessions.length ? h('p', { class: 'muted small flush' }, 'Niets op deze dag.') : null,
    h('button', { class: 'btn', onclick: () => openPlanSheet(selected, ctx) }, '+ Workout plannen'),
  );

  // Alle trainingen van deze maand als lijst
  const monthSessions = sortSessions(sessions.filter((s) => s.date.startsWith(month)));

  return h('div', { class: 'stack' },
    calendar,
    dayPanel,
    monthSessions.length ? h('h2', { class: 'cap' }, `Trainingen in ${monthLabel}`) : null,
    monthSessions.map((s) => ctx.sessionRow(s, sets)),
  );
}

/**
 * Een workout inplannen: eenmalig, of wekelijks op gekozen dagen voor een aantal weken.
 * opts.templateId kiest de workout vooraf (dan zie je alleen die), opts.onDone na het plannen.
 */
export async function openPlanSheet(date, ctx, { templateId: preset = null, onDone = null } = {}) {
  const templates = await allTemplates();
  const close = () => overlay.remove();
  let templateId = preset ?? templates[0]?.id;
  const start = date || todayISO();
  const days = new Set([weekdayOf(start)]);
  let weekly = !!preset;
  const dateIn = h('input', { type: 'date', value: start, onchange: () => { if (days.size === 1) { days.clear(); days.add(weekdayOf(dateIn.value)); } drawRepeat(); } });
  const weeksIn = h('input', { type: 'number', inputmode: 'numeric', min: 1, max: 52, step: 1, value: 8, oninput: () => drawSummary() });
  const repeatSel = h('select', { onchange: (e) => { weekly = e.target.value === 'weekly'; drawRepeat(); } },
    h('option', { value: 'once', selected: !weekly }, 'Eenmalig'),
    h('option', { value: 'weekly', selected: weekly }, 'Wekelijks, over een periode'),
  );
  const repeatBox = h('div', { class: 'stack tight' });
  // Oplopende gewichten: startpunt (1RM) per krachtoefening, en de stijging.
  const oneRM = await ctx.oneRMs();
  let progression = 'w1';
  const bases = new Map();
  const progBox = h('div', { class: 'stack tight' });
  const strengthItems = (t) => (t ? templateItems(t).filter((i) => !['time', 'cardio'].includes(ctx.ex(i.exerciseId).metric)) : []);
  const drawProg = () => {
    const t = templates.find((x) => x.id === templateId);
    const items = strengthItems(t);
    const p = PROGRESSIONS.find((x) => x.id === progression);
    fill(progBox, !weekly || !items.length ? [] : [
      h('label', {}, h('span', { class: 'muted small' }, 'Gewicht laten oplopen'),
        h('select', { onchange: (e) => { progression = e.target.value; drawProg(); } },
          PROGRESSIONS.map((x) => h('option', { value: x.id, selected: x.id === progression }, x.label)))),
      p.rate
        ? [
            h('p', { class: 'muted small flush' }, 'Startpunt per oefening (je 1RM nu). Het geplande gewicht stijgt elke ' + (p.per === 'week' ? 'week' : 'training') + ' een beetje en zakt nooit door een mindere dag. Haal je meer dan gepland, dan gaat de lijn vanaf daar verder.'),
            items.map((it) => {
              const exId = it.exerciseId;
              if (!bases.has(exId)) bases.set(exId, oneRM(exId)?.e1rm ? Math.round(oneRM(exId).e1rm * 10) / 10 : null);
              const target = buildTarget(it, t.form, { rng: () => 0.5 });
              const hint = h('div', { class: 'muted small' });
              const drawHint = () => {
                const rows = prefillSets(target, bases.get(exId), 0.5);
                hint.textContent = !rows.length ? '' : rows.some((r) => r.kg)
                  ? `Eerste training: ${schemeLabel(rows.map((r) => goalSetLabel(r)))} met ${rows.map((r) => (r.kg ? fmt(r.kg) : '?')).join(' · ')} kg`
                  : 'Nog geen 1RM: dan begint de lijn bij je eerste training.';
              };
              drawHint();
              return h('div', { class: 'card stack tight' },
                h('div', { class: 'row' },
                  h('div', { class: 'grow strong small' }, ctx.ex(exId).name),
                  h('label', { class: 'row base-1rm' }, h('span', { class: 'muted small' }, '1RM'),
                    h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: 0, value: bases.get(exId) ?? '', placeholder: 'kg',
                      oninput: (e) => { bases.set(exId, Number(e.target.value) > 0 ? Number(e.target.value) : null); drawHint(); } })),
                ),
                hint,
              );
            }),
          ]
        : null,
    ]);
  };
  const summary = h('p', { class: 'muted small flush' });
  const dates = () => (weekly ? planDates(dateIn.value, [...days], weeksIn.value) : dateIn.value ? [dateIn.value] : []);

  const drawSummary = () => {
    const d = dates();
    summary.textContent = !d.length
      ? 'Kies minstens één dag.'
      : d.length === 1
        ? `1 training op ${fmtDate(d[0], { weekday: 'long', day: 'numeric', month: 'long' })}.`
        : `${d.length} trainingen, van ${fmtDate(d[0], { day: 'numeric', month: 'short' })} t/m ${fmtDate(d[d.length - 1], { day: 'numeric', month: 'short', year: 'numeric' })}.`;
  };
  const drawRepeat = () => {
    drawProg();
    fill(repeatBox, weekly
      ? [
          h('div', {}, h('span', { class: 'muted small' }, 'Op'),
            h('div', { class: 'chips' }, ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'].map((label, d) =>
              h('button', { class: 'chip' + (days.has(d) ? ' active' : ''), type: 'button', 'aria-pressed': String(days.has(d)), onclick: () => { days.has(d) ? days.delete(d) : days.add(d); drawRepeat(); } }, label)))),
          h('label', {}, h('span', { class: 'muted small' }, 'Aantal weken'), weeksIn),
        ]
      : []);
    drawSummary();
  };

  const list = h('div', { class: 'stack tight' });
  const draw = () =>
    fill(list,
      ...templates.map((t) =>
        h('button', { class: 'picker-item' + (t.id === templateId ? ' chosen' : ''), type: 'button', onclick: () => { templateId = t.id; bases.clear(); draw(); drawProg(); } },
          h('span', {}, t.name),
          h('span', { class: 'muted small' }, `${(t.items || t.exerciseIds).length === 1 ? '1 oefening' : `${(t.items || t.exerciseIds).length} oefeningen`}`),
        ),
      ),
    );
  draw();
  drawRepeat();
  const chosen = templates.find((t) => t.id === preset);

  const overlay = h('div', { class: 'overlay' },
    h('div', { class: 'sheet' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, chosen ? `"${chosen.name}" inplannen` : 'Workout plannen'), h('button', { class: 'icon', onclick: close, 'aria-label': 'Sluiten' }, '✕')),
      h('div', { class: 'sheet-scroll stack' },
        chosen ? null : list,
        h('label', {}, h('span', { class: 'muted small' }, weekly ? 'Vanaf' : 'Datum'), dateIn),
        h('label', {}, h('span', { class: 'muted small' }, 'Herhalen'), repeatSel),
        repeatBox,
        progBox,
        summary,
        h('button', {
          class: 'btn primary',
          onclick: async () => {
            const d = dates();
            if (!templateId || !d.length) return;
            const p = PROGRESSIONS.find((x) => x.id === progression);
            let cycleId = null;
            if (weekly && p.rate && strengthItems(templates.find((x) => x.id === templateId)).length) {
              cycleId = db.newId();
              await db.put('meta', {
                key: `cycle:${cycleId}`, id: cycleId, userId: db.USER_ID, templateId,
                start: d[0], rate: p.rate, per: p.per, base: Object.fromEntries([...bases].filter(([, v]) => v > 0)),
                createdAt: new Date().toISOString(),
              });
            }
            for (const date of d) {
              await db.put('plans', { id: db.newId(), userId: db.USER_ID, date, templateId, sessionId: null, note: '', ...(cycleId ? { cycleId } : {}) });
            }
            close();
            toast(d.length > 1 ? `${d.length} trainingen gepland` : 'Training gepland');
            if (onDone) onDone();
            else ctx.render();
          },
        }, 'Plannen'),
      ),
    ),
  );
  document.body.append(overlay);
}
