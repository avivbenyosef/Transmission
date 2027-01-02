// Pure gesture detection. No DOM, so it runs in the browser and in node tests.

// MediaPipe hand landmark indices.
export const HAND = {
  WRIST: 0,
  INDEX: [5, 6, 7, 8], // mcp, pip, dip, tip
  MIDDLE: [9, 10, 11, 12],
  RING: [13, 14, 15, 16],
  PINKY: [17, 18, 19, 20],
};

// MediaPipe face mesh landmark indices.
export const FACE = {
  FOREHEAD_TOP: 10,
  FOREHEAD_MID: 151,
  BROW_MID: 9,
  EYE_A: 33,
  EYE_B: 263,
};

export const DEFAULTS = {
  // Forehead zone half-sizes, in units of the distance between the outer eye corners.
  zoneAcross: 0.62,
  zoneAlong: 0.45,
  // Multiplies both zone sizes. Above 1 is more forgiving.
  tolerance: 1,
  // Largest allowed gap between index and middle fingertips, in eye-span units.
  togetherMax: 0.5,
  // A finger counts as straight above this ratio (tip-to-knuckle distance / finger length).
  straightMin: 0.72,
  // When true, index and middle must be straight, and ring and pinky must be curled or far from the contact point.
  strict: true,
  // A straight ring or pinky fingertip closer than this to the contact point means an open hand. In eye-span units.
  othersMinGap: 0.6,
};

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const isPoint = (p) => p != null && Number.isFinite(p.x) && Number.isFinite(p.y);
const isInImage = (p) => isPoint(p) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
const fingers = [HAND.INDEX, HAND.MIDDLE, HAND.RING, HAND.PINKY];

// Landmarks are normalized to the image, so x and y use different scales.
// Multiply x by the aspect ratio to get a space where distances are true.
const toSquare = (p, aspect) => ({ x: p.x * aspect, y: p.y });

/**
 * Builds the forehead reference frame from face landmarks.
 * Returns null when the landmarks are missing or the face is too small to measure.
 */
export function faceFrame(face, aspect) {
  if (!face || face.length <= FACE.EYE_B) return null;
  if (![FACE.EYE_A, FACE.EYE_B, FACE.FOREHEAD_MID, FACE.BROW_MID].every((i) => isPoint(face[i]))) return null;
  const eyeA = toSquare(face[FACE.EYE_A], aspect);
  const eyeB = toSquare(face[FACE.EYE_B], aspect);
  const span = dist(eyeA, eyeB);
  if (!(span > 1e-4)) return null;
  const center = toSquare(face[FACE.FOREHEAD_MID], aspect);
  // "across" runs along the eye line. "along" is perpendicular to it.
  const across = { x: (eyeB.x - eyeA.x) / span, y: (eyeB.y - eyeA.y) / span };
  const along = { x: -across.y, y: across.x };
  const frame = { center, across, along, span, aspect, browV: 0 };
  // Where the brow line sits along the face. The sign depends on mirroring, so it is measured, not assumed.
  frame.browV = inFrame(frame, face[FACE.BROW_MID]).v;
  return frame;
}

/** Position of a point in the forehead frame, in eye-span units. */
export function inFrame(frame, point) {
  const p = toSquare(point, frame.aspect);
  const dx = p.x - frame.center.x;
  const dy = p.y - frame.center.y;
  return {
    u: (dx * frame.across.x + dy * frame.across.y) / frame.span,
    v: (dx * frame.along.x + dy * frame.along.y) / frame.span,
  };
}

function inZone(frame, point, opts) {
  const { u, v } = inFrame(frame, point);
  // The zone stops at the brow line, so fingers at the eyes or on the bridge of glasses do not count.
  if (frame.browV && v * Math.sign(frame.browV) > Math.abs(frame.browV)) return false;
  const a = opts.zoneAcross * opts.tolerance;
  const b = opts.zoneAlong * opts.tolerance;
  return (u / a) ** 2 + (v / b) ** 2 <= 1;
}

/** 1 for a straight finger, falls toward 0 as the finger curls. */
export function straightness(hand, finger, aspect) {
  const [mcp, pip, dip, tip] = finger.map((i) => toSquare(hand[i], aspect));
  const length = dist(mcp, pip) + dist(pip, dip) + dist(dip, tip);
  if (!(length > 1e-6)) return 0;
  return dist(mcp, tip) / length;
}

/** Checks one hand against the forehead frame. */
export function checkHand(frame, hand, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const aspect = frame.aspect;
  const tip = (finger) => hand[finger[3]];
  const indexTip = tip(HAND.INDEX);
  const middleTip = tip(HAND.MIDDLE);

  const gap =
    dist(toSquare(indexTip, aspect), toSquare(middleTip, aspect)) / frame.span;
  const contactSquare = toSquare(
    { x: (indexTip.x + middleTip.x) / 2, y: (indexTip.y + middleTip.y) / 2 },
    aspect,
  );
  // A flat hand has straight ring and pinky fingers right next to the other two.
  const isAway = (finger) =>
    straightness(hand, finger, aspect) < opts.straightMin ||
    dist(toSquare(tip(finger), aspect), contactSquare) / frame.span > opts.othersMinGap * opts.tolerance;

  const checks = {
    indexNear: inZone(frame, indexTip, opts),
    middleNear: inZone(frame, middleTip, opts),
    together: gap <= opts.togetherMax * opts.tolerance,
    straight:
      straightness(hand, HAND.INDEX, aspect) >= opts.straightMin &&
      straightness(hand, HAND.MIDDLE, aspect) >= opts.straightMin,
    othersAway: isAway(HAND.RING) && isAway(HAND.PINKY),
  };
  const core = checks.indexNear && checks.middleNear && checks.together;
  const match = opts.strict ? core && checks.straight && checks.othersAway : core;
  const contact = {
    x: (indexTip.x + middleTip.x) / 2,
    y: (indexTip.y + middleTip.y) / 2,
  };
  const passed = Object.values(checks).filter(Boolean).length;
  return { match, checks, contact, passed };
}

// MediaPipe PoseLandmarker indices, anatomical left then right (not screen order).
const POSE_ARMS = [[11, 13, 15], [12, 14, 16]];
const JOINT_CONFIDENCE = 0.65;
const CROP_CONFIDENCE = 0.75;
const UPRIGHT = Math.cos(35 * Math.PI / 180);
const CROP_UPRIGHT = Math.cos(30 * Math.PI / 180);
const STRAIGHT = Math.cos(25 * Math.PI / 180);

function visibleJoint(p, min = JOINT_CONFIDENCE) {
  return isInImage(p) && Number.isFinite(p.visibility) && p.visibility >= min &&
    (p.presence === undefined || (Number.isFinite(p.presence) && p.presence >= min));
}

function armSegment(from, to, aspect) {
  // Use the angle drawn in the overlay. Estimated depth can swing as the
  // wrist leaves the frame even when the visible arm stays straight.
  const x = (to.x - from.x) * aspect;
  const rise = from.y - to.y;
  return { x, rise, length: Math.hypot(x, rise) };
}

function checkArm(shoulder, elbow, wrist, rawWrist, aspect, minRise) {
  if (!shoulder || !elbow) return 'Show shoulder and elbow';
  if (!Number.isFinite(aspect) || aspect <= 0) return 'Check camera framing';

  const upper = armSegment(shoulder, elbow, aspect);
  if (upper.rise < minRise) return 'Raise arm higher';
  if (upper.rise / upper.length < UPRIGHT) return 'Move elbow above shoulder';

  if (wrist) {
    const lower = armSegment(elbow, wrist, aspect);
    if (lower.rise < upper.rise * 0.45 || lower.rise / lower.length < UPRIGHT) return 'Straighten elbow';
    const dot = upper.x * lower.x + upper.rise * lower.rise;
    return dot / (upper.length * lower.length) >= STRAIGHT ? null : 'Straighten elbow';
  }

  // Don't substitute upper-arm evidence for a wrist that ought to be visible.
  // For a missing or top-clipped wrist, extend the upper-arm line by 80%.
  const couldBeClipped = rawWrist == null ||
    (isPoint(rawWrist) && rawWrist.y <= 0 && rawWrist.x >= 0 && rawWrist.x <= 1);
  const topX = elbow.x + (elbow.x - shoulder.x) * elbow.y / upper.rise;
  const cropped = couldBeClipped &&
    visibleJoint(shoulder, CROP_CONFIDENCE) && visibleJoint(elbow, CROP_CONFIDENCE) &&
    upper.rise / upper.length >= CROP_UPRIGHT && elbow.y <= upper.rise * 0.8 &&
    topX >= 0 && topX <= 1;
  return cropped ? null : 'Show wrist';
}

/** Evaluates a single PoseLandmarker normalized landmark array, without hands or a face. */
export function evaluateRaisedArms(pose, aspect) {
  const [left, right] = POSE_ARMS.map(([i]) => pose?.[i]);
  const shoulderSpan = visibleJoint(left) && visibleJoint(right) && Number.isFinite(aspect) && aspect > 0
    ? dist(toSquare(left, aspect), toSquare(right, aspect))
    : 0;
  const minRise = Math.max(0.04, shoulderSpan * 0.35);
  const arms = POSE_ARMS.map(indices => {
    const rawWrist = pose?.[indices[2]];
    const [shoulder, elbow, wrist] = indices.map(i => visibleJoint(pose?.[i]) ? pose[i] : null);
    const hint = checkArm(shoulder, elbow, wrist, rawWrist, aspect, minRise);
    return { shoulder, elbow, wrist, ready: hint === null, hint };
  });
  const match = arms.every(arm => arm.ready);
  return { id: match ? 'handsRaised' : null, match, arms };
}

const REACH_WINDOW_MS = 250;
const OVERHEAD_GRACE_MS = 750;

// Only carry a reach across the top edge. Keep the shoulders as visible
// anchors; neither a missing pose nor a low-confidence in-frame arm counts.
function aboveFrame(point) {
  return point == null || (isPoint(point) && point.y <= 0 && point.x >= 0 && point.x <= 1);
}

export function createReachTracker() {
  const history = [[], []];
  function reset() {
    for (const samples of history) samples.length = 0;
  }

  function update(pose, aspect, now) {
    const result = evaluateRaisedArms(pose, aspect);
    for (const [i, arm] of result.arms.entries()) {
      const samples = history[i];
      const { shoulder, elbow } = arm;
      const [, elbowIndex, wristIndex] = POSE_ARMS[i];
      const last = samples.at(-1);
      if (!visibleJoint(shoulder, CROP_CONFIDENCE) ||
          (last && dist(toSquare(shoulder, aspect), toSquare(last.shoulder, aspect)) > 0.12)) {
        samples.length = 0;
        continue;
      }

      if (visibleJoint(elbow, CROP_CONFIDENCE)) {
        while (samples.length && now - samples[0].time > REACH_WINDOW_MS) samples.shift();
        const rise = shoulder.y - elbow.y;
        const rising = samples.some(s => s.y - elbow.y >= 0.035 && rise - s.rise >= 0.025);
        const reached = arm.ready && elbow.y <= 0.1 && rising;
        samples.push({ time: now, y: elbow.y, rise, shoulder, reached });
        continue;
      }

      const topExit = aboveFrame(pose[elbowIndex]) && aboveFrame(pose[wristIndex]);
      // Require a prompt crossing. Only the original visible sample starts
      // the grace clock; inferred frames never extend it.
      if (topExit && last?.reached && now - last.time <= OVERHEAD_GRACE_MS &&
          now - (last.confirmedAt ?? last.time) <= REACH_WINDOW_MS) {
        last.confirmedAt = now;
        arm.ready = true;
        arm.hint = 'Reached overhead';
      } else {
        samples.length = 0;
      }
    }
    result.match = result.arms.every(arm => arm.ready);
    result.id = result.match ? 'handsRaised' : null;
    return result;
  }

  return { update, reset };
}

/**
 * Evaluates the forehead touch only.
 * `face` is one face (array of landmarks) or null. `hands` is an array of hands.
 * `best` is the forehead candidate for debugging.
 */
export function evaluateGesture(face, hands, aspect, options = {}) {
  const frame = faceFrame(face, aspect);
  if (!frame) return { match: false, id: null, hasFace: false, frame: null, best: null };
  let best = null;
  for (const hand of hands || []) {
    if (!hand || hand.length < 21) continue;
    if (!fingers.every((finger) => finger.every((i) => isPoint(hand[i])))) continue;
    const result = checkHand(frame, hand, options);
    if (
      !best ||
      (result.match && !best.match) ||
      (result.match === best.match && result.passed > best.passed)
    ) {
      best = result;
    }
  }
  const match = !!best && best.match;
  return { match, id: match ? 'foreheadTouch' : null, hasFace: true, frame, best };
}
