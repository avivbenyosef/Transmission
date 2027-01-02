import test from 'node:test';
import assert from 'node:assert/strict';
import { createMachine, SEQUENCE_DEFAULTS } from '../public/sequence.js';
import { teleport as teleportEffect } from '../public/effects/teleport.js';
import { abduction } from '../public/effects/abduction.js';

const teleport = { vanishMs: 40, appearMs: 30 };
const fade = { vanishMs: 80, appearMs: 60 };
const exits = { foreheadTouch: teleport, palm: fade };
const setup = (options) => createMachine({
  exits, holdMs: 100, dropoutMs: 30, goneMs: 50, doneMs: 90, ...options,
});

test('teleport retains the original hold, exit, empty room and return timings', () => {
  const machine = createMachine({ exits: { foreheadTouch: teleportEffect } });
  machine.step(0, 'foreheadTouch');
  assert.equal(machine.step(599, 'foreheadTouch').state, 'HOLDING');
  assert.deepEqual(machine.step(600, 'foreheadTouch').events, ['vanish']);
  assert.equal(machine.step(810, null).progress, 0.5);
  assert.deepEqual(machine.step(1020, null).events, ['gone']);
  assert.deepEqual(machine.step(2119, null).events, []);
  assert.deepEqual(machine.step(2120, null).events, ['hangup']);
  assert.deepEqual(machine.step(6120, null).events, ['appear']);
  assert.equal(machine.step(6300, null).progress, 0.5);
  assert.deepEqual(machine.step(6480, null).events, ['appeared']);
});

test('a held gesture emits each lifecycle event once, including hangup', () => {
  const machine = setup();
  const events = [];
  for (let now = 0; now <= 500; now += 5) {
    events.push(...machine.step(now, 'foreheadTouch').events);
  }
  assert.deepEqual(events, ['vanish', 'gone', 'hangup', 'appear', 'appeared']);
  assert.equal(machine.state, 'IDLE');
});

test('only a matching frame can complete the hold, including after a short dropout', () => {
  const machine = setup();
  machine.step(0, 'foreheadTouch');
  machine.step(85, 'foreheadTouch');
  const missing = machine.step(100, null);
  assert.equal(missing.state, 'HOLDING');
  assert.equal(missing.progress, 1);
  assert.deepEqual(missing.events, []);
  assert.deepEqual(machine.step(115, 'foreheadTouch').events, ['vanish']);
});

test('a short touch cancels after the dropout window', () => {
  const machine = setup();
  machine.step(0, 'foreheadTouch');
  const cancelled = machine.step(31, null);
  assert.equal(cancelled.state, 'IDLE');
  assert.deepEqual(cancelled.events, []);
  assert.equal(machine.step(100, 'foreheadTouch').elapsed, 0);
});

test('a missing frame outside the dropout window restarts the hold', () => {
  const machine = setup();
  machine.step(0, 'foreheadTouch');
  machine.step(85, 'foreheadTouch');
  machine.step(100, null);
  assert.equal(machine.step(116, null).state, 'IDLE');
  const recovered = machine.step(117, 'foreheadTouch');
  assert.equal(recovered.state, 'HOLDING');
  assert.equal(recovered.progress, 0);
  assert.deepEqual(recovered.events, []);
  assert.deepEqual(machine.step(217, 'foreheadTouch').events, ['vanish']);
});

test('switching gesture IDs starts a fresh hold and locks its effect through return', () => {
  const machine = setup();
  machine.step(0, 'foreheadTouch');
  assert.equal(machine.effect, teleport);
  const switched = machine.step(100, 'palm');
  assert.equal(switched.state, 'HOLDING');
  assert.equal(switched.elapsed, 0);
  assert.deepEqual(switched.events, []);
  assert.equal(machine.effect, fade);

  assert.deepEqual(machine.step(200, 'palm').events, ['vanish']);
  assert.equal(machine.duration('VANISHING'), 80);
  assert.equal(machine.step(240, 'foreheadTouch').progress, 0.5);
  assert.deepEqual(machine.step(280, 'foreheadTouch').events, ['gone']);
  assert.deepEqual(machine.step(330, null).events, ['hangup']);
  assert.equal(machine.effect, fade);
  assert.deepEqual(machine.step(420, 'foreheadTouch').events, ['appear']);
  assert.equal(machine.duration('APPEARING'), 60);
  assert.equal(machine.step(450, null).progress, 0.5);
  assert.equal(machine.effect, fade);
  assert.deepEqual(machine.step(480, null).events, ['appeared']);

  // The effect states don't observe real tracking input, so the nulls above
  // can't count as a release. Switching IDs must not bypass that guard either.
  assert.equal(machine.step(500, 'foreheadTouch').state, 'IDLE');
  assert.equal(machine.step(510, 'palm').state, 'IDLE');
  machine.step(520, null);
  assert.equal(machine.step(530, 'foreheadTouch').state, 'HOLDING');
  assert.equal(machine.effect, teleport);
  assert.deepEqual(machine.step(630, 'foreheadTouch').events, ['vanish']);
});

test('changing the active exit clears a hold but never interrupts a running exit', () => {
  const machine = setup();
  machine.step(0, 'palm');
  machine.cancelHold();
  assert.equal(machine.state, 'IDLE');
  assert.equal(machine.step(100, 'palm').progress, 0);
  assert.deepEqual(machine.step(200, 'palm').events, ['vanish']);
  machine.cancelHold();
  assert.equal(machine.state, 'VANISHING');
  assert.equal(machine.effect, fade);
});

test('unknown gesture IDs do not start a hold when exits are configured', () => {
  const machine = setup();
  assert.equal(machine.step(0, 'unknown').state, 'IDLE');
  assert.equal(machine.step(100, 'toString').state, 'IDLE');
});

test('disarming cancels a hold; manual preview still works and uses the first exit', () => {
  const machine = setup();
  machine.step(0, 'palm');
  machine.setArmed(false);
  assert.equal(machine.state, 'IDLE');
  assert.equal(machine.step(100, 'palm').state, 'IDLE');
  assert.equal(machine.trigger(110), true);
  assert.equal(machine.effect, teleport);
  assert.equal(machine.trigger(111), false);
  assert.deepEqual(machine.step(120, null).events, ['vanish']);
  assert.equal(machine.state, 'VANISHING');
});

test('a named preview chooses the requested exit and cannot replace an active one', () => {
  const machine = createMachine({ exits: { foreheadTouch: teleportEffect, handsRaised: abduction } });
  machine.step(0, 'foreheadTouch');
  assert.equal(machine.trigger(10, 'unknown'), false);
  assert.equal(machine.trigger(20, 'handsRaised'), true);
  assert.equal(machine.trigger(25, 'foreheadTouch'), false);
  assert.equal(machine.effect, abduction);
  assert.deepEqual(machine.step(30, null).events, ['vanish']);
  assert.equal(machine.step(20 + abduction.vanishMs / 2, null).progress, 0.5);
  assert.deepEqual(machine.step(20 + abduction.vanishMs, null).events, ['gone']);
  const back = 30 + abduction.vanishMs;
  assert.equal(machine.reset(back), true);
  assert.equal(machine.effect, abduction);
  assert.deepEqual(machine.step(back, null).events, ['appear']);
  assert.deepEqual(machine.step(back + abduction.appearMs, null).events, ['appeared']);
  assert.equal(machine.effect, teleportEffect);
});

test('manual trigger during a hold keeps the already selected effect', () => {
  const machine = setup();
  machine.step(0, 'palm');
  assert.equal(machine.trigger(20), true);
  assert.equal(machine.effect, fade);
  assert.deepEqual(machine.step(21, 'foreheadTouch').events, ['vanish']);
  assert.equal(machine.duration('VANISHING'), fade.vanishMs);
});

test('options can override effect timings live', () => {
  const machine = setup();
  assert.equal(machine.step(0, 'foreheadTouch').state, 'HOLDING');
  assert.equal(machine.effect, teleport);
  assert.equal(machine.step(50, 'foreheadTouch').progress, 0.5);
  machine.options.holdMs = 50;
  assert.deepEqual(machine.step(50, 'foreheadTouch').events, ['vanish']);
  machine.options.vanishMs = 120;
  assert.equal(machine.duration('VANISHING'), 120);
  assert.equal(machine.step(110, null).progress, 0.5);
  assert.deepEqual(machine.step(170, null).events, ['gone']);
  assert.equal(machine.reset(180), true);
  machine.options.appearMs = 0;
  assert.equal(machine.duration('APPEARING'), 0);
  assert.deepEqual(machine.step(180, null).events, ['appear', 'appeared']);
  delete machine.options.appearMs;
  assert.equal(machine.duration('APPEARING'), teleport.appearMs);
});

test('reset before hangup cancels the remaining sequence from VANISHING or GONE', () => {
  for (const phase of ['VANISHING', 'GONE']) {
    const machine = setup();
    assert.equal(machine.reset(0), false);
    machine.step(0, 'palm');
    assert.equal(machine.reset(1), false);
    assert.deepEqual(machine.step(100, 'palm').events, ['vanish']);
    if (phase === 'GONE') assert.deepEqual(machine.step(180, null).events, ['gone']);
    assert.equal(machine.state, phase);

    assert.equal(machine.reset(181), true);
    assert.equal(machine.reset(182), false);
    assert.equal(machine.effect, fade);
    assert.deepEqual(machine.step(182, 'foreheadTouch').events, ['appear']);
    assert.deepEqual(machine.step(240, null).events, []);
    assert.deepEqual(machine.step(241, null).events, ['appeared']);
    assert.deepEqual(machine.step(1000, null).events, []);
    assert.equal(machine.state, 'IDLE');
  }
});

test('reset from DONE returns without another hangup, even when steps are sparse', () => {
  const machine = createMachine({ exits, vanishMs: 100, goneMs: 100, appearMs: 100 });
  assert.equal(machine.options.doneMs, SEQUENCE_DEFAULTS.doneMs);
  assert.equal(machine.trigger(0), true);
  assert.deepEqual(machine.step(1000, null).events, ['vanish', 'gone']);
  assert.deepEqual(machine.step(2000, null).events, ['hangup']);
  assert.deepEqual(machine.step(3000, null).events, []);
  assert.equal(machine.reset(3001), true);
  assert.deepEqual(machine.step(4000, null).events, ['appear', 'appeared']);
  assert.deepEqual(machine.step(5000, null).events, []);
  assert.equal(machine.state, 'IDLE');
});
