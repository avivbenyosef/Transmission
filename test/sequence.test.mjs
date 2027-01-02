import test from 'node:test';
import assert from 'node:assert/strict';
import { createMachine, SEQUENCE_DEFAULTS } from '../public/sequence.js';

const teleport = { vanishMs: 40, appearMs: 30 };
const fade = { vanishMs: 80, appearMs: 60 };
const exits = { foreheadTouch: teleport, palm: fade };
const setup = (options) => createMachine({
  exits, holdMs: 100, dropoutMs: 30, goneMs: 50, doneMs: 90, ...options,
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
