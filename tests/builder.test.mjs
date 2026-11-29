import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTarget, prefillSets, autoKg, normalizeItem, packWorkout, CUSTOM } from '../js/schemes.js';
import { planDates, weekdayOf } from '../js/planning.js';
import { weightForReps, roundTo } from '../js/calc.js';

test('Piramide 3 + 1RM 100 kg: 8-15-8 reps met bijpassend gewicht', () => {
  const t = buildTarget({ exerciseId: 'back-squat' }, 'pyramid-3');
  const rows = prefillSets(t, 100);
  assert.deepEqual(rows.map((r) => r.reps), [8, 15, 8]);
  assert.deepEqual(rows.map((r) => r.kg), [roundTo(weightForReps(100, 8)), roundTo(weightForReps(100, 15)), roundTo(weightForReps(100, 8))]);
  assert.ok(rows[0].kg > rows[1].kg);
});

test('zonder 1RM blijft het gewicht leeg', () => {
  const rows = prefillSets(buildTarget({ exerciseId: 'x' }, 'pyramid-3'), null);
  assert.deepEqual(rows.map((r) => r.kg), [null, null, null]);
});

test('eigen gewicht per set gaat voor het automatische gewicht', () => {
  const t = buildTarget({ exerciseId: 'back-squat', kg: [null, 50, null] }, 'pyramid-3');
  const rows = prefillSets(t, 100);
  assert.equal(rows[1].kg, 50);
  assert.equal(rows[1].own, true);
  assert.equal(rows[0].own, false);
  assert.equal(t.sets[1].kg, 50);
});

test('drop set rekent met pct', () => {
  const rows = prefillSets(buildTarget({ exerciseId: 'a' }, 'drop-set'), 100, 0.5);
  assert.equal(rows[1].kg, roundTo(weightForReps(100, 10) * 0.8, 0.5));
  assert.equal(rows[1].amrap, true);
});

test('autoKg rondt af op de stap', () => {
  assert.equal(autoKg({ reps: 15 }, 80, 2.5) % 2.5, 0);
});

test('gewichten gaan nooit mee bij delen', () => {
  const pack = packWorkout({ name: 'A', form: 'pyramid-3', items: [{ exerciseId: 'back-squat', kg: [90, null, 90] }, { exerciseId: 'b', form: CUSTOM, reps: [5, 5], kg: [100, 100] }] });
  assert.ok(!JSON.stringify(pack).includes('90'));
  assert.ok(!JSON.stringify(pack).includes('kg'));
});

test('normalizeItem bewaart kg alleen als er iets staat', () => {
  assert.equal(normalizeItem({ exerciseId: 'a', kg: [null, 0] }, 'pyramid-3').kg, undefined);
  assert.deepEqual(normalizeItem({ exerciseId: 'a', kg: [null, 60] }, 'pyramid-3').kg, [null, 60]);
  assert.equal(normalizeItem({ exerciseId: 'a', kg: [60] }, 'intervals', true).kg, undefined);
});

test('planDates: ma en do, 3 weken vanaf woensdag', () => {
  // 2026-12-02 is een woensdag
  assert.equal(weekdayOf('2026-12-02'), 2);
  assert.deepEqual(planDates('2026-12-02', [0, 3], 3), ['2026-12-03', '2026-12-07', '2026-12-10', '2026-12-14', '2026-12-17', '2026-12-21']);
});

test('planDates: geen dagen of weken geeft niets', () => {
  assert.deepEqual(planDates('2026-12-02', [], 4), []);
  assert.deepEqual(planDates('2026-12-02', [1], 0), []);
});
