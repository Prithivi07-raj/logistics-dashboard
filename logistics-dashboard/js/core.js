/* ============================================================================
 * core.js  -  Classical-AI engine for truck + heterogeneous-drone delivery
 * No machine learning. Only search + constraints.
 *
 *  - Offline planner   : nearest-neighbour + 2-opt truck tour, then greedy
 *                        drone assignment (extension of the HCRP-DP baseline)
 *  - Trial-and-error   : the baseline repair (guess, then check)
 *  - CSP repair        : unary pruning + MRV + LCV + forward checking
 *  - Online repair     : LRTA*-style local insertion into the live plan
 *  - AND-OR buffer     : nondeterministic drone delays -> P90 rendezvous buffer
 *
 * Works in the browser (window.TD) and in Node (require).
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TD = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---- Parameters (adapted from Table VI of the base paper) -------------- */
  const PARAMS = {
    area: 10,            // km side  (100 km^2 test area)
    cT: 1.0,             // truck cost per km (Manhattan distance)
    cU1: 0.2, cU2: 0.2,  // drone cost per km (Euclidean distance)
    vT: 30, vU1: 65, vU2: 60, // km/h
    eps1: 5, eps2: 5,    // drone endurance (km of flight per sortie)
    Q1: 3, Q2: 3,        // payload limits (kg)
    maxU2Stops: 4,       // multi-compartment drone: max customers per sortie
    serviceMin: 2,       // minutes to hand over / pick up one parcel
    launchMin: 1,        // minutes of launch preparation
    K: 8                 // candidate launch/landing stops considered per order
  };

  /* ---- Utilities --------------------------------------------------------- */
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const man = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const euc = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const newStats = () => ({ attempts: 0, infeasible: 0, checks: 0, pruned: 0, commits: 0, reasons: {}, fcChecks: 0, fcWipeouts: 0, backtracks: 0 });

  function permute(arr, fn) {
    const a = arr.slice();
    (function rec(k) {
      if (k === a.length) return fn(a);
      for (let i = k; i < a.length; i++) {
        [a[k], a[i]] = [a[i], a[k]]; rec(k + 1); [a[k], a[i]] = [a[i], a[k]];
      }
    })(0);
  }

  /* ---- Instances --------------------------------------------------------- */
  function makeInstance(n, seed) {
    const r = rng(seed * 7919 + 13), A = PARAMS.area;
    const nodes = [{ id: 0, x: A / 2, y: A / 2, type: 'DEPOT', w: 0 }];
    for (let i = 1; i <= n; i++) {
      const u = r();
      const type = u < 0.8 ? 'D' : (u < 0.9 ? 'P' : 'DP');      // 80/10/10 as in the paper
      nodes.push({ id: i, x: +(r() * A).toFixed(3), y: +(r() * A).toFixed(3),
                   type, w: +(0.2 + r() * 2.8).toFixed(2), dynamic: false });
    }
    return { nodes, n, seed };
  }
  function addCustomer(inst, x, y, type, w) {
    const id = inst.nodes.length;
    inst.nodes.push({ id, x, y, type, w, dynamic: true });
    return id;
  }

  /* ---- Plan -------------------------------------------------------------- */
  // plan = { route:[0,...,0], sorties:[{id,drone,launch,land,custs}], lock, nextSid }
  // lock = index of the truck stop the truck has already reached (-1 = nothing frozen)
  function newPlan() { return { route: [0, 0], sorties: [], lock: -1, nextSid: 1 }; }
  function clonePlan(p) {
    return { route: p.route.slice(), lock: p.lock, nextSid: p.nextSid,
             sorties: p.sorties.map(s => Object.assign({}, s, { custs: s.custs.slice() })) };
  }
  function stopIdx(plan, id, isLaunch) {
    if (id === 0) return isLaunch ? 0 : plan.route.length - 1;
    return plan.route.indexOf(id);
  }
  function isStop(plan, id) { return plan.sorties.some(s => s.launch === id || s.land === id); }
  function pathLen(N, launchId, order, landId) {
    let d = 0, prev = N[launchId];
    for (const c of order) { d += euc(prev, N[c]); prev = N[c]; }
    return d + euc(prev, N[landId]);
  }
  function bestOrder(N, drone, launchId, custs, landId) {
    if (drone === 'U1') {   // single compartment: delivery first, then pick-up
      const ord = custs.slice().sort((a, b) => (N[a].type === 'D' ? 0 : 1) - (N[b].type === 'D' ? 0 : 1));
      return { order: ord, len: pathLen(N, launchId, ord, landId) };
    }
    let best = null;
    permute(custs, p => { const l = pathLen(N, launchId, p, landId); if (!best || l < best.len) best = { order: p.slice(), len: l }; });
    return best;
  }
  function truckLength(inst, plan) {
    let d = 0; for (let i = 1; i < plan.route.length; i++) d += man(inst.nodes[plan.route[i - 1]], inst.nodes[plan.route[i]]);
    return d;
  }
  function planCost(inst, plan) {
    const N = inst.nodes, truck = truckLength(inst, plan) * PARAMS.cT;
    let drone = 0;
    for (const s of plan.sorties) drone += pathLen(N, s.launch, s.custs, s.land) * (s.drone === 'U1' ? PARAMS.cU1 : PARAMS.cU2);
    return { truck, drone, total: truck + drone };
  }
  function servedBy(plan) {         // map customer id -> 'TRUCK' | 'U1' | 'U2'
    const m = {};
    for (const id of plan.route) if (id !== 0) m[id] = 'TRUCK';
    for (const s of plan.sorties) for (const c of s.custs) m[c] = s.drone;
    return m;
  }

  /* ---- Constraints ------------------------------------------------------- */
  // Returns null if the sortie is legal, otherwise the name of the violated rule.
  //  type / payload  = unary constraints (about the customer alone)
  //  compartment / capacity / endurance / overlap / launched / order = binary/global
  function checkSortie(inst, plan, drone, launchId, landId, custs, selfId) {
    const N = inst.nodes;
    const i = stopIdx(plan, launchId, true), j = stopIdx(plan, landId, false);
    if (i < 0 || j < 0 || i >= j) return 'order';
    if (i <= plan.lock) return 'launched';
    if (drone === 'U2') {
      if (custs.some(c => N[c].type !== 'D')) return 'type';
      if (custs.some(c => N[c].w > PARAMS.Q2)) return 'payload';
      if (custs.length > PARAMS.maxU2Stops) return 'compartment';
      if (custs.reduce((s, c) => s + N[c].w, 0) > PARAMS.Q2 + 1e-9) return 'capacity';
    } else {
      if (custs.some(c => N[c].w > PARAMS.Q1)) return 'payload';
      const t = custs.map(c => N[c].type);
      const ok = t.length === 1 || (t.length === 2 && t[0] === 'D' && t[1] === 'P');
      if (!ok) return 'compartment';
    }
    const eps = drone === 'U1' ? PARAMS.eps1 : PARAMS.eps2;
    if (pathLen(N, launchId, custs, landId) > eps + 1e-9) return 'endurance';
    for (const s of plan.sorties) {
      if (s.id === selfId || s.drone !== drone) continue;
      const a = stopIdx(plan, s.launch, true), b = stopIdx(plan, s.land, false);
      if (i < b && a < j) return 'overlap';
    }
    return null;
  }

  /* ---- Option enumeration ------------------------------------------------ */
  // Every way to serve customer `cid`, with its cost delta and legality.
  function enumerate(inst, plan, cid) {
    const N = inst.nodes, c = N[cid], route = plan.route, out = [];
    for (let p = Math.max(1, plan.lock + 1); p < route.length; p++) {
      const a = N[route[p - 1]], b = N[route[p]];
      out.push({ agent: 'TRUCK', kind: 'insert', pos: p, after: route[p - 1],
                 delta: (man(a, c) + man(c, b) - man(a, b)) * PARAMS.cT, feasible: true, reason: null });
    }
    const cand = [];
    for (let i = Math.max(0, plan.lock + 1); i < route.length; i++) cand.push({ i, d: euc(N[route[i]], c) });
    cand.sort((x, y) => x.d - y.d);
    const near = cand.slice(0, PARAMS.K).map(o => o.i).sort((x, y) => x - y);
    for (const drone of ['U1', 'U2']) {
      const cd = drone === 'U1' ? PARAMS.cU1 : PARAMS.cU2;
      for (let x = 0; x < near.length; x++) for (let y = x + 1; y < near.length; y++) {
        const L = route[near[x]], R = route[near[y]];
        const reason = checkSortie(inst, plan, drone, L, R, [cid], 0);
        out.push({ agent: drone, kind: 'new', launch: L, land: R, custs: [cid],
                   delta: pathLen(N, L, [cid], R) * cd, feasible: !reason, reason });
      }
      for (const s of plan.sorties) {
        if (s.drone !== drone) continue;
        const bo = bestOrder(N, drone, s.launch, s.custs.concat(cid), s.land);
        const old = pathLen(N, s.launch, s.custs, s.land);
        const reason = checkSortie(inst, plan, drone, s.launch, s.land, bo.order, s.id);
        out.push({ agent: drone, kind: 'join', sid: s.id, custs: bo.order,
                   delta: (bo.len - old) * cd, feasible: !reason, reason });
      }
    }
    return out;
  }
  const rank = o => (o.agent === 'TRUCK' ? 1 : 0);
  const cmp = (a, b) => (a.delta - b.delta) || (rank(a) - rank(b));

  function apply(inst, plan, cid, o) {
    if (o.agent === 'TRUCK') plan.route.splice(o.pos, 0, cid);
    else if (o.kind === 'new') plan.sorties.push({ id: plan.nextSid++, drone: o.agent, launch: o.launch, land: o.land, custs: o.custs.slice() });
    else plan.sorties.find(s => s.id === o.sid).custs = o.custs.slice();
  }

  /* ---- Two ways to choose an option -------------------------------------- */
  // BASELINE: guess-and-check. Options are tried cheapest-first, and legality is
  // discovered only when a guess is committed. Drones that cannot serve the order
  // type at all are skipped (the base paper's repair does that much).
  function chooseTrial(opts, stats) {
    const list = opts.filter(o => o.reason !== 'type').sort(cmp);
    for (const o of list) {
      stats.attempts++;
      if (o.feasible) { stats.commits++; return o; }
      stats.infeasible++; stats.reasons[o.reason] = (stats.reasons[o.reason] || 0) + 1;
    }
    return null;
  }
  // CSP: unary + binary constraints are applied BEFORE anything is committed.
  function chooseCSP(opts, stats) {
    stats.checks += opts.length;
    const legal = opts.filter(o => o.feasible);
    stats.pruned += opts.length - legal.length;
    legal.sort(cmp);
    stats.attempts++; stats.commits++;           // exactly one commit, always legal
    return legal[0];
  }
  const choose = (mode, opts, stats) => (mode === 'csp' ? chooseCSP : chooseTrial)(opts, stats);

  /* ---- Explainability ---------------------------------------------------- */
  const TYPE_NAME = { D: 'delivery', P: 'pick-up', DP: 'delivery + pick-up' };
  const REASON_TEXT = {
    type: 'this drone cannot serve this order type', payload: 'parcel is too heavy',
    compartment: 'compartment rule (U1: delivery then one pick-up; U2: delivery only)',
    capacity: 'combined weight over the limit', endurance: 'flight longer than endurance',
    overlap: 'drone is already on another sortie', launched: 'that sortie has already launched', order: 'launch must come before landing'
  };
  function describeOption(inst, plan, o) {
    const nm = id => (id === 0 ? 'depot' : '#' + id);
    if (o.agent === 'TRUCK') return `TRUCK visits it right after ${nm(o.after)} (+${o.delta.toFixed(2)})`;
    if (o.kind === 'join') return `${o.agent} adds it to sortie ${o.sid} (+${o.delta.toFixed(2)})`;
    return `${o.agent} flies ${nm(o.launch)} > ${o.custs.map(nm).join(' > ')} > ${nm(o.land)} (+${o.delta.toFixed(2)})`;
  }
  function describeDecision(inst, plan, cid, opts, ch) {
    const c = inst.nodes[cid];
    const dom = { TRUCK: 0, U1: 0, U2: 0 }, rej = {};
    for (const o of opts) {
      if (o.feasible) dom[o.agent]++;
      else { const k = o.agent + ':' + o.reason; rej[k] = (rej[k] || 0) + 1; }
    }
    const rejText = Object.keys(rej).sort().map(k => { const [a, r] = k.split(':'); return `${a} x${rej[k]} (${REASON_TEXT[r]})`; });
    return { domain: dom, rejected: rej,
      text: `Order #${cid}: ${TYPE_NAME[c.type]}, ${c.w} kg. Legal options: TRUCK ${dom.TRUCK}, U1 ${dom.U1}, U2 ${dom.U2}.` +
            (rejText.length ? ` Ruled out before trying: ${rejText.join('; ')}.` : '') +
            ` Chosen: ${describeOption(inst, plan, ch)}.` };
  }

  /* ---- Tour construction ------------------------------------------------- */
  function nnTour(N, startId, ids) {
    const left = new Set(ids), tour = []; let cur = N[startId];
    while (left.size) {
      let best = -1, bd = Infinity;
      for (const id of left) { const d = man(cur, N[id]); if (d < bd) { bd = d; best = id; } }
      tour.push(best); left.delete(best); cur = N[best];
    }
    return tour;
  }
  function twoOpt(N, path) {          // path includes fixed first and last node
    const d = (a, b) => man(N[a], N[b]);
    let improved = true, guard = 0;
    while (improved && guard++ < 60) {
      improved = false;
      for (let i = 1; i < path.length - 2; i++) for (let j = i + 1; j < path.length - 1; j++) {
        const delta = d(path[i - 1], path[j]) + d(path[i], path[j + 1]) - d(path[i - 1], path[i]) - d(path[j], path[j + 1]);
        if (delta < -1e-9) { const seg = path.slice(i, j + 1).reverse(); path.splice(i, seg.length, ...seg); improved = true; }
      }
    }
    return path;
  }

  /* ---- Improvement pass: move truck customers to drones when cheaper ----- */
  function improve(inst, plan, ids, mode, stats, maxPass) {
    const N = inst.nodes;
    for (let pass = 0; pass < (maxPass || 3); pass++) {
      let moved = false;
      const cand = ids.filter(c => { const i = plan.route.indexOf(c); return i > plan.lock && i > 0 && !isStop(plan, c); });
      const saving = c => { const i = plan.route.indexOf(c); return man(N[plan.route[i - 1]], N[c]) + man(N[c], N[plan.route[i + 1]]) - man(N[plan.route[i - 1]], N[plan.route[i + 1]]); };
      cand.sort((a, b) => saving(b) - saving(a));
      for (const c of cand) {
        if (isStop(plan, c)) continue;
        const i = plan.route.indexOf(c); if (i <= plan.lock || i < 1) continue;
        plan.route.splice(i, 1);
        const ch = choose(mode, enumerate(inst, plan, c), stats);
        apply(inst, plan, c, ch);
        if (ch.agent !== 'TRUCK') moved = true;
      }
      if (!moved) break;
    }
    return plan;
  }

  /* ---- Offline planner / full replan ------------------------------------- */
  // Builds a complete plan for `ids`. With opts.prefix/frozen/lock it re-plans only the
  // unvisited tail of an already-running route (this is the "full rebuild" baseline).
  function buildPlan(inst, ids, opts) {
    opts = opts || {};
    const N = inst.nodes, mode = opts.mode || 'csp', stats = opts.stats || newStats();
    const prefix = opts.prefix || [0], lock = opts.lock === undefined ? -1 : opts.lock;
    const start = prefix[prefix.length - 1];
    const tour = twoOpt(N, [start].concat(nnTour(N, start, ids), [0]));
    const plan = newPlan();
    plan.route = prefix.slice(0, -1).concat(tour);
    plan.lock = lock;
    (opts.frozen || []).forEach(s => plan.sorties.push(Object.assign({}, s, { custs: s.custs.slice() })));
    plan.nextSid = opts.nextSid || 1;
    improve(inst, plan, ids, mode, stats, 3);
    return plan;
  }
  function allCustomerIds(inst) { const a = []; for (let i = 1; i < inst.nodes.length; i++) a.push(i); return a; }

  function fullReplan(inst, plan, mode, stats) {
    const k = plan.lock;
    const prefix = k >= 0 ? plan.route.slice(0, k + 1) : [0];
    const frozen = plan.sorties.filter(s => stopIdx(plan, s.launch, true) <= k);
    const served = new Set(prefix.filter(x => x !== 0));
    frozen.forEach(s => s.custs.forEach(c => served.add(c)));
    const remaining = allCustomerIds(inst).filter(id => !served.has(id));
    // landing stops of frozen sorties must remain truck stops (they are inside `remaining`)
    return buildPlan(inst, remaining, { mode, stats, prefix, lock: k, frozen, nextSid: plan.nextSid });
  }

  /* ---- Online repair ----------------------------------------------------- */
  function nearestUnvisitedTruckCustomers(inst, plan, cid, m) {
    const N = inst.nodes, c = N[cid];
    return plan.route.map((id, i) => ({ id, i })).filter(o => o.id !== 0 && o.i > plan.lock && o.id !== cid && !isStop(plan, o.id))
      .sort((a, b) => euc(N[a.id], c) - euc(N[b.id], c)).slice(0, m).map(o => o.id);
  }
  // LRTA*-style: keep the live plan, push only the new order through the CSP operator.
  function localRepair(inst, plan, cid, stats) {
    const opts = enumerate(inst, plan, cid);
    const ch = choose('csp', opts, stats);
    const info = describeDecision(inst, plan, cid, opts, ch);
    apply(inst, plan, cid, ch);
    let reopt = 0;
    if (ch.agent === 'TRUCK') {          // bounded partial re-optimisation around the new order
      const near = nearestUnvisitedTruckCustomers(inst, plan, cid, 6);
      improve(inst, plan, near.concat(cid), 'csp', stats, 1); reopt = near.length;
    }
    return { choice: ch, info, reopt };
  }

  // Several orders arriving together: MRV (most constrained first), LCV (cheapest first),
  // forward checking (no remaining order may lose all of its options), backtracking.
  function solveBatchCSP(inst, plan, cids, stats) {
    const domSize = (pl, c) => { const o = enumerate(inst, pl, c); stats.fcChecks++; return o.filter(x => x.feasible).length; };
    const order = [];
    function rec(pl, rem) {
      if (!rem.length) return pl;
      let best = null, bs = Infinity;
      for (const c of rem) { const s = domSize(pl, c); if (s < bs) { bs = s; best = c; } }     // MRV
      const opts = enumerate(inst, pl, best); stats.checks += opts.length;
      const legal = opts.filter(o => o.feasible).sort(cmp);                                    // LCV (cost-directed)
      stats.pruned += opts.length - legal.length;
      for (const o of legal) {
        const p2 = clonePlan(pl); apply(inst, p2, best, o);
        const rest = rem.filter(c => c !== best);
        let ok = true;
        for (const c of rest) if (domSize(p2, c) === 0) { ok = false; stats.fcWipeouts++; break; }  // forward check
        if (ok) { const r = rec(p2, rest); if (r) { order.unshift({ cid: best, choice: o, info: describeDecision(inst, pl, best, opts, o) }); return r; } }
        stats.backtracks++;
      }
      return null;
    }
    const res = rec(plan, cids.slice());
    stats.attempts += cids.length; stats.commits += cids.length;
    return { plan: res, order };
  }

  // Baseline for a burst: replay the orders one by one with guess-and-check.
  function trialBatch(inst, plan, cids, stats) {
    const p = clonePlan(plan);
    for (const c of cids) { const ch = chooseTrial(enumerate(inst, p, c), stats); apply(inst, p, c, ch); }
    return p;
  }

  /* ---- Timeline + AND-OR planning ---------------------------------------- */
  // Walks the truck along its route. Delays (minutes) may be supplied per sortie.
  function timeline(inst, plan, delays) {
    const N = inst.nodes, route = plan.route, launchesAt = [], landsAt = [];
    for (const s of plan.sorties) {
      const i = stopIdx(plan, s.launch, true), j = stopIdx(plan, s.land, false);
      (launchesAt[i] = launchesAt[i] || []).push(s); (landsAt[j] = landsAt[j] || []).push(s);
    }
    let t = 0, wait = 0; const ret = {}, launchT = {}, readyAt = [];
    for (let idx = 0; idx < route.length; idx++) {
      if (idx > 0) {
        t += man(N[route[idx - 1]], N[route[idx]]) / PARAMS.vT * 60;
        if (idx < route.length - 1) t += PARAMS.serviceMin;
      }
      readyAt[idx] = t;
      for (const s of landsAt[idx] || []) { const r = ret[s.id]; if (r > t) { wait += r - t; t = r; } }
      for (const s of launchesAt[idx] || []) {
        const v = s.drone === 'U1' ? PARAMS.vU1 : PARAMS.vU2;
        launchT[s.id] = t;
        ret[s.id] = t + PARAMS.launchMin + pathLen(N, s.launch, s.custs, s.land) / v * 60 + s.custs.length * PARAMS.serviceMin + (delays ? (delays[s.id] || 0) : 0);
      }
    }
    return { wait, total: t, readyAt, launchT };
  }

  // The environment picks the outcome of each sortie (OR node): no delay, small, or large.
  function sampleDelay(r, severity) {
    const u = r();
    if (u < 0.6) return 0;
    if (u < 0.9) return r() * 6 * severity;
    return (8 + r() * 17) * severity;
  }

  // AND-OR contingency planning: for each sortie choose the rendezvous stop so the
  // truck's own travel slack covers the 90th-percentile drone delay (no new stops added).
  function andOrPlan(inst, plan, p90) {
    const N = inst.nodes, p = clonePlan(plan), base = timeline(inst, p, null);
    const order = p.sorties.slice().sort((a, b) => stopIdx(p, a.launch, true) - stopIdx(p, b.launch, true));
    for (const s of order) {
      const i = stopIdx(p, s.launch, true);
      if (i <= p.lock) continue;            // already launched: frozen
      let limit = p.route.length - 1;
      for (const o of p.sorties) if (o !== s && o.drone === s.drone) { const oi = stopIdx(p, o.launch, true); if (oi > i) limit = Math.min(limit, oi); }
      const v = s.drone === 'U1' ? PARAMS.vU1 : PARAMS.vU2, eps = s.drone === 'U1' ? PARAMS.eps1 : PARAMS.eps2;
      let ok = null, any = null;
      for (let j = i + 1; j <= limit; j++) {
        const landId = j === p.route.length - 1 ? 0 : p.route[j];
        const len = pathLen(N, s.launch, s.custs, landId);
        if (len > eps + 1e-9) continue;
        const droneBack = base.launchT[s.id] + PARAMS.launchMin + len / v * 60 + s.custs.length * PARAMS.serviceMin;
        const slack = base.readyAt[j] - droneBack;
        const cand = { landId, len, slack };
        if (slack >= p90 && (!ok || len < ok.len)) ok = cand;
        if (!any || slack > any.slack) any = cand;
      }
      const pick = ok || any;
      if (pick) s.land = pick.landId;
    }
    return p;
  }

  function waitingStudy(inst, plan, o) {
    o = o || {}; const severity = o.severity === undefined ? 1 : o.severity, trials = o.trials || 300, r = rng((o.seed || 1) * 104729 + 7);
    const samples = []; for (let i = 0; i < 4000; i++) samples.push(sampleDelay(r, severity));
    samples.sort((a, b) => a - b);
    const p90 = samples[Math.floor(0.9 * samples.length)];
    const buf = andOrPlan(inst, plan, p90);
    let wN = 0, wB = 0;
    for (let t = 0; t < trials; t++) {
      const d = {}; for (const s of plan.sorties) d[s.id] = sampleDelay(r, severity);   // same weather for both plans
      wN += timeline(inst, plan, d).wait; wB += timeline(inst, buf, d).wait;
    }
    const cN = planCost(inst, plan).total, cB = planCost(inst, buf).total;
    return { trips: plan.sorties.length, p90, nominalH: wN / trials / 60, andorH: wB / trials / 60,
             reduction: wN > 0 ? 1 - wB / wN : 0, costNominal: cN, costBuffered: cB, plan: buf };
  }

  /* ---- Measuring ---------------------------------------------------------- */
  function timeIt(prep, run, reps) {
    const items = []; for (let i = 0; i < reps; i++) items.push(prep());
    const t0 = now(); for (const it of items) run(it);
    return (now() - t0) / reps;
  }

  // One dynamic-order event, both strategies, same starting plan.
  function compareReaction(inst, plan, cids, reps) {
    reps = reps || {};
    const lock = plan.lock;
    // full replan (baseline, guess-and-check)
    const fStats = newStats();
    const fullPlan = fullReplan(inst, plan, 'trial', fStats);
    const fullMs = timeIt(() => 0, () => fullReplan(inst, plan, 'trial', newStats()), reps.full || 3);
    // local repair (CSP)
    const lStats = newStats(); const lp = clonePlan(plan); lp.lock = lock;
    let details = [];
    if (cids.length === 1) { const r = localRepair(inst, lp, cids[0], lStats); details = [{ cid: cids[0], choice: r.choice, info: r.info }]; }
    else { const r = solveBatchCSP(inst, lp, cids, lStats); Object.assign(lp, r.plan); details = r.order; }
    const localMs = timeIt(() => clonePlan(plan), p => {
      const s = newStats();
      if (cids.length === 1) localRepair(inst, p, cids[0], s); else solveBatchCSP(inst, p, cids, s);
    }, reps.local || 80);
    // guess-and-check on the same order(s), to count wasted attempts
    const gStats = newStats(); trialBatch(inst, plan, cids, gStats);
    return {
      full: { plan: fullPlan, ms: fullMs, stats: fStats, cost: planCost(inst, fullPlan) },
      local: { plan: lp, ms: localMs, stats: lStats, cost: planCost(inst, lp), details },
      trial: { stats: gStats }
    };
  }

  /* ---- Benchmark (runs the 4 metrics of the project) ---------------------- */
  function benchmark(sizes, seeds, newOrders, onProgress) {
    const rows = [];
    for (const n of sizes) {
      const acc = { n, instances: 0, attemptsTrial: 0, attemptsCSP: 0, costTrial: 0, costCSP: 0, fullMs: 0, localMs: 0, events: 0, waitN: 0, waitB: 0, costBuf: 0, costNom: 0 };
      for (const seed of seeds) {
        const inst = makeInstance(n, seed), ids = allCustomerIds(inst);
        const sT = newStats(), sC = newStats();
        const pT = buildPlan(inst, ids, { mode: 'trial', stats: sT });
        const pC = buildPlan(inst, ids, { mode: 'csp', stats: sC });
        acc.attemptsTrial += sT.infeasible; acc.attemptsCSP += sC.infeasible;
        acc.costTrial += planCost(inst, pT).total; acc.costCSP += planCost(inst, pC).total;
        // dynamic orders while truck is ~40% through its route
        let live = clonePlan(pC); const r = rng(seed * 31 + n);
        for (let e = 0; e < newOrders; e++) {
          live.lock = Math.max(0, Math.floor((live.route.length - 2) * 0.4));
          const t = r(), type = t < 0.7 ? 'D' : (t < 0.85 ? 'P' : 'DP');
          const cid = addCustomer(inst, +(r() * PARAMS.area).toFixed(3), +(r() * PARAMS.area).toFixed(3), type, +(0.2 + r() * 2.8).toFixed(2));
          const cmpR = compareReaction(inst, live, [cid], { full: 2, local: 40 });
          acc.fullMs += cmpR.full.ms; acc.localMs += cmpR.local.ms; acc.events++;
          acc.attemptsTrial += cmpR.trial.stats.infeasible; acc.attemptsCSP += cmpR.local.stats.infeasible;
          acc.costTrial += cmpR.full.cost.total; acc.costCSP += cmpR.local.cost.total;
          live = cmpR.local.plan;
        }
        live.lock = -1;
        const w = waitingStudy(inst, live, { severity: 1, trials: 200, seed });
        acc.waitN += w.nominalH; acc.waitB += w.andorH; acc.costNom += w.costNominal; acc.costBuf += w.costBuffered;
        acc.instances++;
        if (onProgress) onProgress(n, seed);
      }
      const denom = acc.instances + acc.events;
      rows.push({
        n, instances: acc.instances, events: acc.events,
        infeasibleTrial: acc.attemptsTrial / denom, infeasibleCSP: acc.attemptsCSP / denom,
        fullMs: acc.fullMs / acc.events, localMs: acc.localMs / acc.events, speedup: (acc.fullMs / acc.events) / (acc.localMs / acc.events),
        waitNominalH: acc.waitN / acc.instances, waitAndOrH: acc.waitB / acc.instances,
        waitCut: acc.waitN > 0 ? 1 - acc.waitB / acc.waitN : 0, costOverhead: (acc.costBuf / acc.costNom) - 1,
        costTrial: acc.costTrial / denom, costCSP: acc.costCSP / denom
      });
    }
    return rows;
  }

  return { PARAMS, rng, makeInstance, addCustomer, newPlan, clonePlan, buildPlan, allCustomerIds, planCost, servedBy,
           enumerate, apply, chooseTrial, chooseCSP, checkSortie, describeOption, describeDecision, REASON_TEXT, TYPE_NAME,
           localRepair, solveBatchCSP, trialBatch, fullReplan, compareReaction, timeline, andOrPlan, waitingStudy,
           benchmark, newStats, sampleDelay, stopIdx, isStop, pathLen, truckLength, man, euc };
});
