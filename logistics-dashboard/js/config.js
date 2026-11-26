/* ============================================================================
 * config.js - edit this file to personalise the dashboard.
 * ========================================================================== */
window.SITE = {
  title: 'Truck\u2013Drone Control Tower',
  subtitle: 'Classical AI dispatch: CSP repair \u00B7 online re-planning \u00B7 AND-OR delay buffers',
  course: 'Foundations of Artificial Intelligence (FOAI)',
  college: 'Your college name',
  team: [
    { name: 'Your name', role: 'Register number' }
    // { name: 'Teammate name', role: 'Register number' },
  ],
  guide: 'Faculty guide name',

  /* Where the 10 km x 10 km service area sits on the real map.
     The hub is the centre. Change lat/lng to move the whole simulation to another city. */
  hub: { name: 'Chennai Distribution Hub (demo)', lat: 13.0600, lng: 80.2150 },

  /* Mission clock starts at this time (hour, minute). */
  startTime: { h: 8, m: 0 },

  /* Promised-time tolerance: an order counts as "on time" if it arrives within this many minutes of its ETA. */
  etaToleranceMin: 10,

  /* Results of the project's Python experiments (Phase I report, Chapter 4). */
  report: {
    infeasible: [{ n: 30, csp: 0.0, naive: 202.7 }, { n: 60, csp: 0.0, naive: 222.7 }, { n: 100, csp: 0.0, naive: 442.7 }],
    reaction: [{ n: 30, inc: 0.316, full: 44.630, x: 141.2 }, { n: 60, inc: 0.852, full: 463.510, x: 543.8 }, { n: 100, inc: 1.377, full: 3116.600, x: 2263.5 }],
    waiting: { nominalH: 9.45, andorH: 0.56, bufferMin: 14.8, cutPct: 94.1, trips: 100 }
  }
};
