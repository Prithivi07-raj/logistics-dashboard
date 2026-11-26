# Truck–Drone Control Tower

A live logistics dashboard for the **Classical AI for Truck–Drone Delivery** project.
A truck and two drones (U1 single-compartment, U2 multi-compartment) serve orders on a real
map of Chennai. Vehicles move smoothly in real time, new orders can be dropped on the map
while the mission is running, the plan updates instantly, and a full report opens at the end.

Plain HTML + CSS + JavaScript with [Leaflet](https://leafletjs.com) (included in `vendor/`).
**No build step, no `npm install`.**

## What you can do

| Feature | How |
|---|---|
| Watch the mission | Press **Start mission**. The truck drives its route, drones launch, fly to customers, hand over parcels and land back on the truck. |
| Speed | **1× to 20×** (1× = one simulated minute per real second). |
| Add an order live | **Click the map** (type and weight are set in *New order*), or press *Add random order* / *Add 5 at once*. A marker drops in, the route and drone paths redraw, and the new order is scheduled. |
| See why | **Re-plan** tab: which agents were legal, what was ruled out, local repair time vs a full rebuild. |
| Live feed and orders | **Live feed** logs every event with the clock time. **Orders** shows each order's agent, status, ETA and delivery time (click a row to centre the map). |
| Weather | *Weather* slider changes how late drones can be (headwind). |
| AND-OR delay buffer | Switch on before generating a mission; landing stops move so the truck's own travel time absorbs drone delay. |
| Camera | **Follow truck**, **Fit area**, map style (Dark / Light / Street / Satellite). |
| Results | **Report** opens automatically at the end (also from the top bar): KPIs, mission timeline chart, routes completed, per-order outcomes, orders added live, buffer analysis, CSV download. **Research** shows the Phase I report tables and a live benchmark. |

Keyboard: **Space** = start / pause, **Esc** = close a window.

## Run it in VS Code

### Option A: Live Server (easiest)
1. Unzip the folder, then **File → Open Folder…** and choose `logistics-dashboard`.
2. Open the **Extensions** panel (`Ctrl+Shift+X`), install **Live Server** (Ritwick Dey).
3. Right-click `index.html` → **Open with Live Server** (or click **Go Live** at the bottom right).
4. The dashboard opens at `http://127.0.0.1:5500`.

### Option B: Python (no extension)
1. In VS Code open **Terminal → New Terminal**.
2. Run `python -m http.server 5500` (macOS/Linux: `python3 -m http.server 5500`).
3. Open `http://localhost:5500`.

### Option C: double-click
`index.html` also works when opened directly.

> **Internet:** the street map tiles (CARTO / OpenStreetMap / Esri) are downloaded from the
> internet. Everything else works offline. Without internet the dashboard automatically
> switches to a dark schematic grid and shows a notice. The simulation is identical.

## Personalise
Edit **`js/config.js`**: your name, register number, college and guide (shown at the bottom of
the left panel), and the hub location (`hub.lat`, `hub.lng`) to move the whole simulation to
another city. The service area is always 10 km × 10 km around the hub.

## How it works

```
core.js      planner:   offline plan (NN + 2-opt + drone assignment), CSP repair
                        (unary pruning, MRV, LCV, forward checking), online repair,
                        AND-OR delay buffer, benchmark
schedule.js  timeline:  turns a plan into a timed mission; position/battery/state of the
                        truck and each drone at any minute t
mapview.js   map:       Leaflet layers, animated truck/drone markers, order pins, route glow
ui.js        panels:    KPIs, fleet cards, feed, orders table, re-plan explanation, report, Gantt
app.js       control:   mission state, animation loop, live re-planning, report
```

* **Animation.** `requestAnimationFrame` advances a mission clock. Every frame the map asks
  `schedule.js` where each vehicle is at that minute, so movement is smooth at any speed.
* **Live re-planning.** When an order arrives, the stop the truck has reached (or is heading to)
  and every drone that has launched are frozen. Only the part ahead is re-planned by the CSP
  repair, the schedule is rebuilt, and the past part of the schedule is identical (checked by
  `tests/schedule.test.js`), so nothing jumps on screen.
* **Road model.** The truck drives a Manhattan (grid) route, as in the base paper; drones fly
  straight lines (Euclidean). Road-network routing is not used.
* **Weather.** Each drone sortie gets a deterministic random delay from the seed and weather
  setting, so the same seed and weather always replay identically.
* **ETA.** The promised time of an order is its no-delay arrival time plus 10 minutes
  (`etaToleranceMin` in `config.js`). Later arrivals are reported as *Delayed*.

## Tests (optional, needs Node.js)
```
node tests/core.test.js        # planner invariants + CSP repair + benchmark
node tests/schedule.test.js    # timeline continuity, drone rules, re-plan never changes the past
```

## Files
```
index.html            page layout
css/dashboard.css     design, marker styles, animations
js/config.js          names, hub location, report numbers (edit me)
js/core.js            planning engine
js/schedule.js        mission timeline
js/mapview.js         Leaflet map layer
js/ui.js              panels and report
js/app.js             controller
vendor/leaflet/       Leaflet 1.9.4 (BSD-2-Clause)
tests/                node tests
```

## Notes for the viva
* The planner is a simplified version of the base paper's model: nearest-neighbour + 2-opt
  instead of ALNS-SA, a distance-based cost, no customer time windows.
* "Research results" shows the numbers from the Python experiments of the Phase I report.
  The live benchmark and the dashboard use this JavaScript engine, so their figures differ,
  but the direction is the same.
