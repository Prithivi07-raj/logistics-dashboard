/* Run with:  node tests/schedule.test.js   (no dependencies) */
const TD = require('../js/core.js'), Schedule = require('../js/schedule.js');
let failed = 0; const ok = (c, m) => { if (!c) { failed++; console.error('  FAIL: ' + m); } };

for (const [n, seed, sev] of [[16, 4, 1], [24, 4, 1], [30, 7, 2], [60, 3, 1]]) {
  const inst = TD.makeInstance(n, seed), plan = TD.buildPlan(inst, TD.allCustomerIds(inst), { mode: 'csp' });
  const S = Schedule.buildSchedule(inst, plan, Schedule.delayMap(plan, seed, sev));
  // every customer is delivered exactly once, after the mission starts, before it ends
  for (let c = 1; c <= n; c++) ok(S.deliveries[c] && S.deliveries[c].t > 0 && S.deliveries[c].t <= S.endT + 1e-9, `n=${n}: customer ${c} delivery time`);
  // times never go backwards at the truck stops
  for (let i = 1; i < S.stops.length; i++) ok(S.stops[i].arrive >= S.stops[i - 1].depart - 1e-9, `n=${n}: stop ${i} arrives after previous departure`);
  // each drone flies one sortie at a time
  for (const d of ['U1', 'U2']) { const l = S.byDrone[d]; for (let i = 1; i < l.length; i++) ok(l[i].launchT >= l[i - 1].dockT - 1e-9, `n=${n}: ${d} sorties overlap`); }
  // drones never exceed endurance
  for (const so of Object.values(S.sorties)) ok(so.flown <= so.eps + 1e-9, `n=${n}: sortie ${so.id} endurance`);
  // truck state is continuous: positions a tiny step apart are close together
  let prev = Schedule.truckState(S, 0), maxJump = 0;
  for (let t = 0.05; t < S.endT; t += 0.05) { const s = Schedule.truckState(S, t); maxJump = Math.max(maxJump, Math.hypot(s.x - prev.x, s.y - prev.y)); prev = s; }
  ok(maxJump < 0.1, `n=${n}: truck jumps ${maxJump.toFixed(3)} km in 3 s of sim time`);
  // drones are continuous too
  for (const d of ['U1', 'U2']) { let p = Schedule.droneState(S, d, 0), mj = 0; for (let t = 0.05; t < S.endT; t += 0.05) { const s = Schedule.droneState(S, d, t); mj = Math.max(mj, Math.hypot(s.x - p.x, s.y - p.y)); p = s; } ok(mj < 0.15, `n=${n}: ${d} jumps ${mj.toFixed(3)} km`); }
  console.log(`n=${n} seed=${seed}: mission ${S.endT.toFixed(1)} min, truck ${S.totalTruckKm.toFixed(1)} km, sorties ${Object.keys(S.sorties).length}, waits ${S.waits.length}, events ${S.events.length}`);
}

// Re-planning mid-run must never change the past (what the user already watched).
{
  const inst = TD.makeInstance(24, 4), seed = 4, sev = 1;
  let plan = TD.buildPlan(inst, TD.allCustomerIds(inst), { mode: 'csp' });
  let S = Schedule.buildSchedule(inst, plan, Schedule.delayMap(plan, seed, sev));
  const t = S.endT * 0.45, before = [];
  for (let u = 0; u <= t; u += 0.25) before.push([Schedule.truckState(S, u), Schedule.droneState(S, 'U1', u), Schedule.droneState(S, 'U2', u)]);
  plan.lock = Schedule.lockIndex(S, t);
  const cid = TD.addCustomer(inst, 3.3, 7.4, 'P', 1.1);
  const res = TD.compareReaction(inst, plan, [cid], { full: 1, local: 5 });
  const plan2 = res.local.plan, S2 = Schedule.buildSchedule(inst, plan2, Schedule.delayMap(plan2, seed, sev));
  let i = 0, worst = 0;
  for (let u = 0; u <= t; u += 0.25, i++) {
    const a = before[i], b = [Schedule.truckState(S2, u), Schedule.droneState(S2, 'U1', u), Schedule.droneState(S2, 'U2', u)];
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.hypot(a[k].x - b[k].x, a[k].y - b[k].y));
  }
  ok(worst < 1e-6, `re-plan changed the past by ${worst.toFixed(4)} km`);
  ok(S2.deliveries[cid], 'new order is scheduled');
  console.log(`replan @ t=${t.toFixed(1)} min: lock=${plan.lock}, new order #${cid} delivered at ${S2.deliveries[cid].t.toFixed(1)} min by ${S2.deliveries[cid].by}, past drift ${worst.toExponential(1)} km`);
}
if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nAll schedule checks passed.');
