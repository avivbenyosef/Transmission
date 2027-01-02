import test from 'node:test';
import assert from 'node:assert/strict';
import { createMachine } from '../public/sequence.js';
import {
  HAND,
  FACE,
  evaluateGesture,
  evaluateRaisedArms,
  createReachTracker,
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

const mirror = (points) => points.map((p) => ({ x: 1 - p.x, y: p.y }));

test('two straight fingers on the forehead match', () => {
  const { face, place } = makeFace();
  const result = evaluateGesture(face, [twoFingers(place)], ASPECT);
  assert.equal(result.match, true);
  assert.equal(result.id, 'foreheadTouch');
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
    assert.equal(result.id, null);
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
  assert.equal(evaluateGesture(null, [twoFingers(place)], ASPECT).id, null);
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
  assert.equal(evaluateGesture(mirror(face), [mirror(twoFingers(place))], ASPECT).match, true);
  assert.equal(evaluateGesture(mirror(face), [mirror(twoFingers(place, [0, -0.05]))], ASPECT).match, false);
});

// A single pose with only the six arm landmarks populated: no face or fingers.
const joint = (x, y) => ({ x, y, z: 0, visibility: 0.95 });

function makePose({ shoulderY = 0.55, aspect = ASPECT } = {}) {
  const pose = Array(33);
  for (const [shoulder, elbow, wrist, side] of [[11, 13, 15, -1], [12, 14, 16, 1]]) {
    pose[shoulder] = joint(0.5 + side * 0.16 / aspect, shoulderY);
    pose[elbow] = joint(0.5 + side * 0.19 / aspect, shoulderY - 0.18);
    pose[wrist] = joint(0.5 + side * 0.22 / aspect, shoulderY - 0.33);
  }
  return pose;
}

test('straight overhead arms match and return original normalized points in pose order', () => {
  const pose = makePose();
  assert.deepEqual(evaluateRaisedArms(pose, ASPECT), {
    id: 'handsRaised',
    match: true,
    arms: [
      { shoulder: pose[11], elbow: pose[13], wrist: pose[15], ready: true, hint: null },
      { shoulder: pose[12], elbow: pose[14], wrist: pose[16], ready: true, hint: null },
    ],
  });
});

test('mirroring does not reorder arms or change the decision, at portrait or landscape aspect', () => {
  for (const aspect of [9 / 16, 1, 16 / 9]) {
    const pose = makePose({ aspect }).map(p => ({ ...p, x: 1 - p.x }));
    const result = evaluateRaisedArms(pose, aspect);
    assert.equal(result.match, true, `aspect ${aspect}`);
    assert.equal(result.arms[0].shoulder, pose[11]);
    assert.equal(result.arms[1].shoulder, pose[12]);
    pose[15] = joint(pose[13].x, pose[13].y + 0.1);
    assert.deepEqual(evaluateRaisedArms(pose, aspect).arms.map(arm => arm.ready), [false, true]);
  }
});

test('estimated depth cannot reject arms that look straight in the overlay', () => {
  for (const shoulderY of [0.55, 0.26]) {
    const pose = makePose({ shoulderY });
    pose[13].z = -0.18;
    pose[15].z = 0.09;
    pose[14].z = 0.14;
    assert.equal(evaluateRaisedArms(pose, ASPECT).match, true);
  }
});

test('a slight outward reach works with visible or cropped wrists', () => {
  for (const shoulderY of [0.55, 0.26]) {
    const pose = makePose({ shoulderY });
    const slope = Math.tan((shoulderY === 0.55 ? 33 : 26) * Math.PI / 180);
    for (const [i, sign] of [[11, -1], [12, 1]]) {
      for (const j of [i + 2, i + 4]) {
        pose[j].x = pose[i].x + sign * (shoulderY - pose[j].y) * slope / ASPECT;
      }
    }
    assert.equal(evaluateRaisedArms(pose, ASPECT).match, true);
  }
});

test('the camera aspect corrects the horizontal angle', () => {
  const pose = makePose().map(({ x, y, visibility }) => ({ x, y, visibility }));
  pose[13].x = pose[11].x - 0.09;
  pose[15].x = pose[11].x - 0.165;
  assert.equal(evaluateRaisedArms(pose, 1).match, true);
  assert.equal(evaluateRaisedArms(pose, ASPECT).match, false);
  for (const aspect of [0, -1, Infinity, NaN, undefined]) {
    assert.equal(evaluateRaisedArms(pose, aspect).match, false);
  }
});

test('both upper arms and forearms must be upright, long enough, and aligned', () => {
  const cases = {
    'one arm down': { 13: { y: 0.7 }, 15: { y: 0.85 } },
    'arm sideways': { 13: { x: 0.26, y: 0.54 }, 15: { x: 0.17, y: 0.53 } },
    'halfway up': { 13: { x: 0.3, y: 0.39 }, 15: { x: 0.19, y: 0.23 } },
    'tiny upper-arm rise': { 13: { y: 0.53 }, 15: { y: 0.37 } },
    'short upper arm relative to the shoulders': { 13: { y: 0.47 }, 15: { y: 0.31 } },
    'goalpost': { 13: { x: 0.28, y: 0.54 }, 15: { x: 0.28, y: 0.32 } },
    'folded back down': { 15: { y: 0.48 } },
    'forearm turned sideways': { 15: { x: 0.28, y: 0.36 } },
    'hands behind head': { 15: { x: 0.49, y: 0.31, z: 0.09 } },
    'forearm unusually short': { 15: { y: 0.34 } },
    'two near-upright segments bending in opposite directions': {
      13: { x: 0.365 }, 15: { x: 0.405 },
    },
  };
  for (const [label, changes] of Object.entries(cases)) {
    const pose = makePose();
    for (const [index, overrides] of Object.entries(changes)) Object.assign(pose[index], overrides);
    const result = evaluateRaisedArms(pose, ASPECT);
    assert.equal(result.id, null, label);
    assert.equal(result.match, false, label);
    assert.deepEqual(result.arms.map(arm => arm.ready), [false, true], label);
    assert.ok(result.arms[0].hint, label);
    assert.equal(result.arms[0].wrist, pose[15], label);
  }
});

test('missing poses still have two entries, and missing joints do not discard the other arm', () => {
  const empty = { shoulder: null, elbow: null, wrist: null, ready: false, hint: 'Show shoulder and elbow' };
  for (const pose of [undefined, null, [], [makePose()]]) {
    assert.deepEqual(evaluateRaisedArms(pose, ASPECT), { id: null, match: false, arms: [empty, empty] });
  }
  const pose = makePose();
  delete pose[11];
  delete pose[13];
  const result = evaluateRaisedArms(pose, ASPECT);
  assert.equal(result.match, false);
  assert.deepEqual(result.arms[0], { ...empty, wrist: pose[15] });
  assert.equal(result.arms[1].ready, true);
});

test('in-frame joints need finite coordinates and reliable visibility and presence', () => {
  for (const [index, key] of [[11, 'shoulder'], [13, 'elbow'], [15, 'wrist']]) {
    for (const change of [
      { visibility: 0.64 }, { visibility: undefined }, { visibility: Infinity },
      { presence: 0.64 }, { presence: NaN }, { x: NaN }, { y: 1.01 },
    ]) {
      const pose = makePose();
      Object.assign(pose[index], change);
      const result = evaluateRaisedArms(pose, ASPECT);
      assert.equal(result.match, false, `${key}: ${Object.keys(change)}`);
      assert.equal(result.arms[0][key], null);
      assert.equal(result.arms[1].ready, true);
    }
  }
  const pose = makePose().map(p => ({ ...p, visibility: 0.65, presence: 0.65 }));
  assert.equal(evaluateRaisedArms(pose, ASPECT).match, true);
});

test('strong upright upper arms can match with one or both wrists cropped off the top', () => {
  const pose = makePose({ shoulderY: 0.26 });
  pose[15].visibility = 0.1;
  pose[12].y += 0.04;
  pose[14].y += 0.04;
  pose[16] = joint(pose[16].x, 0.01);
  const mixed = evaluateRaisedArms(pose, ASPECT);
  assert.equal(mixed.id, 'handsRaised');
  assert.equal(mixed.arms[0].wrist, null);
  assert.equal(mixed.arms[1].wrist, pose[16]);
  delete pose[16];
  const mirrored = pose.map(p => ({ ...p, x: 1 - p.x }));
  const cropped = evaluateRaisedArms(mirrored, ASPECT);
  assert.equal(cropped.match, true);
  assert.deepEqual(cropped.arms.map(arm => arm.wrist), [null, null]);
  assert.equal(cropped.arms[1].elbow, mirrored[14]);
});

test('a cropped wrist cannot rescue an ambiguous arm or unreliable in-frame wrist', () => {
  const cases = {
    'missing wrist too far from top': pose => { pose[13].y = 0.25; pose[11].y = 0.43; delete pose[15]; },
    'wrist clipped at the side': pose => { pose[15] = joint(-0.01, 0.03); },
    'wrist below the frame': pose => { pose[15].y = 1.01; },
    'finite but unreliable in-frame wrist': pose => { pose[15].y = 0.01; pose[15].visibility = 0.2; },
    'unusable wrist coordinates': pose => { pose[15].x = NaN; },
    'visible wrist shows a bend': pose => { pose[15] = joint(0.49, 0.03); },
    'upper arm raised but not upright enough': pose => { pose[13].x = pose[11].x - 0.065; },
    'weak elbow visibility': pose => { pose[13].visibility = 0.74; },
    'weak shoulder presence': pose => { pose[11].presence = 0.74; },
    'upper arm exits the side first': pose => {
      pose[11].x = 0.02;
      pose[13].x = 0.001;
      delete pose[15];
      for (const i of [12, 14, 16]) pose[i].x -= 0.38;
    },
  };
  for (const [label, update] of Object.entries(cases)) {
    const pose = makePose({ shoulderY: 0.26 });
    update(pose);
    const result = evaluateRaisedArms(pose, ASPECT);
    assert.equal(result.match, false, label);
    assert.deepEqual(result.arms.map(arm => arm.ready), [false, true], label);
    assert.ok(result.arms[0].hint, label);
  }
});

function reachSample(elbowY) {
  const pose = makePose({ shoulderY: 0.32 });
  for (const i of [13, 14]) {
    pose[i].y = elbowY;
    pose[i + 2].y = elbowY - 0.19;
  }
  return pose;
}

test('upward motion through the top counts briefly and cannot renew itself', () => {
  const tracker = createReachTracker();
  tracker.update(reachSample(0.14), ASPECT, 0);
  tracker.update(reachSample(0.055), ASPECT, 90);
  const offscreen = reachSample(-0.02);
  for (const now of [160, 300, 480, 690]) {
    const result = tracker.update(offscreen, ASPECT, now);
    assert.equal(result.id, 'handsRaised');
    assert.ok(result.arms.every(arm => arm.ready && arm.hint === 'Reached overhead'));
  }
  assert.equal(tracker.update(offscreen, ASPECT, 850).match, false);
});

test('only the arm that rose past the top gets grace', () => {
  const tracker = createReachTracker();
  tracker.update(reachSample(0.14), ASPECT, 0);
  tracker.update(reachSample(0.055), ASPECT, 80);
  const pose = reachSample(0.055);
  delete pose[13];
  delete pose[15];
  assert.equal(tracker.update(pose, ASPECT, 145).match, true);
  pose[14].y = 0.5;
  const lowered = tracker.update(pose, ASPECT, 210);
  assert.deepEqual(lowered.arms.map(a => a.ready), [true, false]);
  assert.equal(tracker.update(reachSample(-0.02), ASPECT, 290).match, false);
});

test('the normal hold can finish above the frame, but not after a camera stall', () => {
  for (const stalled of [false, true]) {
    const tracker = createReachTracker();
    const machine = createMachine({ exits: { handsRaised: { vanishMs: 1750, appearMs: 950 } } });
    const step = (y, now) => machine.step(now, tracker.update(reachSample(y), ASPECT, now).id);
    step(0.16, 0);
    assert.equal(step(0.05, 100).state, 'HOLDING');
    step(-0.02, 180);
    if (!stalled) {
      step(-0.02, 360);
      step(-0.02, 530);
    }
    assert.deepEqual(step(-0.02, 700).events, stalled ? [] : ['vanish']);
  }
});

test('missing, stationary, sideways and stale poses cannot qualify as an overhead reach', () => {
  const lost = reachSample(-0.02);
  const sideways = reachSample(-0.02);
  sideways[13].x = -0.1;
  const wristDown = reachSample(-0.02);
  wristDown[15].y = 0.18;
  const moved = reachSample(-0.02);
  moved[11].x += 0.2;
  for (const invalid of [undefined, sideways, wristDown, moved, reachSample(0.5)]) {
    const tracker = createReachTracker();
    tracker.update(reachSample(0.15), ASPECT, 0);
    tracker.update(reachSample(0.05), ASPECT, 90);
    assert.equal(tracker.update(invalid, ASPECT, 150).match, false);
    assert.equal(tracker.update(lost, ASPECT, 240).match, false);
  }
  const tracker = createReachTracker();
  assert.equal(tracker.update(lost, ASPECT, 0).match, false);
  tracker.update(reachSample(0.05), ASPECT, 70);
  tracker.update(reachSample(0.05), ASPECT, 160);
  assert.equal(tracker.update(lost, ASPECT, 230).match, false);
  tracker.update(reachSample(0.14), ASPECT, 300);
  tracker.update(reachSample(0.05), ASPECT, 390);
  assert.equal(tracker.update(lost, ASPECT, 800).match, false);
  tracker.update(reachSample(0.14), ASPECT, 900);
  tracker.update(reachSample(0.05), ASPECT, 990);
  tracker.reset();
  assert.equal(tracker.update(lost, ASPECT, 1050).match, false);
});
