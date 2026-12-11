import * as THREE from '../vendor/three/three.module.js';

/**
 * 3D Tower Defense & Sensor Sandbox:
 * - Drag & drop or press D (Defender) / A (Attacker) at mouse cursor
 * - Mix tower weapon types: Laser (1-hit beam), Cone (AoE 3D cone sweep), Scattergun (5-pellet spread)
 * - Adjustable Arena Scale (1 unit = 10 m) with 3D scale bar, Fire Rate, Flyer Speed, and Sensor Range
 */
export function createTowerSim(scene, camera) {
  const root = new THREE.Group();
  root.name = 'TowerDefenseRoot';
  root.visible = false;
  scene.add(root);

  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const flightPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.65);
  const hitPoint = new THREE.Vector3();

  const BASE_HALF = 6.0;
  const METERS_PER_UNIT = 10;

  const settings = {
    fireRate: 1.5, // shots per second
    enemySpeed: 2.2, // units per second (1u = 10m)
    sensorRange: 3.5, // units
    arenaScale: 1.0, // 0.8 .. 2.0
    weaponType: 'laser' // 'laser' | 'cone' | 'scatter'
  };

  let running = false;
  let kills = 0;
  let breaches = 0;
  let statusText = 'Press D (Defender) or A (Attacker) at mouse, or drag & drop!';
  let onHudUpdate = () => {};

  const towers = [];
  const flyers = [];
  const lasers = [];
  const cones = [];
  const pellets = [];
  const bursts = [];

  function getHalf() {
    return BASE_HALF * settings.arenaScale;
  }

  function getObjectivePos() {
    return new THREE.Vector3(0, 0.75, -getHalf() + 1.4);
  }

  // Arena group rebuilt when scale changes
  const arenaGroup = new THREE.Group();
  root.add(arenaGroup);

  // Objective Beacon
  const objGroup = new THREE.Group();
  const objPad = new THREE.Mesh(
    new THREE.CylinderGeometry(0.9, 1.05, 0.22, 24),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.35 })
  );
  objPad.position.y = 0.11;
  objPad.receiveShadow = true;
  const objCoreMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0284c7,
    emissiveIntensity: 0.75,
    metalness: 0.4,
    roughness: 0.15
  });
  const objCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), objCoreMat);
  objCore.position.y = 0.85;
  objCore.castShadow = true;
  const objRing = new THREE.Mesh(
    new THREE.RingGeometry(0.95, 1.12, 32),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.65 })
  );
  objRing.rotation.x = -Math.PI / 2;
  objRing.position.y = 0.03;
  objGroup.add(objPad, objCore, objRing);
  root.add(objGroup);

  function rebuildArenaMesh() {
    while (arenaGroup.children.length > 0) {
      const ch = arenaGroup.children[0];
      arenaGroup.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }

    const half = getHalf();
    const size = half * 2;
    const divisions = Math.max(8, Math.round(size)); // 1 grid cell = 1 unit = 10 m

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(size, 0.3, size),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.78, metalness: 0.18 })
    );
    floor.position.y = -0.15;
    floor.receiveShadow = true;
    arenaGroup.add(floor);

    const grid = new THREE.GridHelper(size, divisions, 0x38bdf8, 0x1e293b);
    grid.position.y = 0.01;
    arenaGroup.add(grid);

    // 3D Scale Ruler bar (5 units = 50 m) along front-left edge
    const rulerLen = 5.0;
    const rulerMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(rulerLen, 0.04, 0.09), rulerMat);
    bar.position.set(-half + 0.5 + rulerLen / 2, 0.03, half - 0.35);
    arenaGroup.add(bar);

    for (let i = 0; i <= 5; i++) {
      const tick = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.06, 0.24), rulerMat);
      tick.position.set(-half + 0.5 + i, 0.04, half - 0.35);
      arenaGroup.add(tick);
    }

    const objPos = getObjectivePos();
    objGroup.position.set(objPos.x, 0, objPos.z);
  }
  rebuildArenaMesh();

  // Ghost previews for drag-and-drop
  const towerGhost = new THREE.Group();
  const ghostBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.35, 0.45, 0.8, 16),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55, wireframe: true })
  );
  ghostBase.position.y = 0.4;
  const ghostRing = new THREE.Mesh(
    new THREE.RingGeometry(0.97, 1.0, 48),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.7 })
  );
  ghostRing.rotation.x = -Math.PI / 2;
  ghostRing.position.y = 0.03;
  towerGhost.add(ghostBase, ghostRing);
  towerGhost.visible = false;
  root.add(towerGhost);

  const flyerGhost = new THREE.Mesh(
    new THREE.ConeGeometry(0.32, 0.8, 6),
    new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.6, wireframe: true })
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
    onHudUpdate({
      running,
      towers: towers.length,
      flyers: flyers.length,
      kills,
      breaches,
      arenaMeters: Math.round(getHalf() * 2 * METERS_PER_UNIT),
      statusText
    });
  }

  function clampToArena(pos) {
    const limit = getHalf() - 0.5;
    pos.x = Math.max(-limit, Math.min(limit, pos.x));
    pos.z = Math.max(-limit, Math.min(limit, pos.z));
    return pos;
  }

  function createTower(x, z, weaponType = settings.weaponType) {
    const style = WEAPON_STYLE[weaponType] || WEAPON_STYLE.laser;
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.46, 0.55, 16),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.35 })
    );
    base.position.y = 0.275;
    base.castShadow = true;
    base.receiveShadow = true;

    const head = new THREE.Group();
    head.position.y = 0.68;

    const turret = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.28, 0.48),
      new THREE.MeshStandardMaterial({ color: style.color, metalness: 0.45, roughness: 0.25 })
    );
    turret.castShadow = true;
    head.add(turret);

    if (weaponType === 'cone') {
      // Flared cone emitter dish
      const dish = new THREE.Mesh(
        new THREE.ConeGeometry(0.24, 0.36, 14, 1, true),
        new THREE.MeshStandardMaterial({ color: 0xfef08a, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.2 })
      );
      dish.rotation.x = -Math.PI / 2;
      dish.position.set(0, 0.02, 0.36);
      head.add(dish);
    } else if (weaponType === 'scatter') {
      // Twin scatter barrels
      const barrelMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.2 });
      for (const sx of [-0.11, 0.11]) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.46, 10), barrelMat);
        b.rotation.x = Math.PI / 2;
        b.position.set(sx, 0.02, 0.32);
        head.add(b);
      }
    } else {
      // Precision laser barrel
      const barrel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.08, 0.54, 10),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.2 })
      );
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.02, 0.35);
      head.add(barrel);
    }

    // Sensor dome & ground range ring
    const domeMat = new THREE.MeshBasicMaterial({
      color: style.color,
      transparent: true,
      opacity: 0.07,
      wireframe: true
    });
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      domeMat
    );
    dome.scale.setScalar(settings.sensorRange);

    const ringMat = new THREE.MeshBasicMaterial({
      color: style.color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.42
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.97, 1.0, 48), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.025;
    ring.scale.setScalar(settings.sensorRange);

    group.add(base, head, dome, ring);
    root.add(group);

    towers.push({
      group,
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
    group.position.set(x, 1.65, z);

    const hull = new THREE.Mesh(
      new THREE.ConeGeometry(0.28, 0.78, 6),
      new THREE.MeshStandardMaterial({
        color: 0xf43f5e,
        emissive: 0x9f1239,
        emissiveIntensity: 0.45,
        metalness: 0.35,
        roughness: 0.25
      })
    );
    hull.rotation.x = Math.PI / 2;
    hull.castShadow = true;

    const wing = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 0.06, 0.26),
      new THREE.MeshStandardMaterial({ color: 0xfb7185, metalness: 0.4, roughness: 0.3 })
    );
    wing.castShadow = true;

    const shadowMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.28, 16),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, side: THREE.DoubleSide, transparent: true, opacity: 0.5 })
    );
    shadowMarker.rotation.x = -Math.PI / 2;
    shadowMarker.position.y = -1.62;

    group.add(hull, wing, shadowMarker);
    group.lookAt(objPos.x, 1.65, objPos.z);
    root.add(group);

    flyers.push({ group, phase: Math.random() * Math.PI * 2 });
    emitHud();
  }

  function spawnLaser(fromPos, toPos) {
    const geom = new THREE.BufferGeometry().setFromPoints([fromPos, toPos]);
    const mat = new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 1 });
    const line = new THREE.Line(geom, mat);
    root.add(line);
    lasers.push({ line, life: 0.16 });
  }

  function spawnConeFlash(origin, dir, length, halfAngleRad) {
    const radius = Math.tan(halfAngleRad) * length;
    const geom = new THREE.ConeGeometry(radius, length, 20, 1, true);
    // Point cone tip at origin and widen along +Z
    geom.translate(0, -length / 2, 0);
    geom.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.copy(origin);
    mesh.lookAt(origin.clone().add(dir));
    root.add(mesh);
    cones.push({ mesh, life: 0.22 });
  }

  function spawnScatterPellets(origin, dir) {
    const pelletGeom = new THREE.SphereGeometry(0.085, 8, 8);
    const up = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(dir, up).normalize();
    if (right.lengthSq() < 0.001) right.set(1, 0, 0);
    const localUp = new THREE.Vector3().crossVectors(right, dir).normalize();

    for (let i = 0; i < 5; i++) {
      const spreadYaw = (i - 2) * 0.13 + (Math.random() - 0.5) * 0.04;
      const spreadPitch = (Math.random() - 0.5) * 0.12;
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
        vel: velDir.multiplyScalar(17),
        life: 0.75
      });
    }
  }

  function spawnBurst(pos, colorHex) {
    const count = 16;
    const geom = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 3);
    const velocities = [];
    for (let i = 0; i < count; i++) {
      positions[i * 3] = pos.x;
      positions[i * 3 + 1] = pos.y;
      positions[i * 3 + 2] = pos.z;
      velocities.push(
        new THREE.Vector3(
          (Math.random() - 0.5) * 5,
          (Math.random() - 0.3) * 4,
          (Math.random() - 0.5) * 5
        )
      );
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ color: colorHex, size: 0.16, transparent: true, opacity: 1 });
    const pts = new THREE.Points(geom, mat);
    root.add(pts);
    bursts.push({ pts, velocities, life: 0.5 });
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
    const half = getHalf();
    createTower(-2.0, -0.4, 'laser');
    createTower(2.0, -0.8, 'cone');
    createTower(0, 1.2, 'scatter');
    createFlyer(-half * 0.55, half * 0.72);
    createFlyer(0.1, half * 0.78);
    createFlyer(half * 0.55, half * 0.68);
    statusText = 'Sample wave ready (Laser + Cone + Scatter). Press Play or D/A!';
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
    setVisible(vis) {
      root.visible = vis;
      if (vis) {
        const half = getHalf();
        camera.position.set(0, half * 1.45, half * 1.55);
        camera.lookAt(0, 0.3, -0.4);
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
      if (key === 'arenaScale') {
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
        statusText = 'Drop at least 1 Flying Enemy (press A or drag) first!';
        emitHud();
        return;
      }
      running = !running;
      statusText = running
        ? 'Wave active! Press D/A anytime to spawn more defenders/attackers.'
        : 'Paused. Drop more units with D/A or drag & drop.';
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
      if (kind === 'tower') {
        towerGhost.position.set(pos.x, 0, pos.z);
        towerGhost.children[1].scale.setScalar(settings.sensorRange);
        towerGhost.visible = true;
        flyerGhost.visible = false;
      } else {
        const objPos = getObjectivePos();
        flyerGhost.position.set(pos.x, 1.65, pos.z);
        flyerGhost.lookAt(objPos.x, 1.65, objPos.z);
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
          l.line.material.opacity = l.life / 0.16;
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
          c.mesh.material.opacity = (c.life / 0.22) * 0.42;
        }
      }

      // Move scattergun pellets and check collisions
      for (let i = pellets.length - 1; i >= 0; i--) {
        const p = pellets[i];
        p.life -= dt;
        p.mesh.position.addScaledVector(p.vel, dt);

        let hitFlyer = -1;
        for (let j = flyers.length - 1; j >= 0; j--) {
          if (p.mesh.position.distanceTo(flyers[j].group.position) < 0.65) {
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
        b.pts.material.opacity = Math.max(0, b.life / 0.5);
      }

      if (!running) {
        const now = performance.now() * 0.004;
        for (const f of flyers) {
          f.group.position.y = 1.65 + Math.sin(now + f.phase) * 0.08;
        }
        return;
      }

      // Move flying enemies straight toward Objective
      const toObj = new THREE.Vector3();
      for (let i = flyers.length - 1; i >= 0; i--) {
        const f = flyers[i];
        toObj.set(objPos.x - f.group.position.x, 0, objPos.z - f.group.position.z);
        const dist = toObj.length();
        if (dist < 0.7) {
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
        f.group.position.y = 1.65 + Math.sin(performance.now() * 0.006 + f.phase) * 0.08;
        f.group.lookAt(objPos.x, f.group.position.y, objPos.z);
      }

      // Tower sensor detection & firing (Laser, Cone, Scattergun)
      const muzzlePos = new THREE.Vector3();
      const aimDir = new THREE.Vector3();
      const candDir = new THREE.Vector3();
      const CONE_HALF_ANGLE = 0.55; // ~31.5 deg half-angle (~63 deg cone)

      for (const t of towers) {
        t.cooldown = Math.max(0, t.cooldown - dt);

        let nearestIdx = -1;
        let nearestDist = Infinity;
        for (let i = 0; i < flyers.length; i++) {
          const f = flyers[i];
          const d = Math.hypot(
            f.group.position.x - t.group.position.x,
            f.group.position.y - 0.68,
            f.group.position.z - t.group.position.z
          );
          if (d <= settings.sensorRange && d < nearestDist) {
            nearestDist = d;
            nearestIdx = i;
          }
        }

        const detected = nearestIdx !== -1;
        const activeColor = detected ? 0xf8fafc : t.baseColor;
        t.domeMat.color.setHex(t.baseColor);
        t.domeMat.opacity = detected ? 0.16 : 0.07;
        t.ringMat.color.setHex(activeColor);

        if (detected && t.cooldown <= 0) {
          const target = flyers[nearestIdx];
          t.head.lookAt(target.group.position);
          t.cooldown = 1 / Math.max(0.1, settings.fireRate);
          muzzlePos.set(t.group.position.x, 0.72, t.group.position.z);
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
            // Single-target 1-hit laser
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
