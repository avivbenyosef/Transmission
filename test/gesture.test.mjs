import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HAND,
  FACE,
  evaluateGesture,
  createMachine,
  straightness,
} from '../public/gesture.js';

const ASPECT = 16 / 9;

// A face looking at the camera. Eye span is 0.09 of the frame height in true units.
function makeFace({ cx = 0.5, cy = 0.5, span = 0.09, tilt = 0 } = {}) {
  const face = Array.from({ length: 478 }, () => ({ x: cx, y: cy }));
  const place = (index, u, v) => {
    // u runs along the eye line, v runs down the face. Both in eye-span units.
    const dx = (u * Math.cos(tilt) - v * Math.sin(tilt)) * span;
    const dy = (u * Math.sin(tilt) + v * Math.cos(tilt)) * span;
    face[index] = { x: cx + dx / ASPECT, y: cy + dy };
  };
  place(FACE.EYE_A, -0.5, 0);
  place(FACE.EYE_B, 0.5, 0);
  place(FACE.BROW_MID, 0, -0.2);
  place(FACE.FOREHEAD_MID, 0, -0.5);
  place(FACE.FOREHEAD_TOP, 0, -0.8);
  return { face, place: (u, v) => {
    const dx = (u * Math.cos(tilt) - v * Math.sin(tilt)) * span;
    const dy = (u * Math.sin(tilt) + v * Math.cos(tilt)) * span;
    return { x: cx + dx / ASPECT, y: cy + dy };
  } };
}

// Builds a hand from fingertip targets given in face units (u, v).
// Each finger is a straight or curled chain that ends at its tip.
function makeHand(at, fingers) {
  const hand = Array.from({ length: 21 }, () => at(1.6, 0.9));
  hand[HAND.WRIST] = at(1.9, 1.2);
  for (const [name, spec] of Object.entries(fingers)) {
    const [mcp, pip, dip, tip] = HAND[name];
    const { tip: t, base: b, curled } = spec;
    hand[mcp] = at(b[0], b[1]);
    hand[tip] = at(t[0], t[1]);
    if (curled) {
      // Knuckles stick out, tip folds back near the base.
      const out = [b[0] - 0.45, b[1] - 0.3];
      hand[pip] = at(out[0], out[1]);
      hand[dip] = at(out[0] + 0.05, out[1] + 0.3);
    } else {
      hand[pip] = at(b[0] + (t[0] - b[0]) / 3, b[1] + (t[1] - b[1]) / 3);
      hand[dip] = at(b[0] + ((t[0] - b[0]) * 2) / 3, b[1] + ((t[1] - b[1]) * 2) / 3);
    }
  }
  return hand;
}

const twoFingers = (at, target = [0, -0.5]) =>
  makeHand(at, {
    INDEX: { base: [0.95, 0.15], tip: [target[0] + 0.02, target[1] - 0.06] },
    MIDDLE: { base: [1.0, 0.3], tip: [target[0] + 0.05, target[1] + 0.08] },
    RING: { base: [1.05, 0.5], tip: [0.95, 0.55], curled: true },
    PINKY: { base: [1.1, 0.65], tip: [1.0, 0.7], curled: true },
  });

test('two straight fingers on the forehead match', () => {
  const { face, place } = makeFace();
  const result = evaluateGesture(face, [twoFingers(place)], ASPECT);
  assert.equal(result.match, true);
  assert.deepEqual(result.best.checks, {
    indexNear: true,
    middleNear: true,
    together: true,
    straight: true,
    othersAway: true,
  });
});

test('matches at any face size, position and head tilt', () => {
  for (const span of [0.04, 0.09, 0.2]) {
    for (const tilt of [-0.4, 0, 0.4]) {
      const { face, place } = makeFace({ cx: 0.3, cy: 0.6, span, tilt });
      const result = evaluateGesture(face, [twoFingers(place)], ASPECT);
      assert.equal(result.match, true, `span ${span} tilt ${tilt}`);
    }
  }
});

test('fingers on the chin, cheek or beside the head do not match', () => {
  const { face, place } = makeFace();
  for (const target of [
    [0, 1.2],
    [0.7, 0.5],
    [1.4, -0.5],
    [0, -1.6],
  ]) {
    const result = evaluateGesture(face, [twoFingers(place, target)], ASPECT);
    assert.equal(result.match, false, `target ${target}`);
  }
});

test('a flat hand on the forehead does not match in strict mode', () => {
  const { face, place } = makeFace();
  const flat = makeHand(place, {
    INDEX: { base: [0.9, -0.2], tip: [-0.1, -0.6] },
    MIDDLE: { base: [0.9, -0.05], tip: [-0.12, -0.5] },
    RING: { base: [0.9, 0.1], tip: [-0.1, -0.4] },
    PINKY: { base: [0.9, 0.25], tip: [0.0, -0.3] },
  });
  assert.equal(evaluateGesture(face, [flat], ASPECT).match, false);
  assert.equal(evaluateGesture(face, [flat], ASPECT, { strict: false }).match, true);
});

test('a fist on the forehead does not match in strict mode', () => {
  const { face, place } = makeFace();
  const fist = makeHand(place, {
    INDEX: { base: [0.2, -0.3], tip: [0.05, -0.5], curled: true },
    MIDDLE: { base: [0.25, -0.2], tip: [0.1, -0.45], curled: true },
    RING: { base: [0.3, -0.1], tip: [0.15, -0.3], curled: true },
    PINKY: { base: [0.35, 0], tip: [0.2, -0.2], curled: true },
  });
  assert.equal(evaluateGesture(face, [fist], ASPECT).match, false);
});

test('spread index and middle fingers do not match', () => {
  const { face, place } = makeFace();
  const spread = makeHand(place, {
    INDEX: { base: [0.95, 0.15], tip: [-0.35, -0.6] },
    MIDDLE: { base: [1.0, 0.3], tip: [0.35, -0.3] },
    RING: { base: [1.05, 0.5], tip: [0.95, 0.55], curled: true },
    PINKY: { base: [1.1, 0.65], tip: [1.0, 0.7], curled: true },
  });
  const result = evaluateGesture(face, [spread], ASPECT);
  assert.equal(result.best.checks.together, false);
  assert.equal(result.match, false);
});

test('no face or no hands gives no match', () => {
  const { face, place } = makeFace();
  assert.equal(evaluateGesture(null, [twoFingers(place)], ASPECT).match, false);
  assert.equal(evaluateGesture(null, [twoFingers(place)], ASPECT).hasFace, false);
  assert.equal(evaluateGesture(face, [], ASPECT).match, false);
  assert.equal(evaluateGesture(face, null, ASPECT).match, false);
});

test('the matching hand wins when two hands are in view', () => {
  const { face, place } = makeFace();
  const resting = makeHand(place, {
    INDEX: { base: [-2, 3], tip: [-2.2, 3.6] },
    MIDDLE: { base: [-1.9, 3], tip: [-2.0, 3.7] },
    RING: { base: [-1.8, 3], tip: [-1.8, 3.6] },
    PINKY: { base: [-1.7, 3], tip: [-1.6, 3.5] },
  });
  assert.equal(evaluateGesture(face, [resting, twoFingers(place)], ASPECT).match, true);
  assert.equal(evaluateGesture(face, [twoFingers(place), resting], ASPECT).match, true);
});

test('tolerance widens the forehead zone', () => {
  const { face, place } = makeFace();
  const hand = twoFingers(place, [0.75, -0.5]);
  assert.equal(evaluateGesture(face, [hand], ASPECT).match, false);
  assert.equal(evaluateGesture(face, [hand], ASPECT, { tolerance: 1.6 }).match, true);
});

test('straightness separates straight and curled fingers', () => {
  const { place } = makeFace();
  const hand = twoFingers(place);
  assert.ok(straightness(hand, HAND.INDEX, ASPECT) > 0.95);
  assert.ok(straightness(hand, HAND.RING, ASPECT) < 0.5);
});

// ---- state machine ----

function run(machine, steps) {
  const seen = [];
  let last;
  for (const [now, match] of steps) {
    last = machine.step(now, match);
    seen.push(...last.events);
  }
  return { seen, last };
}

test('a held gesture runs the whole sequence and hangs up once', () => {
  const m = createMachine({ holdMs: 600, vanishMs: 400, goneMs: 1000, doneMs: 3000, appearMs: 300 });
  const steps = [];
  for (let t = 0; t <= 6000; t += 33) steps.push([t, t < 900]);
  const { seen, last } = run(m, steps);
  assert.deepEqual(seen, ['vanish', 'gone', 'hangup', 'appear', 'appeared']);
  assert.equal(last.state, 'IDLE');
});

test('a short touch does not fire', () => {
  const m = createMachine({ holdMs: 600 });
  const steps = [];
  for (let t = 0; t <= 2000; t += 33) steps.push([t, t < 400]);
  const { seen, last } = run(m, steps);
  assert.deepEqual(seen, []);
  assert.equal(last.state, 'IDLE');
});

test('a brief tracking dropout does not cancel the hold', () => {
  const m = createMachine({ holdMs: 600, dropoutMs: 180 });
  const steps = [];
  for (let t = 0; t <= 700; t += 33) steps.push([t, !(t > 200 && t < 330)]);
  const { seen } = run(m, steps);
  assert.deepEqual(seen, ['vanish']);
});

test('a long dropout cancels the hold and the timer restarts', () => {
  const m = createMachine({ holdMs: 600, dropoutMs: 180 });
  const steps = [];
  for (let t = 0; t <= 1100; t += 33) steps.push([t, !(t > 300 && t < 700)]);
  const { seen, last } = run(m, steps);
  assert.deepEqual(seen, []);
  assert.equal(last.state, 'HOLDING');
});

test('disarmed machine ignores the gesture, manual trigger still works', () => {
  const m = createMachine({ holdMs: 100 });
  m.setArmed(false);
  const steps = [];
  for (let t = 0; t <= 1000; t += 33) steps.push([t, true]);
  assert.deepEqual(run(m, steps).seen, []);
  assert.equal(m.trigger(1100), true);
  assert.equal(m.trigger(1101), false);
  assert.deepEqual(m.step(1110, false).events, ['vanish']);
  assert.equal(m.state, 'VANISHING');
});

test('reset brings the person back and the gesture must be released first', () => {
  const m = createMachine({ holdMs: 100, vanishMs: 100, goneMs: 100, doneMs: 99999, appearMs: 100 });
  const steps = [];
  for (let t = 0; t <= 600; t += 20) steps.push([t, true]);
  assert.deepEqual(run(m, steps).seen, ['vanish', 'gone', 'hangup']);
  assert.equal(m.reset(700), true);
  assert.equal(m.reset(701), false);
  const back = [];
  for (let t = 710; t <= 1500; t += 20) back.push([t, true]);
  const afterReturn = run(m, back);
  assert.deepEqual(afterReturn.seen, ['appear', 'appeared']);
  assert.equal(afterReturn.last.state, 'IDLE', 'still held, so it must not fire again');
  m.step(1520, false);
  const again = [];
  for (let t = 1540; t <= 1700; t += 20) again.push([t, true]);
  assert.deepEqual(run(m, again).seen, ['vanish']);
});

test('the sequence still completes when steps arrive once per second', () => {
  const m = createMachine({ holdMs: 600, vanishMs: 400, goneMs: 1000 });
  m.trigger(0);
  const { seen } = run(m, [[1000, false], [2000, false], [3000, false]]);
  assert.deepEqual(seen, ['vanish', 'gone', 'hangup']);
});

test('progress goes from 0 to 1 inside a timed state', () => {
  const m = createMachine({ holdMs: 600 });
  m.step(0, true);
  assert.equal(m.step(0, true).progress, 0);
  assert.equal(m.step(300, true).progress, 0.5);
});

// ---- cases found in review ----

test('an open flat hand placed off-centre does not match in strict mode', () => {
  const { face, place } = makeFace();
  // Index and middle tips on the forehead, ring and pinky straight but outside the zone.
  const flat = makeHand(place, {
    INDEX: { base: [1.3, -0.75], tip: [0.3, -0.72] },
    MIDDLE: { base: [1.3, -0.55], tip: [0.25, -0.5] },
    RING: { base: [1.3, -0.35], tip: [0.3, -0.28] },
    PINKY: { base: [1.3, -0.15], tip: [0.4, -0.1] },
  });
  const result = evaluateGesture(face, [flat], ASPECT);
  assert.equal(result.best.checks.othersAway, false);
  assert.equal(result.match, false);
});

test('fingers below the brow line do not match, at any head tilt', () => {
  for (const tilt of [-0.4, 0, 0.4]) {
    const { face, place } = makeFace({ tilt });
    // Between the eyes, where glasses sit.
    assert.equal(evaluateGesture(face, [twoFingers(place, [0, -0.05])], ASPECT).match, false, `tilt ${tilt}`);
    // Mid forehead still works.
    assert.equal(evaluateGesture(face, [twoFingers(place, [0, -0.5])], ASPECT).match, true, `tilt ${tilt}`);
  }
});

test('a mirrored picture gives the same result', () => {
  const { face, place } = makeFace();
  const mirror = (points) => points.map((p) => ({ x: 1 - p.x, y: p.y }));
  assert.equal(evaluateGesture(mirror(face), [mirror(twoFingers(place))], ASPECT).match, true);
  assert.equal(evaluateGesture(mirror(face), [mirror(twoFingers(place, [0, -0.05]))], ASPECT).match, false);
});

test('the hold completes only on a frame that shows the gesture', () => {
  const m = createMachine({ holdMs: 600, dropoutMs: 180 });
  const steps = [];
  // Released at 470 ms. The dropout allowance must not carry the hold over the line.
  for (let t = 0; t <= 1200; t += 33) steps.push([t, t <= 470]);
  assert.deepEqual(run(m, steps).seen, []);
});
