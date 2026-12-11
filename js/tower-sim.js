import * as THREE from '../vendor/three/three.module.js';

/**
 * Simple 3D Tower vs. Flying-Enemy Sensor Sandbox:
 * - Drag & drop towers onto the ground plane (y = 0)
 * - Drag & drop flying enemies onto the flight plane (y = 1.65)
 * - Adjust tower fire rate, sensor range, and enemy speed
 * - Press Play: flyers head straight to the Objective; towers detect in-range flyers and 1-hit kill with lasers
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

  const ARENA_HALF = 6.0;
  const OBJECTIVE_POS = new THREE.Vector3(0, 0.75, -4.6);

  const settings = {
    fireRate: 1.5, // shots per second
    enemySpeed: 2.2, // units per second
    sensorRange: 3.5
  };

  let running = false;
  let kills = 0;
  let breaches = 0;
  let statusText = 'Drag Tower or Flyer onto the arena, then press Play.';
  let onHudUpdate = () => {};

  const towers = [];
  const flyers = [];
  const lasers = [];
  const bursts = [];

  // Static arena + objective
  const arena = new THREE.Mesh(
    new THREE.BoxGeometry(ARENA_HALF * 2, 0.3, ARENA_HALF * 2),
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.78, metalness: 0.18 })
  );
  arena.position.y = -0.15;
  arena.receiveShadow = true;
  root.add(arena);

  const grid = new THREE.GridHelper(ARENA_HALF * 2, 12, 0x38bdf8, 0x1e293b);
  grid.position.y = 0.01;
  root.add(grid);

  // Objective Beacon
  const objGroup = new THREE.Group();
  objGroup.position.set(OBJECTIVE_POS.x, 0, OBJECTIVE_POS.z);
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

  // Ghost preview meshes for drag-and-drop placement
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

  function emitHud() {
    onHudUpdate({
      running,
      towers: towers.length,
      flyers: flyers.length,
      kills,
      breaches,
      statusText
    });
  }

  function clampToArena(pos) {
    pos.x = Math.max(-ARENA_HALF + 0.5, Math.min(ARENA_HALF - 0.5, pos.x));
    pos.z = Math.max(-ARENA_HALF + 0.5, Math.min(ARENA_HALF - 0.5, pos.z));
    return pos;
  }

  function createTower(x, z) {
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
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.45, roughness: 0.25 })
    );
    turret.castShadow = true;

    const barrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.08, 0.52, 10),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.2 })
    );
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.02, 0.34);
    head.add(turret, barrel);

    // Sensor dome & ground range ring
    const domeMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.08,
      wireframe: true
    });
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(1, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      domeMat
    );
    dome.scale.setScalar(settings.sensorRange);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.45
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
      cooldown: 0,
      alert: false
    });
    emitHud();
  }

  function createFlyer(x, z) {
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

    // Ground shadow marker ring directly underneath flyer
    const shadowMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.28, 16),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, side: THREE.DoubleSide, transparent: true, opacity: 0.5 })
    );
    shadowMarker.rotation.x = -Math.PI / 2;
    shadowMarker.position.y = -1.62;

    group.add(hull, wing, shadowMarker);
    group.lookAt(OBJECTIVE_POS.x, 1.65, OBJECTIVE_POS.z);
    root.add(group);

    flyers.push({
      group,
      phase: Math.random() * Math.PI * 2
    });
    emitHud();
  }

  function spawnLaser(fromPos, toPos) {
    const geom = new THREE.BufferGeometry().setFromPoints([fromPos, toPos]);
    const mat = new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 1 });
    const line = new THREE.Line(geom, mat);
    root.add(line);
    lasers.push({ line, life: 0.16 });
  }

  function spawnBurst(pos, colorHex) {
    const count = 18;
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

  function clearAllUnits() {
    running = false;
    kills = 0;
    breaches = 0;
    while (towers.length) disposeGroup(towers.pop().group);
    while (flyers.length) disposeGroup(flyers.pop().group);
    while (lasers.length) {
      const l = lasers.pop();
      root.remove(l.line);
      l.line.geometry.dispose();
      l.line.material.dispose();
    }
    while (bursts.length) {
      const b = bursts.pop();
      root.remove(b.pts);
      b.pts.geometry.dispose();
      b.pts.material.dispose();
    }
    statusText = 'Arena cleared. Drag Towers and Flyers to set up!';
    emitHud();
  }

  function loadSampleSetup() {
    clearAllUnits();
    createTower(-1.8, -0.5);
    createTower(1.9, -1.6);
    createFlyer(-3.4, 4.2);
    createFlyer(0.2, 4.6);
    createFlyer(3.3, 3.8);
    statusText = 'Sample wave ready — drag more units or press Play!';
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

  return {
    setVisible(vis) {
      root.visible = vis;
      if (vis) {
        camera.position.set(0, 8.8, 9.2);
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
    },
    togglePlay() {
      if (!running && flyers.length === 0) {
        statusText = 'Place at least 1 Flying Enemy first!';
        emitHud();
        return;
      }
      running = !running;
      statusText = running
        ? 'Wave active! Towers auto-detect & fire lasers on enemies in range.'
        : 'Simulation paused. You can drag-and-drop more units.';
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
        flyerGhost.position.set(pos.x, 1.65, pos.z);
        flyerGhost.lookAt(OBJECTIVE_POS.x, 1.65, OBJECTIVE_POS.z);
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
        createTower(pos.x, pos.z);
        statusText = `Placed Tower (${towers.length} total)`;
      } else {
        createFlyer(pos.x, pos.z);
        statusText = `Placed Flying Enemy (${flyers.length} active)`;
      }
      emitHud();
      return true;
    },
    update(dt) {
      if (!root.visible) return;

      // Objective crystal spin & breach flash
      objCore.rotation.y += dt * 1.6;
      if (objFlash > 0) {
        objFlash = Math.max(0, objFlash - dt * 3);
        objCoreMat.color.setHex(0xf43f5e);
        objCoreMat.emissive.setHex(0xe11d48);
      } else {
        objCoreMat.color.setHex(0x38bdf8);
        objCoreMat.emissive.setHex(0x0284c7);
      }

      // Fade lasers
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

      // Update explosion bursts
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
        // Gentle idle hover for placed flyers while in setup mode
        const now = performance.now() * 0.004;
        for (const f of flyers) {
          f.group.position.y = 1.65 + Math.sin(now + f.phase) * 0.08;
        }
        return;
      }

      // Move flying enemies straight toward the Objective
      const toObj = new THREE.Vector3();
      for (let i = flyers.length - 1; i >= 0; i--) {
        const f = flyers[i];
        toObj.set(
          OBJECTIVE_POS.x - f.group.position.x,
          0,
          OBJECTIVE_POS.z - f.group.position.z
        );
        const dist = toObj.length();
        if (dist < 0.65) {
          breaches++;
          objFlash = 1.0;
          spawnBurst(f.group.position, 0xf43f5e);
          disposeGroup(f.group);
          flyers.splice(i, 1);
          statusText = 'An enemy reached the Objective!';
          emitHud();
          continue;
        }
        toObj.normalize();
        f.group.position.x += toObj.x * settings.enemySpeed * dt;
        f.group.position.z += toObj.z * settings.enemySpeed * dt;
        f.group.position.y = 1.65 + Math.sin(performance.now() * 0.006 + f.phase) * 0.08;
        f.group.lookAt(OBJECTIVE_POS.x, f.group.position.y, OBJECTIVE_POS.z);
      }

      // Tower sensor detection & 1-hit laser firing
      const muzzlePos = new THREE.Vector3();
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
        t.domeMat.color.setHex(detected ? 0xfbbf24 : 0x38bdf8);
        t.domeMat.opacity = detected ? 0.16 : 0.08;
        t.ringMat.color.setHex(detected ? 0xfbbf24 : 0x38bdf8);

        if (detected) {
          const target = flyers[nearestIdx];
          t.head.lookAt(target.group.position);

          if (t.cooldown <= 0) {
            t.cooldown = 1 / Math.max(0.1, settings.fireRate);
            muzzlePos.set(t.group.position.x, 0.72, t.group.position.z);
            spawnLaser(muzzlePos, target.group.position.clone());
            spawnBurst(target.group.position, 0x67e8f9);
            disposeGroup(target.group);
            flyers.splice(nearestIdx, 1);
            kills++;
            emitHud();
          }
        }
      }

      if (running && flyers.length === 0) {
        running = false;
        statusText = breaches === 0
          ? `Wave cleared! ${kills} intercepted, 0 breaches.`
          : `Wave ended: ${kills} intercepted, ${breaches} reached Objective.`;
        emitHud();
      }
    }
  };
}
