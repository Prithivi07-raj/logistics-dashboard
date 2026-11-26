/* ============================================================================
 * app.js - the controller. It owns the mission state and wires everything together:
 *
 *   core.js      planning engine (offline plan, CSP repair, AND-OR buffer)
 *   schedule.js  plan -> timed mission (positions of truck/drones at any time)
 *   mapview.js   Leaflet map and animated markers
 *   ui.js        panels, feed, tables, report
 *
 * Main loop: every animation frame the mission clock advances, the map is redrawn
 * for that instant, due events are written to the live feed, and the panels refresh.
 * Adding an order re-plans only what is still ahead of the truck, rebuilds the
 * schedule (the past part is identical) and the map updates immediately.
 * ========================================================================== */
(function () {
  'use strict';
  const CFG = window.SITE, $ = id => document.getElementById(id);
  const TYPE_NAME = { D: 'delivery', P: 'pick-up', DP: 'delivery + pick-up' };
  const st = {
    n: 24, seed: 4, sev: 1, buffer: false, speed: 5, follow: false,
    inst: null, plan: null, S: null, t: 0, playing: false, finished: false, started: false,
    promised: {}, placedAt: {}, replans: [], fired: new Set(), last: 0, lastUi: 0, p90: 0
  };

  /* ---------------------------------------------------------------- helpers */
  const rnd = (a, b) => a + Math.random() * (b - a);
  function calcP90(sev) {
    const r = TD.rng(777), a = []; for (let i = 0; i < 3000; i++) a.push(TD.sampleDelay(r, sev));
    a.sort((x, y) => x - y); return a[Math.floor(0.9 * a.length)];
  }
  const schedule = plan => Schedule.buildSchedule(st.inst, plan, Schedule.delayMap(plan, st.seed, st.sev));
  function setPromises(plan, ids) {                               // ETA promised to the customer = no-delay arrival + tolerance
    const nom = Schedule.buildSchedule(st.inst, plan, {}).deliveries;
    ids.forEach(c => { st.promised[c] = nom[c].t + CFG.etaToleranceMin; });
  }

  /* ---------------------------------------------------------------- mission */
  function newMission() {
    st.n = +$('nRange').value; st.seed = Math.max(1, +$('seed').value || 1); st.sev = +$('sev').value; st.buffer = $('buffer').checked;
    st.inst = TD.makeInstance(st.n, st.seed);
    let plan = TD.buildPlan(st.inst, TD.allCustomerIds(st.inst), { mode: 'csp' }); plan.lock = -1;
    st.p90 = calcP90(st.sev);
    if (st.buffer) { plan = TD.andOrPlan(st.inst, plan, st.p90); plan.lock = -1; }
    Object.assign(st, { plan, S: schedule(plan), t: 0, playing: false, finished: false, started: false, promised: {}, placedAt: {}, replans: [], fired: new Set(), lastUi: 0 });
    setPromises(plan, TD.allCustomerIds(st.inst));
    TD.allCustomerIds(st.inst).forEach(c => { st.placedAt[c] = 0; });
    MapView.setInstance(st.inst); MapView.setPlan(st.S); MapView.resetView();
    UI.resetFeed(); UI.resetOrders(); UI.resetReplan();
    UI.setPlay(false, false); UI.setStatus('ready', 'Ready'); UI.setClock(0);
    UI.weatherChip(st.sev, st.p90);
    $('sev').disabled = $('buffer').disabled = false;
    UI.startCard(true, st.n, Object.keys(st.S.sorties).length, UI.clock(st.S.endT), st.buffer);
    UI.feed({ kind: 'info', t: 0, text: `Mission planned: ${st.n} orders, truck ${st.S.totalTruckKm.toFixed(1)} km, ${Object.keys(st.S.sorties).length} drone sorties` });
    render(true);
  }

  /* ------------------------------------------------------------ render loop */
  function metrics() {
    const S = st.S, t = st.t, N = st.inst.nodes, T = Schedule.truckState(S, t);
    let delivered = 0, transit = 0;
    for (let id = 1; id < N.length; id++) { const s = Schedule.orderState(S, id, t); if (s === 'delivered') delivered++; else if (s === 'transit') transit++; }
    let flightsDone = 0, airborne = 0;
    Object.values(S.sorties).forEach(so => { if (t >= so.dockT) flightsDone++; else if (t >= so.takeoffT && t < so.returnT) airborne++; });
    let wait = 0; S.waits.forEach(w => { if (t > w.t0) wait += Math.min(t, w.t1) - w.t0; });
    const c = TD.planCost(st.inst, st.plan);
    return { delivered, total: N.length - 1, transit, km: T.dist, kmTotal: S.totalTruckKm, flights: Object.keys(S.sorties).length, flightsDone, airborne, wait, cost: c.total, costTruck: c.truck, costDrone: c.drone };
  }
  function orderRows() {
    const S = st.S, t = st.t, N = st.inst.nodes, out = [];
    for (let id = 1; id < N.length; id++) {
      const d = S.deliveries[id], state = Schedule.orderState(S, id, t), done = state === 'delivered';
      out.push({ id, type: N[id].type, w: N[id].w, by: d.by, state, eta: UI.clock(st.promised[id]), done: done ? UI.clock(d.t) : '\u2013', late: done ? d.t - st.promised[id] : 0, fresh: !!N[id].dynamic });
    }
    return out;
  }
  function fireEvents() {
    for (const e of st.S.events) {
      if (e.t > st.t + 1e-9) break;
      if (st.fired.has(e.key)) continue; st.fired.add(e.key);
      if (e.kind === 'done') continue;                              // the finish routine reports completion
      UI.feed(e);
      if (e.kind === 'deliver') MapView.pulse(e.cid, e.by === 'TRUCK' ? 'Truck \u2713' : e.by + ' \u2713');
      if (e.kind === 'land' && e.delay > 3) UI.toast(`${e.drone} came back ${e.delay.toFixed(1)} min late (headwind)`, 'warn');
    }
  }
  function render(forceUi) {
    const f = MapView.frame(st.S, st.t, st.follow);
    fireEvents();
    const now = performance.now();
    if (forceUi || now - st.lastUi > 140) {
      st.lastUi = now;
      UI.setClock(st.t); UI.kpis(metrics()); UI.fleet(f.truck, f.drones, st.S, st.t, st.buffer);
      UI.orders(orderRows(), id => { const n = st.inst.nodes[id]; MapView.focusOn(n.x, n.y); });
    }
  }
  function loop(ts) {
    if (!st.playing) return;
    const dt = Math.min(0.1, (ts - st.last) / 1000); st.last = ts;
    st.t = Math.min(st.S.endT, st.t + dt * st.speed);
    render(false);
    if (st.t >= st.S.endT) { finish(); return; }
    requestAnimationFrame(loop);
  }
  function play() {
    if (st.finished) return;
    if (!st.started) { st.started = true; UI.startCard(false); $('sev').disabled = $('buffer').disabled = true; UI.toast('Mission started at ' + UI.clock(0), 'ok'); }
    st.playing = !st.playing;
    UI.setPlay(st.playing, false); UI.setStatus(st.playing ? 'running' : 'paused', st.playing ? 'Running' : 'Paused');
    if (st.playing) { st.last = performance.now(); requestAnimationFrame(loop); }
  }
  function finish() {
    st.finished = true; st.playing = false; render(true);
    UI.setPlay(false, true); UI.setStatus('done', 'Completed');
    UI.feed({ kind: 'done', t: st.S.endT, text: 'Mission complete: all vehicles are back at the hub' });
    UI.toast('Mission complete. Opening the report…', 'ok');
    setTimeout(openReport, 1100);
  }

  /* ------------------------------------------------------------- new orders */
  function addOrders(points) {
    if (st.finished) { UI.toast('The mission is finished. Press Restart to run it again.', 'warn'); return; }
    const lock = st.t <= 0 ? -1 : Schedule.lockIndex(st.S, st.t);
    const base = TD.clonePlan(st.plan); base.lock = lock;
    const cids = points.map(p => TD.addCustomer(st.inst, p.x, p.y, p.type, p.w));
    cids.forEach(c => MapView.addCustomer(st.inst.nodes[c], true));
    const res = TD.compareReaction(st.inst, base, cids, { full: 2, local: 30 });
    let np = res.local.plan; np.lock = lock;
    if (st.buffer) { np = TD.andOrPlan(st.inst, np, st.p90); np.lock = lock; }
    st.plan = np; st.S = schedule(np);
    setPromises(np, cids); cids.forEach(c => { st.placedAt[c] = st.t; });
    MapView.setPlan(st.S, { flash: true });

    const agents = res.local.details.map(d => d.choice.agent === 'TRUCK' ? 'Truck' : d.choice.agent);
    const rec = { t: st.t, cids, localMs: res.local.ms, fullMs: res.full.ms, speed: res.full.ms / res.local.ms, naiveWaste: res.trial.stats.infeasible,
                  cspWaste: res.local.stats.infeasible, agents, explain: res.local.details.map(d => d.info.text), frozen: lock + 1 };
    st.replans.push(rec); UI.replan(rec);
    cids.forEach((c, i) => {
      const n = st.inst.nodes[c];
      UI.feed({ kind: 'order', t: st.t, text: `New ${TYPE_NAME[n.type]} order #${c} (${n.w} kg) placed` });
    });
    UI.feed({ kind: 'replan', t: st.t, text: `Re-planned in ${UI.fms(rec.localMs)}: ${cids.map((c, i) => '#' + c + ' to ' + agents[i]).join(', ')}` });
    UI.toast(cids.length > 1 ? `${cids.length} new orders added and routed in ${UI.fms(rec.localMs)}` : `Order #${cids[0]} routed to ${agents[0]} in ${UI.fms(rec.localMs)}`, agents[0] === 'U1' ? 'u1' : agents[0] === 'U2' ? 'u2' : '');
    render(true);
  }
  const orderFromForm = (x, y) => ({ x: +x.toFixed(3), y: +y.toFixed(3), type: $('orderType').value, w: Math.min(3, Math.max(0.2, +$('orderWeight').value || 1)) });
  function randomOrder() {
    const t = Math.random();
    return { x: +rnd(0.4, 9.6).toFixed(3), y: +rnd(0.4, 9.6).toFixed(3), type: t < 0.7 ? 'D' : t < 0.85 ? 'P' : 'DP', w: +rnd(0.3, 2.8).toFixed(2) };
  }

  /* ----------------------------------------------------------------- report */
  function buildReport() {
    const S = st.S, N = st.inst.nodes, t = Math.min(st.t, S.endT);
    const R = { S, finished: st.finished, buffer: st.buffer, weather: UI.weatherName(st.sev), seedText: `seed ${st.seed}, ${st.n} planned orders`, orders: [], routes: [], replans: st.replans, live: st.replans.reduce((m, r) => m + r.cids.length, 0) };
    let delivered = 0, onTime = 0, late = 0, sumLate = 0, maxLate = 0;
    for (let id = 1; id < N.length; id++) {
      const d = S.deliveries[id], state = Schedule.orderState(S, id, t), done = state === 'delivered', delta = done ? d.t - st.promised[id] : null;
      if (done) { delivered++; if (delta > 0) { late++; sumLate += delta; maxLate = Math.max(maxLate, delta); } else onTime++; }
      R.orders.push({ id, type: N[id].type, w: N[id].w, by: d.by === 'TRUCK' ? 'TRUCK' : d.by, placed: UI.clock(st.placedAt[id] || 0), eta: UI.clock(st.promised[id]),
        done: done ? UI.clock(d.t) : '\u2013', delta: done ? (delta > 0 ? '+' : '') + Math.round(delta) + ' min' : '\u2013',
        status: done ? (delta > 0 ? 'Delayed' : 'On time') : (state === 'transit' ? 'On the way' : 'Scheduled'), cls: done ? (delta > 0 ? 'late' : 'ontime') : state });
    }
    Object.assign(R, { delivered, total: N.length - 1, onTime, late, avgLate: late ? sumLate / late : 0, maxLate, endT: st.finished ? S.endT : t });
    R.cost = TD.planCost(st.inst, st.plan);
    let moving = 0, service = 0, waiting = 0, truckCust = 0;
    S.stops.forEach((s, i) => { if (i > 0) moving += s.arrive - S.stops[i - 1].depart; service += s.serviceEnd - s.arrive; waiting += s.depart - s.serviceEnd; });
    Object.values(S.deliveries).forEach(d => { if (d.by === 'TRUCK' && d.t <= t) truckCust++; });
    R.waitMin = waiting;
    R.routes.push({ key: 'TRUCK', name: 'Truck', trips: S.last - 1 + ' stops', km: S.totalTruckKm, customers: truckCust, active: moving + service, idle: waiting, done: t >= S.stops[S.last].arrive });
    ['U1', 'U2'].forEach(d => {
      const l = S.byDrone[d]; let km = 0, cu = 0, act = 0, idle = 0;
      l.forEach(so => { km += so.flown; cu += so.custs.filter(c => S.deliveries[c].t <= t).length; act += so.returnT - so.launchT; idle += so.dockT - so.returnT; });
      R.routes.push({ key: d, name: 'Drone ' + d, trips: l.length + (l.length === 1 ? ' sortie' : ' sorties'), km, customers: cu, active: act, idle, done: l.every(so => t >= so.dockT) });
    });
    return R;
  }
  function openReport() {
    const R = buildReport(); UI.report(R);
    setTimeout(() => {
      // what-if on the same set of orders: plan them from scratch, then compare nominal timing with the AND-OR buffer
      const p = TD.buildPlan(st.inst, TD.allCustomerIds(st.inst), { mode: 'csp' }); p.lock = -1;
      const study = TD.waitingStudy(st.inst, p, { severity: st.sev, trials: 300, seed: st.seed });
      UI.bufferStudy(study, R.waitMin, st.buffer, R.total);
    }, 60);
  }
  function download(name, text, type) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }

  /* ------------------------------------------------------------ benchmark */
  function runBench() {
    const btn = $('btnBench'), rows = []; btn.disabled = true; let i = 0; const sizes = [30, 60, 100];
    (function next() {
      if (i >= sizes.length) { $('benchStatus').textContent = 'Done. Run it again for slightly different timings.'; btn.disabled = false; return; }
      const n = sizes[i++]; $('benchStatus').textContent = `Running ${n} customers…`;
      setTimeout(() => { rows.push(TD.benchmark([n], [1, 2, 3], 3)[0]); UI.bench(rows); next(); }, 30);
    })();
  }

  /* ------------------------------------------------------------------ boot */
  function boot() {
    UI.init({
      onSpeed: v => { st.speed = v; }, onBase: v => MapView.setBase(v),
      onWeather: v => { if (!st.started) UI.weatherChip(v, calcP90(v)); }
    });
    MapView.init('map', CFG.hub, {
      onMapClick: k => addOrders([orderFromForm(k.x, k.y)]),
      onOutside: () => UI.toast('Orders must be inside the dashed service area.', 'warn'),
      onNoTiles: () => { UI.noTiles(true); UI.toast('Offline: showing the schematic grid instead of map tiles.', 'warn'); }
    });
    $('btnPlay').addEventListener('click', play); $('btnStart2').addEventListener('click', play);
    $('btnRestart').addEventListener('click', newMission); $('btnGenerate').addEventListener('click', newMission);
    $('btnRandom').addEventListener('click', () => addOrders([randomOrder()]));
    $('btnBurst').addEventListener('click', () => addOrders([1, 2, 3, 4, 5].map(randomOrder)));
    $('follow').addEventListener('change', e => { st.follow = e.target.checked; });
    $('btnFit').addEventListener('click', () => MapView.resetView());
    $('btnReport').addEventListener('click', openReport);
    $('btnResearch').addEventListener('click', () => { $('researchModal').hidden = false; });
    $('btnBench').addEventListener('click', runBench);
    $('btnCsv').addEventListener('click', () => download('mission-orders.csv', UI.csv(buildReport()), 'text/csv'));
    $('btnAgain').addEventListener('click', () => { $('reportModal').hidden = true; newMission(); });
    document.addEventListener('keydown', e => { if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); play(); } });
    window.addEventListener('resize', () => MapView.invalidate());
    newMission();
  }
  window.addEventListener('DOMContentLoaded', boot);
})();
