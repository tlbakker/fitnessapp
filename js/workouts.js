// Vaste workouts: een trainingsvorm (zie schemes.js) plus een selectie oefeningen.
// Workouts zijn deelbaar via een link of bestand; gewichten gaan nooit mee, die rekent
// ieders app zelf uit de eigen geschatte 1RM.
import * as db from './db.js';
import { h, fill, toast, todayISO, fmtDate } from './ui.js';
import { fmt } from './calc.js';
import { BASELINE, BUILTIN_WORKOUTS } from './exercises.js';
import { FORMS, CUSTOM, formById, formFits, normalizeItem, itemLabel, buildTarget, prefillSets, autoKg, packWorkout, encodeWorkout, decodeWorkout } from './schemes.js';

/** De oefeningen van een workout als [{ exerciseId, form, reps }] (form null = geen doel). */
export function templateItems(t) {
  if (!t) return [];
  if (t.items) return t.items.map((i) => normalizeItem(i, t.form));
  return (t.exerciseIds || []).map((exerciseId) => ({ exerciseId, form: null, reps: [] }));
}

/** Items zoals ze opgeslagen worden: alleen een eigen vorm/reps als die afwijkt van de workout. */
function storeItems(items, workoutForm) {
  return items.map((i) => {
    const kg = Array.isArray(i.kg) && i.kg.some((x) => x > 0) ? { kg: i.kg.map((x) => (x > 0 ? x : null)) } : {};
    if (i.form === CUSTOM) return { exerciseId: i.exerciseId, form: CUSTOM, reps: i.reps.filter((r) => r > 0), ...kg };
    if (i.form && i.form !== workoutForm) return { exerciseId: i.exerciseId, form: i.form, ...kg };
    return { exerciseId: i.exerciseId, ...kg };
  });
}

const BUILTINS = [...BUILTIN_WORKOUTS, BASELINE].map((t) => ({ ...t, builtin: true }));

/** Eigen workouts op naam, daarna de standaardworkouts uit de app (incl. nulmeting). */
export async function allTemplates() {
  const own = (await db.getAll('templates')).sort((a, b) => a.name.localeCompare(b.name));
  return [...own, ...BUILTINS];
}

export async function getTemplate(id) {
  if (!id) return null;
  return BUILTINS.find((t) => t.id === id) ?? db.get('templates', id);
}

/** Kopieer een (standaard)workout naar je eigen workouts en open de editor. */
async function copyToOwn(t) {
  const own = await db.getAll('templates');
  let name = t.name;
  for (let n = 2; own.some((x) => x.name === name); n++) name = `${t.name} (${n})`;
  const copy = { id: db.newId(), userId: db.USER_ID, name, form: t.form ?? null, items: storeItems(templateItems(t), t.form), basedOn: t.id, createdAt: new Date().toISOString() };
  await db.put('templates', copy);
  toast('Gekopieerd naar je eigen workouts');
  location.hash = `#/workout/${copy.id}`;
}

// ---------- Overzicht ----------

export async function viewWorkouts(ctx) {
  ctx.setTitle('Workouts');
  const templates = await allTemplates();
  const fileIn = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'hidden',
    onchange: async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        decodeWorkout(text); // eerst controleren
        location.hash = `#/import/${encodeWorkout(JSON.parse(text))}`;
      } catch (err) {
        toast(err.message);
      }
    },
  });
  const own = templates.filter((t) => !t.builtin);
  const builtin = templates.filter((t) => t.builtin && t.id !== BASELINE.id);
  return h('div', { class: 'stack' },
    h('a', { class: 'btn primary', href: '#/oefeningen' }, '+ Nieuwe workout bouwen'),
    h('h2', {}, 'Mijn workouts'),
    own.length ? own.map((t) => workoutRow(t, ctx)) : h('p', { class: 'muted small flush' }, 'Nog geen eigen workouts. Maak er een, of kopieer een standaardworkout hieronder.'),
    h('h2', {}, 'Standaardworkouts'),
    h('p', { class: 'muted small flush' }, 'Deze zitten in de app zelf en krijgt iedereen via updates. Start ze direct, of kopieer er een om aan te passen.'),
    builtin.map((t) => workoutRow(t, ctx)),
    h('button', { class: 'btn ghost', onclick: () => fileIn.click() }, 'Workout importeren uit bestand'),
    fileIn,
    h('p', { class: 'muted small center' }, 'Tip: je kunt ook een gelogde training opslaan als workout, onderaan de training. Een gedeelde link opent vanzelf het importscherm.'),
  );
}

export function workoutRow(t, ctx, { compact = false } = {}) {
  const items = templateItems(t);
  const names = items.map((i) => ctx.ex(i.exerciseId).name.replace(' (Technogym)', ''));
  return h('div', { class: 'card stack tight' },
    h('div', { class: 'row' },
      h('div', { class: 'grow' },
        h('div', { class: 'strong' }, t.name),
        h('div', { class: 'muted small' }, formById(t.form) ? `${formById(t.form).name} · ` : '', `${items.length} ${items.length === 1 ? 'oefening' : 'oefeningen'}`, compact ? '' : ` · ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' …' : ''}`),
        !compact && t.description ? h('div', { class: 'muted small' }, t.description) : null,
      ),
      t.builtin ? h('button', { class: 'icon', 'aria-label': `${t.name} kopiëren naar mijn workouts`, title: 'Kopiëren om aan te passen', onclick: () => copyToOwn(t) }, '📄') : null,
      t.builtin ? null : h('button', { class: 'icon', 'aria-label': `${t.name} delen`, onclick: () => openShare(t, ctx) }, '📤'),
      t.builtin ? null : h('a', { class: 'icon', href: `#/workout/${t.id}`, 'aria-label': `${t.name} bewerken` }, '✏️'),
    ),
    h('div', { class: 'row' },
      h('button', { class: 'btn small grow', onclick: () => ctx.startSession(t) }, 'Start'),
      compact ? null : h('button', { class: 'btn small ghost', onclick: () => ctx.openPlanSheet(null, { templateId: t.id }) }, 'Inplannen'),
    ),
  );
}

// ---------- Bouwen en bewerken ----------
//
// Een workout bouw je in twee stappen: kies eerst een trainingsvorm als lege huls, voeg dan
// oefeningen toe. Elke oefening krijgt meteen de reps van de vorm en het gewicht dat daarbij
// hoort volgens je (geschatte) 1RM. Reps en gewicht kun je per set aanpassen.

const DRAFT_KEY = 'workoutDraft';

/** Werkversie van een workout: items met form null volgen de vorm van de workout. */
function workingItems(t) {
  return (t.items || []).map((i) => {
    const n = normalizeItem(i, null);
    return { ...n, form: n.form === t.form ? null : n.form, kg: n.kg ? [...n.kg] : [] };
  });
}

export async function loadDraft() {
  const d = await db.get('meta', DRAFT_KEY);
  return { name: d?.name ?? '', form: formById(d?.form) ? d.form : 'pyramid-3', items: Array.isArray(d?.items) ? d.items : [] };
}

export async function saveDraft(state) {
  await db.put('meta', { key: DRAFT_KEY, name: state.name, form: state.form, items: state.items });
}

export async function addToDraft(exerciseId) {
  const d = await loadDraft();
  d.items.push({ exerciseId, form: null, reps: [], kg: [] });
  await saveDraft(d);
  return d;
}

/**
 * De bouwer zelf. state: { name, form, items } (werk-items). Geeft { node, draw } terug.
 * opts.onChange wordt na elke wijziging aangeroepen (bijv. om een concept te bewaren).
 */
export async function workoutBuilder(state, ctx, { onChange = () => {}, emptyHint = 'Nog geen oefeningen. Voeg er een toe: hij krijgt meteen de reps en gewichten van de gekozen vorm.' } = {}) {
  const oneRM = await ctx.oneRMs();
  const isCardio = (exId) => ctx.ex(exId).metric === 'cardio';
  const isTime = (exId) => ['time', 'cardio'].includes(ctx.ex(exId).metric);
  const changed = () => onChange(state);
  const list = h('div', { class: 'stack tight' });
  const formInfo = h('p', { class: 'muted small flush' });

  const formSel = h('select', {
    'aria-label': 'Trainingsvorm',
    onchange: (e) => {
      state.form = e.target.value;
      // Oefeningen die de vorm volgen krijgen de nieuwe reps en automatische gewichten
      for (const it of state.items) if (!it.form) it.kg = [];
      drawForm();
      draw();
      changed();
    },
  },
    h('optgroup', { label: 'Kracht' }, FORMS.filter((f) => !f.cardio).map((f) => h('option', { value: f.id, selected: state.form === f.id }, `${f.name} · ${itemLabel({ form: f.id }).replace(`${f.name} `, '').replace(/^\(|\)$/g, '')}`))),
    h('optgroup', { label: 'Conditie' }, FORMS.filter((f) => f.cardio).map((f) => h('option', { value: f.id, selected: state.form === f.id }, f.name))),
  );
  const drawForm = () => { formInfo.textContent = formById(state.form)?.description ?? ''; };

  function itemFormSelect(item) {
    const cardio = isCardio(item.exerciseId);
    const wf = formById(state.form);
    return h('select', {
      'aria-label': 'Vorm voor deze oefening',
      onchange: (e) => {
        const v = e.target.value;
        item.form = v || null;
        item.kg = [];
        if (v === CUSTOM && !item.reps.length) {
          const base = formById(state.form)?.build();
          item.reps = base?.sets?.length ? base.sets.map((x) => x.reps || x.load || 10) : [10, 10, 10];
        }
        draw();
        changed();
      },
    },
      h('option', { value: '', selected: !item.form }, wf && formFits(wf.id, cardio) ? `Vorm van de workout (${wf.name})` : 'Geen doel (vrij loggen)'),
      FORMS.filter((f) => formFits(f.id, cardio)).map((f) => h('option', { value: f.id, selected: item.form === f.id }, f.name)),
      cardio ? null : h('option', { value: CUSTOM, selected: item.form === CUSTOM }, 'Eigen reps per set'),
    );
  }

  /** Set-tabel met reps en gewicht, vooringevuld uit de vorm en je 1RM. */
  function setTable(item, target, rm) {
    const time = isTime(item.exerciseId);
    const step = rm?.source === 'profile' ? 2.5 : 0.5;
    const rows = prefillSets(target, time ? null : rm?.e1rm, step);
    // Reps aanpassen maakt er "eigen reps per set" van; de gewichten blijven automatisch tenzij je ze zelf zet.
    const toCustom = () => {
      if (item.form === CUSTOM) return;
      item.form = CUSTOM;
      item.reps = rows.map((r) => r.reps || r.load || 10);
    };
    const kgIn = (r, j) =>
      h('input', {
        type: 'number', inputmode: 'decimal', step: 'any', min: 0,
        value: r.own ? r.kg : r.auto ?? '',
        placeholder: time ? '–' : 'kg',
        class: r.own ? 'own' : '',
        'aria-label': `Set ${j + 1} gewicht`,
        onfocus: (e) => e.target.select(),
        onchange: (e) => {
          const v = Number(e.target.value);
          item.kg = rows.map((x, k) => (k === j ? (v > 0 && v !== x.auto ? v : null) : item.kg?.[k] ?? null));
          draw();
          changed();
        },
      });
    return h('table', { class: 'sets plan' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Set'), h('th', {}, time ? 'sec' : 'reps'), h('th', {}, time ? '' : 'kg'))),
      h('tbody', {},
        rows.map((r, j) =>
          h('tr', {},
            h('td', { class: 'muted' }, String(j + 1)),
            h('td', {}, h('input', {
              type: r.amrap ? 'text' : 'number', inputmode: 'numeric', min: 1, step: 1,
              value: r.amrap ? (r.reps ? `${r.reps}+` : 'max') : r.reps ?? '',
              'aria-label': `Set ${j + 1} reps`,
              onfocus: (e) => e.target.select(),
              onchange: (e) => {
                toCustom();
                item.reps[j] = Math.max(1, parseInt(e.target.value, 10) || item.reps[j] || 10);
                draw();
                changed();
              },
            })),
            h('td', {}, time ? null : kgIn(r, j)),
          ),
        ),
      ),
    );
  }

  function itemBody(item) {
    const cardio = isCardio(item.exerciseId);
    const target = buildTarget(item, state.form, { cardio, rng: () => 0.5 });
    const f = formById(target?.form);
    const rm = isTime(item.exerciseId) ? null : oneRM(item.exerciseId);
    const rmNote = isTime(item.exerciseId)
      ? null
      : rm
        ? h('div', { class: 'muted small' }, `Gewicht uit je 1RM ≈ ${fmt(rm.e1rm)} kg (${rm.source === 'profile' ? 'geschat uit je profiel' : `training van ${fmtDate(rm.date, { day: 'numeric', month: 'short' })}`}). Automatische gewichten rekent de app bij elke training opnieuw uit je nieuwste 1RM; een gewicht dat je zelf invult (oranje rand) blijft staan.`)
        : h('div', { class: 'muted small' }, 'Nog geen 1RM bekend: vul zelf een gewicht in, of laat het leeg en kies het tijdens de training.');
    if (!target) return [h('div', { class: 'muted small' }, 'Geen doel: vrij loggen.')];
    if (target.cardio) return [h('div', { class: 'small' }, `${target.cardio.blocks.join(' · ')} (${target.cardio.minutes} min)`)];
    if (f?.random) {
      return [h('div', { class: 'small' }, `${f.description}`), h('div', { class: 'muted small' }, 'De reps en gewichten worden bij de start van elke training bepaald.')];
    }
    if (target.total) {
      const kg = autoKg({ load: target.load }, rm?.e1rm, rm?.source === 'profile' ? 2.5 : 0.5);
      return [h('div', { class: 'small' }, `${target.total} reps totaal met je ${target.load}RM${kg ? `: ≈ ${fmt(kg)} kg` : ''}`), rmNote];
    }
    return [
      setTable(item, target, rm),
      h('div', { class: 'row set-target-btns' },
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => {
          if (item.form !== CUSTOM) { item.form = CUSTOM; item.reps = target.sets.map((x) => x.reps || x.load || 10); }
          item.reps.push(item.reps[item.reps.length - 1] || 10);
          draw(); changed();
        } }, '+ Set'),
        target.sets.length > 1 ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => {
          if (item.form !== CUSTOM) { item.form = CUSTOM; item.reps = target.sets.map((x) => x.reps || x.load || 10); }
          item.reps.pop();
          item.kg = (item.kg || []).slice(0, item.reps.length);
          draw(); changed();
        } }, '− Set') : null,
        item.kg?.some((x) => x) ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => { item.kg = []; draw(); changed(); } }, 'Gewichten automatisch') : null,
      ),
      rmNote,
    ];
  }

  function draw() {
    fill(list,
      state.items.map((item, i) =>
        h('div', { class: 'card workout-item stack tight' },
          h('div', { class: 'row' },
            h('div', { class: 'grow strong' }, ctx.ex(item.exerciseId).name),
            h('button', { class: 'icon', type: 'button', 'aria-label': 'Omhoog', disabled: i === 0, onclick: () => { state.items.splice(i - 1, 0, state.items.splice(i, 1)[0]); draw(); changed(); } }, '↑'),
            h('button', { class: 'icon', type: 'button', 'aria-label': 'Omlaag', disabled: i === state.items.length - 1, onclick: () => { state.items.splice(i + 1, 0, state.items.splice(i, 1)[0]); draw(); changed(); } }, '↓'),
            h('button', { class: 'icon', type: 'button', 'aria-label': 'Verwijderen', onclick: () => { state.items.splice(i, 1); draw(); changed(); } }, '✕'),
          ),
          itemFormSelect(item),
          itemBody(item),
        ),
      ),
      state.items.length ? null : h('p', { class: 'muted center small' }, emptyHint),
    );
  }
  drawForm();
  draw();

  const nameIn = h('input', { type: 'text', value: state.name, placeholder: 'Bijv. Benen piramide, Push A', oninput: (e) => { state.name = e.target.value; changed(); } });
  const node = h('div', { class: 'stack builder' },
    h('label', {}, h('span', { class: 'muted small' }, '1. Trainingsvorm'), formSel),
    formInfo,
    h('div', { class: 'muted small' }, '2. Oefeningen'),
    list,
    h('button', { class: 'btn', type: 'button', onclick: () => ctx.openPicker((exId) => { state.items.push({ exerciseId: exId, form: null, reps: [], kg: [] }); draw(); changed(); }) }, '+ Oefening toevoegen'),
    h('label', {}, h('span', { class: 'muted small' }, '3. Naam'), nameIn),
  );
  return { node, draw, nameIn };
}

/** Controleer en bewaar een workout uit de bouwer. Geeft de opgeslagen workout, of null. */
async function saveFromBuilder(state, base) {
  const name = state.name.trim();
  if (!name) { toast('Geef de workout een naam.'); return null; }
  if (!state.items.length) { toast('Voeg minstens één oefening toe.'); return null; }
  const t = {
    ...(base || { id: db.newId(), userId: db.USER_ID, createdAt: new Date().toISOString() }),
    name,
    form: state.form,
    items: storeItems(state.items, state.form),
    updatedAt: new Date().toISOString(),
  };
  await db.put('templates', t);
  return t;
}

/** Bouwer als kaart bovenaan het tabblad Oefeningen, met een bewaard concept. */
export async function builderCard(ctx) {
  const state = await loadDraft();
  const b = await workoutBuilder(state, ctx, {
    onChange: () => saveDraft(state),
    emptyHint: 'Kies hierboven een vorm en voeg oefeningen toe, hier of met ＋ in de lijst hieronder.',
  });
  const finish = async (plan) => {
    const t = await saveFromBuilder(state, null);
    if (!t) return;
    await db.del('meta', DRAFT_KEY);
    toast(`Workout "${t.name}" opgeslagen`);
    if (plan) ctx.openPlanSheet(null, { templateId: t.id, onDone: () => ctx.render() });
    else ctx.render();
  };
  return h('section', { class: 'card stack', id: 'builder' },
    h('div', { class: 'row' },
      h('h2', { class: 'grow flush' }, 'Workout bouwen'),
      state.items.length || state.name
        ? h('button', { class: 'btn small ghost', onclick: async () => { if (!confirm('Concept leegmaken?')) return; await db.del('meta', DRAFT_KEY); ctx.render(); } }, 'Leegmaken')
        : null,
    ),
    b.node,
    h('div', { class: 'row' },
      h('button', { class: 'btn grow', onclick: () => finish(false) }, 'Opslaan'),
      h('button', { class: 'btn primary grow', onclick: () => finish(true) }, 'Opslaan en inplannen'),
    ),
  );
}

/** Een bestaande workout bewerken, met dezelfde bouwer. */
export async function viewWorkoutEdit(id, ctx) {
  if (id === 'nieuw') {
    location.hash = '#/oefeningen';
    return h('div');
  }
  const existing = await db.get('templates', id);
  if (!existing) {
    location.hash = '#/workouts';
    return h('div');
  }
  ctx.setTitle('Workout bewerken');
  const state = { name: existing.name, form: existing.form ?? 'straight-3', items: workingItems(existing) };
  const b = await workoutBuilder(state, ctx);
  const save = async (plan) => {
    const t = await saveFromBuilder(state, existing);
    if (!t) return;
    toast('Workout opgeslagen');
    if (plan) ctx.openPlanSheet(null, { templateId: t.id, onDone: () => (location.hash = '#/agenda') });
    else location.hash = '#/workouts';
  };
  return h('div', { class: 'stack' },
    h('div', { class: 'card' }, b.node),
    h('div', { class: 'row' },
      h('button', { class: 'btn grow', onclick: () => save(false) }, 'Opslaan'),
      h('button', { class: 'btn primary grow', onclick: () => save(true) }, 'Opslaan en inplannen'),
    ),
    h('button', {
      class: 'btn danger ghost',
      onclick: async () => {
        if (!confirm(`Workout "${existing.name}" verwijderen? Gelogde trainingen blijven staan.`)) return;
        await db.del('templates', existing.id);
        location.hash = '#/workouts';
      },
    }, 'Workout verwijderen'),
  );
}

/** Sla een (gelogde) training op als nieuwe workout: de reps per set worden het doel. */
export function saveSessionAsWorkout(session, sessionSets, ctx) {
  const items = session.exerciseIds.map((exerciseId) => {
    const done = sessionSets.filter((s) => s.exerciseId === exerciseId && s.reps).sort((a, b) => a.idx - b.idx);
    const target = session.targets?.[exerciseId];
    if (ctx.ex(exerciseId).metric === 'cardio') return { exerciseId, form: target?.form ?? null, reps: [] };
    if (done.length) return { exerciseId, form: CUSTOM, reps: done.map((s) => Number(s.reps)) };
    if (target?.form && target.form !== CUSTOM) return { exerciseId, form: target.form, reps: [] };
    return { exerciseId, form: target?.sets?.length ? CUSTOM : null, reps: target?.sets?.map((x) => x.reps).filter(Boolean) ?? [] };
  });
  const nameIn = h('input', { type: 'text', placeholder: 'Naam van de workout' });
  const close = () => overlay.remove();
  const overlay = h('div', { class: 'overlay' },
    h('div', { class: 'sheet short' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Opslaan als workout'), h('button', { class: 'icon', onclick: close, 'aria-label': 'Sluiten' }, '✕')),
      h('form', {
        class: 'stack',
        onsubmit: async (e) => {
          e.preventDefault();
          const name = nameIn.value.trim();
          if (!name) return;
          await db.put('templates', { id: db.newId(), userId: db.USER_ID, name, form: null, items: storeItems(items, null), createdAt: new Date().toISOString() });
          close();
          toast(`Workout "${name}" opgeslagen`);
        },
      },
        nameIn,
        h('p', { class: 'muted small flush' }, items.map((i) => { const l = itemLabel(i, null, ctx.ex(i.exerciseId).metric === 'cardio'); return `${ctx.ex(i.exerciseId).name}${l ? ` (${l})` : ''}`; }).join(', ')),
        h('button', { class: 'btn primary', type: 'submit' }, 'Opslaan'),
      ),
    ),
  );
  document.body.append(overlay);
  nameIn.focus();
}

// ---------- Delen ----------

async function openShare(t, ctx) {
  const custom = await db.getAll('exercises');
  const pack = packWorkout(t, custom);
  const url = `${location.origin}${location.pathname}#/import/${encodeWorkout(pack)}`;
  const text = `Workout "${t.name}" voor de fitnessapp. Open de link om hem te importeren; de gewichten rekent de app uit je eigen 1RM.`;
  const close = () => overlay.remove();
  const overlay = h('div', { class: 'overlay' },
    h('div', { class: 'sheet short' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, `"${t.name}" delen`), h('button', { class: 'icon', onclick: close, 'aria-label': 'Sluiten' }, '✕')),
      h('div', { class: 'stack' },
        h('p', { class: 'muted small flush' }, 'Alleen de oefeningen en het rep-schema worden gedeeld, geen gewichten of trainingen.'),
        navigator.share
          ? h('button', {
              class: 'btn primary',
              onclick: async () => {
                try {
                  await navigator.share({ title: t.name, text, url });
                  close();
                } catch { /* geannuleerd */ }
              },
            }, 'Deel link (WhatsApp e.d.)')
          : null,
        h('button', {
          class: navigator.share ? 'btn' : 'btn primary',
          onclick: async () => {
            try {
              await navigator.clipboard.writeText(url);
              toast('Link gekopieerd');
            } catch {
              prompt('Kopieer deze link:', url);
            }
          },
        }, 'Kopieer link'),
        h('button', {
          class: 'btn ghost',
          onclick: () => {
            const blob = new Blob([JSON.stringify(pack, null, 1)], { type: 'application/json' });
            const safe = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workout';
            const a = h('a', { href: URL.createObjectURL(blob), download: `workout-${safe}.json` });
            document.body.append(a);
            a.click();
            a.remove();
          },
        }, 'Download als bestand'),
      ),
    ),
  );
  document.body.append(overlay);
}

/** Importscherm voor een gedeelde link (#/import/<code>). */
export async function viewImport(code, ctx) {
  ctx.setTitle('Workout importeren');
  let data;
  try {
    data = decodeWorkout(code);
  } catch (err) {
    return h('div', { class: 'card' }, h('p', {}, err.message), h('a', { class: 'btn', href: '#/workouts' }, 'Naar workouts'));
  }
  const existingNames = new Set((await db.getAll('templates')).map((t) => t.name));
  let name = data.name;
  for (let n = 2; existingNames.has(name); n++) name = `${data.name} (${n})`;
  const nameIn = h('input', { type: 'text', value: name });
  const ownCustom = new Set((await db.getAll('exercises')).map((e) => e.id));
  const exName = (id) => data.custom.find((c) => c.id === id)?.name ?? ctx.ex(id).name;

  return h('div', { class: 'stack' },
    h('div', { class: 'card stack tight' },
      h('p', { class: 'muted small flush' }, 'Iemand heeft een workout met je gedeeld. De gewichten rekent jouw app uit jouw eigen geschatte 1RM; doe eventueel eerst de nulmeting.'),
      h('label', {}, h('span', { class: 'muted small' }, 'Naam'), nameIn),
      formById(data.form) ? h('div', { class: 'small' }, h('span', { class: 'muted' }, 'Vorm: '), formById(data.form).name) : null,
    ),
    h('div', { class: 'card' },
      h('table', { class: 'data' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Oefening'), h('th', { class: 'num' }, 'Doel'))),
        h('tbody', {}, data.items.map((i) => h('tr', {}, h('td', {}, exName(i.exerciseId)), h('td', { class: 'num' }, itemLabel(i, data.form, (data.custom.find((c) => c.id === i.exerciseId) ?? ctx.ex(i.exerciseId)).metric === 'cardio') || '–')))),
      ),
    ),
    h('button', {
      class: 'btn primary',
      onclick: async () => {
        for (const c of data.custom) {
          if (!ownCustom.has(c.id)) await db.put('exercises', { ...c, userId: db.USER_ID, secondary: [], aka: '', builtin: false });
        }
        await ctx.reloadExercises();
        const t = {
          id: db.newId(),
          userId: db.USER_ID,
          name: nameIn.value.trim() || data.name,
          form: data.form,
          items: data.items,
          createdAt: new Date().toISOString(),
          importedAt: todayISO(),
        };
        await db.put('templates', t);
        toast('Workout geïmporteerd');
        location.hash = `#/workout/${t.id}`;
      },
    }, 'Importeren'),
    h('a', { class: 'btn ghost', href: '#/workouts' }, 'Annuleren'),
  );
}
