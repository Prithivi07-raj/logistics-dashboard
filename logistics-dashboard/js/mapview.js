/* ============================================================================
 * mapview.js - everything drawn on the Leaflet map.
 *
 *   MapView.init(containerId, hub, callbacks)
 *   MapView.setInstance(inst)            draw hub + all customers
 *   MapView.addCustomer(node, fresh)     drop a new order marker (animated)
 *   MapView.setPlan(S)                   (re)draw truck route + drone flight paths
 *   MapView.frame(S, t, follow)          move the truck/drones and update marker states
 *   MapView.pulse(cid, text)             delivery "pop" effect
 *   MapView.setBase(name)                dark | light | street | satellite
 *
 * Coordinates: the planner works in km on a 10 x 10 grid. toLatLng() projects that
 * grid onto real coordinates around the hub (equirectangular, fine at city scale).
 * ========================================================================== */
(function () {
  'use strict';
  const L = window.L;
  let map, hub, inst, S, cb = {};
  let baseLayer, baseName = 'dark', tileOk = 0, tileErr = 0;
  const cust = {};                       // id -> { marker, el, state, by }
  let depotMarker, truck, drones = {}, areaRect;
  let routeBase, routeDone, pathLayers = {}, verts = [], frameNo = 0, lastFollow = 0;

  const BASES = {
    dark: { url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', attr: '&copy; OpenStreetMap contributors &copy; CARTO', cls: 'base-dark' },
    light: { url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', attr: '&copy; OpenStreetMap contributors &copy; CARTO', cls: 'base-light' },
    street: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attr: '&copy; OpenStreetMap contributors', cls: 'base-light' },
    satellite: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attr: 'Imagery &copy; Esri', cls: 'base-dark' }
  };

  /* ------------------------------------------------------------- projection */
  function toLatLng(x, y) {
    const lat = hub.lat + (y - 5) / 111.32;
    const lng = hub.lng + (x - 5) / (111.32 * Math.cos(hub.lat * Math.PI / 180));
    return [lat, lng];
  }
  function toKm(latlng) {
    return { x: 5 + (latlng.lng - hub.lng) * 111.32 * Math.cos(hub.lat * Math.PI / 180), y: 5 + (latlng.lat - hub.lat) * 111.32 };
  }

  /* ------------------------------------------------------------------ icons */
  const SVG = {
    truck: '<svg viewBox="0 0 28 54" width="36" height="70" aria-hidden="true"><rect x="3" y="2" width="22" height="14" rx="5" fill="#fbbf24" stroke="#0b1220" stroke-width="1.6"/><rect x="6" y="5" width="16" height="6" rx="2" fill="#0b1220" opacity=".75"/><rect x="2" y="18" width="24" height="33" rx="3" fill="#e5e7eb" stroke="#0b1220" stroke-width="1.6"/><rect x="5" y="21" width="18" height="27" rx="2" fill="#cbd5e1"/><circle class="pad u1" cx="10" cy="30" r="4.2"/><circle class="pad u2" cx="18.5" cy="40" r="4.2"/></svg>',
    drone: '<svg viewBox="0 0 40 40" width="52" height="52" aria-hidden="true"><path d="M8 8L32 32M32 8L8 32" stroke="#0b1220" stroke-width="3.2" stroke-linecap="round"/><circle class="rotor" cx="8" cy="8" r="7"/><circle class="rotor" cx="32" cy="8" r="7"/><circle class="rotor" cx="8" cy="32" r="7"/><circle class="rotor" cx="32" cy="32" r="7"/><rect x="14" y="14" width="12" height="12" rx="3.5" class="hull"/><circle cx="20" cy="20" r="2" fill="#0b1220"/></svg>',
    depot: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 10l9-6 9 6v10H3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8 20v-6h8v6" fill="none" stroke="currentColor" stroke-width="2"/></svg>'
  };
  function divIcon(html, cls, size, anchor) { return L.divIcon({ html, className: cls || '', iconSize: size, iconAnchor: anchor || [size[0] / 2, size[1] / 2] }); }

  /* ------------------------------------------------------------------- init */
  function init(id, hubCfg, callbacks) {
    hub = hubCfg; cb = callbacks || {};
    map = L.map(id, { zoomControl: false, attributionControl: true, zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 10, maxZoom: 17, preferCanvas: false });
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.control.scale({ position: 'bottomleft', imperial: false }).addTo(map);
    setBase('dark');
    const sw = toLatLng(0, 0), ne = toLatLng(10, 10);
    areaRect = L.rectangle([sw, ne], { className: 'service-area', interactive: false, weight: 1.5, dashArray: '6 8', fill: false }).addTo(map);
    map.fitBounds([sw, ne], { padding: [30, 30] });
    map.on('click', e => { if (cb.onMapClick) { const k = toKm(e.latlng); if (k.x >= 0 && k.x <= 10 && k.y >= 0 && k.y <= 10) cb.onMapClick(k); else if (cb.onOutside) cb.onOutside(); } });
    const el = map.getContainer(); el.classList.add('no-tiles-check');
    setTimeout(() => { if (!tileOk && tileErr) { el.classList.add('no-tiles'); if (cb.onNoTiles) cb.onNoTiles(); } }, 2200);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    return map;
  }

  function setBase(name) {
    const b = BASES[name] || BASES.dark; baseName = name;
    if (baseLayer) map.removeLayer(baseLayer);
    baseLayer = L.tileLayer(b.url, { attribution: b.attr, subdomains: 'abcd', maxZoom: 19, crossOrigin: true });
    baseLayer.on('tileload', () => { tileOk++; map.getContainer().classList.remove('no-tiles'); });
    baseLayer.on('tileerror', () => { tileErr++; });
    baseLayer.addTo(map); baseLayer.bringToBack();
    const c = map.getContainer(); c.classList.remove('base-dark', 'base-light'); c.classList.add(b.cls);
  }

  /* -------------------------------------------------------------- instance */
  function setInstance(instance) {
    inst = instance;
    Object.values(cust).forEach(c => map.removeLayer(c.marker)); for (const k in cust) delete cust[k];
    if (depotMarker) map.removeLayer(depotMarker);
    [truck && truck.marker, ...Object.values(drones).map(d => d.marker)].forEach(m => m && map.removeLayer(m));
    clearPlanLayers(); drones = {}; truck = null;
    const d = inst.nodes[0];
    depotMarker = L.marker(toLatLng(d.x, d.y), { icon: divIcon('<div class="depot-pin">' + SVG.depot + '<b>HUB</b></div>', 'depot-icon', [64, 52], [32, 26]), zIndexOffset: 500, keyboard: false }).addTo(map);
    depotMarker.bindTooltip(hub.name, { direction: 'top', offset: [0, -20], className: 'tip' });
    for (let i = 1; i < inst.nodes.length; i++) addCustomer(inst.nodes[i], false);
    // vehicles
    truck = makeTruck(); drones.U1 = makeDrone('U1'); drones.U2 = makeDrone('U2');
  }

  function addCustomer(n, fresh) {
    const html = `<div class="pin t-${n.type}${fresh ? ' drop' : ''}"><span class="pin-n">${n.id}</span><i class="pin-tag">${n.type === 'D' ? '' : n.type}</i></div>`;
    const m = L.marker(toLatLng(n.x, n.y), { icon: divIcon(html, 'cust-icon', [34, 34], [17, 17]), keyboard: false, riseOnHover: true }).addTo(map);
    m.bindTooltip(`Order #${n.id} &middot; ${n.type === 'D' ? 'Delivery' : n.type === 'P' ? 'Pick-up' : 'Delivery + pick-up'} &middot; ${n.w} kg`, { direction: 'top', offset: [0, -14], className: 'tip' });
    const el = m.getElement().querySelector('.pin');
    cust[n.id] = { marker: m, el, state: 'scheduled', by: '' };
    el.classList.add('s-scheduled');
    if (fresh) {
      const ring = L.marker(toLatLng(n.x, n.y), { icon: divIcon('<div class="sonar"></div>', 'fx-icon', [120, 120]), interactive: false, zIndexOffset: -100 }).addTo(map);
      setTimeout(() => map.removeLayer(ring), 2600);
      setTimeout(() => el.classList.remove('drop'), 900);
    }
  }

  function makeTruck() {
    const marker = L.marker(toLatLng(5, 5), { icon: divIcon('<div class="truckveh"><div class="rot">' + SVG.truck + '</div><span class="tag">TRUCK</span></div>', 'veh-icon', [48, 72], [24, 36]), zIndexOffset: 900, keyboard: false }).addTo(map);
    const root = marker.getElement().querySelector('.truckveh');
    return { marker, root, rot: root.querySelector('.rot'), pad1: root.querySelector('.pad.u1'), pad2: root.querySelector('.pad.u2') };
  }
  function makeDrone(type) {
    const html = `<div class="drone ${type.toLowerCase()}"><div class="shadow"></div><div class="body">${SVG.drone}</div><span class="tag">${type}</span></div>`;
    const marker = L.marker(toLatLng(5, 5), { icon: divIcon(html, 'veh-icon', [58, 58]), zIndexOffset: 1000, keyboard: false, opacity: 0 }).addTo(map);
    const root = marker.getElement().querySelector('.drone');
    return { marker, root, body: root.querySelector('.body'), shadow: root.querySelector('.shadow'), visible: false };
  }

  /* ----------------------------------------------------------------- plan */
  function clearPlanLayers() {
    [routeBase, routeDone].forEach(l => l && map.removeLayer(l));
    Object.values(pathLayers).forEach(p => map.removeLayer(p.line)); pathLayers = {}; routeBase = routeDone = null;
  }
  function setPlan(sched, opts) {
    S = sched; clearPlanLayers();
    // truck route as a Manhattan polyline with the cumulative distance at each vertex
    verts = []; let d = 0;
    const st = S.stops;
    verts.push({ x: st[0].x, y: st[0].y, d: 0 });
    for (let i = 1; i < st.length; i++) {
      const a = st[i - 1], b = st[i];
      if (Math.abs(b.x - a.x) > 1e-9 && Math.abs(b.y - a.y) > 1e-9) { d += Math.abs(b.x - a.x); verts.push({ x: b.x, y: a.y, d }); d += Math.abs(b.y - a.y); } else d += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      verts.push({ x: b.x, y: b.y, d });
    }
    const ll = verts.map(v => toLatLng(v.x, v.y));
    routeBase = L.polyline(ll, { className: 'route-base', interactive: false }).addTo(map);
    routeDone = L.polyline([ll[0]], { className: 'route-done', interactive: false }).addTo(map);
    const N = inst.nodes;
    Object.values(S.sorties).forEach(so => {
      const pts = [N[so.launch]].concat(so.custs.map(c => N[c]), [N[so.land]]).map(n => toLatLng(n.x, n.y));
      const line = L.polyline(pts, { className: 'drone-path ' + so.drone.toLowerCase() + ' future', interactive: false }).addTo(map);
      pathLayers[so.id] = { line, so, cls: 'future' };
    });
    if (opts && opts.flash) {
      [routeBase, ...Object.values(pathLayers).map(p => p.line)].forEach(l => { const e = l.getElement(); if (e) { e.classList.add('flash'); setTimeout(() => e.classList.remove('flash'), 1400); } });
    }
    for (const id in cust) cust[id].by = (S.deliveries[id] || {}).by || '';
    applyOrderClasses(null);
  }

  /* ---------------------------------------------------------------- frame */
  function applyOrderClasses(t) {
    for (const id in cust) {
      const c = cust[id], st = t === null ? 'scheduled' : Schedule.orderState(S, +id, t), by = (S.deliveries[id] || {}).by || '';
      if (c.state !== st) { c.el.classList.remove('s-' + c.state); c.el.classList.add('s-' + st); c.state = st; }
      if (c.by !== by) { c.el.classList.remove('by-U1', 'by-U2', 'by-TRUCK'); if (by) c.el.classList.add('by-' + by); c.by = by; }
    }
  }
  function frame(sched, t, follow) {
    S = sched; frameNo++;
    const T = Schedule.truckState(S, t), ll = toLatLng(T.x, T.y);
    truck.marker.setLatLng(ll);
    truck.rot.style.transform = `rotate(${T.head}deg)`;
    truck.root.classList.toggle('moving', T.mode === 'moving');
    // drones
    const out = {};
    ['U1', 'U2'].forEach(type => {
      const D = Schedule.droneState(S, type, t), dr = drones[type]; out[type] = D;
      const pad = type === 'U1' ? truck.pad1 : truck.pad2;
      pad.classList.toggle('on', D.aboard); pad.classList.toggle('charging', D.phase === 'charging');
      if (D.aboard) { if (dr.visible) { dr.marker.setOpacity(0); dr.visible = false; } return; }
      if (!dr.visible) { dr.marker.setOpacity(1); dr.visible = true; }
      dr.marker.setLatLng(toLatLng(D.x, D.y));
      dr.root.classList.toggle('flying', D.phase === 'flying' || D.phase === 'launching');
      dr.root.classList.toggle('late', !!D.late);
      dr.root.classList.toggle('hover', D.phase === 'waiting' || D.phase === 'handover');
      if (D.phase === 'flying') dr.body.style.transform = `rotate(${D.head}deg)`;
      const lift = D.alt;
      dr.root.style.setProperty('--alt', lift);
      dr.shadow.style.transform = `translate(${6 + lift * 10}px, ${8 + lift * 12}px) scale(${1 - lift * 0.25})`;
      dr.shadow.style.opacity = 0.55 - lift * 0.25;
    });
    // route progress
    if (frameNo % 2 === 0) {
      const pts = [];
      for (let i = 0; i < verts.length; i++) { if (verts[i].d <= T.dist + 1e-9) pts.push(toLatLng(verts[i].x, verts[i].y)); else break; }
      pts.push(ll); routeDone.setLatLngs(pts);
    }
    // drone path styling (future / active / done)
    for (const id in pathLayers) {
      const p = pathLayers[id], so = p.so, cls = t < so.launchT ? 'future' : (t < so.dockT ? 'active' : 'done');
      if (cls !== p.cls) { const e = p.line.getElement(); if (e) { e.classList.remove(p.cls); e.classList.add(cls); } p.cls = cls; }
    }
    if (frameNo % 3 === 0) applyOrderClasses(t);
    // follow camera
    if (follow && frameNo - lastFollow > 20) {
      const b = map.getBounds().pad(-0.3); if (!b.contains(ll)) { map.panTo(ll, { animate: true, duration: 0.8, easeLinearity: 0.4 }); lastFollow = frameNo; }
    }
    return { truck: T, drones: out };
  }

  function pulse(cid, text) {
    const n = inst.nodes[cid]; if (!n) return;
    const m = L.marker(toLatLng(n.x, n.y), { icon: divIcon(`<div class="pop"><i></i><b>${text}</b></div>`, 'fx-icon', [90, 60], [45, 44]), interactive: false, zIndexOffset: 2000 }).addTo(map);
    setTimeout(() => map.removeLayer(m), 1600);
  }
  function focusOn(x, y) { map.panTo(toLatLng(x, y), { animate: true, duration: 0.7 }); }
  function resetView() { map.fitBounds([toLatLng(0, 0), toLatLng(10, 10)], { padding: [30, 30] }); }
  function invalidate() { map && map.invalidateSize(); }
  function activeBase() { return baseName; }

  window.MapView = { init, setBase, setInstance, addCustomer, setPlan, frame, pulse, focusOn, resetView, invalidate, activeBase, toLatLng, toKm };
})();
