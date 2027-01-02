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

// Landmarks are normalized to the image, so x and y use different scales.
// Multiply x by the aspect ratio to get a space where distances are true.
const toSquare = (p, aspect) => ({ x: p.x * aspect, y: p.y });

/**
 * Builds the forehead reference frame from face landmarks.
 * Returns null when the landmarks are missing or the face is too small to measure.
 */
export function faceFrame(face, aspect) {
  if (!face || face.length <= FACE.EYE_B) return null;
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

/**
 * Evaluates a frame of landmarks.
 * `face` is one face (array of landmarks) or null. `hands` is an array of hands.
 * Returns the best hand so a debug view can show which checks fail.
 */
export function evaluateGesture(face, hands, aspect, options = {}) {
  const frame = faceFrame(face, aspect);
  if (!frame) return { match: false, id: null, hasFace: false, frame: null, best: null };
  let best = null;
  for (const hand of hands || []) {
    if (!hand || hand.length < 21) continue;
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
