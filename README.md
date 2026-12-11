# Three.js Lab — Offline 3D Playground

A zero-CDN, zero-bundler, offline-first Three.js playground designed for exploring 3D graphics in the browser on both desktop and mobile phones.

## Run Locally

```bash
npm run serve:local
```

Then open `http://127.0.0.1:8766/` in your browser.

To test from a phone on the same Wi-Fi network:

```bash
node serve-local.js --lan
```

## Capabilities Included

- **Procedural 3D Modeling** (`TorusKnotGeometry`, `IcosahedronGeometry`, `LatheGeometry`, `ExtrudeGeometry`, `TubeGeometry`, and vertex-displaced wave terrain)
- **PBR & Stylized Materials** (`MeshStandardMaterial`, `MeshPhysicalMaterial` with clearcoat & iridescence, `MeshToonMaterial`, `MeshNormalMaterial`, wireframe, and point clouds)
- **Offline Studio Lighting & Bloom** (`PMREMGenerator` + `RoomEnvironment`, `PCFSoftShadowMap` shadows, orbiting colored `PointLight`s, and `EffectComposer` + `UnrealBloomPass`)
- **Mobile GPU Scaling** (`InstancedMesh` batching up to 1,500 3D crystals into 1 draw call + `THREE.Points` spiral galaxy up to 12,000 stars)
- **Custom GLSL Shaders** (`ShaderMaterial` vertex displacement + Fresnel plasma/ripple/cyber fragment shaders)
- **Touch Orbit, Raycasting & `.GLB` Export** (`OrbitControls`, `Raycaster` tap-to-inspect, and `GLTFExporter` binary `.glb` download)
