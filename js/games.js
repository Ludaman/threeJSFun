import * as THREE from '../vendor/three/three.module.js';

/**
 * Three compact, easy-to-read 3D mini-games demonstrating core Three.js game patterns:
 * 1. "runner": 3-lane endless dodger (chase camera, Group banking, FogExp2, Box3 collision)
 * 2. "blaster": Raycaster target shooter (tap/click 3D picking + particle burst)
 * 3. "marble": Roll-a-ball platform collector (world-axis rolling, shadows, camera follow)
 */
export function createGameManager(scene, camera) {
  const root = new THREE.Group();
  root.name = 'MiniGamesRoot';
  root.visible = false;
  scene.add(root);

  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();

  let activeGame = 'runner'; // 'runner' | 'blaster' | 'marble'
  let score = 0;
  let best = { runner: 0, blaster: 0, marble: 0 };
  let gameOver = false;
  let statusText = 'Dodge red blocks, grab gold rings!';
  let onHudUpdate = () => {};

  const input = { left: false, right: false, up: false, down: false };

  // Shared particle bursts for hits/pickups
  const bursts = [];
  const burstGeom = new THREE.BufferGeometry();
  burstGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(24 * 3), 3));

  function spawnBurst(pos, colorHex) {
    const geom = new THREE.BufferGeometry();
    const count = 20;
    const positions = new Float32Array(count * 3);
    const velocities = [];
    for (let i = 0; i < count; i++) {
      positions[i * 3] = pos.x;
      positions[i * 3 + 1] = pos.y;
      positions[i * 3 + 2] = pos.z;
      velocities.push(
        new THREE.Vector3(
          (Math.random() - 0.5) * 6,
          Math.random() * 4 + 1,
          (Math.random() - 0.5) * 6
        )
      );
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: colorHex,
      size: 0.16,
      transparent: true,
      opacity: 1
    });
    const pts = new THREE.Points(geom, mat);
    root.add(pts);
    bursts.push({ pts, velocities, life: 0.65 });
  }

  function updateBursts(dt) {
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
        b.velocities[j].y -= 9.5 * dt;
        pos.setXYZ(
          j,
          pos.getX(j) + b.velocities[j].x * dt,
          pos.getY(j) + b.velocities[j].y * dt,
          pos.getZ(j) + b.velocities[j].z * dt
        );
      }
      pos.needsUpdate = true;
      b.pts.material.opacity = Math.max(0, b.life / 0.65);
    }
  }

  function clearRoot() {
    while (root.children.length > 0) {
      const child = root.children[0];
      root.remove(child);
      child.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }
    bursts.length = 0;
  }

  function emitHud() {
    if (score > best[activeGame]) best[activeGame] = score;
    onHudUpdate({
      game: activeGame,
      score,
      best: best[activeGame],
      gameOver,
      statusText
    });
  }

  // =========================================================
  // GAME 1: STAR RUNNER (3-Lane Endless Dodger)
  // =========================================================
  let runner = null;
  function initRunner() {
    const laneX = [-1.6, 0, 1.6];
    let laneIdx = 1;
    let speed = 9;
    let spawnTimer = 0;

    // Track floor + moving grid stripes
    const track = new THREE.Mesh(
      new THREE.BoxGeometry(5.6, 0.2, 48),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.7, metalness: 0.2 })
    );
    track.position.set(0, -0.6, -16);
    track.receiveShadow = true;
    root.add(track);

    const grid = new THREE.GridHelper(48, 24, 0x38bdf8, 0x1e293b);
    grid.position.set(0, -0.49, -16);
    root.add(grid);

    // Procedural Starfighter Group
    const ship = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.ConeGeometry(0.38, 1.2, 6),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.5, roughness: 0.25 })
    );
    body.rotation.x = -Math.PI / 2;
    body.castShadow = true;
    const wings = new THREE.Mesh(
      new THREE.BoxGeometry(1.15, 0.08, 0.45),
      new THREE.MeshStandardMaterial({ color: 0x818cf8, metalness: 0.4, roughness: 0.3 })
    );
    wings.position.z = 0.2;
    wings.castShadow = true;
    ship.add(body, wings);
    ship.position.set(0, 0, 2.2);
    root.add(ship);

    const items = [];
    const blockGeom = new THREE.BoxGeometry(1.05, 1.05, 1.05);
    const blockMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: 0x9f1239,
      emissiveIntensity: 0.35,
      roughness: 0.3
    });
    const ringGeom = new THREE.TorusGeometry(0.42, 0.11, 10, 20);
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xd97706,
      emissiveIntensity: 0.5,
      metalness: 0.7,
      roughness: 0.2
    });

    const shipBox = new THREE.Box3();
    const itemBox = new THREE.Box3();

    camera.position.set(0, 2.6, 6.2);
    camera.lookAt(0, 0.2, -4);
    statusText = 'Steer Left/Right (A/D or buttons) • Grab gold rings!';

    runner = {
      moveLane(dir) {
        if (gameOver) return;
        laneIdx = Math.max(0, Math.min(2, laneIdx + dir));
      },
      update(dt) {
        if (gameOver) return;

        speed = Math.min(20, speed + dt * 0.35);
        grid.position.z += speed * dt;
        if (grid.position.z > -14) grid.position.z -= 2;

        // Smoothly glide and bank ship toward target lane
        const targetX = laneX[laneIdx];
        const dx = targetX - ship.position.x;
        ship.position.x += dx * Math.min(1, dt * 14);
        ship.rotation.z = -dx * 0.45;
        ship.position.y = Math.sin(performance.now() * 0.006) * 0.08;

        spawnTimer -= dt;
        if (spawnTimer <= 0) {
          spawnTimer = Math.max(0.42, 0.95 - (speed - 9) * 0.04);
          const lane = Math.floor(Math.random() * 3);
          const isRing = Math.random() < 0.38;
          const mesh = new THREE.Mesh(isRing ? ringGeom : blockGeom, isRing ? ringMat : blockMat);
          mesh.position.set(laneX[lane], isRing ? 0.1 : 0.05, -34);
          mesh.castShadow = true;
          mesh.userData.isRing = isRing;
          root.add(mesh);
          items.push(mesh);
        }

        shipBox.setFromObject(ship).expandByScalar(-0.14);

        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          it.position.z += speed * dt;
          if (it.userData.isRing) it.rotation.y += dt * 3;
          else it.rotation.x += dt * 1.5;

          itemBox.setFromObject(it);
          if (shipBox.intersectsBox(itemBox)) {
            if (it.userData.isRing) {
              score += 10;
              spawnBurst(it.position, 0xfbbf24);
              root.remove(it);
              items.splice(i, 1);
              statusText = '+10 Ring! Keep flying!';
              emitHud();
              continue;
            } else {
              gameOver = true;
              spawnBurst(ship.position, 0xf43f5e);
              statusText = 'Crashed! Hit Restart to fly again.';
              emitHud();
              return;
            }
          }

          if (it.position.z > 6) {
            if (!it.userData.isRing) {
              score += 1;
              emitHud();
            }
            root.remove(it);
            items.splice(i, 1);
          }
        }
      }
    };
  }

  // =========================================================
  // GAME 2: ORB BLASTER (Raycaster Target Gallery)
  // =========================================================
  let blaster = null;
  function initBlaster() {
    const targets = [];
    let spawnTimer = 0.2;
    let misses = 0;
    const maxMisses = 5;

    const backdrop = new THREE.GridHelper(18, 18, 0x334155, 0x1e293b);
    backdrop.position.y = -2.2;
    root.add(backdrop);

    const targetGeom = new THREE.OctahedronGeometry(0.5, 0);
    const palette = [0x38bdf8, 0xf472b6, 0x34d399, 0xfbbf24];

    camera.position.set(0, 0.5, 7.2);
    camera.lookAt(0, 0.3, 0);
    statusText = 'Tap or click crystals before 5 escape!';

    blaster = {
      onTap(ndc) {
        if (gameOver) return;
        raycaster.setFromCamera(ndc, camera);
        const hits = raycaster.intersectObjects(targets, false);
        if (hits.length === 0) return;

        const hitMesh = hits[0].object;
        const idx = targets.indexOf(hitMesh);
        if (idx !== -1) targets.splice(idx, 1);

        score += 15;
        spawnBurst(hitMesh.position, hitMesh.material.color.getHex());
        root.remove(hitMesh);
        hitMesh.material.dispose();
        statusText = `Direct hit! (${maxMisses - misses} lives left)`;
        emitHud();
      },
      update(dt) {
        if (gameOver) return;
        spawnTimer -= dt;
        if (spawnTimer <= 0) {
          spawnTimer = Math.max(0.45, 1.05 - score * 0.002);
          const color = palette[Math.floor(Math.random() * palette.length)];
          const mat = new THREE.MeshStandardMaterial({
            color,
            emissive: color,
            emissiveIntensity: 0.4,
            metalness: 0.4,
            roughness: 0.2
          });
          const mesh = new THREE.Mesh(targetGeom, mat);
          const fromLeft = Math.random() < 0.5;
          mesh.position.set(
            fromLeft ? -5.8 : 5.8,
            -0.8 + Math.random() * 2.8,
            (Math.random() - 0.5) * 3.0
          );
          mesh.userData.vx = (fromLeft ? 1 : -1) * (2.0 + Math.random() * 2.1 + score * 0.005);
          mesh.userData.bobPhase = Math.random() * Math.PI * 2;
          root.add(mesh);
          targets.push(mesh);
        }

        for (let i = targets.length - 1; i >= 0; i--) {
          const t = targets[i];
          t.position.x += t.userData.vx * dt;
          t.position.y += Math.sin(performance.now() * 0.004 + t.userData.bobPhase) * dt * 1.1;
          t.rotation.y += dt * 2.4;
          t.rotation.x += dt * 1.4;

          if (Math.abs(t.position.x) > 6.4) {
            root.remove(t);
            t.material.dispose();
            targets.splice(i, 1);
            misses++;
            if (misses >= maxMisses) {
              gameOver = true;
              statusText = '5 crystals escaped! Hit Restart to play again.';
            } else {
              statusText = `Missed one! ${maxMisses - misses} lives left`;
            }
            emitHud();
          }
        }
      }
    };
  }

  // =========================================================
  // GAME 3: MARBLE TILT (Roll-a-Ball Collector)
  // =========================================================
  let marble = null;
  function initMarble() {
    const arenaHalf = 4.4;
    const arena = new THREE.Mesh(
      new THREE.BoxGeometry(arenaHalf * 2, 0.4, arenaHalf * 2),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7, metalness: 0.2 })
    );
    arena.position.y = -0.7;
    arena.receiveShadow = true;
    root.add(arena);

    const grid = new THREE.GridHelper(arenaHalf * 2, 12, 0x38bdf8, 0x334155);
    grid.position.y = -0.49;
    root.add(grid);

    // Checkered/striped texture-like ball via Icosahedron wireframe + inner sphere
    const ballGroup = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.45, 24, 24),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.35, roughness: 0.2 })
    );
    const cage = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.46, 1),
      new THREE.MeshBasicMaterial({ color: 0xe0f2fe, wireframe: true })
    );
    core.castShadow = true;
    ballGroup.add(core, cage);
    ballGroup.position.set(0, -0.05, 0);
    root.add(ballGroup);

    const gemGeom = new THREE.OctahedronGeometry(0.32, 0);
    const gemMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x059669,
      emissiveIntensity: 0.45,
      metalness: 0.5,
      roughness: 0.2
    });
    const gem = new THREE.Mesh(gemGeom, gemMat);
    gem.castShadow = true;
    root.add(gem);

    function placeGem() {
      gem.position.set(
        (Math.random() - 0.5) * (arenaHalf * 1.6),
        0.1,
        (Math.random() - 0.5) * (arenaHalf * 1.6)
      );
    }
    placeGem();

    const vel = new THREE.Vector3();
    const axisX = new THREE.Vector3(1, 0, 0);
    const axisZ = new THREE.Vector3(0, 0, 1);
    const desiredCam = new THREE.Vector3();

    camera.position.set(0, 5.2, 6.8);
    camera.lookAt(0, 0, 0);
    statusText = 'Move with WASD / Arrow keys / D-pad • Collect green gems!';

    marble = {
      update(dt) {
        if (gameOver) return;

        const accel = 13;
        if (input.left) vel.x -= accel * dt;
        if (input.right) vel.x += accel * dt;
        if (input.up) vel.z -= accel * dt;
        if (input.down) vel.z += accel * dt;

        // Gentle friction
        vel.multiplyScalar(Math.pow(0.25, dt));

        ballGroup.position.x += vel.x * dt;
        ballGroup.position.z += vel.z * dt;

        // Roll ball around world axes proportional to distance traveled
        ballGroup.rotateOnWorldAxis(axisZ, (-vel.x * dt) / 0.45);
        ballGroup.rotateOnWorldAxis(axisX, (vel.z * dt) / 0.45);

        gem.rotation.y += dt * 2.5;
        gem.position.y = 0.1 + Math.sin(performance.now() * 0.005) * 0.12;

        // Collect gem
        const distGem = Math.hypot(
          ballGroup.position.x - gem.position.x,
          ballGroup.position.z - gem.position.z
        );
        if (distGem < 0.85) {
          score += 10;
          spawnBurst(gem.position, 0x34d399);
          placeGem();
          statusText = '+10 Gem! Keep rolling!';
          emitHud();
        }

        // Fall off platform check
        if (
          Math.abs(ballGroup.position.x) > arenaHalf + 0.35 ||
          Math.abs(ballGroup.position.z) > arenaHalf + 0.35
        ) {
          vel.y -= 18 * dt;
          ballGroup.position.y += vel.y * dt;
          if (ballGroup.position.y < -3) {
            gameOver = true;
            statusText = 'Fell off the arena! Hit Restart to try again.';
            emitHud();
          }
        }

        // Smooth chase camera
        desiredCam.set(ballGroup.position.x * 0.65, 5.2, ballGroup.position.z * 0.65 + 6.8);
        camera.position.lerp(desiredCam, Math.min(1, dt * 5));
        camera.lookAt(ballGroup.position.x * 0.5, 0, ballGroup.position.z * 0.5);
      }
    };
  }

  function startGame(kind) {
    activeGame = kind;
    score = 0;
    gameOver = false;
    runner = null;
    blaster = null;
    marble = null;
    clearRoot();

    if (kind === 'runner') initRunner();
    else if (kind === 'blaster') initBlaster();
    else initMarble();

    emitHud();
  }

  return {
    setVisible(vis) {
      root.visible = vis;
      if (vis) startGame(activeGame);
      else clearRoot();
    },
    selectGame(kind) {
      startGame(kind);
    },
    restart() {
      startGame(activeGame);
    },
    setHudListener(fn) {
      onHudUpdate = fn;
    },
    setInput(dir, active) {
      if (dir in input) input[dir] = active;
      if (active && activeGame === 'runner' && runner) {
        if (dir === 'left') runner.moveLane(-1);
        if (dir === 'right') runner.moveLane(1);
      }
    },
    handleCanvasTap(clientX, clientY, rect) {
      if (!root.visible) return false;
      if (activeGame === 'blaster' && blaster) {
        pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        blaster.onTap(pointerNDC);
        return true;
      }
      if (activeGame === 'runner' && runner) {
        const relX = (clientX - rect.left) / rect.width;
        runner.moveLane(relX < 0.5 ? -1 : 1);
        return true;
      }
      return false;
    },
    update(dt) {
      if (!root.visible) return;
      updateBursts(dt);
      if (activeGame === 'runner' && runner) runner.update(dt);
      else if (activeGame === 'blaster' && blaster) blaster.update(dt);
      else if (activeGame === 'marble' && marble) marble.update(dt);
    }
  };
}
