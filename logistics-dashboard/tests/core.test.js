/* Run with:  node tests/core.test.js   (no dependencies) */
const TD = require('../js/core.js');
let failed = 0;
const ok = (cond, msg) => { if (!cond) { failed++; console.error('  FAIL: ' + msg); } };

// Every customer exactly once, every sortie legal, every stop on the truck route.
function validate(inst, plan, label) {
  const seen = {};
  for (const id of plan.route) if (id !== 0) seen[id] = (seen[id] || 0) + 1;
  for (const s of plan.sorties) for (const c of s.custs) seen[c] = (seen[c] || 0) + 1;
  for (let i = 1; i < inst.nodes.length; i++) ok(seen[i] === 1, `${label}: customer ${i} served ${seen[i] || 0} times`);
  ok(plan.route[0] === 0 && plan.route[plan.route.length - 1] === 0, `${label}: route starts/ends at depot`);
  for (const s of plan.sorties) {
    const others = { ...plan, sorties: plan.sorties };
    const saveLock = plan.lock; plan.lock = -1;              // lock only matters when planning, not for history
    const r = TD.checkSortie(inst, plan, s.drone, s.launch, s.land, s.custs, s.id);
    plan.lock = saveLock;
    ok(r === null, `${label}: sortie ${s.id} (${s.drone}) violates '${r}'`);
    ok(TD.stopIdx(plan, s.launch, true) >= 0 && TD.stopIdx(plan, s.land, false) >= 0, `${label}: sortie ${s.id} stops exist`);
  }
}

for (const n of [20, 30, 60, 100]) {
  const inst = TD.makeInstance(n, 3), ids = TD.allCustomerIds(inst);
  const sT = TD.newStats(), sC = TD.newStats();
  const pT = TD.buildPlan(inst, ids, { mode: 'trial', stats: sT });
  const pC = TD.buildPlan(inst, ids, { mode: 'csp', stats: sC });
  validate(inst, pT, `n=${n} trial`); validate(inst, pC, `n=${n} csp`);
  ok(sC.infeasible === 0, `n=${n}: CSP must never commit an infeasible move`);
  const truckOnly = TD.planCost(inst, TD.buildPlan(inst, ids, { mode: 'csp', stats: TD.newStats() }));
  console.log(`n=${n}: plan cost ${pC.route && TD.planCost(inst, pC).total.toFixed(2)}  sorties=${pC.sorties.length}  baseline wasted attempts=${sT.infeasible}  CSP wasted=${sC.infeasible}`);
}

// Online events: frozen prefix must not change; every customer still served once.
{
  const inst = TD.makeInstance(40, 5), ids = TD.allCustomerIds(inst);
  let plan = TD.buildPlan(inst, ids, { mode: 'csp' });
  plan.lock = Math.floor((plan.route.length - 2) / 2);
  const prefix = plan.route.slice(0, plan.lock + 1);
  const frozenBefore = plan.sorties.filter(s => TD.stopIdx(plan, s.launch, true) <= plan.lock).map(s => JSON.stringify(s));
  const r = TD.makeInstance(1, 1); // dummy to keep rng usage explicit
  const cid = TD.addCustomer(inst, 4.2, 6.1, 'P', 1.4);
  const res = TD.compareReaction(inst, plan, [cid], { full: 2, local: 30 });
  for (const [k, p] of [['local', res.local.plan], ['full', res.full.plan]]) {
    validate(inst, p, 'online ' + k);
    ok(JSON.stringify(p.route.slice(0, prefix.length)) === JSON.stringify(prefix), `${k}: visited prefix unchanged`);
    for (const f of frozenBefore) ok(p.sorties.some(s => JSON.stringify(s) === f), `${k}: launched sortie preserved`);
  }
  console.log(`online: local ${res.local.ms.toFixed(4)} ms vs full ${res.full.ms.toFixed(3)} ms  (x${(res.full.ms / res.local.ms).toFixed(0)})`);
  console.log('  ' + res.local.details[0].info.text);

  // burst with MRV + forward checking
  const burst = [1, 2, 3, 4, 5].map(i => TD.addCustomer(inst, 1 + i * 1.6, 9 - i * 1.3, i % 3 === 0 ? 'P' : 'D', 0.5 + i * 0.4));
  const bs = TD.newStats(); const b = TD.solveBatchCSP(inst, res.local.plan, burst, bs);
  ok(b.plan, 'burst solved'); validate(inst, b.plan, 'burst');
  console.log(`burst: order chosen (MRV) ${b.order.map(o => '#' + o.cid).join(', ')}; FC checks ${bs.fcChecks}, wipeouts ${bs.fcWipeouts}, backtracks ${bs.backtracks}`);
}

// AND-OR buffer must keep every customer served and never break endurance.
{
  const inst = TD.makeInstance(60, 2), plan = TD.buildPlan(inst, TD.allCustomerIds(inst), { mode: 'csp' });
  const w = TD.waitingStudy(inst, plan, { severity: 1, trials: 300, seed: 2 });
  validate(inst, w.plan, 'andor plan');
  console.log(`AND-OR: trips=${w.trips} P90=${w.p90.toFixed(1)}min  wait ${w.nominalH.toFixed(2)}h -> ${w.andorH.toFixed(2)}h (${(w.reduction * 100).toFixed(0)}% less)  cost ${w.costNominal.toFixed(2)} -> ${w.costBuffered.toFixed(2)}`);
}

// Benchmark
const t0 = Date.now();
const rows = TD.benchmark([30, 60, 100], [1, 2], 3);
console.table(rows.map(r => ({ n: r.n, wastedTrial: r.infeasibleTrial.toFixed(1), wastedCSP: r.infeasibleCSP.toFixed(1),
  fullMs: r.fullMs.toFixed(2), localMs: r.localMs.toFixed(4), speedup: r.speedup.toFixed(0) + 'x',
  waitCut: (r.waitCut * 100).toFixed(0) + '%', costOverhead: (r.costOverhead * 100).toFixed(2) + '%' })));
console.log('benchmark took', Date.now() - t0, 'ms');

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nAll checks passed.');
