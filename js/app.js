import { BUILTIN_EXERCISES, MUSCLE_GROUPS, EQUIPMENT, groupLabel, BASELINE } from './exercises.js';
import { epley1RM, bestSet, volume, fmt, weightForReps, roundTo, REP_TARGETS } from './calc.js';
import * as db from './db.js';
import { h, fill, todayISO, fmtDate, setLabel, sortSessions, toast } from './ui.js';
import { viewProgress } from './progress.js';
import { viewWorkouts, viewWorkoutEdit, viewImport, workoutRow, allTemplates, getTemplate, templateItems, saveSessionAsWorkout, builderCard, addToDraft } from './workouts.js';
import { buildTarget, readTarget, schemeLabel, setLabel as goalSetLabel } from './schemes.js';
import { viewAgenda, plannedToday, openPlanSheet } from './agenda.js';
import { plannedOneRM } from './planning.js';
import { greeting } from './greeting.js';
import { estimate1RM, startWeight, ageFrom, EXPERIENCE, STRENGTH_RATIOS } from './estimate.js';
import { garminCard } from './garmin.js';

const $app = document.getElementById('app');
const $title = document.getElementById('title');

// ---------- oefeningen ----------

let exerciseMap = new Map();

async function loadExercises() {
  const custom = await db.getAll('exercises');
  exerciseMap = new Map();
  for (const e of BUILTIN_EXERCISES) exerciseMap.set(e.id, e);
  for (const e of custom) exerciseMap.set(e.id, e);
}

function ex(id) {
  return exerciseMap.get(id) || { id, name: 'Onbekende oefening', group: '', metric: 'reps' };
}

function allExercises() {
  return [...exerciseMap.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function matches(e, q) {
  if (!q) return true;
  const hay = `${e.name} ${e.aka || ''} ${groupLabel(e.group)} ${EQUIPMENT[e.equipment] || ''}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

/** Oefening-id's gesorteerd op laatst gebruikt. */
async function recentExerciseIds(limit = 12) {
  const sessions = sortSessions(await db.getAll('sessions'));
  const seen = [];
  for (const s of sessions) {
    for (const id of s.exerciseIds) if (!seen.includes(id) && exerciseMap.has(id)) seen.push(id);
    if (seen.length >= limit) break;
  }
  return seen.slice(0, limit);
}

// ---------- router ----------

/** Gedeelde functies voor de schermen in andere modules. */
const ctx = () => ({
  ex, allExercises, setTitle, render, openPicker, startSession, sessionRow, oneRMs,
  reloadExercises: loadExercises,
  openPlanSheet: (date, opts) => openPlanSheet(date, ctx(), opts),
});

/**
 * Je huidige 1RM per oefening, om gewichten mee in te vullen: de beste set uit de laatste
 * training met die oefening, anders een voorzichtige schatting uit je profiel.
 * Geeft een functie exId → { e1rm, source: 'log' | 'profile', date? } | null.
 */
async function oneRMs() {
  const sessions = sortSessions(await db.getAll('sessions'));
  const bySession = new Map();
  for (const x of await db.getAll('sets')) {
    if (!bySession.has(x.sessionId)) bySession.set(x.sessionId, []);
    bySession.get(x.sessionId).push(x);
  }
  const logged = new Map();
  for (const s of sessions) {
    for (const exId of s.exerciseIds) {
      if (logged.has(exId)) continue;
      const b = bestSet((bySession.get(s.id) || []).filter((x) => x.exerciseId === exId));
      if (b) logged.set(exId, { e1rm: b.e1rm, source: 'log', date: s.date });
    }
  }
  const body = await bodyProfile();
  return (exId) => {
    if (logged.has(exId)) return logged.get(exId);
    const g = body.complete ? estimate1RM(exId, body.profile, body.bodyweight) : null;
    return g ? { e1rm: g, source: 'profile' } : null;
  };
}

const routes = [
  [/^#?\/?$/, viewTraining],
  [/^#\/training$/, viewTraining],
  [/^#\/sessie\/(.+)$/, (id) => viewSession(id)],
  [/^#\/(agenda|geschiedenis)$/, () => viewAgenda(ctx())],
  [/^#\/workouts$/, () => viewWorkouts(ctx())],
  [/^#\/import\/(.+)$/, (code) => viewImport(code, ctx())],
  [/^#\/workout\/(.+)$/, (id) => viewWorkoutEdit(id, ctx())],
  [/^#\/voortgang$/, () => viewProgress({ ex, setTitle, render })],
  [/^#\/oefeningen$/, viewExercises],
  [/^#\/oefening\/(.+)$/, (id) => viewExercise(decodeURIComponent(id))],
  [/^#\/meer$/, viewMore],
];

async function render() {
  const hash = location.hash || '#/';
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      const tab = hash.split('/')[1] || 'training';
      document.querySelectorAll('nav a').forEach((a) => {
        const t = a.getAttribute('href').split('/')[1];
        const alias = { sessie: 'training', workouts: 'training', workout: 'oefeningen', oefening: 'oefeningen', geschiedenis: 'agenda' };
        const active = t === (alias[tab] || tab);
        a.classList.toggle('active', active);
      });
      const node = await fn(...m.slice(1));
      $app.replaceChildren(node);
      window.scrollTo(0, 0);
      return;
    }
  }
  location.hash = '#/';
}

function setTitle(t) {
  $title.textContent = t;
  document.title = t === 'Fitness' ? 'Fitness' : `${t} · Fitness`;
}

// ---------- Training ----------

async function activeSession() {
  const sessions = sortSessions(await db.getAll('sessions'));
  return sessions.find((s) => !s.finishedAt);
}

async function startSession(template, { planId } = {}) {
  const items = templateItems(template);
  // Doel per oefening vastleggen in de training (bij willekeurige vormen wordt hier geloot)
  const targets = {};
  for (const it of items) {
    const t = buildTarget(it, template?.form, { cardio: ex(it.exerciseId).metric === 'cardio' });
    if (t) targets[it.exerciseId] = t;
  }
  // Hoort de planning bij een periode met oplopende gewichten? Dan ligt het 1RM per oefening vast.
  const plan = planId ? await db.get('plans', planId) : null;
  const cycle = plan?.cycleId ? await db.get('meta', `cycle:${plan.cycleId}`) : null;
  if (cycle) await applyCycle(cycle, targets, todayISO());
  const s = {
    id: db.newId(),
    userId: db.USER_ID,
    cycleId: cycle?.id ?? null,
    date: todayISO(),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exerciseIds: [...new Set(items.map((i) => i.exerciseId))],
    targets,
    note: '',
    templateId: template?.id ?? null,
    planId: planId ?? null,
  };
  await db.put('sessions', s);
  if (plan) await db.put('plans', { ...plan, sessionId: s.id });
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  location.hash = `#/sessie/${s.id}`;
}

/**
 * Zet het geplande 1RM (oplopende lijn, nooit lager dan gepland) in de doelen van een
 * training. Ankers zijn je beste sets in eerdere trainingen van dezelfde periode.
 */
async function applyCycle(cycle, targets, date) {
  const sessions = (await db.getAll('sessions'))
    .filter((x) => x.cycleId === cycle.id && x.date <= date)
    .sort((a, b) => (a.date + a.startedAt).localeCompare(b.date + b.startedAt));
  const allSets = await db.getAll('sets');
  const logged = sessions.filter((x) => allSets.some((y) => y.sessionId === x.id && y.reps));
  for (const [exId, t] of Object.entries(targets)) {
    if (['time', 'cardio'].includes(ex(exId).metric) || t.cardio) continue;
    const anchors = logged
      .map((x) => ({ date: x.date, e1rm: bestSet(allSets.filter((y) => y.sessionId === x.id && y.exerciseId === exId))?.e1rm }))
      .filter((a) => a.e1rm > 0);
    const v = plannedOneRM(cycle, cycle.base?.[exId] ?? null, anchors, date, logged.length);
    if (v) t.e1rm = Math.round(v * 10) / 10;
  }
}

async function viewTraining() {
  const active = await activeSession();
  if (active) return viewSession(active.id);
  setTitle('Training');
  const sessions = sortSessions(await db.getAll('sessions')).slice(0, 3);
  const sets = await db.getAll('sets');
  const everything = await allTemplates();
  const templates = everything.filter((t) => !t.builtin);
  const today = (await plannedToday())
    .map((p) => ({ ...p, template: everything.find((x) => x.id === p.plan.templateId) }))
    .filter((p) => p.template);
  const open = today.filter((p) => p.status !== 'done');
  const profile = await db.get('meta', 'profile');
  const g = greeting({
    name: profile?.name,
    hour: new Date().getHours(),
    date: todayISO(),
    planned: open.map((p) => p.template.name),
    done: today.filter((p) => p.status === 'done').map((p) => p.template.name),
  });
  return h(
    'div',
    { class: 'stack' },
    h('div', { class: 'card hero' + (open.length ? ' planned-today' : '') },
      h('h2', { class: 'flush greeting' }, g.title),
      h('p', { class: 'muted small date' }, fmtDate(todayISO(), { weekday: 'long', day: 'numeric', month: 'long' })),
      h('p', {}, g.line),
      open.map(({ plan, session, template: t }) =>
        h('button', { class: 'btn primary big', onclick: () => startSession(t, { planId: plan.id }) }, session ? `Verder met ${t.name}` : `Start ${t.name}`),
      ),
      h('button', { class: open.length ? 'btn ghost' : 'btn primary big', onclick: () => startSession() }, 'Lege training starten'),
      profile?.name ? null : h('a', { class: 'small muted name-hint', href: '#/meer' }, 'Vul je naam in onder Meer'),
    ),
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Workouts'), h('a', { class: 'btn small ghost', href: '#/workouts' }, 'Beheren')),
    templates.length
      ? templates.map((t) => workoutRow(t, ctx(), { compact: true }))
      : h('a', { class: 'card link small muted', href: '#/workouts' }, 'Nog geen eigen workouts. Tik hier voor de standaardworkouts in de app, of om er zelf een te maken.'),
    h('div', { class: 'card stack tight' },
      h('div', { class: 'strong' }, 'Nulmeting'),
      h('p', { class: 'small muted flush' }, `${BASELINE.exerciseIds.length} basisoefeningen, één per spiergroep. Hiermee bepaal je je startniveau en geschatte 1RM; het overzicht staat daarna onder Voortgang.`),
      h('button', { class: 'btn', onclick: () => startSession(BASELINE) }, 'Nulmeting starten'),
    ),
    sessions.length ? h('h2', {}, 'Laatste trainingen') : h('p', { class: 'muted center' }, 'Nog geen trainingen gelogd. Succes met je eerste!'),
    sessions.map((s) => sessionRow(s, sets)),
  );
}

function sessionRow(s, allSets) {
  const sets = allSets.filter((x) => x.sessionId === s.id);
  const names = s.exerciseIds.map((id) => ex(id).name.replace(' (Technogym)', ''));
  return h('a', { class: 'card row link', href: `#/sessie/${s.id}` },
    h('div', { class: 'grow' },
      h('div', { class: 'strong' }, fmtDate(s.date), !s.finishedAt ? h('span', { class: 'pill' }, 'bezig') : null),
      h('div', { class: 'muted small' }, names.length ? names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4}` : '') : 'Geen oefeningen'),
    ),
    h('div', { class: 'right small muted' }, sets.length === 1 ? '1 set' : `${sets.length} sets`, volume(sets) ? [h('br'), `${fmt(volume(sets))} kg`] : null),
  );
}

// ---------- Sessie-editor ----------

async function viewSession(id) {
  const session = await db.get('sessions', id);
  if (!session) {
    location.hash = '#/';
    return h('div');
  }
  setTitle(session.finishedAt ? 'Training' : 'Training bezig');
  const allSets = await db.getAll('sets');
  const allSessions = await db.getAll('sessions');
  const sessionSets = allSets.filter((s) => s.sessionId === id);
  const body = await bodyProfile();

  const save = () => db.put('sessions', session);

  const dateInput = h('input', {
    type: 'date',
    value: session.date,
    onchange: async (e) => {
      if (!e.target.value) return;
      session.date = e.target.value;
      await save();
    },
  });

  const vol = h('span');
  function refreshSummary() {
    vol.textContent = `${sessionSets.length} ${sessionSets.length === 1 ? 'set' : 'sets'}${volume(sessionSets) ? ` · ${fmt(volume(sessionSets))} kg volume` : ''}`;
  }
  refreshSummary();

  const list = h('div', { class: 'stack' });
  for (const exId of session.exerciseIds) {
    list.append(exerciseCard(session, exId, sessionSets, allSets, allSessions, save, refreshSummary, body));
  }

  const addBtn = h('button', {
    class: 'btn',
    onclick: () =>
      openPicker(async (exId) => {
        // Klap oefeningen met sets in, zodat je direct bij de nieuwe bent.
        const done = new Set(sessionSets.map((x) => x.exerciseId));
        session.collapsed = [...new Set([...(session.collapsed || []), ...session.exerciseIds.filter((x) => done.has(x))])];
        if (!session.exerciseIds.includes(exId)) session.exerciseIds.push(exId);
        session.collapsed = session.collapsed.filter((x) => x !== exId);
        await save();
        render();
      }),
  }, '+ Oefening toevoegen');

  const finishBtn = session.finishedAt
    ? h('button', { class: 'btn ghost', onclick: async () => { session.finishedAt = null; await save(); render(); } }, 'Training heropenen')
    : h('button', {
        class: 'btn primary',
        onclick: async () => {
          session.finishedAt = new Date().toISOString();
          await save();
          toast('Training opgeslagen 💪');
          location.hash = '#/agenda';
        },
      }, 'Training afronden');

  const deleteBtn = h('button', {
    class: 'btn danger ghost',
    onclick: async () => {
      if (!confirm('Deze training en alle sets verwijderen?')) return;
      await db.deleteSession(id);
      location.hash = '#/';
    },
  }, 'Training verwijderen');


  const allCollapsed = () => session.exerciseIds.length && session.exerciseIds.every((x) => (session.collapsed || []).includes(x));
  const collapseAllBtn = h('button', {
    class: 'btn small ghost',
    onclick: async () => {
      session.collapsed = allCollapsed() ? [] : [...session.exerciseIds];
      await save();
      list.querySelectorAll('.exercise').forEach((c) => {
        c.classList.toggle('collapsed', session.collapsed.includes(c.dataset.ex));
        c.updateSummary?.();
      });
      collapseAllBtn.textContent = allCollapsed() ? 'Alles uitklappen' : 'Alles inklappen';
    },
  }, allCollapsed() ? 'Alles uitklappen' : 'Alles inklappen');

  const template = await getTemplate(session.templateId);

  return h('div', { class: 'stack' },
    h('div', { class: 'card row' },
      h('label', { class: 'grow' }, h('span', { class: 'muted small' }, 'Datum'), dateInput),
      h('div', { class: 'right small muted' }, vol),
    ),
    template?.instructions
      ? h('details', { class: 'card info', open: !sessionSets.length },
          h('summary', { class: 'strong' }, `${template.name}: zo pak je het aan`),
          h('div', { class: 'small', html: template.instructions }),
        )
      : null,
    session.exerciseIds.length > 1 ? h('div', { class: 'row end' }, collapseAllBtn) : null,
    session.exerciseIds.length ? null : h('p', { class: 'muted center' }, 'Voeg je eerste oefening toe.'),
    list,
    addBtn,
    h('label', { class: 'card' },
      h('span', { class: 'muted small' }, 'Notitie'),
      h('textarea', { rows: 2, placeholder: 'Hoe ging het?', value: session.note || '', oninput: (e) => { session.note = e.target.value; save(); } }),
    ),
    sessionSets.length || session.hr ? garminCard(session, sessionSets, ex) : null,
    finishBtn,
    session.exerciseIds.length ? h('button', { class: 'btn ghost', onclick: () => saveSessionAsWorkout(session, sessionSets, ctx()) }, 'Opslaan als workout') : null,
    deleteBtn,
  );
}

/** Sets van deze oefening in de meest recente eerdere training. */
function previousPerformance(session, exId, allSets, allSessions) {
  const key = session.date + session.startedAt;
  const earlier = sortSessions(allSessions.filter((s) => s.id !== session.id && s.date + s.startedAt < key && s.exerciseIds.includes(exId)));
  for (const s of earlier) {
    const sets = allSets.filter((x) => x.sessionId === s.id && x.exerciseId === exId).sort((a, b) => a.idx - b.idx);
    if (sets.length) return { session: s, sets };
  }
  return null;
}

/** Profiel plus je laatst gemeten lichaamsgewicht, voor de schatting van startgewichten. */
async function bodyProfile() {
  const profile = (await db.get('meta', 'profile')) || {};
  const measured = (await db.getAll('measurements')).filter((m) => m.weight > 0).sort((a, b) => a.date.localeCompare(b.date)).pop();
  const bodyweight = measured?.weight ?? profile.weight ?? null;
  return { profile, bodyweight, complete: !!(profile.sex && profile.birthYear && bodyweight) };
}

function exerciseCard(session, exId, sessionSets, allSets, allSessions, saveSession, onSessionChange, body = { profile: {}, complete: false }) {
  const e = ex(exId);
  const onChange = () => {
    onSessionChange();
    updateSummary();
  };
  // Conditie-sets: reps = minuten, plus km en level (niveau/weerstand). Geen gewicht/1RM.
  const isCardio = e.metric === 'cardio';
  const isTime = e.metric === 'time' || isCardio;
  const sets = sessionSets.filter((s) => s.exerciseId === exId).sort((a, b) => a.idx - b.idx);
  const prev = previousPerformance(session, exId, allSets, allSessions);

  const tbody = h('tbody');
  const renumber = () => [...tbody.children].forEach((tr, i) => (tr.firstChild.textContent = i + 1));

  const addRow = (s) => {
    const e1 = h('td', { class: 'e1rm muted small' });
    const updateE1 = () => {
      const v = isTime ? 0 : epley1RM(s.weight, s.reps);
      e1.textContent = v && s.reps > 1 ? fmt(v) : '';
    };
    const num = (field, mode, step) =>
      h('input', {
        type: 'number',
        inputmode: mode,
        step,
        min: 0,
        value: s[field] ?? '',
        placeholder: '0',
        onfocus: (ev) => ev.target.select(),
        oninput: (ev) => {
          const v = ev.target.value === '' ? null : Number(ev.target.value);
          s[field] = v;
          updateE1();
          onChange();
          db.put('sets', s);
        },
      });
    const tr = h('tr', {},
      h('td', { class: 'muted' }, String(s.idx + 1)),
      ...(isCardio
        ? [h('td', {}, num('reps', 'decimal', 'any')), h('td', {}, num('km', 'decimal', 'any')), h('td', {}, num('level', 'decimal', 'any'))]
        : [h('td', {}, num('weight', 'decimal', 'any')), h('td', {}, num('reps', 'numeric', 1)), e1]),
      h('td', {}, h('button', {
        class: 'icon',
        'aria-label': 'Set verwijderen',
        onclick: async () => {
          await db.del('sets', s.id);
          const i = sets.indexOf(s);
          sets.splice(i, 1);
          sessionSets.splice(sessionSets.indexOf(s), 1);
          tr.remove();
          sets.forEach((x, j) => { if (x.idx !== j) { x.idx = j; db.put('sets', x); } });
          renumber();
          onChange();
        },
      }, '✕')),
    );
    updateE1();
    tbody.append(tr);
    return tr;
  };
  sets.forEach(addRow);

  // Doel per set (uit een workout) en het gewicht dat daarbij hoort volgens je laatste geschatte 1RM.
  let targetLine = null;
  const prevBest = prev ? bestSet(prev.sets) : null;
  const target = readTarget(session.targets?.[exId]);
  const goal = target?.sets ?? [];
  // Nog nooit gedaan? Dan een voorzichtige schatting uit je profiel (geslacht, leeftijd, gewicht).
  const planned = !isTime && target?.e1rm > 0 ? target.e1rm : null;
  const guessed = !isTime && !planned && !prevBest && body.complete ? estimate1RM(exId, body.profile, body.bodyweight) : null;
  const base1RM = planned || prevBest?.e1rm || guessed;
  const step = guessed && !prevBest ? 2.5 : 0.5;
  const suggestFor = (load, pct = 1) => (!isTime && base1RM && load ? roundTo(weightForReps(base1RM, load) * pct, step) : null);
  const startKg = guessed ? startWeight(exId, body.profile, body.bodyweight) : null;
  const kgForSet = (g) => (g.kg > 0 ? g.kg : suggestFor(g.load ?? g.reps, g.pct ?? 1));

  const addSet = async () => {
    const last = sets[sets.length - 1];
    const prevSame = prev?.sets[sets.length] || prev?.sets[prev.sets.length - 1];
    let template = last || prevSame || {};
    const g = goal[sets.length];
    if (isCardio) {
      // Conditie: neem het vorige blok over (of de duur uit de vorm)
      const base = last || prevSame || {};
      template = { reps: !last && target?.cardio ? target.cardio.minutes : base.reps ?? null, km: last ? base.km ?? null : null, level: base.level ?? null };
    } else if (g) {
      // Volgens de vorm: doel-reps met het gewicht dat bij de load (xRM) hoort
      template = { reps: g.amrap ? null : g.reps ?? null, weight: kgForSet(g) ?? template.weight ?? null };
    } else if (target?.total) {
      // Totaal-reps: steeds hetzelfde gewicht, reps vul je zelf in
      template = { reps: null, weight: suggestFor(target.load) ?? last?.weight ?? template.weight ?? null };
    } else if (!last && !prevSame && startKg) {
      // Eerste keer (nulmeting): begin met het geschatte testgewicht
      template = { reps: null, weight: startKg };
    }
    const s = {
      id: db.newId(),
      userId: db.USER_ID,
      sessionId: session.id,
      exerciseId: exId,
      idx: sets.length,
      reps: template.reps ?? null,
      weight: isCardio ? null : template.weight ?? null,
      ...(isCardio ? { km: template.km ?? null, level: template.level ?? null } : {}),
      createdAt: new Date().toISOString(),
    };
    await db.put('sets', s);
    sets.push(s);
    sessionSets.push(s);
    const tr = addRow(s);
    onChange();
    const input = tr.querySelector(isCardio ? (template.reps != null ? 'td:nth-child(3) input' : 'input') : template.weight != null ? 'td:nth-child(3) input' : 'input');
    input?.focus();
  };

  const removeExercise = async () => {
    if (sets.length && !confirm(`${e.name} en ${sets.length} set(s) uit deze training verwijderen?`)) return;
    for (const s of sets) await db.del('sets', s.id);
    session.exerciseIds = session.exerciseIds.filter((x) => x !== exId);
    await saveSession();
    render();
  };

    let updateTotal = () => {};
  const no1RM = isTime ? null : h('div', { class: 'muted' }, 'Nog geen 1RM bekend voor deze oefening: kies zelf een gewicht, de volgende keer rekent de app het uit.');
  const guessNote = planned
    ? ` Volgens je oplopende schema (gepland 1RM ≈ ${fmt(planned)} kg): een mindere vorige keer verlaagt dit niet.`
    : guessed ? ' Geschat uit je profiel, want je hebt deze oefening nog niet gelogd.' : '';
  if (!goal.length && !target?.total && !isTime && !prevBest && STRENGTH_RATIOS[exId]) {
    targetLine = startKg
      ? h('div', { class: 'small target-line' },
          h('div', {}, h('span', { class: 'strong' }, 'Startgewicht: '), `≈ ${fmt(startKg)} kg voor 12 tot 15 reps`),
          h('div', { class: 'muted' }, `Een voorzichtige schatting uit je profiel. Gaat het te makkelijk (meer dan 18 reps)? Rust en pak zwaarder.`))
      : h('div', { class: 'small target-line muted' },
          'Vul onder ', h('a', { href: '#/meer' }, 'Meer → Profiel'), ' je geslacht, geboortejaar en gewicht in, dan stelt de app een startgewicht voor.');
  }
  if (isCardio && target?.cardio) {
    targetLine = h('div', { class: 'small target-line' },
      h('div', {}, h('span', { class: 'strong' }, `${target.label}: `), `${target.cardio.blocks.join(' · ')} (${target.cardio.minutes} min)`),
      h('div', { class: 'muted' }, 'Log het als één blok: totale tijd, afstand en je rustige niveau.'),
    );
  } else if (target?.total) {
    const kg = suggestFor(target.load);
    const progress = h('span', { class: 'strong' });
    updateTotal = () => {
      const done = sets.reduce((n, x) => n + (Number(x.reps) || 0), 0);
      progress.textContent = `${done} / ${target.total}`;
      progress.classList.toggle('done', done >= target.total);
    };
    updateTotal();
    targetLine = h('div', { class: 'small target-line' },
      h('div', {}, h('span', { class: 'strong' }, `${target.label}: `), `${target.total} reps totaal · `, progress),
      kg ? h('div', { class: 'muted' }, `Gewicht: ≈ ${fmt(kg)} kg (je ${target.load}RM). Voeg sets toe tot je op ${target.total} zit.${guessNote}`) : no1RM,
    );
  } else if (goal.length) {
    const reps = goal.map(goalSetLabel);
    const kg = goal.map(kgForSet);
    targetLine = h('div', { class: 'small target-line' },
      h('div', {},
        target.label && target.form !== 'custom' ? h('span', { class: 'strong' }, `${target.label}: `) : h('span', { class: 'strong' }, 'Doel: '),
        `${schemeLabel(reps)} reps`, goal.some((g) => g.amrap) ? ' (max = zo veel mogelijk)' : ''),
      kg.some((x) => x)
        ? h('div', { class: 'muted' }, `Gewicht per set: ${kg.map((x) => (x ? fmt(x) : '?')).join(' · ')} kg (max. voor die reps).${guessNote}`)
        : no1RM,
    );
  }

  // Inklappen: de status wordt in de training bewaard, zodat hij blijft staan.
  const summary = h('div', { class: 'muted small summary' });
  const updateSummary = () => {
    updateTotal();
    const filled = sets.filter((x) => x.reps);
    if (!filled.length) {
      summary.textContent = 'Nog geen sets';
      return;
    }
    if (isCardio) {
      const min = filled.reduce((n, x) => n + (Number(x.reps) || 0), 0);
      const km = filled.reduce((n, x) => n + (Number(x.km) || 0), 0);
      summary.textContent = `${fmt(min)} min${km ? ` · ${fmt(km)} km` : ''}`;
      return;
    }
    const b = isTime ? null : bestSet(filled);
    const top = b ? b.set : filled.reduce((m, x) => (Number(x.reps) > Number(m.reps) ? x : m), filled[0]);
    summary.textContent = `${filled.length} ${filled.length === 1 ? 'set' : 'sets'} · beste ${setLabel(top, e)}`;
  };
  updateSummary();
  const card = h('section', { class: 'card exercise' + ((session.collapsed || []).includes(exId) ? ' collapsed' : ''), 'data-ex': exId });
  card.updateSummary = updateSummary;
  const toggle = async () => {
    const isCollapsed = card.classList.toggle('collapsed');
    const set = new Set(session.collapsed || []);
    if (isCollapsed) set.add(exId);
    else set.delete(exId);
    session.collapsed = [...set];
    updateSummary();
    await saveSession();
  };

  card.append(
    h('div', { class: 'row card-head' },
      h('button', { class: 'head-toggle grow', 'aria-label': `${e.name} in- of uitklappen`, onclick: toggle },
        h('span', { class: 'chev' }, '▾'),
        h('span', { class: 'grow' }, h('span', { class: 'strong' }, e.name), summary),
      ),
      h('a', { class: 'icon', href: `#/oefening/${encodeURIComponent(exId)}`, 'aria-label': 'Geschiedenis van deze oefening' }, '📈'),
      h('button', { class: 'icon', 'aria-label': 'Oefening verwijderen', onclick: removeExercise }, '🗑'),
    ),
    h('div', { class: 'card-body' },
    targetLine,
    prev
      ? h('div', { class: 'muted small prev' },
          `Vorige keer (${fmtDate(prev.session.date, { day: 'numeric', month: 'short' })}): `,
          prev.sets.map((s) => setLabel(s, e)).join(', '),
          prevBest && !isTime ? ` · 1RM ≈ ${fmt(prevBest.e1rm)} kg` : '')
      : h('div', { class: 'muted small prev' }, groupLabel(e.group)),
    h('table', { class: 'sets' },
      h('thead', {}, h('tr', {},
        h('th', {}, '#'),
        ...(isCardio
          ? [h('th', {}, 'min'), h('th', {}, 'km'), h('th', {}, 'niveau')]
          : [h('th', {}, 'kg'), h('th', {}, isTime ? 'sec' : 'reps'), h('th', {}, isTime ? '' : '1RM')]),
        h('th'),
      )),
      tbody,
    ),
    h('button', { class: 'btn small', onclick: addSet }, isCardio ? '+ Blok' : '+ Set'),
    ),
  );
  return card;
}

// ---------- Oefening kiezen ----------

async function openPicker(onPick) {
  const recent = await recentExerciseIds();
  let query = '';
  let group = recent.length ? 'recent' : 'all';

  const list = h('div', { class: 'picker-list' });
  const search = h('input', {
    type: 'search',
    placeholder: 'Zoek oefening…',
    oninput: (e) => {
      query = e.target.value;
      draw();
    },
  });
  const chips = h('div', { class: 'chips' });

  const close = () => overlay.remove();
  const pick = (id) => {
    close();
    onPick(id);
  };

  const chipDefs = [
    ...(recent.length ? [['recent', 'Recent']] : []),
    ['all', 'Alles'],
    ['technogym', 'Technogym'],
    ...MUSCLE_GROUPS.map((g) => [g.id, g.label]),
  ];

  function drawChips() {
    fill(chips, 
      ...chipDefs.map(([id, label]) =>
        h('button', { class: 'chip' + (group === id ? ' active' : ''), onclick: () => { group = id; drawChips(); draw(); } }, label),
      ),
    );
  }

  function draw() {
    let items;
    if (query) items = allExercises().filter((e) => matches(e, query));
    else if (group === 'recent') items = recent.map(ex);
    else if (group === 'all') items = allExercises();
    else if (group === 'technogym') items = allExercises().filter((e) => e.equipment === 'technogym');
    else items = allExercises().filter((e) => e.group === group);

    fill(list, 
      ...items.map((e) =>
        h('button', { class: 'picker-item', onclick: () => pick(e.id) },
          h('span', {}, e.name),
          h('span', { class: 'muted small' }, `${groupLabel(e.group)} · ${EQUIPMENT[e.equipment] || ''}`),
        ),
      ),
      items.length ? null : h('p', { class: 'muted center' }, 'Niets gevonden.'),
      h('button', { class: 'btn ghost', onclick: () => { close(); openCustomExercise(query, pick); } }, '+ Eigen oefening aanmaken'),
    );
  }

  const overlay = h('div', { class: 'overlay' },
    h('div', { class: 'sheet' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Oefening kiezen'), h('button', { class: 'icon', onclick: close, 'aria-label': 'Sluiten' }, '✕')),
      search,
      chips,
      list,
    ),
  );
  drawChips();
  draw();
  document.body.append(overlay);
}

function openCustomExercise(name, onCreated, existing) {
  const nameIn = h('input', { type: 'text', value: existing?.name ?? name ?? '', placeholder: 'Naam', required: true });
  const groupSel = h('select', {}, MUSCLE_GROUPS.map((g) => h('option', { value: g.id, selected: existing?.group === g.id }, g.label)));
  const eqSel = h('select', {}, Object.entries(EQUIPMENT).map(([id, l]) => h('option', { value: id, selected: existing?.equipment === id }, l)));
  const metricSel = h('select', {},
    h('option', { value: 'reps', selected: !['time', 'cardio'].includes(existing?.metric) }, 'Herhalingen'),
    h('option', { value: 'time', selected: existing?.metric === 'time' }, 'Tijd (seconden)'),
    h('option', { value: 'cardio', selected: existing?.metric === 'cardio' }, 'Conditie (minuten, km, niveau)'),
  );
  const close = () => overlay.remove();
  const form = h('form', {
    class: 'stack',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const n = nameIn.value.trim();
      if (!n) return;
      const e = {
        id: existing?.id ?? 'custom-' + db.newId(),
        userId: db.USER_ID,
        name: n,
        group: groupSel.value,
        equipment: eqSel.value,
        secondary: existing?.secondary ?? [],
        metric: metricSel.value,
        aka: '',
        builtin: false,
      };
      await db.put('exercises', e);
      await loadExercises();
      close();
      onCreated?.(e.id);
    },
  },
    h('label', {}, h('span', { class: 'muted small' }, 'Naam'), nameIn),
    h('label', {}, h('span', { class: 'muted small' }, 'Spiergroep'), groupSel),
    h('label', {}, h('span', { class: 'muted small' }, 'Materiaal'), eqSel),
    h('label', {}, h('span', { class: 'muted small' }, 'Meten in'), metricSel),
    h('button', { class: 'btn primary', type: 'submit' }, existing ? 'Opslaan' : 'Toevoegen'),
  );
  const overlay = h('div', { class: 'overlay' },
    h('div', { class: 'sheet' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, existing ? 'Oefening bewerken' : 'Eigen oefening'), h('button', { class: 'icon', onclick: close, 'aria-label': 'Sluiten' }, '✕')),
      form,
    ),
  );
  document.body.append(overlay);
  nameIn.focus();
}

// ---------- Oefeningen ----------

let exQuery = '';
let exGroup = 'all';

async function viewExercises() {
  setTitle('Oefeningen');
  const sets = await db.getAll('sets');
  const used = new Set(sets.map((s) => s.exerciseId));
  const list = h('div', { class: 'stack tight' });
  const chips = h('div', { class: 'chips' });
  const chipDefs = [['all', 'Alles'], ['used', 'Gedaan'], ['technogym', 'Technogym'], ...MUSCLE_GROUPS.map((g) => [g.id, g.label])];

  function draw() {
    fill(chips, ...chipDefs.map(([id, label]) =>
      h('button', { class: 'chip' + (exGroup === id ? ' active' : ''), onclick: () => { exGroup = id; draw(); } }, label)));
    let items = allExercises().filter((e) => matches(e, exQuery));
    if (exGroup === 'used') items = items.filter((e) => used.has(e.id));
    else if (exGroup === 'technogym') items = items.filter((e) => e.equipment === 'technogym');
    else if (exGroup !== 'all') items = items.filter((e) => e.group === exGroup);
    fill(list, 
      ...items.map((e) =>
        h('div', { class: 'card row ex-row' },
          h('a', { class: 'grow link', href: `#/oefening/${encodeURIComponent(e.id)}` }, h('div', {}, e.name, used.has(e.id) ? h('span', { class: 'pill' }, '✓') : null), h('div', { class: 'muted small' }, `${groupLabel(e.group)} · ${EQUIPMENT[e.equipment] || ''}`)),
          h('button', {
            class: 'icon add',
            'aria-label': `${e.name} aan de workout toevoegen`,
            title: 'Aan de workout toevoegen',
            onclick: async () => {
              await addToDraft(e.id);
              toast(`${e.name} toegevoegd aan je workout`);
              await redrawBuilder();
            },
          }, '＋'),
        ),
      ),
      items.length ? null : h('p', { class: 'muted center' }, 'Niets gevonden.'),
    );
  }
  draw();

  const builderSlot = h('div');
  const redrawBuilder = async () => fill(builderSlot, await builderCard(ctx()));
  await redrawBuilder();

  return h('div', { class: 'stack' },
    builderSlot,
    h('h2', {}, 'Oefeningen'),
    h('p', { class: 'muted small flush' }, 'Tik op ＋ om een oefening aan je workout toe te voegen, of op de naam voor je geschiedenis en werkgewichten.'),
    h('input', { type: 'search', placeholder: 'Zoek oefening…', value: exQuery, oninput: (e) => { exQuery = e.target.value; draw(); } }),
    chips,
    h('button', { class: 'btn ghost', onclick: () => openCustomExercise('', (id) => (location.hash = `#/oefening/${encodeURIComponent(id)}`)) }, '+ Eigen oefening aanmaken'),
    list,
  );
}

async function viewExercise(id) {
  const e = ex(id);
  setTitle('Oefening');
  const isCardio = e.metric === 'cardio';
  const isTime = e.metric === 'time' || isCardio;
  const sets = await db.getByIndex('sets', 'exerciseId', id);
  const sessions = new Map((await db.getAll('sessions')).map((s) => [s.id, s]));
  const bySession = new Map();
  for (const s of sets) {
    if (!sessions.has(s.sessionId)) continue;
    if (!bySession.has(s.sessionId)) bySession.set(s.sessionId, []);
    bySession.get(s.sessionId).push(s);
  }
  const history = sortSessions([...bySession.keys()].map((sid) => sessions.get(sid)));
  const best = bestSet(sets);
  const bestSession = best ? sessions.get(best.set.sessionId) : null;
  const maxWeight = sets.reduce((m, s) => Math.max(m, Number(s.weight) || 0), 0);
  const maxReps = sets.reduce((m, s) => Math.max(m, Number(s.reps) || 0), 0);

  const sumBy = (list, f) => list.reduce((n, x) => n + (Number(x[f]) || 0), 0);
  const stats = isCardio
    ? [
        ['Totaal', `${fmt(sumBy(sets, 'reps'))} min`],
        ['Afstand', sumBy(sets, 'km') ? `${fmt(sumBy(sets, 'km'))} km` : '–'],
        ['Trainingen', history.length],
      ]
    : isTime
    ? [['Langste', maxReps ? `${fmt(maxReps)} s` : '–'], ['Trainingen', history.length]]
    : [
        ['Geschatte 1RM', best ? `${fmt(best.e1rm)} kg` : '–'],
        ['Zwaarste set', maxWeight ? `${fmt(maxWeight)} kg` : '–'],
        ['Trainingen', history.length],
      ];

  return h('div', { class: 'stack' },
    h('div', { class: 'card' },
      h('h2', { class: 'flush' }, e.name),
      h('div', { class: 'muted small' },
        [groupLabel(e.group), ...(e.secondary || []).map(groupLabel)].join(' · '),
        ` — ${EQUIPMENT[e.equipment] || ''}`),
      h('div', { class: 'stats' }, stats.map(([l, v]) => h('div', {}, h('div', { class: 'stat' }, v), h('div', { class: 'muted small' }, l)))),
      best && !isTime
        ? h('p', { class: 'muted small' }, `Beste set: ${setLabel(best.set, e)} op ${fmtDate(bestSession?.date, { day: 'numeric', month: 'long', year: 'numeric' })} (Epley).`)
        : null,
      e.builtin ? null : h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: () => openCustomExercise('', () => render(), e) }, 'Bewerken'),
        h('button', {
          class: 'btn small danger ghost',
          onclick: async () => {
            if (sets.length) return toast('Deze oefening heeft gelogde sets en kan niet worden verwijderd.');
            if (!confirm(`${e.name} verwijderen?`)) return;
            await db.del('exercises', e.id);
            await loadExercises();
            location.hash = '#/oefeningen';
          },
        }, 'Verwijderen'),
      ),
    ),
    !isTime && history.length ? workingWeightsCard(history[0], bySession.get(history[0].id), e) : null,
    history.length ? h('h2', {}, 'Geschiedenis') : h('p', { class: 'muted center' }, 'Nog niet gelogd.'),
    history.map((s) => {
      const ss = bySession.get(s.id).sort((a, b) => a.idx - b.idx);
      const b = bestSet(ss);
      return h('a', { class: 'card link', href: `#/sessie/${s.id}` },
        h('div', { class: 'row' },
          h('span', { class: 'grow strong' }, fmtDate(s.date)),
          b && !isTime ? h('span', { class: 'muted small' }, `1RM ≈ ${fmt(b.e1rm)} kg`) : null,
        ),
        h('div', { class: 'small' }, ss.map((x) => setLabel(x, e)).join(' · ')),
      );
    }),
  );
}

/** Werkgewichten per aantal herhalingen, teruggerekend uit de geschatte 1RM van de laatste training. */
function workingWeightsCard(session, sessionSets, e) {
  const b = bestSet(sessionSets);
  if (!b) return null;
  return h('div', { class: 'card' },
    h('div', { class: 'row' },
      h('div', { class: 'grow strong' }, 'Werkgewicht per aantal reps'),
      h('div', { class: 'muted small' }, `1RM ≈ ${fmt(b.e1rm)} kg`),
    ),
    h('table', { class: 'data reps' },
      h('thead', {}, h('tr', {}, REP_TARGETS.map((r) => h('th', { class: 'num' }, `${r}×`)))),
      h('tbody', {}, h('tr', {}, REP_TARGETS.map((r) => h('td', { class: 'num strong' }, fmt(roundTo(weightForReps(b.e1rm, r), 0.5)))))),
    ),
    h('p', { class: 'muted small flush' },
      `kg, op basis van je beste set op ${fmtDate(session.date, { day: 'numeric', month: 'short' })} (${setLabel(b.set, e)}), Epley. `,
      'Het gewicht waarmee je die reps nét haalt: kies voor werksets iets lichter als je 1 à 2 reps over wilt houden.'),
  );
}

// ---------- Meer ----------

async function viewMore() {
  setTitle('Meer');
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  const counts = {
    sessions: (await db.getAll('sessions')).length,
    sets: (await db.getAll('sets')).length,
    exercises: (await db.getAll('exercises')).length,
  };

  const exportBtn = h('button', {
    class: 'btn',
    onclick: async () => {
      const data = await db.exportAll();
      const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `fitness-backup-${todayISO()}.json` });
      document.body.append(a);
      a.click();
      a.remove();
    },
  }, 'Back-up downloaden');

  const fileIn = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'hidden',
    onchange: async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const n = await db.importAll(JSON.parse(await file.text()));
        await loadExercises();
        toast(`${n} records teruggezet.`);
        render();
      } catch (err) {
        toast(`Mislukt: ${err.message}`);
      }
    },
  });

  const profile = (await db.get('meta', 'profile')) || { key: 'profile', userId: db.USER_ID, name: '' };
  const nameIn = h('input', {
    type: 'text',
    value: profile.name || '',
    placeholder: 'Je voornaam',
    autocomplete: 'given-name',
    oninput: (e) => { profile.name = e.target.value.trim().slice(0, 40); db.put('meta', profile); },
  });

  // Geslacht, leeftijd, gewicht en ervaring: daarmee schat de app startgewichten voor de nulmeting.
  const measured = (await db.getAll('measurements')).filter((m) => m.weight > 0).sort((a, b) => a.date.localeCompare(b.date)).pop();
  const startList = h('div', { class: 'small' });
  const ageNote = h('span');
  const saveProfile = () => { db.put('meta', profile); drawStart(); };
  function drawStart() {
    const age = ageFrom(profile.birthYear);
    ageNote.textContent = age != null && age >= 0 && age < 110 ? ` (je bent ${age})` : '';
    const bw = measured?.weight ?? profile.weight;
    if (!(profile.sex && profile.birthYear && bw)) {
      fill(startList, h('p', { class: 'muted flush' }, 'Vul geslacht, geboortejaar en gewicht in, dan zie je hier de startgewichten voor de nulmeting.'));
      return;
    }
    fill(startList,
      h('p', { class: 'muted flush' }, `Startgewichten voor de nulmeting (±15 reps), op basis van ${fmt(bw)} kg lichaamsgewicht. Je ziet ze ook tijdens de training, en na je eerste sets rekent de app met je echte resultaten.`),
      h('table', { class: 'data' }, h('tbody', {},
        BASELINE.exerciseIds.filter((id) => STRENGTH_RATIOS[id]).map((id) =>
          h('tr', {}, h('td', {}, ex(id).name.replace(' (Technogym)', '')), h('td', { class: 'num' }, `${fmt(startWeight(id, profile, bw))} kg`))),
      )),
    );
  }
  const choice = (name, options, key) =>
    h('div', { class: 'seg', role: 'radiogroup', 'aria-label': name },
      options.map(([value, label]) => {
        const b = h('button', {
          type: 'button',
          class: 'btn small' + (profile[key] === value ? ' primary' : ''),
          'aria-pressed': String(profile[key] === value),
          onclick: () => {
            profile[key] = value;
            b.parentNode.querySelectorAll('button').forEach((x) => { x.classList.toggle('primary', x === b); x.setAttribute('aria-pressed', String(x === b)); });
            saveProfile();
          },
        }, label);
        return b;
      }));
  const yearIn = h('input', {
    type: 'number', inputmode: 'numeric', min: 1920, max: new Date().getFullYear(), placeholder: 'Bijv. 1991', value: profile.birthYear ?? '',
    oninput: (e) => { const y = Number(e.target.value); profile.birthYear = y > 1900 ? y : null; saveProfile(); },
  });
  const weightIn = measured
    ? h('p', { class: 'small flush' }, h('span', { class: 'muted' }, 'Lichaamsgewicht: '), `${fmt(measured.weight)} kg`, h('span', { class: 'muted' }, ` (laatste meting, ${fmtDate(measured.date)})`))
    : h('label', {}, h('span', { class: 'muted small' }, 'Lichaamsgewicht (kg)'),
        h('input', {
          type: 'number', inputmode: 'decimal', min: 30, max: 300, step: 0.1, placeholder: 'Bijv. 85', value: profile.weight ?? '',
          oninput: (e) => { const w = Number(e.target.value); profile.weight = w > 30 ? w : null; saveProfile(); },
        }));
  const expSelect = h('select', { onchange: (e) => { profile.experience = e.target.value; saveProfile(); } },
    EXPERIENCE.map((x) => h('option', { value: x.id, selected: (profile.experience ?? 'returning') === x.id }, x.name)));
  drawStart();

  return h('div', { class: 'stack' },
    h('div', { class: 'card stack tight' },
      h('h2', { class: 'flush' }, 'Profiel'),
      h('label', {}, h('span', { class: 'muted small' }, 'Naam (voor de groet op het voorblad)'), nameIn),
      h('div', {}, h('span', { class: 'muted small' }, 'Geslacht'), choice('Geslacht', [['m', 'Man'], ['v', 'Vrouw']], 'sex')),
      h('label', {}, h('span', { class: 'muted small' }, 'Geboortejaar', ageNote), yearIn),
      weightIn,
      h('label', {}, h('span', { class: 'muted small' }, 'Ervaring'), expSelect),
      startList,
    ),
    h('div', { class: 'card stack' },
      h('h2', { class: 'flush' }, 'Gegevens'),
      h('p', { class: 'small' }, `${counts.sessions} trainingen, ${counts.sets} sets, ${counts.exercises} eigen oefeningen.`),
      h('p', { class: 'small muted' },
        'Alles staat alleen op dit toestel. Maak af en toe een back-up, bijvoorbeeld naar Google Drive. ',
        persisted ? 'De browser heeft beloofd je gegevens niet zelf op te ruimen.' : 'Installeer de app op je startscherm, dan ruimt de browser je gegevens niet zomaar op.'),
      exportBtn,
      h('button', { class: 'btn ghost', onclick: () => fileIn.click() }, 'Back-up terugzetten'),
      fileIn,
    ),
    h('div', { class: 'card' },
      h('h2', { class: 'flush' }, 'Geschatte 1RM'),
      h('p', { class: 'small' }, 'De app schat je 1RM met de formule van Epley: gewicht × (1 + reps ÷ 30). Hoe dichter bij je max je test, hoe nauwkeuriger. Bij sets boven de ±12 herhalingen is het een ruwe schatting; vergelijk dan vooral metingen die op dezelfde manier zijn gedaan.'),
    ),
    h('button', { class: 'btn ghost', onclick: forceUpdate }, 'App bijwerken naar de nieuwste versie'),
    h('p', { class: 'muted small center' }, `Fitness · ${APP_VERSION}`),
  );
}

// Moet gelijk zijn aan VERSION in sw.js.
const APP_VERSION = 'v9';
let reloading = false;

/** Noodknop: gooi de app-cache weg en laad alles opnieuw. Je gegevens blijven staan. */
async function forceUpdate() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(regs.map((r) => r.unregister()));
    const keys = (await caches?.keys()) ?? [];
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch { /* geen service worker: gewoon herladen */ }
  location.reload();
}

// ---------- start ----------

window.addEventListener('hashchange', render);

(async function init() {
  await db.openDB();
  await loadExercises();
  await render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // Nieuwe versie: de service worker haalt die op de achtergrond op. Zodra hij actief is,
    // bieden we aan om te vernieuwen. Je gegevens blijven gewoon staan.
    const hadController = !!navigator.serviceWorker.controller;
    // Een nieuwe versie is actief: direct herladen, zodat je nooit een mengsel van oude en
    // nieuwe schermen ziet. Je gegevens staan los daarvan in IndexedDB en blijven staan.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register('./sw.js').then((reg) => reg.update()).catch(() => {});
  }
})();
