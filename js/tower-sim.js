import * as THREE from '../vendor/three/three.module.js';
import { buildGisGroup } from './gis-layer.js?v=1.0.18';

/**
 * 3D Tower Defense & Sensor Sandbox (1 unit = 1 meter ≈ 3.3 ft):
 * - Base arena up to 1,600 m (1 mile wide) with ~1 m (3 ft) units & adaptive zoom scaling
 * - 4 Defender weapons: Laser, Cone Pulse, Scattergun, and Homing Missile
 * - Multiple Base Points (B key or drag), per-Attacker Altitude (5-120 m) & Speed
 * - Per-Attacker Target Priority List across Base Points and Defenders
 */
export function createTowerSim(scene, camera) {
  const root = new THREE.Group();
  root.name = 'TowerDefenseRoot';
  root.visible = false;
  scene.add(root);

  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const dynamicFlightPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -22);
  const hitPoint = new THREE.Vector3();

  // Defaults used when spawning NEW units
  const defaults = {
    fireRate: 1.5,
    enemySpeed: 90,
    altitude: 30,
    sensorRange: 550,
    arenaMeters: 14000,
    weaponType: 'laser', // 'laser' | 'cone' | 'scatter' | 'missile'
    priorityPreset: 'main' // 'main' | 'nearest-base' | 'defenders-first'
  };

  let running = false;
  let kills = 0;
  let breaches = 0;
  let nextTowerId = 1;
  let nextFlyerId = 1;
  let nextBaseId = 1;
  let selectedUnit = null; // { kind: 'tower' | 'flyer' | 'base', unit }
  let draggingExisting = false;
  let statusText = 'Click/drag units or Bases. Press D (Defender), A (Attacker), B (Base) at mouse!';
  let onHudUpdate = () => {};

  const towers = [];
  const flyers = [];
  const bases = [];
  const lasers = [];
  const cones = [];
  const pellets = [];
  const missiles = [];
  const bursts = [];

  let activeGeoJson = null;
  let activeMapLabel = 'Rome, NY';
  let gisGroup = null;
  let gisBuildingsMesh = null;
  let gisEnabled = true;
  let buildingsBlockSensors = false;
  let gisLoading = false;
  let gisStats = null;
  const losOrigin = new THREE.Vector3();
  const losDir = new THREE.Vector3();

  const WEAPON_STYLE = {
    laser: { color: 0x38bdf8, label: 'Laser' },
    cone: { color: 0xfbbf24, label: 'Cone' },
    scatter: { color: 0xc084fc, label: 'Scatter' },
    missile: { color: 0xfb923c, label: 'Missile' }
  };

  function getHalf() {
    return defaults.arenaMeters / 2;
  }

  function getDefaultMainBasePos() {
    const offset = Math.min(2200, defaults.arenaMeters * 0.25);
    return new THREE.Vector3(0, 0, -offset);
  }

  // Arena floor + grid + scale ruler
  const arenaGroup = new THREE.Group();
  root.add(arenaGroup);
  let arenaGrid = null;
  const rulerSprites = [];

  function makeScaleSprite(text) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(6, 6, 244, 52, 14);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fef3c7';
    ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 33);

    const tex = new THREE.CanvasTexture(c);
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
    const spr = new THREE.Sprite(mat);
    spr.renderOrder = 10;
    return spr;
  }

  // Selection highlight ring & target path preview lines
  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(1.4, 1.85, 28),
    new THREE.MeshBasicMaterial({ color: 0x34d399, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
  );
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.visible = false;
  root.add(selectionRing);

  const routePreviewMat = new THREE.LineBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.75 });
  let routePreviewLine = null;

  // 3D Measuring Stick (middle-mouse drag or Measure tool)
  const measureGroup = new THREE.Group();
  measureGroup.visible = false;
  root.add(measureGroup);

  const measureStartPin = new THREE.Mesh(
    new THREE.SphereGeometry(1, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
  );
  const measureEndPin = new THREE.Mesh(
    new THREE.SphereGeometry(1, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0x67e8f9 })
  );
  const measureLineGeom = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(),
    new THREE.Vector3()
  ]);
  const measureLine = new THREE.Line(
    measureLineGeom,
    new THREE.LineBasicMaterial({ color: 0xfbbf24, depthTest: false })
  );
  measureLine.renderOrder = 15;

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = 384;
  measureCanvas.height = 72;
  const measureCtx = measureCanvas.getContext('2d');
  const measureTex = new THREE.CanvasTexture(measureCanvas);
  const measureSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: measureTex, depthTest: false })
  );
  measureSprite.renderOrder = 20;
  measureGroup.add(measureLine, measureStartPin, measureEndPin, measureSprite);

  let measuring = false;
  const measureStart = new THREE.Vector3();
  const measureEnd = new THREE.Vector3();

  function refreshMeasureVisuals() {
    const posAttr = measureLineGeom.attributes.position;
    posAttr.setXYZ(0, measureStart.x, 2.0, measureStart.z);
    posAttr.setXYZ(1, measureEnd.x, 2.0, measureEnd.z);
    posAttr.needsUpdate = true;

    measureStartPin.position.set(measureStart.x, 2.0, measureStart.z);
    measureEndPin.position.set(measureEnd.x, 2.0, measureEnd.z);
    measureSprite.position.set(
      (measureStart.x + measureEnd.x) / 2,
      8.0,
      (measureStart.z + measureEnd.z) / 2
    );

    const dist = Math.hypot(measureEnd.x - measureStart.x, measureEnd.z - measureStart.z);
    const feet = Math.round(dist * 3.28084);
    const label =
      dist >= 1000
        ? `${Math.round(dist).toLocaleString()} m (${(dist / 1609.34).toFixed(2)} mi)`
        : `${Math.round(dist)} m (${feet.toLocaleString()} ft)`;

    measureCtx.clearRect(0, 0, 384, 72);
    measureCtx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    measureCtx.strokeStyle = '#fbbf24';
    measureCtx.lineWidth = 4;
    measureCtx.beginPath();
    measureCtx.roundRect(6, 6, 372, 60, 14);
    measureCtx.fill();
    measureCtx.stroke();
    measureCtx.fillStyle = '#fef3c7';
    measureCtx.font = 'bold 28px system-ui, -apple-system, sans-serif';
    measureCtx.textAlign = 'center';
    measureCtx.textBaseline = 'middle';
    measureCtx.fillText(label, 192, 37);
    measureTex.needsUpdate = true;

    const eta = (dist / Math.max(1, defaults.enemySpeed)).toFixed(1);
    const summary = `Measure: ${Math.round(dist).toLocaleString()} m (${(dist / 1609.34).toFixed(2)} mi / ${feet.toLocaleString()} ft) • ~${eta}s @ ${defaults.enemySpeed} m/s`;
    statusText = summary;
    return summary;
  }

  function rebuildArenaMesh() {
    while (arenaGroup.children.length > 0) {
      const ch = arenaGroup.children[0];
      arenaGroup.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) {
        if (ch.material.map) ch.material.map.dispose();
        ch.material.dispose();
      }
    }
    rulerSprites.length = 0;

    const size = defaults.arenaMeters;
    const half = size / 2;
    const cellTarget = size >= 6000 ? 1000 : size >= 2000 ? 500 : 100;
    const divisions = Math.max(4, Math.round(size / cellTarget));

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(size, 4, size),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.82, metalness: 0.15 })
    );
    floor.position.y = -2;
    arenaGroup.add(floor);

    const grid = new THREE.GridHelper(size, divisions, 0x38bdf8, 0x1e293b);
    grid.position.y = 0.15;
    grid.material.transparent = true;
    grid.material.opacity = gisEnabled && gisGroup ? 0.25 : 0.75;
    arenaGrid = grid;
    arenaGroup.add(grid);

    const borderGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-half, 0.4, -half),
      new THREE.Vector3(half, 0.4, -half),
      new THREE.Vector3(half, 0.4, half),
      new THREE.Vector3(-half, 0.4, half),
      new THREE.Vector3(-half, 0.4, -half)
    ]);
    arenaGroup.add(new THREE.Line(borderGeom, new THREE.LineBasicMaterial({ color: 0x38bdf8 })));

    const rulerLen = size >= 6000 ? 2000 : size >= 2000 ? 1000 : Math.min(200, size * 0.4);
    const goldMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    const darkMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    const barThick = Math.max(4, size * 0.003);
    const rulerX0 = -half + size * 0.04;
    const rulerZ = half - size * 0.035;
    const segLen = rulerLen / 4;

    for (let i = 0; i < 4; i++) {
      const seg = new THREE.Mesh(
        new THREE.BoxGeometry(segLen, 1.4, barThick),
        i % 2 === 0 ? goldMat : darkMat
      );
      seg.position.set(rulerX0 + segLen * (i + 0.5), 0.9, rulerZ);
      arenaGroup.add(seg);
    }

    for (let i = 0; i <= 4; i++) {
      const tick = new THREE.Mesh(new THREE.BoxGeometry(barThick * 0.55, 2.2, barThick * 2.4), goldMat);
      tick.position.set(rulerX0 + segLen * i, 1.1, rulerZ);
      arenaGroup.add(tick);
    }

    const labelSpecs = [
      { frac: 0, text: '0 m' },
      { frac: 0.5, text: `${Math.round(rulerLen / 2).toLocaleString()} m` },
      { frac: 1, text: rulerLen >= 1000 ? `${rulerLen.toLocaleString()} m (${(rulerLen / 1609).toFixed(2)} mi)` : `${Math.round(rulerLen)} m` }
    ];
    for (const spec of labelSpecs) {
      const spr = makeScaleSprite(spec.text);
      spr.position.set(rulerX0 + rulerLen * spec.frac, barThick * 2.5, rulerZ);
      spr.scale.set(size * 0.08, size * 0.022, 1);
      arenaGroup.add(spr);
      rulerSprites.push(spr);
    }

    if (typeof rebuildGisLayer === 'function') rebuildGisLayer();
  }

  function rebuildGisLayer() {
    if (gisGroup) {
      root.remove(gisGroup);
      gisGroup.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
      });
      gisGroup = null;
      gisBuildingsMesh = null;
    }
    if (!activeGeoJson) return;
    const built = buildGisGroup(activeGeoJson, getHalf());
    gisGroup = built.group;
    gisBuildingsMesh = built.buildingsMesh;
    gisStats = built.stats;
    gisGroup.visible = gisEnabled;
    root.add(gisGroup);
  }

  async function ensureDefaultMapLoaded() {
    if (activeGeoJson || gisLoading) return;
    gisLoading = true;
    try {
      const res = await fetch('./maps/rome.geojson');
      if (res.ok) {
        activeGeoJson = await res.json();
        activeMapLabel = 'Rome, NY';
        rebuildArenaMesh();
        statusText = `Loaded ${activeMapLabel} GIS map (${gisStats.buildings} buildings, ${gisStats.roads} roads).`;
        emitHud();
      }
    } catch {
      // Offline or missing map fallback silently
    } finally {
      gisLoading = false;
    }
  }
  rebuildArenaMesh();

  // Ghost previews for palette drag-and-drop
  const towerGhost = new THREE.Group();
  const ghostBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.45, 0.55, 1.2, 16),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.7, wireframe: true })
  );
  ghostBase.position.y = 0.6;
  const ghostRing = new THREE.Mesh(
    new THREE.RingGeometry(0.97, 1.0, 48),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
  );
  ghostRing.rotation.x = -Math.PI / 2;
  ghostRing.position.y = 0.4;
  towerGhost.add(ghostBase, ghostRing);
  towerGhost.visible = false;
  root.add(towerGhost);

  const flyerGhost = new THREE.Mesh(
    new THREE.ConeGeometry(0.5, 1.2, 6),
    new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.75, wireframe: true })
  );
  flyerGhost.rotation.x = Math.PI / 2;
  flyerGhost.visible = false;
  root.add(flyerGhost);

  const baseGhost = new THREE.Mesh(
    new THREE.OctahedronGeometry(10, 0),
    new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.75, wireframe: true })
  );
  baseGhost.visible = false;
  root.add(baseGhost);

  function clampToArena(pos) {
    const limit = getHalf() - 8;
    pos.x = Math.max(-limit, Math.min(limit, pos.x));
    pos.z = Math.max(-limit, Math.min(limit, pos.z));
    return pos;
  }

  function createBase(x, z, opts = {}) {
    const id = opts.id ?? nextBaseId++;
    nextBaseId = Math.max(nextBaseId, id + 1);
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(14, 18, 3.5, 24),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.35 })
    );
    pad.position.y = 1.75;

    const coreMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.85,
      metalness: 0.4,
      roughness: 0.15
    });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(10, 0), coreMat);
    core.position.y = 17;

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(19, 23, 36),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.72 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.55;

    const hitProxy = new THREE.Mesh(
      new THREE.CylinderGeometry(24, 24, 34, 12),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );
    hitProxy.position.y = 15;

    group.add(pad, core, ring, hitProxy);
    root.add(group);

    const base = {
      id,
      group,
      core,
      coreMat,
      ring,
      hitProxy,
      flash: 0
    };
    hitProxy.userData.simUnit = { kind: 'base', unit: base };
    bases.push(base);
    return base;
  }

  function populateTowerHead(t) {
    while (t.head.children.length > 0) {
      const ch = t.head.children[0];
      t.head.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }

    const style = WEAPON_STYLE[t.weaponType] || WEAPON_STYLE.laser;
    t.baseColor = style.color;

    const turret = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.32, 0.56),
      new THREE.MeshStandardMaterial({
        color: style.color,
        emissive: style.color,
        emissiveIntensity: 0.35,
        metalness: 0.4,
        roughness: 0.25
      })
    );
    t.head.add(turret);

    if (t.weaponType === 'cone') {
      const dish = new THREE.Mesh(
        new THREE.ConeGeometry(0.28, 0.42, 14, 1, true),
        new THREE.MeshStandardMaterial({ color: 0xfef08a, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.2 })
      );
      dish.rotation.x = -Math.PI / 2;
      dish.position.set(0, 0.02, 0.42);
      t.head.add(dish);
    } else if (t.weaponType === 'scatter') {
      const barrelMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.2 });
      for (const sx of [-0.13, 0.13]) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.52, 10), barrelMat);
        b.rotation.x = Math.PI / 2;
        b.position.set(sx, 0.02, 0.38);
        t.head.add(b);
      }
    } else if (t.weaponType === 'missile') {
      // Twin boxy missile launcher pods angled slightly upward
      const podMat = new THREE.MeshStandardMaterial({ color: 0xfed7aa, metalness: 0.55, roughness: 0.3 });
      for (const sx of [-0.22, 0.22]) {
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.2, 0.5), podMat);
        pod.position.set(sx, 0.1, 0.12);
        pod.rotation.x = -0.28;
        t.head.add(pod);
      }
    } else {
      const barrel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.065, 0.085, 0.6, 10),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.2 })
      );
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.02, 0.4);
      t.head.add(barrel);
    }

    t.domeMat.color.setHex(style.color);
    t.ringMat.color.setHex(style.color);
  }

  function createTower(x, z, opts = {}) {
    const weaponType = opts.weaponType ?? defaults.weaponType;
    const fireRate = opts.fireRate ?? defaults.fireRate;
    const sensorRange = opts.sensorRange ?? defaults.sensorRange;
    const style = WEAPON_STYLE[weaponType] || WEAPON_STYLE.laser;

    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const unitVisual = new THREE.Group();

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.36, 0.48, 0.65, 16),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.35 })
    );
    base.position.y = 0.325;

    const head = new THREE.Group();
    head.position.y = 0.76;

    const hitProxy = new THREE.Mesh(
      new THREE.CylinderGeometry(1.15, 1.15, 2.2, 10),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );
    hitProxy.position.y = 1.0;

    unitVisual.add(base, head, hitProxy);

    const domeMat = new THREE.MeshBasicMaterial({
      color: style.color,
      transparent: true,
      opacity: 0.07,
      wireframe: true
    });
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      domeMat
    );
    dome.scale.setScalar(sensorRange);

    const ringMat = new THREE.MeshBasicMaterial({
      color: style.color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.45
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.985, 1.0, 56), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.35;
    ring.scale.setScalar(sensorRange);

    group.add(unitVisual, dome, ring);
    root.add(group);

    const id = opts.id ?? nextTowerId++;
    nextTowerId = Math.max(nextTowerId, id + 1);
    const tower = {
      id,
      group,
      unitVisual,
      head,
      hitProxy,
      dome,
      ring,
      domeMat,
      ringMat,
      weaponType,
      fireRate,
      sensorRange,
      baseColor: style.color,
      cooldown: 0
    };
    hitProxy.userData.simUnit = { kind: 'tower', unit: tower };
    populateTowerHead(tower);

    towers.push(tower);
    emitHud();
    return tower;
  }

  function buildDefaultPriorityList(preset) {
    if (preset === 'nearest-base') {
      return [{ kind: 'nearest-base' }];
    }
    if (preset === 'defenders-first') {
      return [{ kind: 'nearest-tower' }, { kind: 'nearest-base' }];
    }
    // Default: Main Base #1 (or first available base), fallback nearest base
    if (bases.length > 0) {
      return [{ kind: 'base', id: bases[0].id }];
    }
    return [{ kind: 'nearest-base' }];
  }

  function resolveEntryTarget(entry, fromPos) {
    if (!entry) return null;
    if (entry.kind === 'base') {
      const b = bases.find((x) => x.id === entry.id);
      if (!b) return null;
      return {
        kind: 'base',
        unit: b,
        label: `Base #${b.id}`,
        pos: new THREE.Vector3(b.group.position.x, 12, b.group.position.z)
      };
    }
    if (entry.kind === 'tower') {
      const t = towers.find((x) => x.id === entry.id);
      if (!t) return null;
      return {
        kind: 'tower',
        unit: t,
        label: `Defender #${t.id}`,
        pos: new THREE.Vector3(t.group.position.x, 4, t.group.position.z)
      };
    }
    if (entry.kind === 'nearest-tower' && towers.length > 0) {
      let bestT = towers[0];
      let bestD = Infinity;
      for (const t of towers) {
        const d = fromPos.distanceToSquared(t.group.position);
        if (d < bestD) {
          bestD = d;
          bestT = t;
        }
      }
      return {
        kind: 'tower',
        unit: bestT,
        label: `Nearest Defender (#${bestT.id})`,
        pos: new THREE.Vector3(bestT.group.position.x, 4, bestT.group.position.z)
      };
    }
    if (entry.kind === 'nearest-base' && bases.length > 0) {
      let bestB = bases[0];
      let bestD = Infinity;
      for (const b of bases) {
        const d = fromPos.distanceToSquared(b.group.position);
        if (d < bestD) {
          bestD = d;
          bestB = b;
        }
      }
      return {
        kind: 'base',
        unit: bestB,
        label: `Nearest Base (#${bestB.id})`,
        pos: new THREE.Vector3(bestB.group.position.x, 12, bestB.group.position.z)
      };
    }
    return null;
  }

  function getFlyerActiveTarget(f) {
    for (let i = 0; i < f.priorityList.length; i++) {
      const res = resolveEntryTarget(f.priorityList[i], f.group.position);
      if (res) return { ...res, queueIndex: i };
    }
    // Fallback to nearest base if custom entries were destroyed
    if (bases.length > 0) {
      return { ...resolveEntryTarget({ kind: 'nearest-base' }, f.group.position), queueIndex: -1 };
    }
    return null;
  }

  function updateFlyerDropLine(f) {
    const pos = f.dropLine.geometry.attributes.position;
    pos.setXYZ(1, 0, -f.altitude + 0.35, 0);
    pos.needsUpdate = true;
    f.groundMarker.position.y = -f.altitude + 0.35;
  }

  function createFlyer(x, z, opts = {}) {
    const speed = opts.speed ?? defaults.enemySpeed;
    const altitude = opts.altitude ?? defaults.altitude;
    const priorityList = opts.priorityList
      ? opts.priorityList.map((e) => ({ ...e }))
      : buildDefaultPriorityList(defaults.priorityPreset);

    const group = new THREE.Group();
    group.position.set(x, altitude, z);

    const unitVisual = new THREE.Group();

    const hull = new THREE.Mesh(
      new THREE.ConeGeometry(0.32, 0.92, 6),
      new THREE.MeshStandardMaterial({
        color: 0xf43f5e,
        emissive: 0xe11d48,
        emissiveIntensity: 0.55,
        metalness: 0.35,
        roughness: 0.25
      })
    );
    hull.rotation.x = Math.PI / 2;

    const wing = new THREE.Mesh(
      new THREE.BoxGeometry(1.05, 0.07, 0.3),
      new THREE.MeshStandardMaterial({
        color: 0xfb7185,
        emissive: 0xbe123c,
        emissiveIntensity: 0.3,
        metalness: 0.4,
        roughness: 0.3
      })
    );

    const hitProxy = new THREE.Mesh(
      new THREE.SphereGeometry(1.3, 10, 8),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );

    unitVisual.add(hull, wing, hitProxy);

    const dropGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, -altitude + 0.35, 0)
    ]);
    const dropLine = new THREE.Line(
      dropGeom,
      new THREE.LineBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.38 })
    );

    const groundMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.85, 16),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, side: THREE.DoubleSide, transparent: true, opacity: 0.6 })
    );
    groundMarker.rotation.x = -Math.PI / 2;
    groundMarker.position.y = -altitude + 0.35;

    group.add(unitVisual, dropLine, groundMarker);
    root.add(group);

    const id = opts.id ?? nextFlyerId++;
    nextFlyerId = Math.max(nextFlyerId, id + 1);
    const flyer = {
      id,
      group,
      unitVisual,
      dropLine,
      groundMarker,
      hitProxy,
      speed,
      altitude,
      priorityList,
      phase: Math.random() * Math.PI * 2
    };
    hitProxy.userData.simUnit = { kind: 'flyer', unit: flyer };

    const tgt = getFlyerActiveTarget(flyer);
    if (tgt) group.lookAt(tgt.pos.x, altitude, tgt.pos.z);

    flyers.push(flyer);
    emitHud();
    return flyer;
  }

  function formatEntryLabel(entry) {
    if (entry.kind === 'nearest-base') return 'Nearest Base';
    if (entry.kind === 'nearest-tower') return 'Nearest Defender';
    if (entry.kind === 'base') {
      const exists = bases.some((b) => b.id === entry.id);
      return exists ? (entry.id === 1 ? 'Main Base #1' : `Base #${entry.id}`) : `Base #${entry.id} (gone)`;
    }
    if (entry.kind === 'tower') {
      const t = towers.find((x) => x.id === entry.id);
      return t ? `${WEAPON_STYLE[t.weaponType].label} Defender #${t.id}` : `Defender #${entry.id} (destroyed)`;
    }
    return 'Target';
  }

  function getAvailableTargetOptions() {
    const opts = [];
    for (const b of bases) {
      opts.push({ value: `base:${b.id}`, label: b.id === 1 ? 'Main Base #1' : `Base #${b.id}` });
    }
    for (const t of towers) {
      opts.push({ value: `tower:${t.id}`, label: `${WEAPON_STYLE[t.weaponType].label} Defender #${t.id}` });
    }
    opts.push({ value: 'nearest-tower:0', label: 'Rule: Nearest Defender' });
    opts.push({ value: 'nearest-base:0', label: 'Rule: Nearest Base' });
    return opts;
  }

  function getActiveInspectorState() {
    if (selectedUnit && selectedUnit.kind === 'tower') {
      const t = selectedUnit.unit;
      const style = WEAPON_STYLE[t.weaponType] || WEAPON_STYLE.laser;
      return {
        mode: 'tower',
        label: `Editing ${style.label} Defender #${t.id}`,
        weaponType: t.weaponType,
        fireRate: t.fireRate,
        sensorRange: t.sensorRange,
        enemySpeed: defaults.enemySpeed,
        altitude: defaults.altitude,
        canDelete: true
      };
    }
    if (selectedUnit && selectedUnit.kind === 'flyer') {
      const f = selectedUnit.unit;
      return {
        mode: 'flyer',
        label: `Editing Attacker #${f.id}`,
        weaponType: defaults.weaponType,
        fireRate: defaults.fireRate,
        sensorRange: defaults.sensorRange,
        enemySpeed: f.speed,
        altitude: f.altitude,
        priorityList: f.priorityList.map((entry, idx) => ({
          index: idx,
          label: formatEntryLabel(entry)
        })),
        availableTargets: getAvailableTargetOptions(),
        canDelete: true
      };
    }
    if (selectedUnit && selectedUnit.kind === 'base') {
      const b = selectedUnit.unit;
      return {
        mode: 'base',
        label: b.id === 1 ? 'Editing Main Base #1' : `Editing Base Point #${b.id}`,
        weaponType: defaults.weaponType,
        fireRate: defaults.fireRate,
        sensorRange: defaults.sensorRange,
        enemySpeed: defaults.enemySpeed,
        altitude: defaults.altitude,
        canDelete: bases.length > 1
      };
    }
    return {
      mode: 'defaults',
      label: 'New Unit Defaults (click a unit to edit it)',
      weaponType: defaults.weaponType,
      fireRate: defaults.fireRate,
      sensorRange: defaults.sensorRange,
      enemySpeed: defaults.enemySpeed,
      altitude: defaults.altitude,
      priorityPreset: defaults.priorityPreset,
      canDelete: false
    };
  }

  function emitHud() {
    const size = defaults.arenaMeters;
    const cellTarget = size >= 6000 ? 1000 : size >= 2000 ? 500 : 100;
    const divisions = Math.max(4, Math.round(size / cellTarget));
    const rulerMeters = size >= 6000 ? 2000 : size >= 2000 ? 1000 : Math.min(200, size * 0.4);
    onHudUpdate({
      running,
      towers: towers.length,
      flyers: flyers.length,
      bases: bases.length,
      kills,
      breaches,
      arenaMeters: size,
      cellMeters: Math.round(size / divisions),
      rulerMeters: Math.round(rulerMeters),
      gis: gisStats ? { ...gisStats, label: activeMapLabel, enabled: gisEnabled, blockLos: buildingsBlockSensors } : null,
      inspector: getActiveInspectorState(),
      statusText
    });
  }

  function tdStatusUpdateOnly() {
    onHudUpdate({
      running,
      towers: towers.length,
      flyers: flyers.length,
      bases: bases.length,
      kills,
      breaches,
      statusText
    });
  }

  function spawnLaser(fromPos, toPos) {
    const geom = new THREE.BufferGeometry().setFromPoints([fromPos, toPos]);
    const mat = new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 1 });
    const line = new THREE.Line(geom, mat);
    root.add(line);
    lasers.push({ line, life: 0.18 });
  }

  function spawnConeFlash(origin, dir, length, halfAngleRad) {
    const radius = Math.tan(halfAngleRad) * length;
    const geom = new THREE.ConeGeometry(radius, length, 24, 1, true);
    geom.translate(0, -length / 2, 0);
    geom.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.copy(origin);
    mesh.lookAt(origin.clone().add(dir));
    root.add(mesh);
    cones.push({ mesh, life: 0.24 });
  }

  function spawnScatterPellets(origin, dir, range) {
    const pelletScale = Math.max(0.45, range * 0.008);
    const pelletGeom = new THREE.SphereGeometry(pelletScale, 8, 8);
    const up = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(dir, up).normalize();
    if (right.lengthSq() < 0.001) right.set(1, 0, 0);
    const localUp = new THREE.Vector3().crossVectors(right, dir).normalize();
    const speed = Math.max(120, range * 1.7);

    for (let i = 0; i < 5; i++) {
      const spreadYaw = (i - 2) * 0.12 + (Math.random() - 0.5) * 0.04;
      const spreadPitch = (Math.random() - 0.5) * 0.1;
      const velDir = dir
        .clone()
        .addScaledVector(right, spreadYaw)
        .addScaledVector(localUp, spreadPitch)
        .normalize();

      const mat = new THREE.MeshBasicMaterial({ color: 0xe879f9 });
      const mesh = new THREE.Mesh(pelletGeom, mat);
      mesh.position.copy(origin);
      root.add(mesh);
      pellets.push({
        mesh,
        vel: velDir.multiplyScalar(speed),
        life: 1.2,
        hitRadius: Math.max(5, range * 0.045)
      });
    }
  }

  function spawnMissile(origin, targetFlyer, range) {
    const group = new THREE.Group();
    group.position.copy(origin);

    const visual = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.14, 0.9, 8),
      new THREE.MeshBasicMaterial({ color: 0xf97316 })
    );
    body.rotation.x = Math.PI / 2;
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(0.16, 0.35, 8),
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    tip.rotation.x = Math.PI / 2;
    tip.position.z = 0.6;
    visual.add(body, tip);
    group.add(visual);
    root.add(group);

    missiles.push({
      group,
      visual,
      targetFlyer,
      speed: Math.max(135, targetFlyer.speed * 2.2),
      hitRadius: Math.max(6, range * 0.05),
      life: 4.5
    });
  }

  function spawnBurst(pos, colorHex) {
    const count = 18;
    const geom = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 3);
    const velocities = [];
    const spread = Math.max(6, defaults.arenaMeters * 0.02);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = pos.x;
      positions[i * 3 + 1] = pos.y;
      positions[i * 3 + 2] = pos.z;
      velocities.push(
        new THREE.Vector3(
          (Math.random() - 0.5) * spread,
          (Math.random() - 0.3) * spread * 0.8,
          (Math.random() - 0.5) * spread
        )
      );
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: colorHex,
      size: Math.max(1.5, defaults.arenaMeters * 0.004),
      transparent: true,
      opacity: 1
    });
    const pts = new THREE.Points(geom, mat);
    root.add(pts);
    bursts.push({ pts, velocities, life: 0.55 });
  }

  function disposeGroup(group) {
    root.remove(group);
    group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }

  function clearProjectiles() {
    while (lasers.length) {
      const l = lasers.pop();
      root.remove(l.line);
      l.line.geometry.dispose();
      l.line.material.dispose();
    }
    while (cones.length) {
      const c = cones.pop();
      root.remove(c.mesh);
      c.mesh.geometry.dispose();
      c.mesh.material.dispose();
    }
    while (pellets.length) {
      const p = pellets.pop();
      root.remove(p.mesh);
      p.mesh.geometry.dispose();
      p.mesh.material.dispose();
    }
    while (missiles.length) {
      disposeGroup(missiles.pop().group);
    }
    while (bursts.length) {
      const b = bursts.pop();
      root.remove(b.pts);
      b.pts.geometry.dispose();
      b.pts.material.dispose();
    }
  }

  function clearAllUnits() {
    running = false;
    kills = 0;
    breaches = 0;
    selectedUnit = null;
    draggingExisting = false;
    nextTowerId = 1;
    nextFlyerId = 1;
    nextBaseId = 1;
    while (towers.length) disposeGroup(towers.pop().group);
    while (flyers.length) disposeGroup(flyers.pop().group);
    while (bases.length) disposeGroup(bases.pop().group);
    clearProjectiles();
    measuring = false;
    measureGroup.visible = false;

    // Always keep Main Base #1 so attackers have a default objective
    const mainPos = getDefaultMainBasePos();
    createBase(mainPos.x, mainPos.z);

    statusText = 'Cleared (Main Base #1 ready). Press D (Defender), A (Attacker), B (Base)!';
    emitHud();
  }

  function loadSampleSetup() {
    clearAllUnits();
    const mainBase = bases[0];
    const bz = mainBase.group.position.z;
    const span = Math.min(1800, defaults.arenaMeters * 0.28);

    const b2 = createBase(span * 0.85, bz + span * 0.45);
    const t1 = createTower(-span * 0.48, bz + span * 0.55, { weaponType: 'laser', fireRate: 2.0, sensorRange: 600 });
    const t2 = createTower(span * 0.42, bz + span * 0.75, { weaponType: 'missile', fireRate: 1.1, sensorRange: 800 });
    createTower(0, bz + span * 1.0, { weaponType: 'cone', fireRate: 1.0, sensorRange: 500 });

    // Mix of altitudes and priority targets
    createFlyer(-span * 0.65, bz + span * 1.75, {
      speed: 95,
      altitude: 22,
      priorityList: [{ kind: 'tower', id: t1.id }, { kind: 'base', id: mainBase.id }]
    });
    createFlyer(0, bz + span * 1.9, {
      speed: 80,
      altitude: 80,
      priorityList: [{ kind: 'base', id: mainBase.id }]
    });
    createFlyer(span * 0.7, bz + span * 1.65, {
      speed: 110,
      altitude: 35,
      priorityList: [{ kind: 'base', id: b2.id }, { kind: 'base', id: mainBase.id }]
    });

    statusText = 'Sample wave across Rome, NY! Scroll/pinch to zoom from 3ft close-up to 10 miles.';
    emitHud();
  }

  function projectToPlane(clientX, clientY, rect, plane) {
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);
    const hit = raycaster.ray.intersectPlane(plane, hitPoint);
    if (!hit) return null;
    return clampToArena(hit.clone());
  }

  function killFlyerAt(idx, burstColor) {
    const f = flyers[idx];
    if (selectedUnit && selectedUnit.kind === 'flyer' && selectedUnit.unit === f) {
      selectedUnit = null;
      draggingExisting = false;
    }
    spawnBurst(f.group.position, burstColor);
    disposeGroup(f.group);
    flyers.splice(idx, 1);
    kills++;
  }

  function destroyTower(tower) {
    const idx = towers.indexOf(tower);
    if (idx === -1) return;
    if (selectedUnit && selectedUnit.kind === 'tower' && selectedUnit.unit === tower) {
      selectedUnit = null;
      draggingExisting = false;
    }
    spawnBurst(tower.group.position.clone().setY(6), 0xf43f5e);
    disposeGroup(tower.group);
    towers.splice(idx, 1);
  }

  function updateRoutePreview() {
    if (routePreviewLine) {
      root.remove(routePreviewLine);
      routePreviewLine.geometry.dispose();
      routePreviewLine = null;
    }
    if (!selectedUnit || selectedUnit.kind !== 'flyer') return;
    const f = selectedUnit.unit;
    const pts = [f.group.position.clone()];
    let prevPos = f.group.position;
    for (const entry of f.priorityList) {
      const res = resolveEntryTarget(entry, prevPos);
      if (res) {
        pts.push(res.pos.clone());
        prevPos = res.pos;
      }
    }
    if (pts.length >= 2) {
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      routePreviewLine = new THREE.Line(geom, routePreviewMat);
      root.add(routePreviewLine);
    }
  }

  return {
    getDefaultCameraView() {
      const size = defaults.arenaMeters;
      return {
        pos: new THREE.Vector3(0, size * 0.56, size * 0.68),
        target: new THREE.Vector3(0, 0, 0)
      };
    },
    setVisible(vis) {
      root.visible = vis;
      if (vis) {
        ensureDefaultMapLoaded();
        if (bases.length === 0) {
          loadSampleSetup();
        } else {
          emitHud();
        }
      } else {
        running = false;
        draggingExisting = false;
        towerGhost.visible = false;
        flyerGhost.visible = false;
        baseGhost.visible = false;
      }
    },
    setGeoJson(geojson, label = 'Custom Map') {
      activeGeoJson = geojson;
      activeMapLabel = label;
      gisEnabled = true;
      rebuildArenaMesh();
      statusText = `Loaded ${label}: ${gisStats.buildings} buildings, ${gisStats.roads} roads, ${gisStats.water} water.`;
      emitHud();
    },
    setGisVisible(vis) {
      gisEnabled = vis;
      if (gisGroup) gisGroup.visible = vis;
      if (arenaGrid) arenaGrid.material.opacity = vis && gisGroup ? 0.25 : 0.75;
      emitHud();
    },
    setBuildingsBlockSensors(flag) {
      buildingsBlockSensors = flag;
      emitHud();
    },
    exportScenario() {
      return {
        version: 1,
        defaults: { ...defaults },
        gisEnabled,
        buildingsBlockSensors,
        bases: bases.map((b) => ({
          id: b.id,
          x: Number(b.group.position.x.toFixed(2)),
          z: Number(b.group.position.z.toFixed(2))
        })),
        towers: towers.map((t) => ({
          id: t.id,
          x: Number(t.group.position.x.toFixed(2)),
          z: Number(t.group.position.z.toFixed(2)),
          weaponType: t.weaponType,
          fireRate: t.fireRate,
          sensorRange: t.sensorRange
        })),
        flyers: flyers.map((f) => ({
          id: f.id,
          x: Number(f.group.position.x.toFixed(2)),
          z: Number(f.group.position.z.toFixed(2)),
          speed: f.speed,
          altitude: f.altitude,
          priorityList: f.priorityList.map((e) => ({ ...e }))
        }))
      };
    },
    importScenario(snap) {
      if (!snap || !Array.isArray(snap.bases)) return false;
      running = false;
      kills = 0;
      breaches = 0;
      selectedUnit = null;
      draggingExisting = false;

      while (towers.length) disposeGroup(towers.pop().group);
      while (flyers.length) disposeGroup(flyers.pop().group);
      while (bases.length) disposeGroup(bases.pop().group);
      clearProjectiles();

      if (snap.defaults) Object.assign(defaults, snap.defaults);
      if (typeof snap.gisEnabled === 'boolean') gisEnabled = snap.gisEnabled;
      if (typeof snap.buildingsBlockSensors === 'boolean') buildingsBlockSensors = snap.buildingsBlockSensors;

      nextBaseId = 1;
      nextTowerId = 1;
      nextFlyerId = 1;

      rebuildArenaMesh();

      for (const b of snap.bases) {
        createBase(b.x, b.z, { id: b.id });
      }
      if (bases.length === 0) {
        const mainPos = getDefaultMainBasePos();
        createBase(mainPos.x, mainPos.z);
      }
      for (const t of snap.towers || []) {
        createTower(t.x, t.z, {
          id: t.id,
          weaponType: t.weaponType,
          fireRate: t.fireRate,
          sensorRange: t.sensorRange
        });
      }
      for (const f of snap.flyers || []) {
        createFlyer(f.x, f.z, {
          id: f.id,
          speed: f.speed,
          altitude: f.altitude,
          priorityList: f.priorityList
        });
      }

      statusText = `Recalled scenario (${bases.length} base, ${towers.length} towers, ${flyers.length} flyers).`;
      emitHud();
      return true;
    },
    setHudListener(fn) {
      onHudUpdate = fn;
    },
    clearSelection() {
      if (selectedUnit) {
        selectedUnit = null;
        draggingExisting = false;
        emitHud();
      }
    },
    deleteSelected() {
      if (!selectedUnit) return false;
      if (selectedUnit.kind === 'tower') {
        destroyTower(selectedUnit.unit);
        statusText = 'Removed Defender.';
      } else if (selectedUnit.kind === 'flyer') {
        const idx = flyers.indexOf(selectedUnit.unit);
        if (idx !== -1) {
          disposeGroup(flyers[idx].group);
          flyers.splice(idx, 1);
        }
        statusText = 'Removed Attacker.';
      } else if (selectedUnit.kind === 'base') {
        if (bases.length <= 1) {
          statusText = 'At least 1 Base Point is required.';
          emitHud();
          return false;
        }
        const idx = bases.indexOf(selectedUnit.unit);
        if (idx !== -1) {
          disposeGroup(bases[idx].group);
          bases.splice(idx, 1);
        }
        statusText = 'Removed Base Point.';
      }
      selectedUnit = null;
      draggingExisting = false;
      emitHud();
      return true;
    },
    duplicateSelected(clientX, clientY, rect) {
      if (!selectedUnit || !root.visible) return false;
      const { kind, unit } = selectedUnit;
      let pos = null;
      if (clientX !== undefined && clientY !== undefined && rect) {
        let plane = groundPlane;
        if (kind === 'flyer') {
          dynamicFlightPlane.constant = -unit.altitude;
          plane = dynamicFlightPlane;
        }
        pos = projectToPlane(clientX, clientY, rect, plane);
      }
      if (!pos) {
        pos = clampToArena(
          new THREE.Vector3(unit.group.position.x + 28, 0, unit.group.position.z + 28)
        );
      }

      if (kind === 'tower') {
        const copy = createTower(pos.x, pos.z, {
          weaponType: unit.weaponType,
          fireRate: unit.fireRate,
          sensorRange: unit.sensorRange
        });
        selectedUnit = { kind: 'tower', unit: copy };
        statusText = `Copied ${WEAPON_STYLE[copy.weaponType].label} Defender → #${copy.id}`;
      } else if (kind === 'flyer') {
        const copy = createFlyer(pos.x, pos.z, {
          speed: unit.speed,
          altitude: unit.altitude,
          priorityList: unit.priorityList
        });
        selectedUnit = { kind: 'flyer', unit: copy };
        statusText = `Copied Attacker → #${copy.id} (${copy.speed} m/s, ${copy.altitude}m)`;
      } else if (kind === 'base') {
        const copy = createBase(pos.x, pos.z);
        selectedUnit = { kind: 'base', unit: copy };
        statusText = `Copied Base Point → #${copy.id}`;
      }
      emitHud();
      return true;
    },
    // Priority list operations on selected flyer
    addPriorityTarget(encoded) {
      if (!selectedUnit || selectedUnit.kind !== 'flyer') return;
      const [kind, idStr] = encoded.split(':');
      const id = Number(idStr);
      const entry = kind === 'base' || kind === 'tower' ? { kind, id } : { kind };
      selectedUnit.unit.priorityList.push(entry);
      emitHud();
    },
    movePriorityTarget(idx, dir) {
      if (!selectedUnit || selectedUnit.kind !== 'flyer') return;
      const list = selectedUnit.unit.priorityList;
      const targetIdx = idx + dir;
      if (targetIdx < 0 || targetIdx >= list.length) return;
      const tmp = list[idx];
      list[idx] = list[targetIdx];
      list[targetIdx] = tmp;
      emitHud();
    },
    removePriorityTarget(idx) {
      if (!selectedUnit || selectedUnit.kind !== 'flyer') return;
      selectedUnit.unit.priorityList.splice(idx, 1);
      emitHud();
    },
    pickPriorityTargetAt(clientX, clientY, rect) {
      if (!selectedUnit || selectedUnit.kind !== 'flyer') return false;
      pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNDC, camera);
      const pickables = [
        ...bases.map((b) => b.hitProxy),
        ...towers.map((t) => t.hitProxy)
      ];
      const hits = raycaster.intersectObjects(pickables, false);
      if (hits.length === 0) return false;
      const simUnit = hits[0].object.userData.simUnit;
      if (!simUnit) return false;
      selectedUnit.unit.priorityList.push({ kind: simUnit.kind, id: simUnit.unit.id });
      statusText = `Added ${simUnit.kind === 'base' ? `Base #${simUnit.unit.id}` : `Defender #${simUnit.unit.id}`} to Attacker #${selectedUnit.unit.id} priority list.`;
      emitHud();
      return true;
    },
    setSetting(key, val) {
      if (key === 'arenaMeters') {
        defaults.arenaMeters = val;
        rebuildArenaMesh();
        for (const b of bases) clampToArena(b.group.position);
        for (const t of towers) clampToArena(t.group.position);
        for (const f of flyers) clampToArena(f.group.position);
        emitHud();
        return;
      }

      if (selectedUnit && selectedUnit.kind === 'tower') {
        const t = selectedUnit.unit;
        if (key === 'weaponType') {
          t.weaponType = val;
          populateTowerHead(t);
          emitHud();
          return;
        }
        if (key === 'fireRate') {
          t.fireRate = val;
          emitHud();
          return;
        }
        if (key === 'sensorRange') {
          t.sensorRange = val;
          t.dome.scale.setScalar(val);
          t.ring.scale.setScalar(val);
          emitHud();
          return;
        }
      } else if (selectedUnit && selectedUnit.kind === 'flyer') {
        if (key === 'enemySpeed') {
          selectedUnit.unit.speed = val;
          emitHud();
          return;
        }
        if (key === 'altitude') {
          const f = selectedUnit.unit;
          f.altitude = val;
          f.group.position.y = val;
          updateFlyerDropLine(f);
          emitHud();
          return;
        }
      }

      defaults[key] = val;
      if (key === 'weaponType') {
        const style = WEAPON_STYLE[val] || WEAPON_STYLE.laser;
        ghostBase.material.color.setHex(style.color);
        ghostRing.material.color.setHex(style.color);
      }
      if (key === 'sensorRange') {
        ghostRing.scale.setScalar(val);
      }
      emitHud();
    },
    onPointerDown(clientX, clientY, rect) {
      if (!root.visible) return false;
      pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNDC, camera);

      const pickables = [
        ...flyers.map((f) => f.hitProxy),
        ...towers.map((t) => t.hitProxy),
        ...bases.map((b) => b.hitProxy)
      ];
      const hits = raycaster.intersectObjects(pickables, false);
      if (hits.length === 0) return false;

      const simUnit = hits[0].object.userData.simUnit;
      if (!simUnit) return false;

      selectedUnit = simUnit;
      draggingExisting = true;
      if (simUnit.kind === 'tower') {
        statusText = `Dragging Defender #${simUnit.unit.id} — tweak its weapon, range, or fire rate.`;
      } else if (simUnit.kind === 'flyer') {
        statusText = `Editing Attacker #${simUnit.unit.id} — drag to move, set speed/altitude/priority list.`;
      } else {
        statusText = `Dragging Base #${simUnit.unit.id} — release to reposition.`;
      }
      emitHud();
      return true;
    },
    isDraggingExisting() {
      return draggingExisting;
    },
    dragExisting(clientX, clientY, rect) {
      if (!draggingExisting || !selectedUnit) return;
      let plane = groundPlane;
      if (selectedUnit.kind === 'flyer') {
        dynamicFlightPlane.constant = -selectedUnit.unit.altitude;
        plane = dynamicFlightPlane;
      }
      const pos = projectToPlane(clientX, clientY, rect, plane);
      if (!pos) return;
      if (selectedUnit.kind === 'tower' || selectedUnit.kind === 'base') {
        selectedUnit.unit.group.position.set(pos.x, 0, pos.z);
      } else {
        const f = selectedUnit.unit;
        f.group.position.set(pos.x, f.altitude, pos.z);
        const tgt = getFlyerActiveTarget(f);
        if (tgt) f.group.lookAt(tgt.pos.x, f.altitude, tgt.pos.z);
      }
    },
    endDragExisting() {
      draggingExisting = false;
    },
    startMeasure(clientX, clientY, rect) {
      if (!root.visible) return false;
      pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNDC, camera);
      const hit = raycaster.ray.intersectPlane(groundPlane, hitPoint);
      if (!hit) return false;
      measureStart.copy(hit);
      measureEnd.copy(hit);
      measuring = true;
      measureGroup.visible = true;
      refreshMeasureVisuals();
      emitHud();
      return true;
    },
    isMeasuring() {
      return measuring;
    },
    updateMeasure(clientX, clientY, rect) {
      if (!measuring) return null;
      pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNDC, camera);
      const hit = raycaster.ray.intersectPlane(groundPlane, hitPoint);
      if (!hit) return null;
      measureEnd.copy(hit);
      const summary = refreshMeasureVisuals();
      tdStatusUpdateOnly();
      return summary;
    },
    endMeasure() {
      measuring = false;
      emitHud();
    },
    clearMeasure() {
      measuring = false;
      measureGroup.visible = false;
    },
    togglePlay() {
      if (!running && flyers.length === 0) {
        statusText = 'Drop at least 1 Flying Attacker (press A or drag) first!';
        emitHud();
        return;
      }
      running = !running;
      statusText = running
        ? 'Wave active! Towers auto-detect 3D altitude & range.'
        : 'Paused. Drag units or edit priority lists.';
      emitHud();
    },
    resetSample() {
      loadSampleSetup();
    },
    clearAll() {
      clearAllUnits();
    },
    updateGhost(kind, clientX, clientY, rect) {
      if (!root.visible || !kind) {
        this.hideGhosts();
        return;
      }
      let plane = groundPlane;
      if (kind === 'flyer') {
        dynamicFlightPlane.constant = -defaults.altitude;
        plane = dynamicFlightPlane;
      }
      const pos = projectToPlane(clientX, clientY, rect, plane);
      if (!pos) {
        this.hideGhosts();
        return;
      }
      const camDist = camera.position.distanceTo(pos);
      const visScale = Math.max(1, Math.min(220, camDist * 0.018));

      this.hideGhosts();
      if (kind === 'tower') {
        towerGhost.position.set(pos.x, 0, pos.z);
        ghostBase.scale.setScalar(visScale);
        ghostBase.position.y = 0.6 * visScale;
        ghostRing.scale.setScalar(defaults.sensorRange);
        towerGhost.visible = true;
      } else if (kind === 'flyer') {
        flyerGhost.position.set(pos.x, defaults.altitude, pos.z);
        flyerGhost.scale.setScalar(visScale);
        flyerGhost.visible = true;
      } else if (kind === 'base') {
        baseGhost.position.set(pos.x, 17, pos.z);
        baseGhost.visible = true;
      }
    },
    hideGhosts() {
      towerGhost.visible = false;
      flyerGhost.visible = false;
      baseGhost.visible = false;
    },
    dropUnit(kind, clientX, clientY, rect) {
      this.hideGhosts();
      if (!root.visible || !kind) return false;
      let plane = groundPlane;
      if (kind === 'flyer') {
        dynamicFlightPlane.constant = -defaults.altitude;
        plane = dynamicFlightPlane;
      }
      const pos = projectToPlane(clientX, clientY, rect, plane);
      if (!pos) return false;
      if (kind === 'tower') {
        const t = createTower(pos.x, pos.z);
        const style = WEAPON_STYLE[t.weaponType] || WEAPON_STYLE.laser;
        statusText = `Spawned ${style.label} Defender #${t.id} (${t.sensorRange}m, ${t.fireRate}/s)`;
      } else if (kind === 'flyer') {
        const f = createFlyer(pos.x, pos.z);
        statusText = `Spawned Attacker #${f.id} (${f.speed} m/s, ${f.altitude}m alt)`;
      } else if (kind === 'base') {
        const b = createBase(pos.x, pos.z);
        statusText = `Placed Base Point #${b.id}`;
      }
      emitHud();
      return true;
    },
    update(dt) {
      if (!root.visible) return;

      // Spin Base cores & update flash
      for (const b of bases) {
        b.core.rotation.y += dt * 1.6;
        if (b.flash > 0) {
          b.flash = Math.max(0, b.flash - dt * 3);
          b.coreMat.color.setHex(0xf43f5e);
          b.coreMat.emissive.setHex(0xe11d48);
        } else {
          b.coreMat.color.setHex(0x38bdf8);
          b.coreMat.emissive.setHex(0x0284c7);
        }
      }

      // Adaptive visual scale: true ~1m (3ft) up close, legible even across 10-mile zoom
      if (measureGroup.visible) {
        const dStart = camera.position.distanceTo(measureStartPin.position);
        const dEnd = camera.position.distanceTo(measureEndPin.position);
        const dMid = camera.position.distanceTo(measureSprite.position);
        measureStartPin.scale.setScalar(Math.max(0.8, Math.min(90, dStart * 0.01)));
        measureEndPin.scale.setScalar(Math.max(0.8, Math.min(90, dEnd * 0.01)));
        const mw = Math.max(28, Math.min(defaults.arenaMeters * 0.16, dMid * 0.12));
        measureSprite.scale.set(mw, mw * 0.19, 1);
        measureSprite.position.y = Math.max(6, mw * 0.15);
      }
      for (const spr of rulerSprites) {
        const d = camera.position.distanceTo(spr.position);
        const w = Math.max(24, Math.min(defaults.arenaMeters * 0.12, d * 0.09));
        spr.scale.set(w, w * 0.25, 1);
        spr.position.y = Math.max(6, w * 0.2);
      }
      for (const b of bases) {
        const d = camera.position.distanceTo(b.group.position);
        b.group.scale.setScalar(Math.max(1, Math.min(5, d * 0.0004)));
      }
      for (const t of towers) {
        const d = camera.position.distanceTo(t.group.position);
        t.unitVisual.scale.setScalar(Math.max(1, Math.min(220, d * 0.018)));
      }
      for (const f of flyers) {
        const d = camera.position.distanceTo(f.group.position);
        const s = Math.max(1, Math.min(220, d * 0.018));
        f.unitVisual.scale.setScalar(s);
        f.groundMarker.scale.setScalar(s);
      }

      // Selection ring + attacker target path preview
      if (selectedUnit) {
        const u = selectedUnit.unit;
        const pos = u.group.position;
        if (selectedUnit.kind === 'base') {
          selectionRing.position.set(pos.x, 0.7, pos.z);
          selectionRing.scale.setScalar(18 * u.group.scale.x);
        } else {
          const s = u.unitVisual.scale.x;
          selectionRing.position.set(pos.x, selectedUnit.kind === 'tower' ? 0.45 : u.altitude, pos.z);
          selectionRing.scale.setScalar(s * 1.4);
        }
        selectionRing.visible = true;
      } else {
        selectionRing.visible = false;
      }
      updateRoutePreview();

      // Fade lasers & cone flashes
      for (let i = lasers.length - 1; i >= 0; i--) {
        const l = lasers[i];
        l.life -= dt;
        if (l.life <= 0) {
          root.remove(l.line);
          l.line.geometry.dispose();
          l.line.material.dispose();
          lasers.splice(i, 1);
        } else {
          l.line.material.opacity = l.life / 0.18;
        }
      }

      for (let i = cones.length - 1; i >= 0; i--) {
        const c = cones[i];
        c.life -= dt;
        if (c.life <= 0) {
          root.remove(c.mesh);
          c.mesh.geometry.dispose();
          c.mesh.material.dispose();
          cones.splice(i, 1);
        } else {
          c.mesh.material.opacity = (c.life / 0.24) * 0.38;
        }
      }

      // Move scattergun pellets
      for (let i = pellets.length - 1; i >= 0; i--) {
        const p = pellets[i];
        p.life -= dt;
        p.mesh.position.addScaledVector(p.vel, dt);

        let hitFlyer = -1;
        for (let j = flyers.length - 1; j >= 0; j--) {
          if (p.mesh.position.distanceTo(flyers[j].group.position) < p.hitRadius) {
            hitFlyer = j;
            break;
          }
        }
        if (hitFlyer !== -1) {
          killFlyerAt(hitFlyer, 0xe879f9);
          emitHud();
          p.life = 0;
        }
        if (p.life <= 0) {
          root.remove(p.mesh);
          p.mesh.geometry.dispose();
          p.mesh.material.dispose();
          pellets.splice(i, 1);
        }
      }

      // Move homing missiles
      for (let i = missiles.length - 1; i >= 0; i--) {
        const m = missiles[i];
        m.life -= dt;

        // Retarget if original flyer was already killed
        if (!m.targetFlyer || flyers.indexOf(m.targetFlyer) === -1) {
          if (flyers.length > 0) {
            let bestF = flyers[0];
            let bestD = Infinity;
            for (const cand of flyers) {
              const d = m.group.position.distanceToSquared(cand.group.position);
              if (d < bestD) {
                bestD = d;
                bestF = cand;
              }
            }
            m.targetFlyer = bestF;
          } else {
            m.life = 0;
          }
        }

        if (m.life > 0 && m.targetFlyer) {
          const dCam = camera.position.distanceTo(m.group.position);
          m.visual.scale.setScalar(Math.max(1, Math.min(14, dCam * 0.018)));

          const toTgt = new THREE.Vector3().subVectors(m.targetFlyer.group.position, m.group.position);
          const dist = toTgt.length();
          if (dist < m.hitRadius) {
            const fIdx = flyers.indexOf(m.targetFlyer);
            if (fIdx !== -1) killFlyerAt(fIdx, 0xfb923c);
            emitHud();
            m.life = 0;
          } else {
            toTgt.normalize();
            m.group.position.addScaledVector(toTgt, m.speed * dt);
            m.group.lookAt(m.targetFlyer.group.position);
          }
        }

        if (m.life <= 0) {
          disposeGroup(m.group);
          missiles.splice(i, 1);
        }
      }

      // Explosion bursts
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i];
        b.life -= dt;
        if (b.life <= 0) {
          root.remove(b.pts);
          b.pts.geometry.dispose();
          b.pts.material.dispose();
          bursts.splice(i, 1);
          continue;
        }
        const pos = b.pts.geometry.attributes.position;
        for (let j = 0; j < b.velocities.length; j++) {
          pos.setXYZ(
            j,
            pos.getX(j) + b.velocities[j].x * dt,
            pos.getY(j) + b.velocities[j].y * dt,
            pos.getZ(j) + b.velocities[j].z * dt
          );
        }
        pos.needsUpdate = true;
        b.pts.material.opacity = Math.max(0, b.life / 0.55);
      }

      if (!running) {
        const now = performance.now() * 0.004;
        for (const f of flyers) {
          f.group.position.y = f.altitude + Math.sin(now + f.phase) * 0.8;
        }
        return;
      }

      // Move each flying attacker along its custom target priority list
      const toTgt = new THREE.Vector3();
      for (let i = flyers.length - 1; i >= 0; i--) {
        const f = flyers[i];
        const tgt = getFlyerActiveTarget(f);
        if (!tgt) continue;

        toTgt.subVectors(tgt.pos, f.group.position);
        const distXZ = Math.hypot(toTgt.x, toTgt.z);
        const hitDist = tgt.kind === 'base' ? 18 : 12;

        if (distXZ < hitDist) {
          if (tgt.kind === 'tower') {
            // Attacker destroys prioritized Defender and continues to next priority item!
            destroyTower(tgt.unit);
            if (tgt.queueIndex >= 0) f.priorityList.splice(tgt.queueIndex, 1);
            statusText = `Attacker #${f.id} destroyed ${tgt.label}!`;
            emitHud();
            continue;
          } else {
            breaches++;
            tgt.unit.flash = 1.0;
            if (selectedUnit && selectedUnit.kind === 'flyer' && selectedUnit.unit === f) {
              selectedUnit = null;
              draggingExisting = false;
            }
            spawnBurst(f.group.position, 0xf43f5e);
            disposeGroup(f.group);
            flyers.splice(i, 1);
            statusText = `Attacker #${f.id} reached ${tgt.label}!`;
            emitHud();
            continue;
          }
        }

        // Move toward target horizontally while smoothly adjusting altitude near low targets
        const dirXZ = new THREE.Vector3(toTgt.x, 0, toTgt.z).normalize();
        f.group.position.x += dirXZ.x * f.speed * dt;
        f.group.position.z += dirXZ.z * f.speed * dt;
        f.group.position.y = f.altitude + Math.sin(performance.now() * 0.006 + f.phase) * 0.8;
        f.group.lookAt(tgt.pos.x, f.group.position.y, tgt.pos.z);
      }

      // Per-tower 3D sensor detection & firing (Laser, Cone, Scatter, Missile)
      const muzzlePos = new THREE.Vector3();
      const aimDir = new THREE.Vector3();
      const candDir = new THREE.Vector3();
      const CONE_HALF_ANGLE = 0.55;

      for (const t of towers) {
        t.cooldown = Math.max(0, t.cooldown - dt);

        let nearestIdx = -1;
        let nearestDist = Infinity;
        for (let i = 0; i < flyers.length; i++) {
          const f = flyers[i];
          const d = Math.hypot(
            f.group.position.x - t.group.position.x,
            f.group.position.y - 0.76,
            f.group.position.z - t.group.position.z
          );
          if (d <= t.sensorRange && d < nearestDist) {
            if (buildingsBlockSensors && gisEnabled && gisBuildingsMesh) {
              losOrigin.set(t.group.position.x, 3.0, t.group.position.z);
              losDir.subVectors(f.group.position, losOrigin);
              const losDist = losDir.length();
              losDir.normalize();
              raycaster.set(losOrigin, losDir);
              raycaster.far = losDist;
              const blocked = raycaster.intersectObject(gisBuildingsMesh, false);
              raycaster.far = Infinity;
              if (blocked.length > 0 && blocked[0].distance < losDist - 1) continue;
            }
            nearestDist = d;
            nearestIdx = i;
          }
        }

        const detected = nearestIdx !== -1;
        t.domeMat.color.setHex(t.baseColor);
        t.domeMat.opacity = detected ? 0.16 : 0.07;
        t.ringMat.color.setHex(detected ? 0xf8fafc : t.baseColor);

        if (detected && t.cooldown <= 0) {
          const target = flyers[nearestIdx];
          t.head.lookAt(target.group.position);
          t.cooldown = 1 / Math.max(0.1, t.fireRate);
          const visS = t.unitVisual.scale.x;
          muzzlePos.set(t.group.position.x, 0.76 * visS, t.group.position.z);
          aimDir.subVectors(target.group.position, muzzlePos).normalize();

          if (t.weaponType === 'cone') {
            spawnConeFlash(muzzlePos, aimDir, t.sensorRange, CONE_HALF_ANGLE);
            for (let j = flyers.length - 1; j >= 0; j--) {
              const fPos = flyers[j].group.position;
              candDir.subVectors(fPos, muzzlePos);
              const d = candDir.length();
              if (d <= t.sensorRange) {
                candDir.normalize();
                const angle = Math.acos(Math.max(-1, Math.min(1, aimDir.dot(candDir))));
                if (angle <= CONE_HALF_ANGLE) {
                  killFlyerAt(j, 0xfbbf24);
                }
              }
            }
            emitHud();
          } else if (t.weaponType === 'scatter') {
            spawnScatterPellets(muzzlePos, aimDir, t.sensorRange);
          } else if (t.weaponType === 'missile') {
            spawnMissile(muzzlePos, target, t.sensorRange);
          } else {
            spawnLaser(muzzlePos, target.group.position.clone());
            killFlyerAt(nearestIdx, 0x67e8f9);
            emitHud();
          }
        } else if (detected) {
          t.head.lookAt(flyers[nearestIdx].group.position);
        }
      }

      if (running && flyers.length === 0 && pellets.length === 0 && missiles.length === 0) {
        running = false;
        statusText = breaches === 0
          ? `Wave cleared! ${kills} intercepted, 0 breaches.`
          : `Wave ended: ${kills} intercepted, ${breaches} reached Base.`;
        emitHud();
      }
    }
  };
}
