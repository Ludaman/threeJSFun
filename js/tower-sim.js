import * as THREE from '../vendor/three/three.module.js';

/**
 * 3D Tower Defense & Sensor Sandbox (1 unit = 1 meter ≈ 3.3 ft):
 * - Base arena scales up to 1,600 m (1 mile wide) with ~1 m (3 ft) defenders & attackers
 * - Adaptive visual scaling keeps units readable from orbit while shrinking to true ~3 ft up close
 * - Drag & drop or press D (Defender) / A (Attacker) at mouse cursor
 * - Mix weapon types: Laser (1-hit beam), Cone (AoE 3D cone sweep), Scattergun (5-pellet spread)
 */
export function createTowerSim(scene, camera) {
  const root = new THREE.Group();
  root.name = 'TowerDefenseRoot';
  root.visible = false;
  scene.add(root);

  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const FLIGHT_ALT = 22; // ~72 ft altitude
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const flightPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -FLIGHT_ALT);
  const hitPoint = new THREE.Vector3();

  const settings = {
    fireRate: 1.5, // shots per second
    enemySpeed: 45, // meters per second
    sensorRange: 180, // meters
    arenaMeters: 1600, // 200 m .. 1600 m (~1 mile)
    weaponType: 'laser' // 'laser' | 'cone' | 'scatter'
  };

  let running = false;
  let kills = 0;
  let breaches = 0;
  let statusText = 'Press D (Defender) or A (Attacker) at mouse, or drag & drop! Scroll/pinch to zoom.';
  let onHudUpdate = () => {};

  const towers = [];
  const flyers = [];
  const lasers = [];
  const cones = [];
  const pellets = [];
  const bursts = [];

  function getHalf() {
    return settings.arenaMeters / 2;
  }

  function getObjectivePos() {
    const offset = Math.min(140, settings.arenaMeters * 0.1);
    return new THREE.Vector3(0, 12, -getHalf() + offset);
  }

  // Arena group rebuilt when map size changes
  const arenaGroup = new THREE.Group();
  root.add(arenaGroup);

  // Objective Beacon
  const objGroup = new THREE.Group();
  const objPad = new THREE.Mesh(
    new THREE.CylinderGeometry(16, 20, 4, 24),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.35 })
  );
  objPad.position.y = 2;
  const objCoreMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.85,
    metalness: 0.4,
    roughness: 0.15
  });
  const objCore = new THREE.Mesh(new THREE.OctahedronGeometry(12, 0), objCoreMat);
  objCore.position.y = 20;
  const objRing = new THREE.Mesh(
    new THREE.RingGeometry(22, 26, 36),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
  );
  objRing.rotation.x = -Math.PI / 2;
  objRing.position.y = 0.6;
  objGroup.add(objPad, objCore, objRing);
  root.add(objGroup);

  function rebuildArenaMesh() {
    while (arenaGroup.children.length > 0) {
      const ch = arenaGroup.children[0];
      arenaGroup.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }

    const size = settings.arenaMeters;
    const half = size / 2;
    const cellTarget = size >= 400 ? 100 : 50;
    const divisions = Math.max(4, Math.round(size / cellTarget));

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(size, 4, size),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.82, metalness: 0.15 })
    );
    floor.position.y = -2;
    arenaGroup.add(floor);

    const grid = new THREE.GridHelper(size, divisions, 0x38bdf8, 0x1e293b);
    grid.position.y = 0.15;
    arenaGroup.add(grid);

    // Glowing perimeter border so base boundaries are always obvious when resizing/zooming
    const borderGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-half, 0.4, -half),
      new THREE.Vector3(half, 0.4, -half),
      new THREE.Vector3(half, 0.4, half),
      new THREE.Vector3(-half, 0.4, half),
      new THREE.Vector3(-half, 0.4, -half)
    ]);
    const borderLine = new THREE.Line(
      borderGeom,
      new THREE.LineBasicMaterial({ color: 0x38bdf8 })
    );
    arenaGroup.add(borderLine);

    // 3D Scale Ruler bar (200 m bar along front-left edge, or half-map if smaller)
    const rulerLen = Math.min(200, size * 0.5);
    const rulerMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(rulerLen, 0.8, 2.2), rulerMat);
    bar.position.set(-half + 20 + rulerLen / 2, 0.6, half - 18);
    arenaGroup.add(bar);

    for (let i = 0; i <= 4; i++) {
      const tick = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.4, 7), rulerMat);
      tick.position.set(-half + 20 + (rulerLen * i) / 4, 0.8, half - 18);
      arenaGroup.add(tick);
    }

    const objPos = getObjectivePos();
    objGroup.position.set(objPos.x, 0, objPos.z);
  }
  rebuildArenaMesh();

  // Ghost previews for drag-and-drop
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

  let objFlash = 0;

  const WEAPON_STYLE = {
    laser: { color: 0x38bdf8, label: 'Laser' },
    cone: { color: 0xfbbf24, label: 'Cone' },
    scatter: { color: 0xc084fc, label: 'Scatter' }
  };

  function emitHud() {
    const cellTarget = settings.arenaMeters >= 400 ? 100 : 50;
    const divisions = Math.max(4, Math.round(settings.arenaMeters / cellTarget));
    onHudUpdate({
      running,
      towers: towers.length,
      flyers: flyers.length,
      kills,
      breaches,
      arenaMeters: settings.arenaMeters,
      cellMeters: Math.round(settings.arenaMeters / divisions),
      rulerMeters: Math.round(Math.min(200, settings.arenaMeters * 0.5)),
      statusText
    });
  }

  function clampToArena(pos) {
    const limit = getHalf() - 8;
    pos.x = Math.max(-limit, Math.min(limit, pos.x));
    pos.z = Math.max(-limit, Math.min(limit, pos.z));
    return pos;
  }

  function createTower(x, z, weaponType = settings.weaponType) {
    const style = WEAPON_STYLE[weaponType] || WEAPON_STYLE.laser;
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    // Physical ~1m (~3.3ft) unit mesh group that scales cleanly with camera distance when zoomed far out
    const unitVisual = new THREE.Group();

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.36, 0.48, 0.65, 16),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.35 })
    );
    base.position.y = 0.325;

    const head = new THREE.Group();
    head.position.y = 0.76;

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
    head.add(turret);

    if (weaponType === 'cone') {
      const dish = new THREE.Mesh(
        new THREE.ConeGeometry(0.28, 0.42, 14, 1, true),
        new THREE.MeshStandardMaterial({ color: 0xfef08a, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.2 })
      );
      dish.rotation.x = -Math.PI / 2;
      dish.position.set(0, 0.02, 0.42);
      head.add(dish);
    } else if (weaponType === 'scatter') {
      const barrelMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.2 });
      for (const sx of [-0.13, 0.13]) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.52, 10), barrelMat);
        b.rotation.x = Math.PI / 2;
        b.position.set(sx, 0.02, 0.38);
        head.add(b);
      }
    } else {
      const barrel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.065, 0.085, 0.6, 10),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.2 })
      );
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.02, 0.4);
      head.add(barrel);
    }

    unitVisual.add(base, head);

    // Sensor dome & ground range ring (true scale in meters)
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
    dome.scale.setScalar(settings.sensorRange);

    const ringMat = new THREE.MeshBasicMaterial({
      color: style.color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.45
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.985, 1.0, 56), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.35;
    ring.scale.setScalar(settings.sensorRange);

    group.add(unitVisual, dome, ring);
    root.add(group);

    towers.push({
      group,
      unitVisual,
      head,
      dome,
      ring,
      domeMat,
      ringMat,
      weaponType,
      baseColor: style.color,
      cooldown: 0
    });
    emitHud();
  }

  function createFlyer(x, z) {
    const objPos = getObjectivePos();
    const group = new THREE.Group();
    group.position.set(x, FLIGHT_ALT, z);

    // Physical ~1m (~3.3ft) aircraft model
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
    unitVisual.add(hull, wing);

    // Vertical altitude tether + ground marker so 3D position over the mile-wide grid is clear
    const dropGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, -FLIGHT_ALT + 0.35, 0)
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
    groundMarker.position.y = -FLIGHT_ALT + 0.35;

    group.add(unitVisual, dropLine, groundMarker);
    group.lookAt(objPos.x, FLIGHT_ALT, objPos.z);
    root.add(group);

    flyers.push({ group, unitVisual, groundMarker, phase: Math.random() * Math.PI * 2 });
    emitHud();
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

  function spawnScatterPellets(origin, dir) {
    const pelletScale = Math.max(0.45, settings.sensorRange * 0.008);
    const pelletGeom = new THREE.SphereGeometry(pelletScale, 8, 8);
    const up = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(dir, up).normalize();
    if (right.lengthSq() < 0.001) right.set(1, 0, 0);
    const localUp = new THREE.Vector3().crossVectors(right, dir).normalize();
    const speed = Math.max(120, settings.sensorRange * 1.7);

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
        life: 1.2
      });
    }
  }

  function spawnBurst(pos, colorHex) {
    const count = 18;
    const geom = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 3);
    const velocities = [];
    const spread = Math.max(6, settings.arenaMeters * 0.02);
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
      size: Math.max(1.5, settings.arenaMeters * 0.004),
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
    while (towers.length) disposeGroup(towers.pop().group);
    while (flyers.length) disposeGroup(flyers.pop().group);
    clearProjectiles();
    statusText = 'Cleared. Press D (Defender) or A (Attacker) at mouse, or drag & drop!';
    emitHud();
  }

  function loadSampleSetup() {
    clearAllUnits();
    const objPos = getObjectivePos();
    const span = Math.min(340, settings.arenaMeters * 0.35);
    createTower(-span * 0.45, objPos.z + span * 0.55, 'laser');
    createTower(span * 0.45, objPos.z + span * 0.45, 'cone');
    createTower(0, objPos.z + span * 0.95, 'scatter');

    createFlyer(-span * 0.65, objPos.z + span * 1.65);
    createFlyer(0, objPos.z + span * 1.8);
    createFlyer(span * 0.65, objPos.z + span * 1.6);

    statusText = '1-mile base ready! Scroll/pinch to zoom from 3ft close-up to full base.';
    emitHud();
  }

  function updateSensorVisuals() {
    for (const t of towers) {
      t.dome.scale.setScalar(settings.sensorRange);
      t.ring.scale.setScalar(settings.sensorRange);
    }
    towerGhost.children[1].scale.setScalar(settings.sensorRange);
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
    spawnBurst(f.group.position, burstColor);
    disposeGroup(f.group);
    flyers.splice(idx, 1);
    kills++;
  }

  return {
    getDefaultCameraView() {
      const objPos = getObjectivePos();
      const viewDist = Math.min(720, Math.max(160, settings.arenaMeters * 0.42));
      return {
        pos: new THREE.Vector3(0, viewDist * 0.65, objPos.z + viewDist * 1.35),
        target: new THREE.Vector3(0, 0, objPos.z + viewDist * 0.55)
      };
    },
    setVisible(vis) {
      root.visible = vis;
      if (vis) {
        if (towers.length === 0 && flyers.length === 0) {
          loadSampleSetup();
        } else {
          emitHud();
        }
      } else {
        running = false;
        towerGhost.visible = false;
        flyerGhost.visible = false;
      }
    },
    setHudListener(fn) {
      onHudUpdate = fn;
    },
    setSetting(key, val) {
      settings[key] = val;
      if (key === 'sensorRange') updateSensorVisuals();
      if (key === 'arenaMeters') {
        rebuildArenaMesh();
        for (const t of towers) clampToArena(t.group.position);
        for (const f of flyers) clampToArena(f.group.position);
        emitHud();
      }
      if (key === 'weaponType') {
        const style = WEAPON_STYLE[val] || WEAPON_STYLE.laser;
        ghostBase.material.color.setHex(style.color);
        ghostRing.material.color.setHex(style.color);
      }
    },
    togglePlay() {
      if (!running && flyers.length === 0) {
        statusText = 'Drop at least 1 Flying Attacker (press A or drag) first!';
        emitHud();
        return;
      }
      running = !running;
      statusText = running
        ? 'Wave active! Press D/A anytime to spawn defenders/attackers.'
        : 'Paused. Press D/A or drag & drop to add units.';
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
        towerGhost.visible = false;
        flyerGhost.visible = false;
        return;
      }
      const plane = kind === 'tower' ? groundPlane : flightPlane;
      const pos = projectToPlane(clientX, clientY, rect, plane);
      if (!pos) {
        towerGhost.visible = false;
        flyerGhost.visible = false;
        return;
      }
      const camDist = camera.position.distanceTo(pos);
      const visScale = Math.max(1, Math.min(18, camDist * 0.022));

      if (kind === 'tower') {
        towerGhost.position.set(pos.x, 0, pos.z);
        ghostBase.scale.setScalar(visScale);
        ghostBase.position.y = 0.6 * visScale;
        ghostRing.scale.setScalar(settings.sensorRange);
        towerGhost.visible = true;
        flyerGhost.visible = false;
      } else {
        const objPos = getObjectivePos();
        flyerGhost.position.set(pos.x, FLIGHT_ALT, pos.z);
        flyerGhost.scale.setScalar(visScale);
        flyerGhost.lookAt(objPos.x, FLIGHT_ALT, objPos.z);
        flyerGhost.visible = true;
        towerGhost.visible = false;
      }
    },
    hideGhosts() {
      towerGhost.visible = false;
      flyerGhost.visible = false;
    },
    dropUnit(kind, clientX, clientY, rect) {
      this.hideGhosts();
      if (!root.visible || !kind) return false;
      const plane = kind === 'tower' ? groundPlane : flightPlane;
      const pos = projectToPlane(clientX, clientY, rect, plane);
      if (!pos) return false;
      if (kind === 'tower') {
        const style = WEAPON_STYLE[settings.weaponType] || WEAPON_STYLE.laser;
        createTower(pos.x, pos.z, settings.weaponType);
        statusText = `Placed ${style.label} Defender (${towers.length} total)`;
      } else {
        createFlyer(pos.x, pos.z);
        statusText = `Placed Flying Attacker (${flyers.length} active)`;
      }
      emitHud();
      return true;
    },
    update(dt) {
      if (!root.visible) return;

      const objPos = getObjectivePos();
      objCore.rotation.y += dt * 1.6;
      if (objFlash > 0) {
        objFlash = Math.max(0, objFlash - dt * 3);
        objCoreMat.color.setHex(0xf43f5e);
        objCoreMat.emissive.setHex(0xe11d48);
      } else {
        objCoreMat.color.setHex(0x38bdf8);
        objCoreMat.emissive.setHex(0x0284c7);
      }

      // Adaptive visual scale: true ~1m (3ft) up close, stays legible when zoomed out to 1 mile
      for (const t of towers) {
        const d = camera.position.distanceTo(t.group.position);
        t.unitVisual.scale.setScalar(Math.max(1, Math.min(18, d * 0.022)));
      }
      for (const f of flyers) {
        const d = camera.position.distanceTo(f.group.position);
        const s = Math.max(1, Math.min(18, d * 0.022));
        f.unitVisual.scale.setScalar(s);
        f.groundMarker.scale.setScalar(s);
      }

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

      // Move scattergun pellets and check collisions
      const hitRadius = Math.max(5, settings.sensorRange * 0.045);
      for (let i = pellets.length - 1; i >= 0; i--) {
        const p = pellets[i];
        p.life -= dt;
        p.mesh.position.addScaledVector(p.vel, dt);

        let hitFlyer = -1;
        for (let j = flyers.length - 1; j >= 0; j--) {
          if (p.mesh.position.distanceTo(flyers[j].group.position) < hitRadius) {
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
          f.group.position.y = FLIGHT_ALT + Math.sin(now + f.phase) * 0.8;
        }
        return;
      }

      // Move flying enemies straight toward Objective
      const toObj = new THREE.Vector3();
      for (let i = flyers.length - 1; i >= 0; i--) {
        const f = flyers[i];
        toObj.set(objPos.x - f.group.position.x, 0, objPos.z - f.group.position.z);
        const dist = toObj.length();
        if (dist < 18) {
          breaches++;
          objFlash = 1.0;
          spawnBurst(f.group.position, 0xf43f5e);
          disposeGroup(f.group);
          flyers.splice(i, 1);
          statusText = 'An attacker reached the Objective!';
          emitHud();
          continue;
        }
        toObj.normalize();
        f.group.position.x += toObj.x * settings.enemySpeed * dt;
        f.group.position.z += toObj.z * settings.enemySpeed * dt;
        f.group.position.y = FLIGHT_ALT + Math.sin(performance.now() * 0.006 + f.phase) * 0.8;
        f.group.lookAt(objPos.x, f.group.position.y, objPos.z);
      }

      // Tower sensor detection & firing (Laser, Cone, Scattergun)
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
          if (d <= settings.sensorRange && d < nearestDist) {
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
          t.cooldown = 1 / Math.max(0.1, settings.fireRate);
          const visS = t.unitVisual.scale.x;
          muzzlePos.set(t.group.position.x, 0.76 * visS, t.group.position.z);
          aimDir.subVectors(target.group.position, muzzlePos).normalize();

          if (t.weaponType === 'cone') {
            spawnConeFlash(muzzlePos, aimDir, settings.sensorRange, CONE_HALF_ANGLE);
            for (let j = flyers.length - 1; j >= 0; j--) {
              const fPos = flyers[j].group.position;
              candDir.subVectors(fPos, muzzlePos);
              const d = candDir.length();
              if (d <= settings.sensorRange) {
                candDir.normalize();
                const angle = Math.acos(Math.max(-1, Math.min(1, aimDir.dot(candDir))));
                if (angle <= CONE_HALF_ANGLE) {
                  killFlyerAt(j, 0xfbbf24);
                }
              }
            }
            emitHud();
          } else if (t.weaponType === 'scatter') {
            spawnScatterPellets(muzzlePos, aimDir);
          } else {
            spawnLaser(muzzlePos, target.group.position.clone());
            killFlyerAt(nearestIdx, 0x67e8f9);
            emitHud();
          }
        } else if (detected) {
          t.head.lookAt(flyers[nearestIdx].group.position);
        }
      }

      if (running && flyers.length === 0 && pellets.length === 0) {
        running = false;
        statusText = breaches === 0
          ? `Wave cleared! ${kills} intercepted, 0 breaches.`
          : `Wave ended: ${kills} intercepted, ${breaches} reached Objective.`;
        emitHud();
      }
    }
  };
}
