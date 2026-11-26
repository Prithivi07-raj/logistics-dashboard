/* ============================================================================
 * ui.js - everything in the dashboard that is not the map: KPIs, fleet cards,
 * live feed, orders table, re-plan explanations, toasts, mission report, Gantt chart.
 * It only displays data handed to it by app.js (no planning logic in here).
 * ========================================================================== */
(function () {
  'use strict';
  const S = window.SITE, $ = id => document.getElementById(id);
  const el = {}; let rows = {}, feedN = 0;

  /* ---------------------------------------------------------- formatting */
  const pad = n => String(n).padStart(2, '0');
  function clock(min) {                                        // minutes since mission start -> "08:23"
    const total = S.startTime.h * 60 + S.startTime.m + Math.floor(min + 1e-9);
    return pad(Math.floor(total / 60) % 24) + ':' + pad(total % 60);
  }
  function dur(min) { min = Math.max(0, min); const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h} h ${pad(m)} min` : `${m} min`; }
  const f1 = x => x.toFixed(1), f2 = x => x.toFixed(2);
  const TYPE = { D: 'Delivery', P: 'Pick-up', DP: 'Both' };

  /* ---------------------------------------------------------------- init */
  function init(h) {
    document.querySelectorAll('[data-site]').forEach(e => { if (S[e.dataset.site]) e.textContent = S[e.dataset.site]; });
    // credit line inside the left panel (hidden)
    const c = $('credit');
    if (c) {
      c.style.display = 'none';
    }
    // tabs
    document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => tab(b.dataset.tab)));
    // speed + base style segments
    segment('speedSeg', 'speed', v => h.onSpeed(+v)); segment('baseSeg', 'base', v => h.onBase(v));
    // modals
    document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('.modal').hidden = true));
    document.querySelectorAll('.modal').forEach(m => m.addEventListener('mousedown', e => { if (e.target === m) m.hidden = true; }));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.modal').forEach(m => m.hidden = true); });
    $('nRange').addEventListener('input', () => { $('nVal').textContent = $('nRange').value; });
    $('sev').addEventListener('input', () => { $('sevVal').textContent = weatherName(+$('sev').value); h.onWeather && h.onWeather(+$('sev').value); });
    $('sevVal').textContent = weatherName(+$('sev').value);
    renderResearch();
  }
  function segment(id, attr, fn) {
    const box = $(id);
    box.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      box.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); fn(b.dataset[attr]);
    }));
  }
  function tab(name) {
    document.querySelectorAll('.tabs button').forEach(b => { b.classList.toggle('on', b.dataset.tab === name); b.setAttribute('aria-selected', b.dataset.tab === name); });
    document.querySelectorAll('.tabpane').forEach(p => p.classList.toggle('on', p.id === 'tab-' + name));
  }
  const weatherName = v => (v <= 0 ? 'Clear' : v <= 0.5 ? 'Light wind' : v <= 1 ? 'Breezy' : v <= 1.5 ? 'Windy' : 'Stormy');

  /* ------------------------------------------------------- top bar / toast */
  function setClock(t) { $('clock').textContent = clock(t); $('clockSub').textContent = 'Mission time ' + pad(Math.floor(t / 60)) + ':' + pad(Math.floor(t % 60)); }
  function setStatus(state, text) { const c = $('statusChip'); c.dataset.state = state; c.textContent = text; }
  function setPlay(playing, finished) {
    $('playLabel').textContent = finished ? 'Finished' : (playing ? 'Pause' : 'Start mission');
    $('playIcon').setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4l13 8-13 8z');
    $('btnPlay').disabled = !!finished;
  }
  function toast(text, kind) {
    const t = document.createElement('div'); t.className = 'toast ' + (kind || ''); t.textContent = text;
    $('toasts').appendChild(t); setTimeout(() => t.remove(), 4100);
    while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
  }
  function weatherChip(sev, p90) {
    const w = weatherName(sev);
    $('weatherChip').innerHTML = `<span>${sev <= 0.5 ? '\u2600\uFE0F' : sev <= 1 ? '\uD83C\uDF24\uFE0F' : sev <= 1.5 ? '\uD83D\uDCA8' : '\u26C8\uFE0F'}</span> ${w} · expected drone delay up to ${f1(p90)} min`;
  }
  function startCard(show, n, sorties, eta, buffer) {
    $('startCard').hidden = !show;
    if (show) {
      $('startTitle').textContent = `${n} orders planned`;
      $('startText').textContent = `${sorties} drone trips · estimated finish ${eta}` + (buffer ? ' · AND-OR delay buffer on' : '');
    }
  }
  function noTiles(show) { $('noTiles').classList.toggle('show', show); }

  /* ------------------------------------------------------------------ KPIs */
  function kpis(m) {
    $('kDelivered').textContent = `${m.delivered} / ${m.total}`; $('kDeliveredBar').style.width = (m.total ? m.delivered / m.total * 100 : 0) + '%';
    $('kTransit').textContent = m.transit; $('kTransitSub').textContent = m.transit === 1 ? 'order on the move' : 'orders on the move';
    $('kKm').textContent = f1(m.km) + ' km'; $('kKmBar').style.width = (m.kmTotal ? Math.min(100, m.km / m.kmTotal * 100) : 0) + '%';
    $('kFlights').textContent = `${m.flightsDone} / ${m.flights}`; $('kFlightsSub').textContent = m.airborne ? `${m.airborne} airborne now` : 'completed sorties';
    $('kWait').textContent = f1(m.wait) + ' min'; $('kCost').textContent = f2(m.cost); $('kCostSub').textContent = `truck ${f1(m.costTruck)} + drones ${f1(m.costDrone)}`;
  }
  function fleet(T, D, S, t, buffer) {
    const mode = { idle: ['Idle', ''], moving: ['Driving', 'live'], service: ['Handover', 'live'], waiting: ['Waiting', 'warn'], done: ['Back at hub', ''] }[T.mode];
    $('uTruckMode').textContent = mode[0]; $('uTruckMode').className = mode[1];
    const nm = id => (id === 0 ? 'the hub' : '#' + id);
    $('uTruckText').textContent = T.mode === 'moving' ? `Driving to ${nm(T.to)} · ${T.speed} km/h` : T.mode === 'service' ? `Serving ${nm(T.at)}` :
      T.mode === 'waiting' ? `Waiting at ${nm(T.at)} for a drone · ${f1(T.waitLeft)} min left` : T.mode === 'done' ? 'Route finished' : 'Waiting at the hub';
    const pct = S.totalTruckKm ? T.dist / S.totalTruckKm * 100 : 0;
    $('uTruckBar').style.width = pct + '%'; $('uTruckSub').textContent = `Route ${Math.round(pct)}% · stop ${T.lastIdx} of ${S.last}`;
    ['U1', 'U2'].forEach(k => {
      const d = D[k], live = d.phase === 'flying' || d.phase === 'launching' || d.phase === 'handover';
      const e = $('u' + k + 'Mode'); e.textContent = { docked: 'Docked', charging: 'Charging', launching: 'Launching', flying: 'Airborne', handover: 'Handover', waiting: 'Hovering' }[d.phase]; e.className = live ? 'live' : (d.phase === 'waiting' ? 'warn' : '');
      $('u' + k + 'Text').textContent = d.label + (d.late ? ` · headwind +${f1(d.late)} min` : '') + (d.so ? ` · sortie ${d.so.id}` : '');
      const b = Math.max(0, Math.min(100, d.battery)); $('u' + k + 'Bar').style.width = b + '%'; $('u' + k + 'Sub').textContent = `Battery ${Math.round(b)}%`;
    });
  }

  /* ------------------------------------------------------------------ feed */
  const ICON = { arrive: 'T', deliver: '\u2713', launch: '\u2191', land: '\u2193', wait: '\u2026', order: '+', replan: '\u21BB', done: '\u2691', info: 'i' };
  function feed(e) {
    const li = document.createElement('li');
    li.className = `k-${e.kind}` + (e.drone ? ' d-' + e.drone : '') + (e.delay > 0.5 ? ' late' : '');
    li.innerHTML = `<time>${clock(e.t)}</time><b class="ic">${ICON[e.kind] || 'i'}</b><span></span>`; li.querySelector('span').textContent = e.text;
    const ol = $('feed'); ol.insertBefore(li, ol.firstChild); feedN++;
    while (ol.children.length > 150) ol.lastChild.remove();
    $('feedCount').textContent = feedN;
  }
  function resetFeed() { $('feed').innerHTML = ''; feedN = 0; $('feedCount').textContent = 0; }

  /* ---------------------------------------------------------------- orders */
  function resetOrders() { $('ordersBody').innerHTML = ''; rows = {}; $('orderCount').textContent = 0; }
  function orders(list, onPick) {
    const body = $('ordersBody');
    list.forEach(o => {
      let r = rows[o.id];
      if (!r) {
        const tr = document.createElement('tr'); if (o.fresh) tr.className = 'fresh';
        tr.innerHTML = `<td></td><td></td><td></td><td></td><td></td><td></td>`; tr.addEventListener('click', () => onPick(o.id));
        body.appendChild(tr); r = rows[o.id] = { tr, c: Array.from(tr.children), last: '' };
        r.c[0].textContent = o.id; r.c[1].innerHTML = `<span class="badge ${o.type}">${o.type}</span> ${o.w} kg`;
      }
      const sig = o.by + o.state + o.eta + o.done + o.late; if (sig === r.last) return; r.last = sig;
      r.c[2].innerHTML = `<span class="badge ${o.by}">${o.by === 'TRUCK' ? 'Truck' : o.by}</span>`;
      const label = o.state === 'delivered' ? (o.late > 0 ? 'Delayed +' + Math.round(o.late) + ' min' : 'On time') : o.state === 'transit' ? 'On the way' : 'Scheduled';
      r.c[3].innerHTML = `<span class="badge ${o.state === 'delivered' ? (o.late > 0 ? 'late' : 'ontime') : o.state}">${label}</span>`;
      r.c[4].textContent = o.eta; r.c[5].textContent = o.done;
    });
    $('orderCount').textContent = list.length;
  }

  /* ---------------------------------------------------------------- re-plan */
  function replan(rec) {
    $('replanEmpty').hidden = true;
    const slow = Math.max(rec.fullMs, rec.localMs), w = ms => Math.max(2, ms / slow * 100);
    $('replanLatest').innerHTML = `<div class="rcard"><h3>Order${rec.cids.length > 1 ? 's' : ''} ${rec.cids.map(c => '#' + c).join(', ')} placed at ${clock(rec.t)}</h3>
      ${rec.explain.map(why).join('')}
      <div class="cmp">
        <div><span>Local CSP repair</span><span class="meter"><u style="width:${w(rec.localMs)}%"></u></span><b>${fms(rec.localMs)}</b></div>
        <div><span>Full rebuild</span><span class="meter"><u class="slow" style="width:${w(rec.fullMs)}%"></u></span><b>${fms(rec.fullMs)}</b></div>
        <div><span>Wasted attempts, CSP</span><span class="meter"><u style="width:2%"></u></span><b>${rec.cspWaste}</b></div>
        <div><span>Wasted attempts, naive</span><span class="meter"><u class="slow" style="width:${rec.naiveWaste ? Math.min(100, 10 + rec.naiveWaste * 8) : 2}%"></u></span><b>${rec.naiveWaste}</b></div>
      </div>
      <p>${rec.speed >= 1 ? f1(rec.speed) + '× faster than rebuilding' : 'comparable to a rebuild on this small plan'}. The visited route and every launched drone stayed untouched (${rec.frozen} stops frozen).</p></div>`;
    const li = document.createElement('li');
    li.innerHTML = `<b>${clock(rec.t)}</b> · ${rec.cids.map(c => '#' + c).join(', ')} → ${rec.agents.join(', ')} · ${fms(rec.localMs)} vs ${fms(rec.fullMs)}`;
    $('replanHistory').insertBefore(li, $('replanHistory').firstChild);
    $('replanCount').textContent = +$('replanCount').textContent + 1;
  }
  function resetReplan() { $('replanLatest').innerHTML = ''; $('replanHistory').innerHTML = ''; $('replanCount').textContent = 0; $('replanEmpty').hidden = false; }
  function why(x) {                                            // split the engine's sentence into headline + details
    const m = x.match(/^(.*?Legal options: [^.]*\.)(?: Ruled out before trying: (.*?)\.)? Chosen: (.*)\.$/);
    if (!m) return `<p class="why">${esc(x)}</p>`;
    return `<p class="why"><b>${esc(m[1])}</b><br>Chosen: ${esc(m[3])}</p>` + (m[2] ? `<details class="more"><summary>Why other options were ruled out</summary><p>${esc(m[2])}</p></details>` : '');
  }
  const fms = ms => (ms < 1 ? ms.toFixed(3) : ms < 10 ? ms.toFixed(2) : ms < 1000 ? ms.toFixed(1) : (ms / 1000).toFixed(2) + ' s') + (ms < 1000 ? ' ms' : '');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------------------------------------------------------------- report */
  function report(R) {
    $('reportKicker').textContent = R.finished ? 'Mission complete' : 'Mission in progress (partial results)';
    $('reportTitle').textContent = R.finished ? 'Delivery outcomes' : 'Outcomes so far';
    $('reportSub').textContent = `${S.hub.name} · ${R.seedText} · ${R.weather} · AND-OR buffer ${R.buffer ? 'on' : 'off'}`;
    const k = (label, val, sub, cls) => `<div class="rk ${cls || ''}"><span>${label}</span><b>${val}</b><small>${sub || ''}</small></div>`;
    $('reportKpis').innerHTML =
      k('Delivered', `${R.delivered} / ${R.total}`, R.finished ? 'all orders closed' : 'so far', R.delivered === R.total ? 'good' : '') +
      k('On time', R.total ? Math.round(R.onTime / Math.max(1, R.delivered) * 100) + '%' : '–', `${R.onTime} within ETA + ${S.etaToleranceMin} min`, R.late ? '' : 'good') +
      k('Delayed', R.late, R.late ? `avg +${f1(R.avgLate)} min, worst +${f1(R.maxLate)}` : 'none', R.late ? 'bad' : 'good') +
      k('Mission time', dur(R.endT), 'finished ' + clock(R.endT)) +
      k('Truck waiting', f1(R.waitMin) + ' min', 'idle for drones') +
      k('Plan cost', f2(R.cost.total), `truck ${f1(R.cost.truck)} + drones ${f1(R.cost.drone)}`) +
      k('Live orders', R.live, 'added after departure');
    $('gantt').innerHTML = gantt(R);
    $('routesTable').innerHTML = `<thead><tr><th>Vehicle</th><th class="num">Trips / stops</th><th class="num">Distance</th><th class="num">Customers</th><th class="num">Active</th><th class="num">Idle / waiting</th><th>Status</th></tr></thead><tbody>` +
      R.routes.map(r => `<tr><td><span class="badge ${r.key}">${r.name}</span></td><td class="num">${r.trips}</td><td class="num">${f1(r.km)} km</td><td class="num">${r.customers}</td><td class="num">${dur(r.active)}</td><td class="num">${dur(r.idle)}</td><td>${r.done ? '\u2713 completed' : 'in progress'}</td></tr>`).join('') + '</tbody>';
    $('outcomeTable').innerHTML = `<thead><tr><th>#</th><th>Type</th><th>Agent</th><th>Placed</th><th>ETA</th><th>Delivered</th><th class="num">Δ vs ETA</th><th>Status</th></tr></thead><tbody>` +
      R.orders.map(o => `<tr><td>${o.id}</td><td><span class="badge ${o.type}">${TYPE[o.type]}</span></td><td><span class="badge ${o.by}">${o.by === 'TRUCK' ? 'Truck' : o.by}</span></td><td>${o.placed}</td><td>${o.eta}</td><td>${o.done}</td><td class="num">${o.delta}</td><td><span class="badge ${o.cls}">${o.status}</span></td></tr>`).join('') + '</tbody>';
    $('replanReport').innerHTML = R.replans.length ? `<h3>Orders added during the mission</h3><div class="tablewrap"><table class="plain"><thead><tr><th>Time</th><th>Orders</th><th>Given to</th><th class="num">Local repair</th><th class="num">Full rebuild</th><th class="num">Speed-up</th><th class="num">Wasted: naive / CSP</th></tr></thead><tbody>` +
      R.replans.map(r => `<tr><td>${clock(r.t)}</td><td>${r.cids.map(c => '#' + c).join(', ')}</td><td>${r.agents.join(', ')}</td><td class="num">${fms(r.localMs)}</td><td class="num">${fms(r.fullMs)}</td><td class="num">${f1(r.speed)}×</td><td class="num">${r.naiveWaste} / ${r.cspWaste}</td></tr>`).join('') + '</tbody></table></div>' : '';
    $('btnAgain').textContent = 'Run again';
    $('reportModal').hidden = false;
  }
  function bufferStudy(st, actualWait, bufferOn, nOrders) {
    const R_N = nOrders;
    const mx = Math.max(st.nominalH, st.andorH, 1e-9);
    $('bufferReport').innerHTML = `<div>The same ${R_N} orders planned from scratch, over 300 random weather draws (buffer = 90th percentile, <b>${f1(st.p90)} min</b>):</div>
      <div class="bars"><div class="brow"><span>Nominal timing</span><span class="meter"><u style="width:${st.nominalH / mx * 100}%"></u></span><b>${f2(st.nominalH * 60)} min</b></div>
      <div class="brow"><span>AND-OR buffer</span><span class="meter"><u class="good" style="width:${st.andorH / mx * 100}%"></u></span><b>${f2(st.andorH * 60)} min</b></div></div>
      <p class="muted small" style="margin-top:10px">Expected truck waiting falls by <b>${Math.round(st.reduction * 100)}%</b> at a cost change of ${st.costBuffered >= st.costNominal ? '+' : ''}${f1((st.costBuffered - st.costNominal) / st.costNominal * 100)}%. In this run the truck actually waited <b>${f1(actualWait)} min</b> (buffer ${bufferOn ? 'on' : 'off'}).</p>`;
  }

  /* Gantt chart: truck + drone lanes over the whole mission. */
  function gantt(R) {
    const Sd = R.S, W = 900, LM = 74, RM = 12, TM = 8, LH = 34, GAP = 8, H = TM + 3 * (LH + GAP) + 24, end = Math.max(Sd.endT, 1);
    const x = t => LM + (W - LM - RM) * t / end;
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Mission timeline of the truck and drones"><defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#ef4444"/><rect width="2.4" height="6" fill="#fecaca"/></pattern></defs>`;
    const lanes = ['Truck', 'U1', 'U2'];
    lanes.forEach((n, i) => { const y = TM + i * (LH + GAP); s += `<rect class="lane" x="${LM}" y="${y}" width="${W - LM - RM}" height="${LH}" rx="6"/><text x="${LM - 10}" y="${y + LH / 2 + 4}" text-anchor="end">${n}</text>`; });
    const step = end > 150 ? 30 : 15;
    for (let t = 0; t <= end; t += step) s += `<line class="axis" x1="${x(t)}" x2="${x(t)}" y1="${TM}" y2="${H - 22}"/><text x="${x(t)}" y="${H - 8}" text-anchor="middle">${clock(t)}</text>`;
    const bar = (t0, t1, y, c, op, r) => (t1 - t0 > 0.02 ? `<rect x="${x(t0)}" y="${y}" width="${Math.max(1.2, x(t1) - x(t0))}" height="${LH - 10}" rx="${r || 3}" fill="${c}" opacity="${op || 1}"/>` : '');
    const y0 = TM + 5;
    for (let i = 0; i < Sd.stops.length; i++) {
      const st = Sd.stops[i];
      if (i > 0) s += bar(Sd.stops[i - 1].depart, st.arrive, y0, '#fbbf24');
      s += bar(st.arrive, st.serviceEnd, y0, '#60a5fa') + bar(st.serviceEnd, st.depart, y0, 'url(#hatch)');
    }
    ['U1', 'U2'].forEach((d, k) => {
      const y = TM + (k + 1) * (LH + GAP) + 5, col = d === 'U1' ? '#fb7185' : '#22d3ee';
      Sd.byDrone[d].forEach(so => {
        s += bar(so.launchT, so.takeoffT, y, '#94a3b8') + bar(so.takeoffT, so.returnT - so.delay, y, col) + bar(so.returnT - so.delay, so.returnT, y, 'url(#hatch)') + bar(so.returnT, so.dockT, y, '#64748b', 0.7);
        so.hovers.forEach(h => { s += `<rect x="${x(h.t0)}" y="${y}" width="${Math.max(1.5, x(h.t1) - x(h.t0))}" height="${LH - 10}" fill="#fff" opacity=".9"/>`; });
      });
    });
    s += '</svg>';
    return s + `<div class="gkey"><span><i style="background:#fbbf24"></i>Truck driving</span><span><i style="background:#60a5fa"></i>Truck handover</span><span><i style="background:repeating-linear-gradient(45deg,#ef4444 0 3px,#fecaca 3px 5px)"></i>Truck waiting / headwind delay</span><span><i style="background:#fb7185"></i>U1 flight</span><span><i style="background:#22d3ee"></i>U2 flight</span><span><i style="background:#fff"></i>Customer handover</span><span><i style="background:#64748b"></i>Drone waiting for truck</span></div>`;
  }

  function csv(R) {
    const head = ['Order', 'Type', 'Weight_kg', 'Agent', 'Placed', 'ETA', 'Delivered', 'Delta_min', 'Status'];
    const lines = [head.join(',')].concat(R.orders.map(o => [o.id, o.type, o.w, o.by, o.placed, o.eta, o.done, o.delta, o.status].join(',')));
    return lines.join('\n');
  }

  /* ------------------------------------------------------ research results */
  function renderResearch() {
    const r = S.report;
    $('resInfeasible').innerHTML = '<thead><tr><th>Customers</th><th class="num">CSP repair</th><th class="num">Naive repair</th></tr></thead><tbody>' + r.infeasible.map(x => `<tr><td>${x.n}</td><td class="num">${f1(x.csp)}</td><td class="num">${f1(x.naive)}</td></tr>`).join('') + '</tbody>';
    $('resReaction').innerHTML = '<thead><tr><th>Customers</th><th class="num">Incremental repair (ms)</th><th class="num">Full replan (ms)</th><th class="num">Speed-up</th></tr></thead><tbody>' + r.reaction.map(x => `<tr><td>${x.n}</td><td class="num">${x.inc.toFixed(3)}</td><td class="num">${x.full.toFixed(3)}</td><td class="num">${x.x}×</td></tr>`).join('') + '</tbody>';
    const w = r.waiting;
    $('resWaiting').innerHTML = `<thead><tr><th>Measure</th><th class="num">Nominal-only</th><th class="num">AND-OR buffer</th></tr></thead><tbody><tr><td>Total real-time waiting (${w.trips} trips)</td><td class="num">${w.nominalH} h</td><td class="num">${w.andorH} h</td></tr><tr><td>Buffer per trip (90th percentile)</td><td class="num">–</td><td class="num">${w.bufferMin} min</td></tr><tr><td>Reduction in waiting</td><td class="num">–</td><td class="num">${w.cutPct}%</td></tr></tbody>`;
  }
  function bench(rows) {
    const t = $('benchTable'); t.hidden = false; $('benchNote').hidden = false;
    t.innerHTML = '<thead><tr><th>Customers</th><th class="num">Infeasible, naive</th><th class="num">Infeasible, CSP</th><th class="num">Full rebuild (ms)</th><th class="num">Local repair (ms)</th><th class="num">Speed-up</th><th class="num">Waiting cut</th></tr></thead><tbody>' +
      rows.map(r => `<tr><td>${r.n}</td><td class="num">${f1(r.infeasibleTrial)}</td><td class="num">${f1(r.infeasibleCSP)}</td><td class="num">${f2(r.fullMs)}</td><td class="num">${r.localMs.toFixed(3)}</td><td class="num">${Math.round(r.speedup)}×</td><td class="num">${Math.round(r.waitCut * 100)}%</td></tr>`).join('') + '</tbody>';
  }

  window.UI = { init, tab, clock, dur, setClock, setStatus, setPlay, toast, weatherChip, weatherName, startCard, noTiles, kpis, fleet, feed, resetFeed, resetOrders, orders, replan, resetReplan, report, bufferStudy, csv, bench, fms };
})();
