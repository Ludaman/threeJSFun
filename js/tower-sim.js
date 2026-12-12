import * as THREE from '../vendor/three/three.module.js';
import { buildGisGroup } from './gis-layer.js?v=1.0.20';

/**
 * 3D Tower Defense, Sensor & Electronic Warfare Sandbox (1 unit = 1 meter ≈ 3.3 ft):
 * - Base arena up to 16,000 m (~10 mi) with Rome, NY GIS buildings/runway/roads/water
 * - Defenders: Laser (continuous dwell burn), Cone Pulse, Scattergun, Homing Missile (Pk + blast radius)
 * - Turret Slew Rate (deg/s) + Target Rule (Nearest / Closest to Base / Lowest Alt)
 * - GPS Jammers (EW domes) that disrupt GPS-guided Attackers until they exit jamming or use INS
 * - Attackers: HP, Speed, Altitude, GPS vs INS nav, Close/Far Range Resistance, Priority List
 * - Bases: Configurable HP, destructible
 */
export function createTowerSim(scene, camera) {
  const root = new THREE.Group();
  root.name = 'TowerDefenseRoot';
  root.visible = false;
  scene.add(root);

  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const dynamicFlightPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -30);
  const hitPoint = new THREE.Vector3();

  // Defaults used when spawning NEW units
  const defaults = {
    arenaMeters: 14000,
    simSpeed: 1, // 0.5, 1, 2, 4

    // Defender defaults
    weaponType: 'laser', // 'laser' | 'cone' | 'scatter' | 'missile'
    fireRate: 1.5, // shots/s (Cone, Scatter, Missile)
    laserDwell: 2.0, // seconds to melt 1 HP
    slewRate: 140, // deg/s
    weaponRange: 650, // meters
    sensorType: 'radar', // 'radar' | 'eoir' | 'rf' | 'acoustic' | 'none'
    sensorRange: 1609, // meters (1 mi default onboard sensor)
    c2Receive: true, // receive networked sensor tracks
    missilePk: 85, // % probability of kill
    missileBlast: 45, // meters blast radius
    targetRule: 'nearest', // 'nearest' | 'base-threat' | 'lowest'

    // Standalone Sensor defaults
    sensorUnitType: 'radar', // 'radar' | 'eoir' | 'rf' | 'acoustic'
    sensorUnitRange: 160934, // meters (100 mi capable hardware)
    sensorC2: true, // broadcast detections to networked Defenders

    // Jammer defaults
    jammerRange: 500, // meters
    jammerPower: 85, // %

    // Attacker defaults (including customizable susceptibility range per sensor modality)
    enemySpeed: 90, // m/s
    altitude: 30, // m
    flyerHp: 1,
    gpsGuided: true,
    detectRadar: 1609, // meters (1.0 mi)
    detectEoir: 400, // meters
    detectRf: 1200, // meters
    detectAcoustic: 250, // meters
    resWeapon: 'all', // 'all' | 'laser' | 'missile' | 'kinetic'
    resClose: 10, // % at 0 m
    resFar: 40, // % at >= resSplitRange
    resSplitRange: 400, // m
    priorityPreset: 'main', // 'main' | 'nearest-base' | 'defenders-first'

    // Base defaults
    baseHp: 5
  };

  let running = false;
  let kills = 0;
  let breaches = 0;
  let nextTowerId = 1;
  let nextSensorId = 1;
  let nextFlyerId = 1;
  let nextBaseId = 1;
  let nextJammerId = 1;
  let selectedUnit = null; // { kind: 'tower' | 'sensor' | 'flyer' | 'base' | 'jammer', unit }
  let draggingExisting = false;
  let statusText = 'Click/drag units. Keys: D Defender, S Sensor, A Attacker, J Jammer, B Base, C Copy, Middle-Mouse Measure.';
  let onHudUpdate = () => {};
  let lastDetectHudSig = '';
  let lastDetectHudTime = 0;

  const towers = [];
  const sensors = [];
  const flyers = [];
  const bases = [];
  const jammers = [];
  const lasers = [];
  const cones = [];
  const pellets = [];
  const missiles = [];
  const shockwaves = [];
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

  const SENSOR_STYLE = {
    radar: { color: 0x22d3ee, label: 'Radar' },
    eoir: { color: 0xa3e635, label: 'EO/IR' },
    rf: { color: 0xf59e0b, label: 'RF' },
    acoustic: { color: 0x34d399, label: 'Acoustic' },
    none: { color: 0x64748b, label: 'C2 Only' }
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

  // Live sensor detection track lines (zero-allocation pooled LineSegments)
  const MAX_TRACK_SEGMENTS = 512;
  const trackPosArr = new Float32Array(MAX_TRACK_SEGMENTS * 6);
  const trackColArr = new Float32Array(MAX_TRACK_SEGMENTS * 6);
  const trackGeom = new THREE.BufferGeometry();
  trackGeom.setAttribute('position', new THREE.BufferAttribute(trackPosArr, 3));
  trackGeom.setAttribute('color', new THREE.BufferAttribute(trackColArr, 3));
  trackGeom.setDrawRange(0, 0);
  const trackLines = new THREE.LineSegments(
    trackGeom,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72 })
  );
  trackLines.frustumCulled = false;
  root.add(trackLines);

  // 3D Measuring Stick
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

  const jammerGhost = new THREE.Group();
  const jamGhostCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 0.5, 1.4, 8),
    new THREE.MeshBasicMaterial({ color: 0xd946ef, transparent: true, opacity: 0.7, wireframe: true })
  );
  jamGhostCore.position.y = 0.7;
  const jamGhostRing = new THREE.Mesh(
    new THREE.RingGeometry(0.97, 1.0, 48),
    new THREE.MeshBasicMaterial({ color: 0xd946ef, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
  );
  jamGhostRing.rotation.x = -Math.PI / 2;
  jamGhostRing.position.y = 0.45;
  jammerGhost.add(jamGhostCore, jamGhostRing);
  jammerGhost.visible = false;
  root.add(jammerGhost);

  const sensorGhost = new THREE.Group();
  const senGhostCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.48, 1.3, 12),
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.75, wireframe: true })
  );
  senGhostCore.position.y = 0.65;
  const senGhostRing = new THREE.Mesh(
    new THREE.RingGeometry(0.97, 1.0, 56),
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
  );
  senGhostRing.rotation.x = -Math.PI / 2;
  senGhostRing.position.y = 0.45;
  sensorGhost.add(senGhostCore, senGhostRing);
  sensorGhost.visible = false;
  root.add(sensorGhost);

  function clampToArena(pos) {
    const limit = getHalf() - 8;
    pos.x = Math.max(-limit, Math.min(limit, pos.x));
    pos.z = Math.max(-limit, Math.min(limit, pos.z));
    return pos;
  }

  function createBase(x, z, opts = {}) {
    const id = opts.id ?? nextBaseId++;
    nextBaseId = Math.max(nextBaseId, id + 1);
    const maxHp = opts.hp ?? defaults.baseHp;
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
      hp: maxHp,
      maxHp,
      flash: 0
    };
    hitProxy.userData.simUnit = { kind: 'base', unit: base };
    bases.push(base);
    return base;
  }

  function createJammer(x, z, opts = {}) {
    const id = opts.id ?? nextJammerId++;
    nextJammerId = Math.max(nextJammerId, id + 1);
    const range = opts.range ?? defaults.jammerRange;
    const power = opts.power ?? defaults.jammerPower;

    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const unitVisual = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.48, 0.7, 8),
      new THREE.MeshStandardMaterial({ color: 0x3b0764, metalness: 0.5, roughness: 0.35 })
    );
    base.position.y = 0.35;

    const mast = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.14, 1.0, 8),
      new THREE.MeshStandardMaterial({ color: 0xd946ef, emissive: 0xa21caf, emissiveIntensity: 0.6 })
    );
    mast.position.y = 1.0;

    const beacon = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.24, 0),
      new THREE.MeshStandardMaterial({ color: 0xf0abfc, emissive: 0xe879f9, emissiveIntensity: 0.9 })
    );
    beacon.position.y = 1.6;

    const hitProxy = new THREE.Mesh(
      new THREE.CylinderGeometry(1.2, 1.2, 2.4, 10),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );
    hitProxy.position.y = 1.1;

    unitVisual.add(base, mast, beacon, hitProxy);

    const domeMat = new THREE.MeshBasicMaterial({
      color: 0xd946ef,
      transparent: true,
      opacity: 0.08,
      wireframe: true
    });
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      domeMat
    );
    dome.scale.setScalar(range);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xd946ef,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.52
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.985, 1.0, 56), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.4;
    ring.scale.setScalar(range);

    group.add(unitVisual, dome, ring);
    root.add(group);

    const jammer = {
      id,
      group,
      unitVisual,
      beacon,
      dome,
      ring,
      domeMat,
      ringMat,
      hitProxy,
      range,
      power
    };
    hitProxy.userData.simUnit = { kind: 'jammer', unit: jammer };
    jammers.push(jammer);
    emitHud();
    return jammer;
  }

  function populateSensorVisual(s) {
    while (s.scannerHead.children.length > 0) {
      const ch = s.scannerHead.children[0];
      s.scannerHead.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }
    const style = SENSOR_STYLE[s.sensorType] || SENSOR_STYLE.radar;
    s.baseColor = style.color;

    if (s.sensorType === 'radar') {
      const dish = new THREE.Mesh(
        new THREE.ConeGeometry(0.44, 0.28, 16, 1, true),
        new THREE.MeshStandardMaterial({ color: style.color, emissive: style.color, emissiveIntensity: 0.45, side: THREE.DoubleSide })
      );
      dish.rotation.x = Math.PI / 3;
      dish.position.set(0, 0.12, 0.1);
      s.scannerHead.add(dish);
    } else if (s.sensorType === 'eoir') {
      const pod = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 12, 10),
        new THREE.MeshStandardMaterial({ color: style.color, emissive: style.color, emissiveIntensity: 0.45 })
      );
      const lens = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.11, 0.26, 10),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, metalness: 0.7, roughness: 0.15 })
      );
      lens.rotation.x = Math.PI / 2;
      lens.position.z = 0.24;
      s.scannerHead.add(pod, lens);
    } else if (s.sensorType === 'rf') {
      const mat = new THREE.MeshStandardMaterial({ color: style.color, emissive: style.color, emissiveIntensity: 0.5 });
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.08, 0.08), mat);
      const whip = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.75, 6), mat);
      whip.position.y = 0.32;
      s.scannerHead.add(bar, whip);
    } else {
      const mat = new THREE.MeshStandardMaterial({ color: style.color, emissive: style.color, emissiveIntensity: 0.45 });
      for (let k = 0; k < 4; k++) {
        const angle = (k / 4) * Math.PI * 2;
        const mic = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 0.26, 8), mat);
        mic.position.set(Math.cos(angle) * 0.26, 0.05, Math.sin(angle) * 0.26);
        mic.rotation.z = -Math.cos(angle) * 0.5;
        mic.rotation.x = Math.sin(angle) * 0.5;
        s.scannerHead.add(mic);
      }
    }

    s.domeMat.color.setHex(style.color);
    s.ringMat.color.setHex(style.color);
    s.dome.visible = s.range <= 25000 && s.range > 0;
    s.domeMat.opacity = s.range > 10000 ? 0.03 : 0.07;
    s.ring.visible = s.range > 0;
  }

  function createSensor(x, z, opts = {}) {
    const id = opts.id ?? nextSensorId++;
    nextSensorId = Math.max(nextSensorId, id + 1);
    const sensorType = opts.sensorType ?? defaults.sensorUnitType;
    const range = opts.range ?? defaults.sensorUnitRange;
    const c2Link = opts.c2Link ?? defaults.sensorC2;
    const style = SENSOR_STYLE[sensorType] || SENSOR_STYLE.radar;

    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const unitVisual = new THREE.Group();
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.42, 0.9, 10),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.55, roughness: 0.3 })
    );
    pedestal.position.y = 0.45;

    const scannerHead = new THREE.Group();
    scannerHead.position.y = 1.05;

    const hitProxy = new THREE.Mesh(
      new THREE.CylinderGeometry(1.25, 1.25, 2.4, 10),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );
    hitProxy.position.y = 1.1;

    unitVisual.add(pedestal, scannerHead, hitProxy);

    const domeMat = new THREE.MeshBasicMaterial({
      color: style.color,
      transparent: true,
      opacity: 0.06,
      wireframe: true
    });
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      domeMat
    );
    dome.scale.setScalar(Math.max(1, range));

    const ringMat = new THREE.MeshBasicMaterial({
      color: style.color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.5
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.985, 1.0, 64), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.5;
    ring.scale.setScalar(Math.max(1, range));

    group.add(unitVisual, dome, ring);
    root.add(group);

    const sensor = {
      id,
      group,
      unitVisual,
      scannerHead,
      dome,
      ring,
      domeMat,
      ringMat,
      hitProxy,
      sensorType,
      range,
      c2Link,
      baseColor: style.color,
      detectedFlyers: []
    };
    hitProxy.userData.simUnit = { kind: 'sensor', unit: sensor };
    populateSensorVisual(sensor);
    sensors.push(sensor);
    emitHud();
    return sensor;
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
    if (t.sensorRingMat) {
      const sStyle = SENSOR_STYLE[t.sensorType] || SENSOR_STYLE.radar;
      t.sensorRingMat.color.setHex(sStyle.color);
    }
  }

  function syncTowerRings(t) {
    t.dome.scale.setScalar(Math.max(1, t.weaponRange));
    t.dome.visible = t.weaponRange <= 25000 && t.weaponRange > 0;
    t.domeMat.opacity = t.weaponRange > 10000 ? 0.03 : 0.07;
    t.ring.scale.setScalar(Math.max(1, t.weaponRange));
    t.ring.visible = t.weaponRange > 0;
    const sStyle = SENSOR_STYLE[t.sensorType] || SENSOR_STYLE.radar;
    t.sensorRingMat.color.setHex(sStyle.color);
    t.sensorRing.scale.setScalar(Math.max(1, t.sensorRange));
    t.sensorRing.visible =
      t.sensorType !== 'none' &&
      t.sensorRange > 0 &&
      Math.abs(t.sensorRange - t.weaponRange) > 5;
  }

  function createTower(x, z, opts = {}) {
    const id = opts.id ?? nextTowerId++;
    nextTowerId = Math.max(nextTowerId, id + 1);
    const weaponType = opts.weaponType ?? defaults.weaponType;
    const fireRate = opts.fireRate ?? defaults.fireRate;
    const laserDwell = opts.laserDwell ?? defaults.laserDwell;
    const slewRate = opts.slewRate ?? defaults.slewRate;
    const weaponRange = opts.weaponRange ?? opts.sensorRange ?? defaults.weaponRange;
    const sensorType = opts.sensorType ?? defaults.sensorType;
    const sensorRange = opts.sensorRange ?? defaults.sensorRange;
    const c2Receive = opts.c2Receive ?? defaults.c2Receive;
    const missilePk = opts.missilePk ?? defaults.missilePk;
    const missileBlast = opts.missileBlast ?? defaults.missileBlast;
    const targetRule = opts.targetRule ?? defaults.targetRule;
    const style = WEAPON_STYLE[weaponType] || WEAPON_STYLE.laser;
    const sStyle = SENSOR_STYLE[sensorType] || SENSOR_STYLE.radar;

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
      opacity: weaponRange > 10000 ? 0.03 : 0.07,
      wireframe: true
    });
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      domeMat
    );
    dome.scale.setScalar(Math.max(1, weaponRange));
    dome.visible = weaponRange <= 25000 && weaponRange > 0;

    const ringMat = new THREE.MeshBasicMaterial({
      color: style.color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.45
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.985, 1.0, 56), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.35;
    ring.scale.setScalar(Math.max(1, weaponRange));

    const sensorRingMat = new THREE.MeshBasicMaterial({
      color: sStyle.color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.32
    });
    const sensorRing = new THREE.Mesh(new THREE.RingGeometry(0.99, 1.0, 56), sensorRingMat);
    sensorRing.rotation.x = -Math.PI / 2;
    sensorRing.position.y = 0.42;
    sensorRing.scale.setScalar(Math.max(1, sensorRange));
    sensorRing.visible = sensorType !== 'none' && sensorRange > 0 && Math.abs(sensorRange - weaponRange) > 5;

    // Active laser continuous beam line
    const beamGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3()
    ]);
    const beamLine = new THREE.Line(
      beamGeom,
      new THREE.LineBasicMaterial({ color: 0x67e8f9 })
    );
    beamLine.visible = false;
    root.add(beamLine);

    group.add(unitVisual, dome, ring, sensorRing);
    root.add(group);

    const tower = {
      id,
      group,
      unitVisual,
      head,
      hitProxy,
      dome,
      ring,
      sensorRing,
      sensorRingMat,
      domeMat,
      ringMat,
      beamLine,
      weaponType,
      fireRate,
      laserDwell,
      slewRate,
      weaponRange,
      sensorType,
      sensorRange,
      c2Receive,
      missilePk,
      missileBlast,
      targetRule,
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
    const id = opts.id ?? nextFlyerId++;
    nextFlyerId = Math.max(nextFlyerId, id + 1);
    const speed = opts.speed ?? defaults.enemySpeed;
    const altitude = opts.altitude ?? defaults.altitude;
    const maxHp = opts.hp ?? defaults.flyerHp;
    const gpsGuided = opts.gpsGuided ?? defaults.gpsGuided;
    const detectRadar = opts.detectRadar ?? defaults.detectRadar;
    const detectEoir = opts.detectEoir ?? defaults.detectEoir;
    const detectRf = opts.detectRf ?? defaults.detectRf;
    const detectAcoustic = opts.detectAcoustic ?? defaults.detectAcoustic;
    const resWeapon = opts.resWeapon ?? defaults.resWeapon;
    const resClose = opts.resClose ?? defaults.resClose;
    const resFar = opts.resFar ?? defaults.resFar;
    const resSplitRange = opts.resSplitRange ?? defaults.resSplitRange;
    const priorityList = opts.priorityList
      ? opts.priorityList.map((e) => ({ ...e }))
      : buildDefaultPriorityList(defaults.priorityPreset);

    const group = new THREE.Group();
    group.position.set(x, altitude, z);

    const unitVisual = new THREE.Group();

    const hullMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: 0xe11d48,
      emissiveIntensity: 0.55,
      metalness: 0.35,
      roughness: 0.25
    });
    const hull = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.92, 6), hullMat);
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

    const flyer = {
      id,
      group,
      unitVisual,
      hullMat,
      dropLine,
      groundMarker,
      hitProxy,
      speed,
      altitude,
      hp: maxHp,
      maxHp,
      heat: 0,
      gpsGuided,
      gpsJammed: false,
      driftHeading: Math.random() * Math.PI * 2,
      detectRadar,
      detectEoir,
      detectRf,
      detectAcoustic,
      detectedBy: [],
      c2Detected: false,
      resWeapon,
      resClose,
      resFar,
      resSplitRange,
      priorityList,
      phase: Math.random() * Math.PI * 2
    };
    hitProxy.userData.simUnit = { kind: 'flyer', unit: flyer };

    const tgt = getFlyerActiveTarget(flyer);
    if (tgt) {
      group.lookAt(tgt.pos.x, altitude, tgt.pos.z);
      flyer.driftHeading = Math.atan2(tgt.pos.x - x, tgt.pos.z - z);
    }

    flyers.push(flyer);
    emitHud();
    return flyer;
  }

  function computeResistance(flyer, weaponCategory, distMeters) {
    if (flyer.resWeapon !== 'all' && flyer.resWeapon !== weaponCategory) {
      return 0;
    }
    const split = Math.max(10, flyer.resSplitRange);
    const t = Math.max(0, Math.min(1, distMeters / split));
    const pct = flyer.resClose + (flyer.resFar - flyer.resClose) * t;
    return Math.max(0, Math.min(0.95, pct / 100));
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

  function getFlyerDetectLimit(flyer, sensorType) {
    if (sensorType === 'radar') return flyer.detectRadar;
    if (sensorType === 'eoir') return flyer.detectEoir;
    if (sensorType === 'rf') return flyer.detectRf;
    if (sensorType === 'acoustic') return flyer.detectAcoustic;
    return 0;
  }

  function hasSensorLoS(ox, oy, oz, flyer, sensorType) {
    if (!buildingsBlockSensors || !gisEnabled || !gisBuildingsMesh) return true;
    if (sensorType !== 'radar' && sensorType !== 'eoir') return true;
    losOrigin.set(ox, oy, oz);
    losDir.subVectors(flyer.group.position, losOrigin);
    const losDist = losDir.length();
    if (losDist <= 0.1) return true;
    losDir.normalize();
    raycaster.set(losOrigin, losDir);
    raycaster.far = losDist;
    const blocked = raycaster.intersectObject(gisBuildingsMesh, false);
    raycaster.far = Infinity;
    return !(blocked.length > 0 && blocked[0].distance < losDist - 1);
  }

  function testSensorCanSee(ox, oy, oz, maxSensorRange, sensorType, flyer) {
    if (!sensorType || sensorType === 'none' || maxSensorRange <= 0) return -1;
    const flyerLimit = getFlyerDetectLimit(flyer, sensorType);
    if (flyerLimit <= 0) return -1;
    const effectiveMax = Math.min(maxSensorRange, flyerLimit);
    const d = Math.hypot(
      flyer.group.position.x - ox,
      flyer.group.position.y - oy,
      flyer.group.position.z - oz
    );
    if (d > effectiveMax) return -1;
    if (!hasSensorLoS(ox, oy, oz, flyer, sensorType)) return -1;
    return d;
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
        laserDwell: t.laserDwell,
        slewRate: t.slewRate,
        weaponRange: t.weaponRange,
        sensorType: t.sensorType,
        sensorRange: t.sensorRange,
        c2Receive: t.c2Receive,
        missilePk: t.missilePk,
        missileBlast: t.missileBlast,
        targetRule: t.targetRule,
        canDelete: true
      };
    }
    if (selectedUnit && selectedUnit.kind === 'sensor') {
      const s = selectedUnit.unit;
      const style = SENSOR_STYLE[s.sensorType] || SENSOR_STYLE.radar;
      return {
        mode: 'sensor',
        label: `Editing ${style.label} Sensor #${s.id}`,
        sensorUnitType: s.sensorType,
        sensorUnitRange: s.range,
        sensorC2: s.c2Link,
        detectSummary: s.detectedFlyers.length > 0
          ? s.detectedFlyers.map((d) => `#${d.flyerId} (${Math.round(d.dist)}m)`).join(', ')
          : 'No targets in effective detection range',
        canDelete: true
      };
    }
    if (selectedUnit && selectedUnit.kind === 'jammer') {
      const j = selectedUnit.unit;
      return {
        mode: 'jammer',
        label: `Editing GPS Jammer #${j.id}`,
        jammerRange: j.range,
        jammerPower: j.power,
        canDelete: true
      };
    }
    if (selectedUnit && selectedUnit.kind === 'flyer') {
      const f = selectedUnit.unit;
      return {
        mode: 'flyer',
        label: `Editing Attacker #${f.id} (${f.hp}/${f.maxHp} HP${f.gpsJammed ? ' • NO GPS' : ''})`,
        enemySpeed: f.speed,
        altitude: f.altitude,
        flyerHp: f.maxHp,
        gpsGuided: f.gpsGuided,
        detectRadar: f.detectRadar,
        detectEoir: f.detectEoir,
        detectRf: f.detectRf,
        detectAcoustic: f.detectAcoustic,
        detectedByText: f.detectedBy.length > 0
          ? f.detectedBy.map((d) => `${d.label} (${Math.round(d.dist)}m)`).join(', ')
          : 'Undetected',
        resWeapon: f.resWeapon,
        resClose: f.resClose,
        resFar: f.resFar,
        resSplitRange: f.resSplitRange,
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
        label: `${b.id === 1 ? 'Main Base #1' : `Base #${b.id}`} (${b.hp}/${b.maxHp} HP)`,
        baseHp: b.maxHp,
        canDelete: bases.length > 1
      };
    }
    return {
      mode: 'defaults',
      label: 'New Unit Defaults (click a unit to edit it)',
      ...defaults,
      detectSummary: 'Place a Sensor (S) to inspect live detections',
      detectedByText: 'Select an Attacker on map to view live tracks',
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
      simSpeed: defaults.simSpeed,
      towers: towers.length,
      sensors: sensors.length,
      flyers: flyers.length,
      bases: bases.length,
      jammers: jammers.length,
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
      simSpeed: defaults.simSpeed,
      towers: towers.length,
      sensors: sensors.length,
      flyers: flyers.length,
      bases: bases.length,
      jammers: jammers.length,
      kills,
      breaches,
      statusText
    });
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
        origin: origin.clone(),
        life: 1.2,
        hitRadius: Math.max(5, range * 0.045)
      });
    }
  }

  function spawnMissile(origin, targetFlyer, tower) {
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
      origin: origin.clone(),
      targetFlyer,
      pk: tower.missilePk,
      blastRadius: tower.missileBlast,
      speed: Math.max(145, targetFlyer.speed * 2.2),
      proxRadius: Math.max(8, Math.min(tower.missileBlast * 0.45, 18)),
      life: 5.5
    });
  }

  function spawnShockwave(pos, radius, colorHex) {
    const geom = new THREE.SphereGeometry(1, 18, 12);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.42,
      wireframe: true
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(Math.max(2, radius * 0.2));
    root.add(mesh);
    shockwaves.push({ mesh, targetRadius: radius, life: 0.32 });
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
    for (const t of towers) {
      t.beamLine.visible = false;
    }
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
    while (shockwaves.length) {
      const s = shockwaves.pop();
      root.remove(s.mesh);
      s.mesh.geometry.dispose();
      s.mesh.material.dispose();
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
    nextSensorId = 1;
    nextFlyerId = 1;
    nextBaseId = 1;
    nextJammerId = 1;
    while (towers.length) {
      const t = towers.pop();
      root.remove(t.beamLine);
      t.beamLine.geometry.dispose();
      t.beamLine.material.dispose();
      disposeGroup(t.group);
    }
    while (sensors.length) disposeGroup(sensors.pop().group);
    while (flyers.length) disposeGroup(flyers.pop().group);
    while (bases.length) disposeGroup(bases.pop().group);
    while (jammers.length) disposeGroup(jammers.pop().group);
    trackGeom.setDrawRange(0, 0);
    clearProjectiles();
    measuring = false;
    measureGroup.visible = false;

    const mainPos = getDefaultMainBasePos();
    createBase(mainPos.x, mainPos.z);

    statusText = 'Cleared (Main Base #1 ready). Keys: D Defender, S Sensor, A Attacker, J Jammer, B Base.';
    emitHud();
  }

  function loadSampleSetup() {
    clearAllUnits();
    const mainBase = bases[0];
    const bz = mainBase.group.position.z;
    const span = Math.min(1800, defaults.arenaMeters * 0.28);

    const b2 = createBase(span * 0.85, bz + span * 0.45, { hp: 5 });

    // Two 100-mile capable sensors of different modalities to show per-drone susceptibility
    createSensor(-span * 0.35, bz + span * 0.9, { sensorType: 'radar', range: 160934, c2Link: true });
    createSensor(span * 0.35, bz + span * 0.9, { sensorType: 'eoir', range: 160934, c2Link: true });

    const t1 = createTower(-span * 0.48, bz + span * 0.55, {
      weaponType: 'laser',
      laserDwell: 1.8,
      slewRate: 160,
      weaponRange: 650,
      sensorType: 'radar',
      sensorRange: 1609,
      c2Receive: true
    });
    createTower(span * 0.42, bz + span * 0.75, {
      weaponType: 'missile',
      fireRate: 1.0,
      slewRate: 120,
      weaponRange: 1100,
      sensorType: 'none',
      sensorRange: 0,
      c2Receive: true,
      missilePk: 85,
      missileBlast: 60
    });
    createTower(0, bz + span * 1.0, {
      weaponType: 'cone',
      fireRate: 1.1,
      slewRate: 140,
      weaponRange: 500,
      sensorType: 'acoustic',
      sensorRange: 400,
      c2Receive: true
    });
    createJammer(-span * 0.2, bz + span * 1.35, { range: 450, power: 90 });

    createFlyer(-span * 0.65, bz + span * 1.85, {
      speed: 95,
      altitude: 22,
      hp: 1,
      gpsGuided: true,
      detectRadar: 1609,
      detectEoir: 600,
      detectRf: 1400,
      detectAcoustic: 300,
      priorityList: [{ kind: 'tower', id: t1.id }, { kind: 'base', id: mainBase.id }]
    });
    createFlyer(0, bz + span * 2.0, {
      speed: 75,
      altitude: 80,
      hp: 2,
      gpsGuided: false,
      detectRadar: 1609, // Radar sees at 1 mile
      detectEoir: 100,  // EO/IR sees only at 100 m (even on a 100 mi sensor!)
      detectRf: 0,      // RF silent
      detectAcoustic: 180,
      resWeapon: 'laser',
      resClose: 20,
      resFar: 70,
      priorityList: [{ kind: 'base', id: mainBase.id }]
    });
    createFlyer(span * 0.7, bz + span * 1.7, {
      speed: 110,
      altitude: 35,
      hp: 1,
      gpsGuided: true,
      detectRadar: 300,  // Stealthy to radar
      detectEoir: 900,
      detectRf: 1200,
      detectAcoustic: 250,
      priorityList: [{ kind: 'base', id: b2.id }, { kind: 'base', id: mainBase.id }]
    });

    statusText = 'Sample loaded: 100mi Radar & EO/IR sensors + C-UAS defenders + stealth/camo drones!';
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

  function damageFlyerAt(idx, dmg, burstColor) {
    const f = flyers[idx];
    f.hp -= dmg;
    if (f.hp <= 0) {
      killFlyerAt(idx, burstColor);
      return true;
    }
    spawnBurst(f.group.position, 0xfef08a);
    return false;
  }

  function destroyTower(tower) {
    const idx = towers.indexOf(tower);
    if (idx === -1) return;
    if (selectedUnit && selectedUnit.kind === 'tower' && selectedUnit.unit === tower) {
      selectedUnit = null;
      draggingExisting = false;
    }
    root.remove(tower.beamLine);
    tower.beamLine.geometry.dispose();
    tower.beamLine.material.dispose();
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

  function selectTowerTarget(tower) {
    let chosenIdx = -1;
    let bestScore = Infinity;

    for (let i = 0; i < flyers.length; i++) {
      const f = flyers[i];
      const d = Math.hypot(
        f.group.position.x - tower.group.position.x,
        f.group.position.y - 0.76,
        f.group.position.z - tower.group.position.z
      );
      if (d > tower.weaponRange) continue;

      const ownSeen = testSensorCanSee(
        tower.group.position.x,
        3.0,
        tower.group.position.z,
        tower.sensorRange,
        tower.sensorType,
        f
      ) >= 0;
      const c2Seen = tower.c2Receive && f.c2Detected;
      if (!ownSeen && !c2Seen) continue;

      // Direct-fire weapons require optical LoS when buildings block LoS; Missiles can launch over buildings on C2 cue
      if (tower.weaponType !== 'missile' && !hasSensorLoS(tower.group.position.x, 3.0, tower.group.position.z, f, 'eoir')) {
        continue;
      }

      let score = d;
      if (tower.targetRule === 'lowest') {
        score = f.altitude * 100 + d * 0.01;
      } else if (tower.targetRule === 'base-threat') {
        const tgt = getFlyerActiveTarget(f);
        score = tgt ? f.group.position.distanceTo(tgt.pos) : d;
      }
      if (score < bestScore) {
        bestScore = score;
        chosenIdx = i;
      }
    }
    return { idx: chosenIdx, dist: chosenIdx !== -1 ? flyers[chosenIdx].group.position.distanceTo(tower.group.position) : Infinity };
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
        this.hideGhosts();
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
        version: 3,
        defaults: { ...defaults },
        gisEnabled,
        buildingsBlockSensors,
        bases: bases.map((b) => ({
          id: b.id,
          x: Number(b.group.position.x.toFixed(2)),
          z: Number(b.group.position.z.toFixed(2)),
          hp: b.maxHp
        })),
        towers: towers.map((t) => ({
          id: t.id,
          x: Number(t.group.position.x.toFixed(2)),
          z: Number(t.group.position.z.toFixed(2)),
          weaponType: t.weaponType,
          fireRate: t.fireRate,
          laserDwell: t.laserDwell,
          slewRate: t.slewRate,
          weaponRange: t.weaponRange,
          sensorType: t.sensorType,
          sensorRange: t.sensorRange,
          c2Receive: t.c2Receive,
          missilePk: t.missilePk,
          missileBlast: t.missileBlast,
          targetRule: t.targetRule
        })),
        sensors: sensors.map((s) => ({
          id: s.id,
          x: Number(s.group.position.x.toFixed(2)),
          z: Number(s.group.position.z.toFixed(2)),
          sensorType: s.sensorType,
          range: s.range,
          c2Link: s.c2Link
        })),
        jammers: jammers.map((j) => ({
          id: j.id,
          x: Number(j.group.position.x.toFixed(2)),
          z: Number(j.group.position.z.toFixed(2)),
          range: j.range,
          power: j.power
        })),
        flyers: flyers.map((f) => ({
          id: f.id,
          x: Number(f.group.position.x.toFixed(2)),
          z: Number(f.group.position.z.toFixed(2)),
          speed: f.speed,
          altitude: f.altitude,
          hp: f.maxHp,
          gpsGuided: f.gpsGuided,
          detectRadar: f.detectRadar,
          detectEoir: f.detectEoir,
          detectRf: f.detectRf,
          detectAcoustic: f.detectAcoustic,
          resWeapon: f.resWeapon,
          resClose: f.resClose,
          resFar: f.resFar,
          resSplitRange: f.resSplitRange,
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

      while (towers.length) {
        const t = towers.pop();
        root.remove(t.beamLine);
        t.beamLine.geometry.dispose();
        t.beamLine.material.dispose();
        disposeGroup(t.group);
      }
      while (sensors.length) disposeGroup(sensors.pop().group);
      while (flyers.length) disposeGroup(flyers.pop().group);
      while (bases.length) disposeGroup(bases.pop().group);
      while (jammers.length) disposeGroup(jammers.pop().group);
      trackGeom.setDrawRange(0, 0);
      clearProjectiles();

      if (snap.defaults) Object.assign(defaults, snap.defaults);
      if (typeof snap.gisEnabled === 'boolean') gisEnabled = snap.gisEnabled;
      if (typeof snap.buildingsBlockSensors === 'boolean') buildingsBlockSensors = snap.buildingsBlockSensors;

      nextBaseId = 1;
      nextTowerId = 1;
      nextSensorId = 1;
      nextFlyerId = 1;
      nextJammerId = 1;

      rebuildArenaMesh();

      for (const b of snap.bases) {
        createBase(b.x, b.z, { id: b.id, hp: b.hp });
      }
      if (bases.length === 0) {
        const mainPos = getDefaultMainBasePos();
        createBase(mainPos.x, mainPos.z);
      }
      for (const t of snap.towers || []) {
        createTower(t.x, t.z, t);
      }
      for (const s of snap.sensors || []) {
        createSensor(s.x, s.z, s);
      }
      for (const j of snap.jammers || []) {
        createJammer(j.x, j.z, j);
      }
      for (const f of snap.flyers || []) {
        createFlyer(f.x, f.z, f);
      }

      statusText = `Recalled scenario (${bases.length} base, ${towers.length} towers, ${sensors.length} sensors, ${jammers.length} jammers, ${flyers.length} flyers).`;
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
      } else if (selectedUnit.kind === 'sensor') {
        const idx = sensors.indexOf(selectedUnit.unit);
        if (idx !== -1) {
          disposeGroup(sensors[idx].group);
          sensors.splice(idx, 1);
        }
        statusText = 'Removed Sensor.';
      } else if (selectedUnit.kind === 'jammer') {
        const idx = jammers.indexOf(selectedUnit.unit);
        if (idx !== -1) {
          disposeGroup(jammers[idx].group);
          jammers.splice(idx, 1);
        }
        statusText = 'Removed GPS Jammer.';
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
          new THREE.Vector3(unit.group.position.x + 32, 0, unit.group.position.z + 32)
        );
      }

      if (kind === 'tower') {
        const copy = createTower(pos.x, pos.z, {
          weaponType: unit.weaponType,
          fireRate: unit.fireRate,
          laserDwell: unit.laserDwell,
          slewRate: unit.slewRate,
          weaponRange: unit.weaponRange,
          sensorType: unit.sensorType,
          sensorRange: unit.sensorRange,
          c2Receive: unit.c2Receive,
          missilePk: unit.missilePk,
          missileBlast: unit.missileBlast,
          targetRule: unit.targetRule
        });
        selectedUnit = { kind: 'tower', unit: copy };
        statusText = `Copied ${WEAPON_STYLE[copy.weaponType].label} Defender → #${copy.id}`;
      } else if (kind === 'sensor') {
        const copy = createSensor(pos.x, pos.z, {
          sensorType: unit.sensorType,
          range: unit.range,
          c2Link: unit.c2Link
        });
        selectedUnit = { kind: 'sensor', unit: copy };
        statusText = `Copied ${SENSOR_STYLE[copy.sensorType].label} Sensor → #${copy.id}`;
      } else if (kind === 'jammer') {
        const copy = createJammer(pos.x, pos.z, { range: unit.range, power: unit.power });
        selectedUnit = { kind: 'jammer', unit: copy };
        statusText = `Copied GPS Jammer → #${copy.id}`;
      } else if (kind === 'flyer') {
        const copy = createFlyer(pos.x, pos.z, {
          speed: unit.speed,
          altitude: unit.altitude,
          hp: unit.maxHp,
          gpsGuided: unit.gpsGuided,
          detectRadar: unit.detectRadar,
          detectEoir: unit.detectEoir,
          detectRf: unit.detectRf,
          detectAcoustic: unit.detectAcoustic,
          resWeapon: unit.resWeapon,
          resClose: unit.resClose,
          resFar: unit.resFar,
          resSplitRange: unit.resSplitRange,
          priorityList: unit.priorityList
        });
        selectedUnit = { kind: 'flyer', unit: copy };
        statusText = `Copied Attacker → #${copy.id}`;
      } else if (kind === 'base') {
        const copy = createBase(pos.x, pos.z, { hp: unit.maxHp });
        selectedUnit = { kind: 'base', unit: copy };
        statusText = `Copied Base Point → #${copy.id}`;
      }
      emitHud();
      return true;
    },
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
        for (const s of sensors) clampToArena(s.group.position);
        for (const j of jammers) clampToArena(j.group.position);
        for (const f of flyers) clampToArena(f.group.position);
        emitHud();
        return;
      }
      if (key === 'simSpeed') {
        defaults.simSpeed = val;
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
        if (key in t) {
          t[key] = val;
          if (key === 'weaponRange' || key === 'sensorRange' || key === 'sensorType') {
            syncTowerRings(t);
          }
          emitHud();
          return;
        }
      } else if (selectedUnit && selectedUnit.kind === 'sensor') {
        const s = selectedUnit.unit;
        if (key === 'sensorUnitType') {
          s.sensorType = val;
          populateSensorVisual(s);
          emitHud();
          return;
        }
        if (key === 'sensorUnitRange') {
          s.range = val;
          s.dome.scale.setScalar(Math.max(1, val));
          s.dome.visible = val <= 25000 && val > 0;
          s.domeMat.opacity = val > 10000 ? 0.03 : 0.07;
          s.ring.scale.setScalar(Math.max(1, val));
          s.ring.visible = val > 0;
          emitHud();
          return;
        }
        if (key === 'sensorC2') {
          s.c2Link = val;
          emitHud();
          return;
        }
      } else if (selectedUnit && selectedUnit.kind === 'jammer') {
        const j = selectedUnit.unit;
        if (key === 'jammerRange') {
          j.range = val;
          j.dome.scale.setScalar(val);
          j.ring.scale.setScalar(val);
          emitHud();
          return;
        }
        if (key === 'jammerPower') {
          j.power = val;
          emitHud();
          return;
        }
      } else if (selectedUnit && selectedUnit.kind === 'flyer') {
        const f = selectedUnit.unit;
        if (key === 'enemySpeed') { f.speed = val; emitHud(); return; }
        if (key === 'altitude') {
          f.altitude = val;
          f.group.position.y = val;
          updateFlyerDropLine(f);
          emitHud();
          return;
        }
        if (key === 'flyerHp') { f.maxHp = val; f.hp = val; emitHud(); return; }
        if (
          key === 'gpsGuided' ||
          key === 'detectRadar' ||
          key === 'detectEoir' ||
          key === 'detectRf' ||
          key === 'detectAcoustic' ||
          key === 'resWeapon' ||
          key === 'resClose' ||
          key === 'resFar' ||
          key === 'resSplitRange'
        ) {
          f[key] = val;
          emitHud();
          return;
        }
      } else if (selectedUnit && selectedUnit.kind === 'base') {
        if (key === 'baseHp') {
          selectedUnit.unit.maxHp = val;
          selectedUnit.unit.hp = val;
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
      if (key === 'weaponRange') ghostRing.scale.setScalar(Math.max(1, val));
      if (key === 'sensorUnitType') {
        const sStyle = SENSOR_STYLE[val] || SENSOR_STYLE.radar;
        senGhostCore.material.color.setHex(sStyle.color);
        senGhostRing.material.color.setHex(sStyle.color);
      }
      if (key === 'sensorUnitRange') senGhostRing.scale.setScalar(Math.max(1, val));
      if (key === 'jammerRange') jamGhostRing.scale.setScalar(val);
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
        ...sensors.map((s) => s.hitProxy),
        ...jammers.map((j) => j.hitProxy),
        ...bases.map((b) => b.hitProxy)
      ];
      const hits = raycaster.intersectObjects(pickables, false);
      if (hits.length === 0) return false;

      const simUnit = hits[0].object.userData.simUnit;
      if (!simUnit) return false;

      selectedUnit = simUnit;
      draggingExisting = true;
      statusText = `Selected ${simUnit.kind} #${simUnit.unit.id} — edit in Unit Config window or drag to move.`;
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
      if (selectedUnit.kind !== 'flyer') {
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
        ? `Wave active (${defaults.simSpeed}x speed)!`
        : 'Paused. Edit units or drag to reposition.';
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
        ghostRing.scale.setScalar(Math.max(1, defaults.weaponRange));
        towerGhost.visible = true;
      } else if (kind === 'sensor') {
        sensorGhost.position.set(pos.x, 0, pos.z);
        senGhostCore.scale.setScalar(visScale);
        senGhostCore.position.y = 0.65 * visScale;
        senGhostRing.scale.setScalar(Math.max(1, defaults.sensorUnitRange));
        sensorGhost.visible = true;
      } else if (kind === 'jammer') {
        jammerGhost.position.set(pos.x, 0, pos.z);
        jamGhostCore.scale.setScalar(visScale);
        jamGhostCore.position.y = 0.7 * visScale;
        jamGhostRing.scale.setScalar(defaults.jammerRange);
        jammerGhost.visible = true;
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
      sensorGhost.visible = false;
      flyerGhost.visible = false;
      baseGhost.visible = false;
      jammerGhost.visible = false;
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
        statusText = `Spawned ${WEAPON_STYLE[t.weaponType].label} Defender #${t.id}`;
      } else if (kind === 'sensor') {
        const s = createSensor(pos.x, pos.z);
        const sLabel = (SENSOR_STYLE[s.sensorType] || SENSOR_STYLE.radar).label;
        statusText = `Spawned ${sLabel} Sensor #${s.id} (${s.range >= 1000 ? `${(s.range / 1609.34).toFixed(1)} mi` : `${s.range} m`})`;
      } else if (kind === 'jammer') {
        const j = createJammer(pos.x, pos.z);
        statusText = `Spawned GPS Jammer #${j.id} (${j.range}m, ${j.power}%)`;
      } else if (kind === 'flyer') {
        const f = createFlyer(pos.x, pos.z);
        statusText = `Spawned Attacker #${f.id} (${f.gpsGuided ? 'GPS' : 'INS'}, ${f.speed} m/s)`;
      } else if (kind === 'base') {
        const b = createBase(pos.x, pos.z);
        statusText = `Placed Base Point #${b.id} (${b.hp} HP)`;
      }
      emitHud();
      return true;
    },
    update(rawDt) {
      if (!root.visible) return;
      const dt = rawDt * defaults.simSpeed;

      // Spin Base cores & Jammers
      for (const b of bases) {
        b.core.rotation.y += rawDt * 1.6;
        if (b.flash > 0) {
          b.flash = Math.max(0, b.flash - rawDt * 3);
          b.coreMat.color.setHex(0xf43f5e);
          b.coreMat.emissive.setHex(0xe11d48);
        } else {
          b.coreMat.color.setHex(0x38bdf8);
          b.coreMat.emissive.setHex(0x0284c7);
        }
      }
      for (const j of jammers) {
        j.beacon.rotation.y += rawDt * 2.4;
        const d = camera.position.distanceTo(j.group.position);
        j.unitVisual.scale.setScalar(Math.max(1, Math.min(220, d * 0.018)));
      }
      for (const s of sensors) {
        s.scannerHead.rotation.y += rawDt * (s.sensorType === 'radar' ? 2.8 : 1.3);
        const d = camera.position.distanceTo(s.group.position);
        s.unitVisual.scale.setScalar(Math.max(1, Math.min(220, d * 0.018)));
      }

      // Live sensor sweep across all Sensors & Defenders (active even while paused!)
      for (const f of flyers) {
        f.detectedBy.length = 0;
        f.c2Detected = false;
      }
      let segCount = 0;
      const tmpColor = new THREE.Color();

      for (const s of sensors) {
        s.detectedFlyers.length = 0;
        const style = SENSOR_STYLE[s.sensorType] || SENSOR_STYLE.radar;
        tmpColor.setHex(style.color);
        const oy = Math.max(1.2, s.unitVisual.scale.x * 1.1);
        for (const f of flyers) {
          const d = testSensorCanSee(s.group.position.x, 3.0, s.group.position.z, s.range, s.sensorType, f);
          if (d >= 0) {
            s.detectedFlyers.push({ flyerId: f.id, dist: d });
            f.detectedBy.push({ label: `Sensor #${s.id} (${style.label})`, dist: d });
            if (s.c2Link) f.c2Detected = true;
            if (segCount < MAX_TRACK_SEGMENTS) {
              const i6 = segCount * 6;
              trackPosArr[i6] = s.group.position.x;
              trackPosArr[i6 + 1] = oy;
              trackPosArr[i6 + 2] = s.group.position.z;
              trackPosArr[i6 + 3] = f.group.position.x;
              trackPosArr[i6 + 4] = f.group.position.y;
              trackPosArr[i6 + 5] = f.group.position.z;
              trackColArr[i6] = tmpColor.r;
              trackColArr[i6 + 1] = tmpColor.g;
              trackColArr[i6 + 2] = tmpColor.b;
              trackColArr[i6 + 3] = tmpColor.r;
              trackColArr[i6 + 4] = tmpColor.g;
              trackColArr[i6 + 5] = tmpColor.b;
              segCount++;
            }
          }
        }
        s.ringMat.opacity = s.detectedFlyers.length > 0 ? 0.78 : 0.42;
      }

      for (const t of towers) {
        if (t.sensorType === 'none' || t.sensorRange <= 0) continue;
        const sStyle = SENSOR_STYLE[t.sensorType] || SENSOR_STYLE.radar;
        tmpColor.setHex(sStyle.color);
        const oy = Math.max(0.9, t.unitVisual.scale.x * 0.85);
        for (const f of flyers) {
          const d = testSensorCanSee(t.group.position.x, 3.0, t.group.position.z, t.sensorRange, t.sensorType, f);
          if (d >= 0) {
            f.detectedBy.push({ label: `Def #${t.id} (${sStyle.label})`, dist: d });
            if (segCount < MAX_TRACK_SEGMENTS) {
              const i6 = segCount * 6;
              trackPosArr[i6] = t.group.position.x;
              trackPosArr[i6 + 1] = oy;
              trackPosArr[i6 + 2] = t.group.position.z;
              trackPosArr[i6 + 3] = f.group.position.x;
              trackPosArr[i6 + 4] = f.group.position.y;
              trackPosArr[i6 + 5] = f.group.position.z;
              trackColArr[i6] = tmpColor.r;
              trackColArr[i6 + 1] = tmpColor.g;
              trackColArr[i6 + 2] = tmpColor.b;
              trackColArr[i6 + 3] = tmpColor.r;
              trackColArr[i6 + 4] = tmpColor.g;
              trackColArr[i6 + 5] = tmpColor.b;
              segCount++;
            }
          }
        }
      }

      trackGeom.attributes.position.needsUpdate = true;
      trackGeom.attributes.color.needsUpdate = true;
      trackGeom.setDrawRange(0, segCount * 2);

      // Refresh selected unit's live detection summary at most 4x/s when it changes
      if (selectedUnit && (selectedUnit.kind === 'sensor' || selectedUnit.kind === 'flyer')) {
        const nowMs = performance.now();
        const sig = selectedUnit.kind === 'sensor'
          ? `S${selectedUnit.unit.id}:${selectedUnit.unit.detectedFlyers.map((d) => `${d.flyerId}@${Math.round(d.dist)}`).join(',')}`
          : `F${selectedUnit.unit.id}:${selectedUnit.unit.detectedBy.map((d) => `${d.label}@${Math.round(d.dist)}`).join(',')}`;
        if (sig !== lastDetectHudSig && nowMs - lastDetectHudTime > 220) {
          lastDetectHudSig = sig;
          lastDetectHudTime = nowMs;
          emitHud();
        }
      }

      // Adaptive visual scale for measure pins, ruler, bases, towers, flyers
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

      // Selection ring + route preview
      if (selectedUnit) {
        const u = selectedUnit.unit;
        const pos = u.group.position;
        if (selectedUnit.kind === 'base') {
          selectionRing.position.set(pos.x, 0.7, pos.z);
          selectionRing.scale.setScalar(18 * u.group.scale.x);
        } else {
          const s = u.unitVisual.scale.x;
          selectionRing.position.set(pos.x, selectedUnit.kind === 'flyer' ? u.altitude : 0.45, pos.z);
          selectionRing.scale.setScalar(s * 1.4);
        }
        selectionRing.visible = true;
      } else {
        selectionRing.visible = false;
      }
      updateRoutePreview();

      // Fade cones & shockwaves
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
      for (let i = shockwaves.length - 1; i >= 0; i--) {
        const s = shockwaves[i];
        s.life -= dt;
        if (s.life <= 0) {
          root.remove(s.mesh);
          s.mesh.geometry.dispose();
          s.mesh.material.dispose();
          shockwaves.splice(i, 1);
        } else {
          const progress = 1 - s.life / 0.32;
          s.mesh.scale.setScalar(Math.max(2, s.targetRadius * progress));
          s.mesh.material.opacity = (1 - progress) * 0.45;
        }
      }

      // Move scattergun pellets
      for (let i = pellets.length - 1; i >= 0; i--) {
        const p = pellets[i];
        p.life -= dt;
        p.mesh.position.addScaledVector(p.vel, dt);

        let hitIdx = -1;
        for (let j = flyers.length - 1; j >= 0; j--) {
          if (p.mesh.position.distanceTo(flyers[j].group.position) < p.hitRadius) {
            hitIdx = j;
            break;
          }
        }
        if (hitIdx !== -1) {
          const f = flyers[hitIdx];
          const res = computeResistance(f, 'kinetic', p.origin.distanceTo(f.group.position));
          if (Math.random() >= res) {
            damageFlyerAt(hitIdx, 1, 0xe879f9);
            emitHud();
          } else {
            spawnBurst(f.group.position, 0x94a3b8);
          }
          p.life = 0;
        }
        if (p.life <= 0) {
          root.remove(p.mesh);
          p.mesh.geometry.dispose();
          p.mesh.material.dispose();
          pellets.splice(i, 1);
        }
      }

      // Move homing missiles (with Pk + Blast Radius + Range Resistance)
      for (let i = missiles.length - 1; i >= 0; i--) {
        const m = missiles[i];
        m.life -= dt;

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
          if (dist < m.proxRadius) {
            // Detonate missile with Blast Radius + Pk
            const detPos = m.group.position.clone();
            spawnShockwave(detPos, m.blastRadius, 0xfb923c);
            for (let j = flyers.length - 1; j >= 0; j--) {
              const f = flyers[j];
              if (f.group.position.distanceTo(detPos) <= m.blastRadius) {
                const res = computeResistance(f, 'missile', m.origin.distanceTo(f.group.position));
                const effectivePk = (m.pk / 100) * (1 - res);
                if (Math.random() <= effectivePk) {
                  damageFlyerAt(j, 1, 0xfb923c);
                } else {
                  spawnBurst(f.group.position, 0x94a3b8);
                }
              }
            }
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
        for (const t of towers) t.beamLine.visible = false;
        const now = performance.now() * 0.004;
        for (const f of flyers) {
          f.group.position.y = f.altitude + Math.sin(now + f.phase) * 0.8;
        }
        return;
      }

      // 1. Check GPS Jamming & Move Attackers
      const toTgt = new THREE.Vector3();
      for (let i = flyers.length - 1; i >= 0; i--) {
        const f = flyers[i];

        // Compute aggregate jammer strength at flyer position
        let jamSum = 0;
        if (f.gpsGuided) {
          for (const j of jammers) {
            const dj = Math.hypot(
              f.group.position.x - j.group.position.x,
              f.group.position.y - 1.0,
              f.group.position.z - j.group.position.z
            );
            if (dj <= j.range) {
              jamSum += j.power;
            }
          }
        }
        f.gpsJammed = f.gpsGuided && jamSum >= 50;
        f.hullMat.color.setHex(f.gpsJammed ? 0xe879f9 : 0xf43f5e);
        f.hullMat.emissive.setHex(f.gpsJammed ? 0xa21caf : 0xe11d48);

        if (f.gpsJammed) {
          // Lost GPS: wander / drift off-heading without tracking any target!
          f.driftHeading += Math.sin(performance.now() * 0.002 + f.phase) * 1.1 * dt;
          f.group.position.x += Math.sin(f.driftHeading) * f.speed * 0.75 * dt;
          f.group.position.z += Math.cos(f.driftHeading) * f.speed * 0.75 * dt;
          f.group.position.y = f.altitude + Math.sin(performance.now() * 0.006 + f.phase) * 1.2;
          f.group.lookAt(
            f.group.position.x + Math.sin(f.driftHeading) * 20,
            f.group.position.y,
            f.group.position.z + Math.cos(f.driftHeading) * 20
          );
          clampToArena(f.group.position);
          continue;
        }

        const tgt = getFlyerActiveTarget(f);
        if (!tgt) continue;

        toTgt.subVectors(tgt.pos, f.group.position);
        const distXZ = Math.hypot(toTgt.x, toTgt.z);
        const hitDist = tgt.kind === 'base' ? 18 : 12;

        if (distXZ < hitDist) {
          if (tgt.kind === 'tower') {
            destroyTower(tgt.unit);
            if (tgt.queueIndex >= 0) f.priorityList.splice(tgt.queueIndex, 1);
            statusText = `Attacker #${f.id} destroyed ${tgt.label}!`;
            emitHud();
            continue;
          } else {
            breaches++;
            const base = tgt.unit;
            base.flash = 1.0;
            base.hp -= 1;
            if (selectedUnit && selectedUnit.kind === 'flyer' && selectedUnit.unit === f) {
              selectedUnit = null;
              draggingExisting = false;
            }
            spawnBurst(f.group.position, 0xf43f5e);
            disposeGroup(f.group);
            flyers.splice(i, 1);
            if (base.hp <= 0 && bases.length > 1) {
              const bIdx = bases.indexOf(base);
              if (bIdx !== -1) {
                if (selectedUnit && selectedUnit.kind === 'base' && selectedUnit.unit === base) {
                  selectedUnit = null;
                }
                spawnBurst(base.group.position, 0xfbbf24);
                disposeGroup(base.group);
                bases.splice(bIdx, 1);
              }
              statusText = `Attacker #${f.id} destroyed Base #${base.id}!`;
            } else {
              statusText = `Attacker #${f.id} hit ${tgt.label} (${Math.max(0, base.hp)}/${base.maxHp} HP)!`;
            }
            emitHud();
            continue;
          }
        }

        const dirXZ = new THREE.Vector3(toTgt.x, 0, toTgt.z).normalize();
        f.driftHeading = Math.atan2(dirXZ.x, dirXZ.z);
        f.group.position.x += dirXZ.x * f.speed * dt;
        f.group.position.z += dirXZ.z * f.speed * dt;
        f.group.position.y = f.altitude + Math.sin(performance.now() * 0.006 + f.phase) * 0.8;
        f.group.lookAt(tgt.pos.x, f.group.position.y, tgt.pos.z);
      }

      // 2. Per-tower Target Selection, Slew Rate, and Weapon Firing
      const muzzlePos = new THREE.Vector3();
      const aimDir = new THREE.Vector3();
      const candDir = new THREE.Vector3();
      const desiredQuat = new THREE.Quaternion();
      const lookMat = new THREE.Matrix4();
      const upVec = new THREE.Vector3(0, 1, 0);
      const CONE_HALF_ANGLE = 0.55;

      for (const t of towers) {
        t.cooldown = Math.max(0, t.cooldown - dt);
        t.beamLine.visible = false;

        const { idx: targetIdx, dist: targetDist } = selectTowerTarget(t);
        const detected = targetIdx !== -1;

        t.domeMat.color.setHex(t.baseColor);
        t.domeMat.opacity = detected ? 0.16 : 0.07;
        t.ringMat.color.setHex(detected ? 0xf8fafc : t.baseColor);

        if (!detected) continue;

        const target = flyers[targetIdx];
        const visS = t.unitVisual.scale.x;
        muzzlePos.set(t.group.position.x, 0.76 * visS, t.group.position.z);

        // Smooth slew rate rotation toward target
        lookMat.lookAt(target.group.position, t.head.getWorldPosition(new THREE.Vector3()), upVec);
        desiredQuat.setFromRotationMatrix(lookMat);
        const maxAngleStep = THREE.MathUtils.degToRad(t.slewRate) * dt;
        const angleDiff = t.head.quaternion.angleTo(desiredQuat);
        t.head.quaternion.rotateTowards(desiredQuat, maxAngleStep);

        const aligned = angleDiff <= 0.12; // within ~7 degrees
        if (!aligned) continue;

        aimDir.subVectors(target.group.position, muzzlePos).normalize();

        if (t.weaponType === 'laser') {
          // Continuous dwell burn (takes laserDwell seconds scaled by target's Laser Resistance)
          const posAttr = t.beamLine.geometry.attributes.position;
          posAttr.setXYZ(0, muzzlePos.x, muzzlePos.y, muzzlePos.z);
          posAttr.setXYZ(1, target.group.position.x, target.group.position.y, target.group.position.z);
          posAttr.needsUpdate = true;
          t.beamLine.visible = true;

          const res = computeResistance(target, 'laser', targetDist);
          const effDwell = Math.max(0.15, t.laserDwell) / Math.max(0.08, 1 - res);
          target.heat += dt / effDwell;
          if (target.heat >= 1) {
            target.heat = 0;
            damageFlyerAt(targetIdx, 1, 0x67e8f9);
            emitHud();
          }
        } else if (t.cooldown <= 0) {
          t.cooldown = 1 / Math.max(0.1, t.fireRate);

          if (t.weaponType === 'cone') {
            spawnConeFlash(muzzlePos, aimDir, t.weaponRange, CONE_HALF_ANGLE);
            for (let j = flyers.length - 1; j >= 0; j--) {
              const f = flyers[j];
              candDir.subVectors(f.group.position, muzzlePos);
              const d = candDir.length();
              if (d <= t.weaponRange) {
                candDir.normalize();
                const angle = Math.acos(Math.max(-1, Math.min(1, aimDir.dot(candDir))));
                if (angle <= CONE_HALF_ANGLE) {
                  const res = computeResistance(f, 'kinetic', d);
                  if (Math.random() >= res) {
                    damageFlyerAt(j, 1, 0xfbbf24);
                  }
                }
              }
            }
            emitHud();
          } else if (t.weaponType === 'scatter') {
            spawnScatterPellets(muzzlePos, aimDir, t.weaponRange);
          } else if (t.weaponType === 'missile') {
            spawnMissile(muzzlePos, target, t);
          }
        }
      }

      // Cool down un-targeted flyers slowly
      for (const f of flyers) {
        if (f.heat > 0) f.heat = Math.max(0, f.heat - dt * 0.25);
      }

      if (running && flyers.length === 0 && pellets.length === 0 && missiles.length === 0) {
        running = false;
        statusText = breaches === 0
          ? `Wave cleared! ${kills} intercepted, 0 breaches.`
          : `Wave ended: ${kills} intercepted, ${breaches} Base hits.`;
        emitHud();
      }
    }
  };
}
