/* ============================================================================
 * schedule.js - turns a PLAN (from core.js) into a timed MISSION.
 *
 *  buildSchedule(inst, plan, delays)  ->  schedule object
 *  truckState(S, t)                   ->  where the truck is and what it is doing
 *  droneState(S, drone, t)            ->  where a drone is, its phase and battery
 *  orderState(S, cid, t)              ->  scheduled | transit | delivered
 *
 * Time `t` is in simulated MINUTES since the mission started (08:00).
 * Positions are in kilometres on the 10 km x 10 km service area (x east, y north).
 * The same plan always produces the same schedule, which is what lets the app
 * re-plan in the middle of a run: the past part of the schedule never changes.
 * Works in the browser (window.Schedule) and in Node.
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.Schedule = factory(root.TD);
})(typeof self !== 'undefined' ? self : this, function (TD) {
  'use strict';
  const P = TD.PARAMS;
  const CHARGE_PER_MIN = 100 / 8;          // a docked drone recharges fully in 8 minutes

  /* Deterministic delay of one sortie (minutes). Same seed + same sortie id = same weather. */
  function delayFor(sortieId, seed, severity) {
    const r = TD.rng(seed * 131 + sortieId * 7919 + 17);
    return TD.sampleDelay(r, severity);
  }
  function delayMap(plan, seed, severity) {
    const m = {}; plan.sorties.forEach(s => { m[s.id] = delayFor(s.id, seed, severity); }); return m;
  }

  /* ---------------------------------------------------------------- build */
  function buildSchedule(inst, plan, delays) {
    delays = delays || {};
    const N = inst.nodes, route = plan.route, last = route.length - 1;
    const launchesAt = [], landsAt = [];
    for (const s of plan.sorties) {
      const i = TD.stopIdx(plan, s.launch, true), j = TD.stopIdx(plan, s.land, false);
      (launchesAt[i] = launchesAt[i] || []).push(s);
      (landsAt[j] = landsAt[j] || []).push(s);
    }
    const stops = [], sorties = {}, deliveries = {}, waits = [], events = [];
    const ev = (t, kind, text, extra) => events.push(Object.assign({ t, kind, text, key: kind + ':' + text }, extra));
    const nm = id => (id === 0 ? 'Depot' : '#' + id);
    let cum = 0;

    for (let idx = 0; idx <= last; idx++) {
      const node = N[route[idx]];
      let arrive = 0;
      if (idx > 0) {
        const prev = stops[idx - 1], d = TD.man(N[route[idx - 1]], node);
        arrive = prev.depart + d / P.vT * 60; cum += d;
      }
      const isCust = idx > 0 && idx < last;
      let t = arrive;
      if (isCust) {
        t = arrive + P.serviceMin;
        deliveries[route[idx]] = { t, arrive, by: 'TRUCK', stopIdx: idx };
        ev(arrive, 'arrive', `Truck arrived at ${nm(route[idx])}`, { cid: route[idx] });
        ev(t, 'deliver', `${verb(node.type, true)} ${nm(route[idx])} by truck`, { cid: route[idx], by: 'TRUCK' });
      } else if (idx === last && idx > 0) ev(arrive, 'arrive', 'Truck is back at the depot');
      const ready = t;
      for (const s of landsAt[idx] || []) {                        // drones coming home to this stop
        const so = sorties[s.id];
        if (so.returnT > t) {
          waits.push({ idx, t0: t, t1: so.returnT, sid: s.id, drone: s.drone });
          ev(t, 'wait', `Truck waiting at ${nm(route[idx])} for ${s.drone}`, { sid: s.id, drone: s.drone });
          t = so.returnT;
        }
      }
      for (const s of landsAt[idx] || []) {
        const so = sorties[s.id]; so.dockT = Math.max(so.returnT, ready); so.landIdx = idx;
        ev(so.returnT, 'land', `${s.drone} landed at ${nm(route[idx])}` + (so.delay > 0.5 ? ` (${so.delay.toFixed(1)} min late)` : ''), { sid: s.id, drone: s.drone, delay: so.delay });
      }
      const depart = t;
      stops[idx] = { idx, id: route[idx], x: node.x, y: node.y, arrive, serviceEnd: isCust ? arrive + P.serviceMin : arrive, ready, depart, cum };
      for (const s of launchesAt[idx] || []) {                     // drones leaving from this stop
        sorties[s.id] = makeSortie(s, depart, delays[s.id] || 0, idx);
        ev(depart, 'launch', `${s.drone} launched from ${nm(route[idx])} to ${s.custs.map(nm).join(', ')}`, { sid: s.id, drone: s.drone });
      }
    }

    function makeSortie(s, tl, delay, launchIdx) {
      const pts = [N[s.launch]].concat(s.custs.map(c => N[c]), [N[s.land]]);
      const v = s.drone === 'U1' ? P.vU1 : P.vU2, eps = s.drone === 'U1' ? P.eps1 : P.eps2;
      let cur = tl + P.launchMin, flown = 0;
      const legs = [], hovers = [];
      for (let k = 1; k < pts.length; k++) {
        const d = TD.euc(pts[k - 1], pts[k]);
        let dur = d / v * 60; const isReturn = k === pts.length - 1;
        if (isReturn) dur += delay;                                 // headwind on the way home
        legs.push({ t0: cur, t1: cur + dur, a: pts[k - 1], b: pts[k], dist: d, flownBefore: flown, head: isReturn ? delay : 0 });
        flown += d; cur += dur;
        if (!isReturn) {
          const cid = s.custs[k - 1];
          hovers.push({ t0: cur, t1: cur + P.serviceMin, at: pts[k], cid });
          deliveries[cid] = { t: cur + P.serviceMin, arrive: cur, by: s.drone, sid: s.id };
          ev(cur + P.serviceMin, 'deliver', `${verb(N[cid].type, true)} ${nm(cid)} by ${s.drone}`, { cid, by: s.drone, sid: s.id });
          cur += P.serviceMin;
        }
      }
      return { id: s.id, drone: s.drone, custs: s.custs.slice(), launch: s.launch, land: s.land, launchIdx,
               launchT: tl, takeoffT: tl + P.launchMin, returnT: cur, dockT: cur, landIdx: -1, delay, flown, eps,
               legs, hovers, usedPct: Math.min(100, flown / eps * 100) };
    }
    function verb(type, past) { return type === 'P' ? 'Collected' : (type === 'DP' ? 'Delivered & collected' : 'Delivered'); }

    for (const id in sorties) if (sorties[id].landIdx < 0) sorties[id].landIdx = last;
    let end = stops[last].depart;
    for (const id in sorties) end = Math.max(end, sorties[id].dockT);
    ev(end, 'done', 'Mission complete: all vehicles are back at the depot');
    events.sort((a, b) => a.t - b.t);

    // per-drone ordered sortie lists (used for battery and state queries)
    const byDrone = { U1: [], U2: [] };
    Object.values(sorties).forEach(s => byDrone[s.drone].push(s));
    byDrone.U1.sort((a, b) => a.launchT - b.launchT); byDrone.U2.sort((a, b) => a.launchT - b.launchT);
    return { inst, plan, stops, sorties, byDrone, deliveries, waits, events, endT: end, totalTruckKm: cum, last };
  }

  /* ---------------------------------------------------------------- truck */
  function lpath(a, b, d) {                                       // Manhattan path: east/west first, then north/south
    const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
    const sx = Math.sign(b.x - a.x) || 1, sy = Math.sign(b.y - a.y) || 1;
    if (d <= dx) return { x: a.x + sx * d, y: a.y, head: sx > 0 ? 90 : 270 };
    const r = Math.min(d - dx, dy);
    return { x: b.x, y: a.y + sy * r, head: dy < 1e-9 ? (sx > 0 ? 90 : 270) : (sy > 0 ? 0 : 180) };
  }
  /* Polyline (km) of the whole truck route, plus the cumulative distance at every stop. */
  function routePath(S) {
    const pts = [{ x: S.stops[0].x, y: S.stops[0].y }], cum = [0];
    for (let i = 1; i < S.stops.length; i++) {
      const a = S.stops[i - 1], b = S.stops[i];
      if (Math.abs(b.x - a.x) > 1e-9 && Math.abs(b.y - a.y) > 1e-9) pts.push({ x: b.x, y: a.y });
      pts.push({ x: b.x, y: b.y });
      cum.push(b.cum);
    }
    return { pts, cum };
  }
  function truckState(S, t) {
    const st = S.stops, L = S.last;
    if (t <= 0) return { x: st[0].x, y: st[0].y, head: 0, mode: 'idle', lastIdx: 0, nextIdx: 1, dist: 0, speed: 0 };
    for (let i = 0; i <= L; i++) {
      const s = st[i];
      if (t >= s.arrive && t < s.serviceEnd) return { x: s.x, y: s.y, head: 0, mode: 'service', lastIdx: i, nextIdx: Math.min(L, i + 1), dist: s.cum, speed: 0, at: s.id };
      if (t >= s.serviceEnd && t < s.depart) return { x: s.x, y: s.y, head: 0, mode: 'waiting', lastIdx: i, nextIdx: Math.min(L, i + 1), dist: s.cum, speed: 0, at: s.id, waitLeft: s.depart - t };
      if (i < L && t >= s.depart && t < st[i + 1].arrive) {
        const n = st[i + 1], f = (t - s.depart) / Math.max(1e-9, n.arrive - s.depart);
        const total = TD.man(s, n), d = f * total, p = lpath(s, n, d);
        return { x: p.x, y: p.y, head: p.head, mode: 'moving', lastIdx: i, nextIdx: i + 1, dist: s.cum + d, speed: P.vT, to: n.id };
      }
    }
    const e = st[L]; return { x: e.x, y: e.y, head: 0, mode: 'done', lastIdx: L, nextIdx: L, dist: e.cum, speed: 0 };
  }

  /* --------------------------------------------------------------- drones */
  function batteryBefore(S, drone, so) {                           // charge level when `so` takes off
    let level = 100, dock = 0;
    for (const s of S.byDrone[drone]) {
      if (s === so) return Math.min(100, level + (s.launchT - dock) * CHARGE_PER_MIN);
      level = Math.max(0, Math.min(100, level + (s.launchT - dock) * CHARGE_PER_MIN) - s.usedPct);
      dock = s.dockT;
    }
    return 100;
  }
  function droneState(S, drone, t) {
    const list = S.byDrone[drone], T = truckState(S, t);
    let prev = null;
    for (const so of list) {
      if (t >= so.launchT && t < so.dockT) {
        const b0 = batteryBefore(S, drone, so);
        const base = { sid: so.id, so, aboard: false };
        if (t < so.takeoffT) return Object.assign(base, { phase: 'launching', x: S.stops[so.launchIdx].x, y: S.stops[so.launchIdx].y, alt: 0, battery: b0, label: 'Launching' });
        const used = km => b0 - km / so.eps * 100;                   // battery after flying `km`
        for (const h of so.hovers) if (t >= h.t0 && t < h.t1) {
          const before = so.legs.filter(l => l.t1 <= h.t0).reduce((m, l) => m + l.dist, 0);
          return Object.assign(base, { phase: 'handover', x: h.at.x, y: h.at.y, alt: 0.4, battery: used(before), cid: h.cid, label: 'Handing over #' + h.cid });
        }
        for (const lg of so.legs) if (t >= lg.t0 && t < lg.t1) {
          const f = (t - lg.t0) / Math.max(1e-9, lg.t1 - lg.t0), isHome = lg === so.legs[so.legs.length - 1];
          return Object.assign(base, { phase: 'flying', x: lg.a.x + (lg.b.x - lg.a.x) * f, y: lg.a.y + (lg.b.y - lg.a.y) * f,
            head: Math.atan2(lg.b.x - lg.a.x, lg.b.y - lg.a.y) * 180 / Math.PI, alt: 1, battery: used(lg.flownBefore + lg.dist * f),
            label: isHome ? 'Returning to truck' : 'Flying to customer', late: lg.head > 0.5 ? lg.head : 0 });
        }
        // after the last leg, before docking: hovering over the landing stop waiting for the truck
        const stop = S.stops[so.landIdx];
        return Object.assign(base, { phase: 'waiting', x: stop.x, y: stop.y, alt: 0.6, battery: used(so.flown), label: 'Waiting for truck to arrive' });
      }
      if (t >= so.dockT) prev = so;
    }
    const level = prev ? Math.min(100, Math.max(0, batteryBefore(S, drone, prev) - prev.usedPct) + (t - prev.dockT) * CHARGE_PER_MIN) : 100;
    return { phase: level < 99.5 ? 'charging' : 'docked', aboard: true, x: T.x, y: T.y, alt: 0, battery: level, label: level < 99.5 ? 'Charging on truck' : 'Docked on truck' };
  }
  /* --------------------------------------------------------------- orders */
  function orderState(S, cid, t) {
    const d = S.deliveries[cid]; if (!d) return 'scheduled';
    if (t >= d.t) return 'delivered';
    if (d.by === 'TRUCK') return t >= S.stops[d.stopIdx - 1].depart ? 'transit' : 'scheduled';
    const so = S.sorties[d.sid]; return so && t >= so.launchT ? 'transit' : 'scheduled';
  }

  /* Which stop index may be frozen at time t: everything the truck has reached or is heading to. */
  function lockIndex(S, t) { const T = truckState(S, t); return T.mode === 'moving' ? T.nextIdx : T.lastIdx; }

  return { buildSchedule, truckState, droneState, orderState, routePath, lockIndex, delayFor, delayMap, CHARGE_PER_MIN };
});
