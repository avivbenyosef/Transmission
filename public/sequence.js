export const SEQUENCE_DEFAULTS = {
  holdMs: 600,
  dropoutMs: 180,
  goneMs: 1100,
  doneMs: 4000,
};

/**
 * IDLE -> HOLDING -> VANISHING -> GONE -> DONE -> APPEARING -> IDLE
 *
 * `exits` maps gesture IDs to effects. The first effect is the default for
 * manual preview from IDLE.
 * Mutable `options.vanishMs` and `options.appearMs` take precedence over the
 * selected effect's timings for the browser check.
 * `step()` emits the one-shot events vanish, gone, hangup, appear and appeared.
 */
export function createMachine({ exits, ...options }) {
  const opts = { ...SEQUENCE_DEFAULTS, ...options };
  const [defaultId] = Object.keys(exits);
  if (!defaultId) throw new Error('At least one exit is required');
  let state = 'IDLE';
  let since = 0;
  let selectedId = defaultId;
  let lastMatch = 0;
  let armed = true;
  // Only a no-match frame observed in IDLE can re-arm the gesture after a return.
  let needRelease = false;
  let pending = [];

  function duration(phase = state) {
    switch (phase) {
      case 'HOLDING': return opts.holdMs;
      case 'VANISHING': return opts.vanishMs ?? exits[selectedId].vanishMs;
      case 'GONE': return opts.goneMs;
      case 'DONE': return opts.doneMs;
      case 'APPEARING': return opts.appearMs ?? exits[selectedId].appearMs;
      default: return 0;
    }
  }

  function enter(next, now = since) {
    state = next;
    since = now;
    if (next === 'IDLE') selectedId = defaultId;
  }

  function startHold(now, id) {
    enter('HOLDING', now);
    selectedId = id;
    lastMatch = now;
  }

  return {
    options: opts,
    duration,
    get state() {
      return state;
    },
    get armed() {
      return armed;
    },
    get effect() {
      return exits[selectedId];
    },
    cancelHold() {
      if (state === 'HOLDING') enter('IDLE');
    },
    setArmed(value) {
      armed = !!value;
      if (!armed && state === 'HOLDING') enter('IDLE');
    },
    /** A named preview overrides a partial hold, never an exit already in progress. */
    trigger(now, id = selectedId) {
      if (state !== 'IDLE' && state !== 'HOLDING') return false;
      if (!Object.hasOwn(exits, id)) return false;
      selectedId = id;
      enter('VANISHING', now);
      pending.push('vanish');
      return true;
    },
    /** Brings the person back. Returns false when there is nothing to undo. */
    reset(now) {
      if (state !== 'VANISHING' && state !== 'GONE' && state !== 'DONE') return false;
      enter('APPEARING', now);
      pending.push('appear');
      return true;
    },
    step(now, gestureId) {
      const id = gestureId && Object.hasOwn(exits, gestureId) ? gestureId : null;
      const events = pending;
      pending = [];
      if (state === 'IDLE') {
        if (id === null) needRelease = false;
        else if (armed && !needRelease) startHold(now, id);
      } else if (state === 'HOLDING') {
        if (id !== null && id !== selectedId) {
          // A different gesture can't inherit elapsed hold time.
          startHold(now, id);
        } else if (id === null) {
          if (now - lastMatch > opts.dropoutMs) enter('IDLE', now);
        } else {
          lastMatch = now;
          if (now - since >= duration()) {
            enter('VANISHING', now);
            events.push('vanish');
          }
        }
      } else if (now - since >= duration()) {
        if (state === 'VANISHING') {
          enter('GONE', now);
          events.push('gone');
        } else if (state === 'GONE') {
          enter('DONE', now);
          events.push('hangup');
        } else if (state === 'DONE') {
          enter('APPEARING', now);
          events.push('appear');
        } else if (state === 'APPEARING') {
          enter('IDLE', now);
          needRelease = true;
          events.push('appeared');
        }
      }
      const elapsed = Math.max(0, now - since);
      const ms = duration();
      const progress = ms ? Math.min(1, elapsed / ms) : 0;
      return { state, elapsed, progress, events, armed };
    },
  };
}
