# Three.js Lab — Offline 3D Playground & Mini-Games

**Play Live:** [https://ludaman.github.io/threeJSFun/](https://ludaman.github.io/threeJSFun/)

A zero-CDN, zero-bundler, offline-first Three.js playground and mini-game lab built for both desktop and mobile browsers (and ready for **GitHub Pages**).

## Live Features

### 1. Modeler
- **Procedural Geometry:** `TorusKnotGeometry`, `IcosahedronGeometry` (Crystal), `LatheGeometry` (Vase), `ExtrudeGeometry` (Beveled Star), `TubeGeometry` (Spiral Loop), and vertex-displaced Wave Terrain.
- **Materials:** `MeshStandardMaterial` (PBR), `MeshPhysicalMaterial` (Clearcoat & Iridescence), `MeshToonMaterial`, `MeshNormalMaterial`, Hologram Wireframe, and `PointsMaterial`.
- **Interactive Raycasting:** Tap or click any 3D object to inspect hit distance and surface normal.
- **`.GLB` Export:** Export your procedural 3D scene directly to a binary `.glb` model offline via `GLTFExporter`.

### 2. Lights & Bloom
- **Offline Studio IBL:** Procedural reflections via `PMREMGenerator` + `RoomEnvironment` (no external HDRIs required).
- **Real-Time Shadows & Orbiting Lights:** `PCFSoftShadowMap` shadows and animated colored `PointLight`s.
- **Post-Processing:** Toggle GPU `UnrealBloomPass` via `EffectComposer` + `OutputPass`.

### 3. Swarm (Mobile GPU Scaling)
- **`InstancedMesh`:** Animate 50–1,500 3D crystals in a single draw call.
- **`THREE.Points` Galaxy:** Render 500–12,000 vertex-colored spiral particles.
- **Live Telemetry:** Watch FPS, draw calls, and triangle counts update live from `renderer.info.render`.

### 4. GLSL Shader
- Custom `ShaderMaterial` with GPU vertex displacement and Fresnel rim glow (`Plasma Core`, `Ripple Orb`, and `Cyber Grid`).

### 5. Mini-Games
Four playable, self-contained 3D mini-games in [`js/games.js`](js/games.js) showing common Three.js game patterns:
- **Star Runner:** 3-lane endless dodger using `THREE.Group` banking, `FogExp2`, scrolling `GridHelper`, and `Box3` collision.
- **Orb Blaster:** 3D target shooter using `Raycaster` tap/click picking and `THREE.Points` burst particles.
- **Marble Tilt:** Roll-a-ball collector using `rotateOnWorldAxis`, real-time shadows, and `camera.position.lerp` follow.
- **Robo Walk:** Jointed 3D character walker using hierarchical limb pivot `Group`s (`hips → thigh → knee → shin`, `shoulder → elbow`) and a procedural opposite-phase walk cycle.

### 6. Tower Sim (3D Tower Defense & Sensor Sandbox)
- **Three Separate UI Windows:** Standalone **Mode Selector** bar at top-left, **Sim & Map Controls** on the left (spawn palette, simulation speed `0.5×–4×`, scale, GIS controls, scenario saves), and a dedicated **Unit Config** window on the right for Defender, Attacker, GPS Jammer, and Base settings.
- **Real 3D GIS Map Underlay:** Bundled with [`maps/rome.geojson`](maps/rome.geojson) (`js/gis-layer.js`) rendered at true 1:1 meter scale (buildings, roads, waterways, and runways/taxiways), plus a **Load `.geojson`** picker and an optional **Buildings Block Radar** line-of-sight toggle.
- **Interactive Placement & Hotkeys:** Drag-and-drop (or tap-to-place, or press **`D`** Defender / **`S`** Sensor / **`A`** Attacker / **`J`** GPS Jammer / **`B`** Base Point at mouse cursor, **`C`** to copy selected unit, **`Space`** to Play/Pause, **`Delete`** to remove selected).
- **Sensors & Per-Drone Detection Susceptibility (up to 100 mi):** Place standalone **Radar**, **EO/IR**, **RF Sniffer**, or **Acoustic** sensors (`S`) or pick each Defender's onboard sensor (`C2 Only` option included) with ranges up to **100 miles (`160,934 m`)**. Customize each drone's **Radar / EO-IR / RF / Acoustic Max Detect Range** independently (`0 m` immune up to `100 mi`) — so a `100 mi` Radar sees Drone X at `1 mile` while a `100 mi` EO/IR sensor only detects it at `100 m` — with live color-coded 3D track lines and C2 cueing.
- **GPS Jammers & Guidance Modes:** Place **GPS Jammers** with configurable radius (`50–2,500 m`) and effectiveness (`10–100%`). Drones can be **GPS-Guided** (lose target tracking and drift off-course while jammed, regaining lock if they exit) or **INS/Autonomous**.
- **Realistic Weapon & Turret Dynamics:**
  - **Turret Slew Rate (`15–360°/s`)** across all Defender weapons (turret head tracks smoothly before firing) and selectable **Target Selection Rule** (`Nearest`, `Base Threat`, `Lowest Alt`).
  - **Laser:** Continuous beam with configurable **Laser Burn Time (`0.2–6.0 s` per HP)**.
  - **Missile:** Homing 3D interceptors with configurable **Kill Probability (`Pk` `10–100%`)** and **Blast Radius (`5–120 m`)** shockwaves hitting nearby flyers.
  - **Cone Pulse** (3D AoE pulse) and **Scattergun** (multi-pellet burst).
- **Attacker Armor & Survivability:** Configure per-drone **HP (`1–5`)**, **Base HP (`1–20`)**, and **Range Weapon Resistance** (`Close Range Res %` at `0 m`, `Far Range Res %` at `≥ Transition Range`, `Transition Range`, and `Applies To`: `All | Laser | Missile | Kinetic`).
- **3D Measuring Stick & Scenarios:** Hold **Middle-Mouse** and drag anywhere on the map (or toggle **📏 Measure**) to measure distance in meters, feet, miles, and flight ETA; save/load full scenarios in `localStorage`.

---

## Run Locally

```bash
npm run serve:local
```

Open `http://127.0.0.1:8766/` in your browser.

To test from a phone on the same Wi-Fi network:

```bash
node serve-local.js --lan
```

## GitHub Pages Setup

All asset paths, ES module imports, and Service Worker caches use relative paths (with `.nojekyll` included), so the repository can be served directly from the `main` branch root (`/(root)`) in **Settings → Pages**.

## Project Structure

- `index.html` — App shell, strict `'self'` CSP, HUD, and interactive control dock
- `styles.css` — Responsive glassmorphic UI for desktop and mobile touch
- `js/app.js` — `WebGLRenderer`, `OrbitControls`, `EffectComposer`, `Raycaster`, `GLTFExporter`, and animation loop
- `js/scenes.js` — Procedural geometries, materials, instanced swarm, and GLSL shaders
- `js/games.js` — `Star Runner`, `Orb Blaster`, and `Marble Tilt` mini-games
- `vendor/three/` — Locally vendored Three.js `v0.187.0` core + addons (no CDN needed)
- `manifest.json` & `sw.js` — Offline PWA manifest and Service Worker cache
- `serve-local.js` — Lightweight local Node static server
