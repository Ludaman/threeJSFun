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
- **Real 3D GIS Map Underlay:** Bundled with [`maps/rome.geojson`](maps/rome.geojson) (`js/gis-layer.js`) rendered at true 1:1 meter scale—666 extruded 3D buildings, 660 roads, and 16 waterways inside the 1-mile base—plus a **Load `.geojson`** picker and an optional **Buildings Block Radar** line-of-sight toggle.
- Drag-and-drop (or tap-to-place, or press **`D`** Defender / **`A`** Attacker / **`B`** Base Point at mouse cursor, **`C`** to copy selected unit, **`Space`** to Play/Pause, **`Delete`** to remove selected).
- **Move & Customize Individual Units:** Click or drag any Defender, Attacker, or Base Point on the 3D arena to reposition it and edit its own unique stats—including per-attacker **Altitude** (`5–120 m`), **Speed**, and **Target Priority List** across specific Bases and Defenders.
- Mix four tower weapon types: **Laser** (instant 1-hit beam), **Cone Pulse** (3D AoE shockwave cone), **Scattergun** (5-pellet spread burst), and **Missile** (homing 3D interceptor missiles).
- Scale & customize: **Base Size** (`500 m` up to `16,000 m` / `~10 miles` wide—showing all `1,469` buildings of Rome, NY—with a `1,000 m` 3D scale bar and `~3 ft` units that adapt visually across full zoom), **Tower Fire Rate**, **Flyer Speed** (`m/s` + `mph`), **Flyer Altitude**, and **Sensor Range** (`50–2,500 m`).
- **3D Measuring Stick:** Hold **Middle-Mouse** and drag anywhere on the map (or toggle **📏 Measure** for touch/trackpad) to measure exact distance in meters, feet, and miles plus estimated flight ETA.
- **Save & Recall Scenarios (`localStorage`):** Save any custom Base/Tower/Attacker layout (including per-unit weapons, altitudes, speeds, and priority lists) to browser local memory and recall or replay it anytime.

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
