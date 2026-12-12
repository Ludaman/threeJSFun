import * as THREE from '../vendor/three/three.module.js';
import { OrbitControls } from '../vendor/three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from '../vendor/three/addons/environments/RoomEnvironment.js';
import { GLTFExporter } from '../vendor/three/addons/exporters/GLTFExporter.js';
import { EffectComposer } from '../vendor/three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../vendor/three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../vendor/three/addons/postprocessing/OutputPass.js';

import {
  buildGeometry,
  buildMaterial,
  createSwarmGroup,
  createCustomShaderMesh
} from './scenes.js?v=1.0.21';
import { createGameManager } from './games.js?v=1.0.21';
import { createTowerSim } from './tower-sim.js?v=1.0.21';

const canvas = document.getElementById('gl-canvas');
const toastEl = document.getElementById('toast');
const statFps = document.getElementById('stat-fps');
const statCalls = document.getElementById('stat-calls');
const statTris = document.getElementById('stat-tris');
const offlineStatus = document.getElementById('offline-status');

// App state
const state = {
  mode: 'tower', // 'modeler' | 'lighting' | 'swarm' | 'shader' | 'games' | 'tower'
  paused: false,
  shape: 'torusKnot',
  matKind: 'standard',
  color: '#38bdf8',
  detail: 3,
  metalness: 0.35,
  roughness: 0.25,
  wireframe: false,
  autoSpin: true,

  ibl: true,
  shadows: true,
  orbitLights: true,
  bloom: false,
  bloomStrength: 0.65,
  sunIntensity: 2.2,
  bgColor: '#090d1a',

  instanceCount: 400,
  starCount: 4000,
  swarmSpeed: 1.0,
  swarmWave: 0.55,

  shaderMode: 0,
  shaderAmp: 0.22,
  shaderFreq: 3.5,
  shaderSpeed: 1.2
};

// Renderer setup (smart DPR cap keeps large desktop viewports smooth while phones stay sharp)
function getTargetPixelRatio() {
  const dpr = window.devicePixelRatio || 1;
  const cssPixels = window.innerWidth * window.innerHeight;
  if (cssPixels > 1200000) return Math.min(dpr, 1.25);
  return Math.min(dpr, 2);
}

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance'
});
renderer.setPixelRatio(getTargetPixelRatio());
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

// Detect software WebGL fallback (common reason a PC runs at ~20 FPS vs 60 FPS on phone)
const glCtx = renderer.getContext();
const debugExt = glCtx.getExtension('WEBGL_debug_renderer_info');
if (debugExt) {
  const gpuName = String(glCtx.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) || '');
  if (/SwiftShader|Basic Render|llvmpipe|Software/i.test(gpuName)) {
    offlineStatus.textContent = 'Software WebGL (Enable GPU Accel)';
  }
}

// Scene & Camera
const scene = new THREE.Scene();
scene.background = new THREE.Color(state.bgColor);
scene.fog = new THREE.FogExp2(state.bgColor, 0.038);

const camera = new THREE.PerspectiveCamera(
  50,
  window.innerWidth / window.innerHeight,
  0.3,
  5000
);
camera.position.set(0, 2.2, 5.4);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 1.8;
controls.maxDistance = 16;
controls.target.set(0, 0.2, 0);
controls.update();

// Offline procedural IBL environment via PMREMGenerator + RoomEnvironment
const pmremGenerator = new THREE.PMREMGenerator(renderer);
const roomEnv = new RoomEnvironment();
const roomEnvTex = pmremGenerator.fromScene(roomEnv, 0.04).texture;
roomEnv.dispose();
pmremGenerator.dispose();
scene.environment = roomEnvTex;
scene.environmentIntensity = 0.85;

// Post-processing pipeline (UnrealBloomPass)
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  state.bloomStrength,
  0.42,
  0.72
);
const outputPass = new OutputPass();
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(outputPass);

// Lighting Rig
const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 0.65);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xffffff, state.sunIntensity);
sunLight.position.set(4.5, 6.5, 4.0);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(1024, 1024);
sunLight.shadow.camera.near = 1;
sunLight.shadow.camera.far = 20;
sunLight.shadow.camera.left = -4;
sunLight.shadow.camera.right = 4;
sunLight.shadow.camera.top = 4;
sunLight.shadow.camera.bottom = -4;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);

const orbitLightRig = new THREE.Group();
scene.add(orbitLightRig);

function makeLightOrb(colorHex, intensity) {
  const light = new THREE.PointLight(colorHex, intensity, 12, 1.5);
  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.08, 12, 12),
    new THREE.MeshBasicMaterial({ color: colorHex })
  );
  light.add(bulb);
  return light;
}

const pinkLight = makeLightOrb(0xf472b6, 6);
const cyanLight = makeLightOrb(0x38bdf8, 6);
const goldLight = makeLightOrb(0xfbbf24, 5);
orbitLightRig.add(pinkLight, cyanLight, goldLight);

// Stage Floor + Grid (visible in Modeler & Lighting tabs)
const stageGroup = new THREE.Group();
stageGroup.name = 'StageEnvironment';
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(6.5, 64),
  new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.78,
    metalness: 0.15
  })
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -1.65;
floor.receiveShadow = true;
floor.name = 'StageFloor';
stageGroup.add(floor);

const grid = new THREE.GridHelper(12, 24, 0x334155, 0x1e293b);
grid.position.y = -1.64;
grid.material.transparent = true;
grid.material.opacity = 0.55;
stageGroup.add(grid);
scene.add(stageGroup);

// Active Modeler Group (Hero Mesh + Orbiting Interactive Satellites)
const modelerGroup = new THREE.Group();
modelerGroup.name = 'ModelerSubject';
scene.add(modelerGroup);

let heroObject = null;
const satellites = [];
const satGeom = new THREE.DodecahedronGeometry(0.22, 0);
const satColors = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24'];
for (let i = 0; i < 4; i++) {
  const satMat = new THREE.MeshStandardMaterial({
    color: satColors[i],
    metalness: 0.45,
    roughness: 0.25,
    emissive: satColors[i],
    emissiveIntensity: 0.18
  });
  const sat = new THREE.Mesh(satGeom, satMat);
  sat.name = `SatelliteOrb_${i + 1}`;
  sat.castShadow = true;
  sat.receiveShadow = true;
  sat.userData.pulse = 0;
  satellites.push(sat);
  modelerGroup.add(sat);
}

// Swarm, Shader & Mini-Game Groups
let swarmData = null;
const shaderData = createCustomShaderMesh();
shaderData.mesh.visible = false;
scene.add(shaderData.mesh);

const gameManager = createGameManager(scene, camera);
const gameScoreEl = document.getElementById('game-score');
const gameBestEl = document.getElementById('game-best');
const gameStatusEl = document.getElementById('game-status-text');
gameManager.setHudListener(({ score, best, statusText }) => {
  gameScoreEl.textContent = String(score);
  gameBestEl.textContent = String(best);
  gameStatusEl.textContent = statusText;
});

const towerSim = createTowerSim(scene, camera);
const leftDockTitle = document.getElementById('left-dock-title');
const tdUnitWindow = document.getElementById('td-unit-window');
const tdCollapseUnitBtn = document.getElementById('btn-collapse-unit');
const tdStatusEl = document.getElementById('td-status');
const tdBasesEl = document.getElementById('td-bases');
const tdTowersEl = document.getElementById('td-towers');
const tdSensorsEl = document.getElementById('td-sensors');
const tdJammersEl = document.getElementById('td-jammers');
const tdFlyersEl = document.getElementById('td-flyers');
const tdKillsEl = document.getElementById('td-kills');
const tdBreachEl = document.getElementById('td-breach');
const tdArenaSizeEl = document.getElementById('td-arena-size');
const tdScaleLegendEl = document.getElementById('td-scale-legend');
const tdPlayBtn = document.getElementById('btn-td-play');
const tdInspectorBar = document.getElementById('td-inspector-bar');
const tdInspectorLabel = document.getElementById('td-inspector-label');
const tdInspectorBtns = document.getElementById('td-inspector-btns');
const tdDeleteBtn = document.getElementById('btn-td-delete');
const tdDefaultCatChips = document.getElementById('td-default-cat-chips');
const tdSecDefender = document.getElementById('td-sec-defender');
const tdSecSensor = document.getElementById('td-sec-sensor');
const tdSecAttacker = document.getElementById('td-sec-attacker');
const tdSecEwBase = document.getElementById('td-sec-ewbase');
const tdGroupDefSrange = document.getElementById('td-group-def-srange');
const tdSensorLiveEl = document.getElementById('td-sensor-live');
const tdFlyerDetectedByEl = document.getElementById('td-flyer-detected-by');
const tdGroupRate = document.getElementById('td-group-rate');
const tdGroupDwell = document.getElementById('td-group-dwell');
const tdGroupMissilePk = document.getElementById('td-group-missile-pk');
const tdGroupMissileBlast = document.getElementById('td-group-missile-blast');
const tdGroupJammerRange = document.getElementById('td-group-jammer-range');
const tdGroupJammerPower = document.getElementById('td-group-jammer-power');
const tdGroupBaseHp = document.getElementById('td-group-base-hp');
const tdGroupPreset = document.getElementById('td-group-preset');
const tdPriorityPanel = document.getElementById('td-priority-panel');
const tdPriorityList = document.getElementById('td-priority-list');
const tdPrioritySelect = document.getElementById('td-priority-select');
let defaultUnitTab = 'tower';
let lastInspector = null;
const tdMapKeyHud = document.getElementById('td-map-key');
const tdLiveScaleLabel = document.getElementById('td-live-scale-label');
const tdLiveScaleBar = document.getElementById('td-live-scale-bar');
const SCALE_STEPS = [5, 10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000];

function updateLiveZoomScaleBar() {
  if (state.mode !== 'tower') return;
  const dist = Math.max(1, camera.position.distanceTo(controls.target));
  const fovRad = (camera.fov * Math.PI) / 180;
  const metersPerPx = (2 * dist * Math.tan(fovRad / 2)) / Math.max(1, window.innerHeight);

  let chosenM = SCALE_STEPS[0];
  for (const m of SCALE_STEPS) {
    const px = m / metersPerPx;
    chosenM = m;
    if (px >= 75 && px <= 165) break;
    if (px > 165) break;
  }
  const pxWidth = Math.max(48, Math.min(180, Math.round(chosenM / metersPerPx)));
  tdLiveScaleBar.style.width = `${pxWidth}px`;
  tdLiveScaleLabel.textContent =
    chosenM >= 1000
      ? `${chosenM.toLocaleString()} m (${(chosenM / 1609).toFixed(2)} mi)`
      : `${chosenM} m (${Math.round(chosenM * 3.28)} ft)`;
}
const tdPickTargetBtn = document.getElementById('btn-td-pick-target');
let pickPriorityMode = false;

function setPickPriorityMode(active) {
  pickPriorityMode = active;
  tdPickTargetBtn.classList.toggle('active', active);
  tdPickTargetBtn.textContent = active ? 'Click Base/Tower...' : 'Pick on Map';
}

function renderPriorityList(insp) {
  tdPriorityList.innerHTML = '';
  const list = insp.priorityList || [];
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'priority-row';
    empty.textContent = 'Fallback: Nearest Base';
    tdPriorityList.appendChild(empty);
  } else {
    list.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'priority-row';

      const name = document.createElement('span');
      name.textContent = `${idx + 1}. ${item.label}`;
      row.appendChild(name);

      const btns = document.createElement('div');
      btns.className = 'priority-row-btns';
      const mkBtn = (txt, act) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mini-btn';
        b.textContent = txt;
        b.dataset.prioAct = act;
        b.dataset.prioIdx = String(idx);
        return b;
      };
      btns.appendChild(mkBtn('▲', 'up'));
      btns.appendChild(mkBtn('▼', 'down'));
      btns.appendChild(mkBtn('×', 'del'));
      row.appendChild(btns);
      tdPriorityList.appendChild(row);
    });
  }

  const prevVal = tdPrioritySelect.value;
  tdPrioritySelect.innerHTML = '';
  for (const opt of insp.availableTargets || []) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    tdPrioritySelect.appendChild(o);
  }
  if ([...tdPrioritySelect.options].some((o) => o.value === prevVal)) {
    tdPrioritySelect.value = prevVal;
  }
}

function syncInspectorUI(insp) {
  if (!insp) return;
  lastInspector = insp;
  tdInspectorLabel.textContent = insp.label;
  tdInspectorBar.classList.toggle('editing', insp.mode !== 'defaults');
  tdInspectorBtns.hidden = insp.mode === 'defaults';
  tdDeleteBtn.hidden = !insp.canDelete;

  const isDefaults = insp.mode === 'defaults';
  const isTower = insp.mode === 'tower';
  const isSensor = insp.mode === 'sensor';
  const isFlyer = insp.mode === 'flyer';
  const isJammer = insp.mode === 'jammer';
  const isBase = insp.mode === 'base';

  tdDefaultCatChips.hidden = !isDefaults;
  tdSecDefender.hidden = isDefaults ? defaultUnitTab !== 'tower' : !isTower;
  tdSecSensor.hidden = isDefaults ? defaultUnitTab !== 'sensor' : !isSensor;
  tdSecAttacker.hidden = isDefaults ? defaultUnitTab !== 'flyer' : !isFlyer;
  tdSecEwBase.hidden = isDefaults ? defaultUnitTab !== 'ewbase' : !(isJammer || isBase);

  tdGroupJammerRange.hidden = isBase;
  tdGroupJammerPower.hidden = isBase;
  tdGroupBaseHp.hidden = isJammer;

  tdGroupPreset.hidden = !isDefaults;
  tdPriorityPanel.hidden = !isFlyer;
  if (!isFlyer && pickPriorityMode) setPickPriorityMode(false);
  if (isFlyer) renderPriorityList(insp);

  if (insp.weaponType !== undefined) {
    document.querySelectorAll('#td-weapon-chips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.weapon === insp.weaponType);
    });
    const isLaser = insp.weaponType === 'laser';
    const isMissile = insp.weaponType === 'missile';
    tdGroupDwell.hidden = !isLaser;
    tdGroupRate.hidden = isLaser;
    tdGroupMissilePk.hidden = !isMissile;
    tdGroupMissileBlast.hidden = !isMissile;
  }

  if (insp.sensorType !== undefined) {
    document.querySelectorAll('#td-def-sensor-chips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.dsensor === insp.sensorType);
    });
    tdGroupDefSrange.hidden = insp.sensorType === 'none';
  }
  if (insp.c2Receive !== undefined) {
    document.getElementById('ctrl-td-c2recv').checked = !!insp.c2Receive;
  }

  if (insp.targetRule) {
    document.querySelectorAll('#td-target-rule-chips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.trule === insp.targetRule);
    });
  }

  if (insp.sensorUnitType !== undefined) {
    document.querySelectorAll('#td-sensor-type-chips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.stype === insp.sensorUnitType);
    });
  }
  if (insp.sensorC2 !== undefined) {
    document.getElementById('ctrl-td-sc2').checked = !!insp.sensorC2;
  }
  if (insp.detectSummary !== undefined) {
    tdSensorLiveEl.textContent = `Detecting: ${insp.detectSummary}`;
  }
  if (insp.detectedByText !== undefined) {
    tdFlyerDetectedByEl.textContent = `Detected By: ${insp.detectedByText}`;
  }

  if (insp.priorityPreset) {
    document.querySelectorAll('#td-preset-chips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.preset === insp.priorityPreset);
    });
  }

  if (insp.resWeapon) {
    document.querySelectorAll('#td-res-weapon-chips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.resw === insp.resWeapon);
    });
  }

  if (insp.weaponRange !== undefined) syncDistCtrl('weaponRange', insp.weaponRange);
  if (insp.sensorRange !== undefined) syncDistCtrl('sensorRange', insp.sensorRange);
  if (insp.sensorUnitRange !== undefined) syncDistCtrl('sensorUnitRange', insp.sensorUnitRange);
  if (insp.detectRadar !== undefined) syncDistCtrl('detectRadar', insp.detectRadar);
  if (insp.detectEoir !== undefined) syncDistCtrl('detectEoir', insp.detectEoir);
  if (insp.detectRf !== undefined) syncDistCtrl('detectRf', insp.detectRf);
  if (insp.detectAcoustic !== undefined) syncDistCtrl('detectAcoustic', insp.detectAcoustic);

  if (insp.slewRate !== undefined) {
    document.getElementById('ctrl-td-slew').value = String(insp.slewRate);
    document.getElementById('val-td-slew').textContent = `${insp.slewRate}°/s`;
  }
  if (insp.laserDwell !== undefined) {
    document.getElementById('ctrl-td-dwell').value = String(insp.laserDwell);
    document.getElementById('val-td-dwell').textContent = `${insp.laserDwell} s`;
  }
  if (insp.fireRate !== undefined) {
    document.getElementById('ctrl-td-rate').value = String(insp.fireRate);
    document.getElementById('val-td-rate').textContent = String(insp.fireRate);
  }
  if (insp.missilePk !== undefined) {
    document.getElementById('ctrl-td-pk').value = String(insp.missilePk);
    document.getElementById('val-td-pk').textContent = `${insp.missilePk}%`;
  }
  if (insp.missileBlast !== undefined) {
    document.getElementById('ctrl-td-blast').value = String(insp.missileBlast);
    document.getElementById('val-td-blast').textContent = `${insp.missileBlast} m`;
  }

  if (insp.gpsGuided !== undefined) {
    document.getElementById('ctrl-td-gps').checked = !!insp.gpsGuided;
  }
  if (insp.enemySpeed !== undefined) {
    document.getElementById('ctrl-td-speed').value = String(insp.enemySpeed);
    document.getElementById('val-td-speed').textContent = `${insp.enemySpeed} m/s (${Math.round(insp.enemySpeed * 2.23694)} mph)`;
  }
  if (insp.altitude !== undefined) {
    document.getElementById('ctrl-td-alt').value = String(insp.altitude);
    document.getElementById('val-td-alt').textContent = `${insp.altitude} m (~${Math.round(insp.altitude * 3.28)} ft)`;
  }
  if (insp.flyerHp !== undefined) {
    document.getElementById('ctrl-td-fhp').value = String(insp.flyerHp);
    document.getElementById('val-td-fhp').textContent = String(insp.flyerHp);
  }
  if (insp.resClose !== undefined) {
    document.getElementById('ctrl-td-resclose').value = String(insp.resClose);
    document.getElementById('val-td-resclose').textContent = `${insp.resClose}%`;
  }
  if (insp.resFar !== undefined) {
    document.getElementById('ctrl-td-resfar').value = String(insp.resFar);
    document.getElementById('val-td-resfar').textContent = `${insp.resFar}%`;
  }
  if (insp.resSplitRange !== undefined) {
    document.getElementById('ctrl-td-ressplit').value = String(insp.resSplitRange);
    document.getElementById('val-td-ressplit').textContent = `${insp.resSplitRange} m`;
  }

  if (insp.jammerRange !== undefined) {
    document.getElementById('ctrl-td-jrange').value = String(insp.jammerRange);
    document.getElementById('val-td-jrange').textContent = `${insp.jammerRange} m`;
  }
  if (insp.jammerPower !== undefined) {
    document.getElementById('ctrl-td-jpower').value = String(insp.jammerPower);
    document.getElementById('val-td-jpower').textContent = `${insp.jammerPower}%`;
  }
  if (insp.baseHp !== undefined) {
    document.getElementById('ctrl-td-bhp').value = String(insp.baseHp);
    document.getElementById('val-td-bhp').textContent = String(insp.baseHp);
  }
}

towerSim.setHudListener(({ running, simSpeed, bases, towers, sensors, jammers, flyers, kills, breaches, arenaMeters, cellMeters, rulerMeters, gis, inspector, statusText }) => {
  if (bases !== undefined) tdBasesEl.textContent = String(bases);
  tdTowersEl.textContent = String(towers);
  if (sensors !== undefined) tdSensorsEl.textContent = String(sensors);
  if (jammers !== undefined) tdJammersEl.textContent = String(jammers);
  tdFlyersEl.textContent = String(flyers);
  tdKillsEl.textContent = String(kills);
  tdBreachEl.textContent = String(breaches);
  if (simSpeed !== undefined) {
    document.querySelectorAll('#td-simspeed-chips .chip').forEach((c) => {
      c.classList.toggle('active', parseFloat(c.dataset.simspeed) === simSpeed);
    });
  }
  if (arenaMeters) {
    const miles = (arenaMeters / 1609).toFixed(2);
    tdArenaSizeEl.textContent = `${arenaMeters}m (${miles} mi)`;
    const scaleEl = document.getElementById('ctrl-td-scale');
    const scaleLabel = document.getElementById('val-td-scale');
    if (scaleEl && scaleLabel) {
      scaleEl.value = String(arenaMeters);
      scaleLabel.textContent = `${arenaMeters.toLocaleString()} m (${(arenaMeters / 1609).toFixed(1)} mi)`;
    }
  }
  if (cellMeters && rulerMeters) {
    tdScaleLegendEl.innerHTML = `Gold ruler: <strong>${rulerMeters}m</strong> • 1 cell: <strong>${cellMeters}m</strong>`;
  }
  if (gis) {
    document.getElementById('td-gis-label').textContent = `GIS: ${gis.label} (${gis.buildings} bldgs, ${gis.roads} rds)`;
    document.getElementById('ctrl-td-gis').checked = gis.enabled;
    document.getElementById('ctrl-td-los').checked = gis.blockLos;
  }
  syncInspectorUI(inspector);
  tdStatusEl.textContent = statusText;
  tdPlayBtn.textContent = running ? '⏸ Pause' : '▶ Play';
  tdPlayBtn.classList.toggle('active', running);
});

function rebuildHeroMesh() {
  if (heroObject) {
    modelerGroup.remove(heroObject);
    heroObject.geometry.dispose();
    heroObject.material.dispose();
    heroObject = null;
  }

  const geom = buildGeometry(state.shape, state.detail);
  const mat = buildMaterial(state.matKind, {
    color: state.color,
    metalness: state.metalness,
    roughness: state.roughness,
    wireframe: state.wireframe,
    doubleSided: state.shape === 'terrain'
  });

  if (state.matKind === 'points') {
    heroObject = new THREE.Points(geom, mat);
  } else {
    heroObject = new THREE.Mesh(geom, mat);
    heroObject.castShadow = true;
    heroObject.receiveShadow = true;
  }

  heroObject.name = `Hero_${state.shape}`;
  heroObject.position.y = 0.15;
  heroObject.userData.pulse = 0;
  modelerGroup.add(heroObject);
}

function rebuildSwarm() {
  if (swarmData) {
    scene.remove(swarmData.group);
    swarmData.instanced.geometry.dispose();
    swarmData.instanced.material.dispose();
    swarmData.stars.geometry.dispose();
    swarmData.stars.material.dispose();
    swarmData = null;
  }

  swarmData = createSwarmGroup(state.instanceCount, state.starCount);
  swarmData.group.visible = state.mode === 'swarm';
  scene.add(swarmData.group);
}

function applyLightingSettings() {
  scene.environment = state.ibl ? roomEnvTex : null;
  sunLight.intensity = state.sunIntensity;
  sunLight.castShadow = state.shadows;
  renderer.shadowMap.enabled = state.shadows;
  orbitLightRig.visible = state.orbitLights && state.mode !== 'shader';
  bloomPass.strength = state.bloomStrength;
  scene.background.set(state.bgColor);
  scene.fog.color.set(state.bgColor);
}

let prevMode = 'modeler';
function syncModeVisibility() {
  const isModelOrLight = state.mode === 'modeler' || state.mode === 'lighting';
  const isGames = state.mode === 'games';
  const isTower = state.mode === 'tower';
  modelerGroup.visible = isModelOrLight;
  stageGroup.visible = isModelOrLight;
  if (swarmData) swarmData.group.visible = state.mode === 'swarm';
  shaderData.mesh.visible = state.mode === 'shader';
  orbitLightRig.visible = state.orbitLights && state.mode !== 'shader' && !isGames && !isTower;

  controls.enabled = !isGames;
  gameManager.setVisible(isGames);
  towerSim.setVisible(isTower);
  tdMapKeyHud.hidden = !isTower;
  tdUnitWindow.hidden = !isTower;
  leftDockTitle.textContent = isTower ? 'Sim & Map Controls' : 'Lab Controls';

  if (isTower) {
    camera.near = 2.0;
    camera.far = 500000;
    camera.updateProjectionMatrix();
    scene.fog.density = 0;
    controls.minDistance = 4;
    controls.maxDistance = 120000;
    controls.zoomSpeed = 1.6;
    controls.mouseButtons.MIDDLE = null;
    const view = towerSim.getDefaultCameraView();
    camera.position.copy(view.pos);
    controls.target.copy(view.target);
    controls.update();
  } else {
    camera.near = 0.1;
    camera.far = 100;
    camera.updateProjectionMatrix();
    scene.fog.density = 0.038;
    controls.minDistance = 1.8;
    controls.maxDistance = 16;
    controls.zoomSpeed = 1.0;
    controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
    if ((prevMode === 'games' || prevMode === 'tower') && !isGames) {
      camera.position.set(0, 2.2, 5.4);
      controls.target.set(0, 0.2, 0);
      controls.update();
    }
  }
  prevMode = state.mode;
}

// Toast helper
let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('visible');
  }, 2800);
}

// Raycaster (tap / click without dragging to inspect 3D objects)
const raycaster = new THREE.Raycaster();
const pointerDownPos = new THREE.Vector2();
const pointerNDC = new THREE.Vector2();

canvas.addEventListener('mousedown', (e) => {
  if (state.mode === 'tower' && e.button === 1) e.preventDefault();
});
canvas.addEventListener('auxclick', (e) => {
  if (state.mode === 'tower' && e.button === 1) e.preventDefault();
});

canvas.addEventListener('pointerdown', (e) => {
  pointerDownPos.set(e.clientX, e.clientY);
  if (state.mode === 'games') {
    gameManager.handleCanvasTap(e.clientX, e.clientY, canvas.getBoundingClientRect());
    return;
  }
  if (state.mode === 'tower' && (e.button === 1 || (measureToolActive && e.button === 0))) {
    e.preventDefault();
    controls.enabled = false;
    towerSim.startMeasure(e.clientX, e.clientY, canvas.getBoundingClientRect());
    return;
  }
  if (state.mode === 'tower' && !armedPlaceKind && !pickPriorityMode) {
    const grabbed = towerSim.onPointerDown(e.clientX, e.clientY, canvas.getBoundingClientRect());
    if (grabbed) {
      controls.enabled = false;
    }
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (state.mode === 'games') return;
  if (state.mode === 'tower') {
    if (towerSim.isMeasuring()) {
      towerSim.endMeasure();
      controls.enabled = true;
      return;
    }
    if (towerSim.isDraggingExisting()) {
      towerSim.endDragExisting();
      controls.enabled = true;
      return;
    }
    const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    if (moved > 7) return;
    if (pickPriorityMode) {
      towerSim.pickPriorityTargetAt(e.clientX, e.clientY, canvas.getBoundingClientRect());
      setPickPriorityMode(false);
    } else if (armedPlaceKind) {
      towerSim.dropUnit(armedPlaceKind, e.clientX, e.clientY, canvas.getBoundingClientRect());
    } else {
      towerSim.clearSelection();
    }
    return;
  }

  const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  if (moved > 7) return; // Ignore orbit drag gestures

  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointerNDC, camera);

  const targets = [];
  if (state.mode === 'modeler' || state.mode === 'lighting') {
    if (heroObject) targets.push(heroObject);
    targets.push(...satellites, floor);
  } else if (state.mode === 'shader') {
    targets.push(shaderData.mesh);
  } else if (state.mode === 'swarm' && swarmData) {
    targets.push(swarmData.instanced);
  }

  const hits = raycaster.intersectObjects(targets, false);
  if (hits.length === 0) return;

  const hit = hits[0];
  const obj = hit.object;
  if (obj.userData && typeof obj.userData.pulse === 'number') {
    obj.userData.pulse = 1.0;
  }

  const normalStr = hit.face
    ? ` • normal (${hit.face.normal.x.toFixed(2)}, ${hit.face.normal.y.toFixed(2)}, ${hit.face.normal.z.toFixed(2)})`
    : '';
  const extra = hit.instanceId !== undefined ? ` #${hit.instanceId}` : '';
  showToast(`Raycast hit: ${obj.name}${extra} @ ${hit.distance.toFixed(2)}m${normalStr}`);
});

// Export current 3D model as binary .GLB offline
async function exportCurrentGLB() {
  const exporter = new GLTFExporter();
  let exportTarget = modelerGroup;
  let tempMesh = null;

  if (state.mode === 'swarm' && swarmData) {
    exportTarget = swarmData.group;
  } else if (state.mode === 'shader') {
    tempMesh = new THREE.Mesh(
      shaderData.mesh.geometry,
      new THREE.MeshStandardMaterial({ color: state.color, metalness: 0.4, roughness: 0.25 })
    );
    tempMesh.name = 'ShaderOrbExport';
    exportTarget = tempMesh;
  }

  try {
    const buffer = await exporter.parseAsync(exportTarget, { binary: true });
    const blob = new Blob([buffer], { type: 'model/gltf-binary' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `threejs-lab-${state.mode}.glb`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported threejs-lab-${state.mode}.glb offline!`);
  } catch (err) {
    showToast(`GLB export failed: ${err.message}`);
  } finally {
    if (tempMesh) tempMesh.material.dispose();
  }
}

// UI Binding Helpers
function wireChipGroup(containerId, attr, onSelect) {
  const container = document.getElementById(containerId);
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-' + attr + ']');
    if (!btn) return;
    container.querySelectorAll('.chip, .swatch').forEach((el) => el.classList.remove('active'));
    btn.classList.add('active');
    onSelect(btn.dataset[attr]);
  });
}

// Mode tabs
document.querySelectorAll('.tab-btn').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((t) => {
      t.classList.remove('active');
      t.setAttribute('aria-selected', 'false');
    });
    tab.classList.add('active');
    tab.setAttribute('aria-selected', 'true');

    state.mode = tab.dataset.mode;
    if (state.mode !== 'tower') {
      draggingKind = null;
      setArmedKind(null);
      setPickPriorityMode(false);
      setMeasureTool(false);
    }
    document.querySelectorAll('.lab-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.pane === state.mode);
    });
    syncModeVisibility();
  });
});

// Collapse docks
const dock = document.getElementById('control-dock');
const collapseBtn = document.getElementById('btn-collapse');
collapseBtn.addEventListener('click', () => {
  const collapsed = dock.classList.toggle('collapsed');
  collapseBtn.textContent = collapsed ? '▴' : '▾';
  collapseBtn.setAttribute('aria-expanded', String(!collapsed));
});

tdCollapseUnitBtn.addEventListener('click', () => {
  const collapsed = tdUnitWindow.classList.toggle('collapsed');
  tdCollapseUnitBtn.textContent = collapsed ? '▴' : '▾';
  tdCollapseUnitBtn.setAttribute('aria-expanded', String(!collapsed));
});

// Top HUD buttons
document.getElementById('btn-reset-cam').addEventListener('click', () => {
  if (state.mode === 'tower') {
    const view = towerSim.getDefaultCameraView();
    camera.position.copy(view.pos);
    controls.target.copy(view.target);
  } else {
    camera.position.set(0, 2.2, 5.4);
    controls.target.set(0, 0.2, 0);
  }
  controls.update();
  showToast('Camera reset');
});

const pauseBtn = document.getElementById('btn-pause');
pauseBtn.addEventListener('click', () => {
  state.paused = !state.paused;
  pauseBtn.textContent = state.paused ? 'Resume' : 'Pause';
  pauseBtn.classList.toggle('active', state.paused);
});

document.getElementById('btn-export-glb').addEventListener('click', exportCurrentGLB);

const guideModal = document.getElementById('guide-modal');
document.getElementById('btn-guide').addEventListener('click', () => {
  guideModal.hidden = false;
});
document.getElementById('btn-close-guide').addEventListener('click', () => {
  guideModal.hidden = true;
});
guideModal.addEventListener('click', (e) => {
  if (e.target === guideModal) guideModal.hidden = true;
});

// Modeler controls
wireChipGroup('shape-chips', 'shape', (val) => {
  state.shape = val;
  rebuildHeroMesh();
});
wireChipGroup('material-chips', 'mat', (val) => {
  state.matKind = val;
  rebuildHeroMesh();
});
wireChipGroup('color-swatches', 'color', (val) => {
  state.color = val;
  rebuildHeroMesh();
});

function bindRange(id, valId, onChange) {
  const input = document.getElementById(id);
  const out = document.getElementById(valId);
  input.addEventListener('input', () => {
    out.textContent = input.value;
    onChange(parseFloat(input.value));
  });
}

bindRange('ctrl-detail', 'val-detail', (v) => {
  state.detail = v;
  rebuildHeroMesh();
});
bindRange('ctrl-metal', 'val-metal', (v) => {
  state.metalness = v;
  if (heroObject && heroObject.material && 'metalness' in heroObject.material) {
    heroObject.material.metalness = v;
  }
});
bindRange('ctrl-rough', 'val-rough', (v) => {
  state.roughness = v;
  if (heroObject && heroObject.material && 'roughness' in heroObject.material) {
    heroObject.material.roughness = v;
  }
});

document.getElementById('ctrl-wireframe').addEventListener('change', (e) => {
  state.wireframe = e.target.checked;
  if (heroObject && heroObject.material && 'wireframe' in heroObject.material) {
    heroObject.material.wireframe = state.wireframe;
  }
});
document.getElementById('ctrl-spin').addEventListener('change', (e) => {
  state.autoSpin = e.target.checked;
});

// Lighting & Bloom controls
document.getElementById('ctrl-ibl').addEventListener('change', (e) => {
  state.ibl = e.target.checked;
  applyLightingSettings();
});
document.getElementById('ctrl-shadows').addEventListener('change', (e) => {
  state.shadows = e.target.checked;
  applyLightingSettings();
});
document.getElementById('ctrl-orbit-lights').addEventListener('change', (e) => {
  state.orbitLights = e.target.checked;
  applyLightingSettings();
});
document.getElementById('ctrl-bloom').addEventListener('change', (e) => {
  state.bloom = e.target.checked;
});
bindRange('ctrl-bloom-strength', 'val-bloom', (v) => {
  state.bloomStrength = v;
  bloomPass.strength = v;
});
bindRange('ctrl-sun', 'val-sun', (v) => {
  state.sunIntensity = v;
  sunLight.intensity = v;
});
wireChipGroup('bg-chips', 'bg', (val) => {
  state.bgColor = val;
  applyLightingSettings();
});

// Swarm controls
bindRange('ctrl-instances', 'val-instances', (v) => {
  state.instanceCount = v;
  rebuildSwarm();
});
bindRange('ctrl-stars', 'val-stars', (v) => {
  state.starCount = v;
  rebuildSwarm();
});
bindRange('ctrl-swarm-speed', 'val-swarm-speed', (v) => {
  state.swarmSpeed = v;
});
bindRange('ctrl-swarm-wave', 'val-swarm-wave', (v) => {
  state.swarmWave = v;
});

// Shader controls
wireChipGroup('shader-chips', 'shader', (val) => {
  const map = { plasma: 0, ripple: 1, cyber: 2 };
  state.shaderMode = map[val] ?? 0;
  shaderData.uniforms.uMode.value = state.shaderMode;
});

// Mini-Games controls
wireChipGroup('game-chips', 'game', (val) => {
  gameManager.selectGame(val);
});
document.getElementById('btn-game-restart').addEventListener('click', () => {
  gameManager.restart();
});

const keyDirMap = {
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down'
};
window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;

  if (state.mode === 'games') {
    const dir = keyDirMap[e.code];
    if (dir) {
      e.preventDefault();
      gameManager.setInput(dir, true);
    }
    return;
  }

  if (state.mode === 'tower' && !e.repeat) {
    if (e.code === 'KeyA' || e.code === 'KeyD' || e.code === 'KeyB' || e.code === 'KeyJ' || e.code === 'KeyS') {
      const kind = e.code === 'KeyA' ? 'flyer' : e.code === 'KeyB' ? 'base' : e.code === 'KeyJ' ? 'jammer' : e.code === 'KeyS' ? 'sensor' : 'tower';
      const elUnder = document.elementFromPoint(lastPointerPos.x, lastPointerPos.y);
      if (elUnder === canvas) {
        towerSim.dropUnit(kind, lastPointerPos.x, lastPointerPos.y, canvas.getBoundingClientRect());
      } else {
        const keyLabel = e.code === 'KeyA' ? 'A' : e.code === 'KeyB' ? 'B' : e.code === 'KeyJ' ? 'J' : e.code === 'KeyS' ? 'S' : 'D';
        showToast(`Move mouse over the 3D arena and press ${keyLabel}`);
      }
    } else if (e.code === 'KeyC') {
      const elUnder = document.elementFromPoint(lastPointerPos.x, lastPointerPos.y);
      const copied = elUnder === canvas
        ? towerSim.duplicateSelected(lastPointerPos.x, lastPointerPos.y, canvas.getBoundingClientRect())
        : towerSim.duplicateSelected();
      if (!copied) showToast('Select a Defender, Sensor, Jammer, Attacker, or Base first to copy with C');
    } else if (e.code === 'Space') {
      e.preventDefault();
      towerSim.togglePlay();
    } else if (e.code === 'Delete' || e.code === 'Backspace') {
      towerSim.deleteSelected();
    } else if (e.code === 'Escape') {
      towerSim.clearMeasure();
      setMeasureTool(false);
    }
  }
});
window.addEventListener('keyup', (e) => {
  const dir = keyDirMap[e.code];
  if (dir) gameManager.setInput(dir, false);
});

document.getElementById('game-dpad').addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('button[data-dir]');
  if (!btn) return;
  e.preventDefault();
  gameManager.setInput(btn.dataset.dir, true);
});
window.addEventListener('pointerup', () => {
  ['left', 'right', 'up', 'down'].forEach((d) => gameManager.setInput(d, false));
});

// Tower Defense drag-and-drop & controls
let draggingKind = null;
let armedPlaceKind = null;
let measureToolActive = false;
let dragStartPos = { x: 0, y: 0 };
let lastPointerPos = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
const dragTowerBtn = document.getElementById('btn-td-drag-tower');
const dragSensorBtn = document.getElementById('btn-td-drag-sensor');
const dragFlyerBtn = document.getElementById('btn-td-drag-flyer');
const dragJammerBtn = document.getElementById('btn-td-drag-jammer');
const dragBaseBtn = document.getElementById('btn-td-drag-base');
const tdMeasureBtn = document.getElementById('btn-td-measure');

const DIST_MIN_NZ = 10;
const DIST_MAX_M = 160934; // 100.00 miles
const distControllers = {};

function metersToLogSlider(m, allowZero) {
  if (allowZero && m <= 0) return 0;
  const clamped = Math.max(DIST_MIN_NZ, Math.min(DIST_MAX_M, m));
  const t = Math.log(clamped / DIST_MIN_NZ) / Math.log(DIST_MAX_M / DIST_MIN_NZ);
  return allowZero ? Math.round(1 + t * 999) : Math.round(t * 1000);
}

function logSliderToMeters(pos, allowZero) {
  if (allowZero && pos <= 0) return 0;
  if (pos >= 999) return DIST_MAX_M;
  const t = allowZero ? (pos - 1) / 999 : pos / 1000;
  const raw = DIST_MIN_NZ * Math.pow(DIST_MAX_M / DIST_MIN_NZ, Math.max(0, Math.min(1, t)));
  if (raw < 100) return Math.round(raw / 5) * 5;
  if (raw < 1000) return Math.round(raw / 10) * 10;
  if (raw < 10000) return Math.round(raw / 50) * 50;
  if (raw < 50000) return Math.round(raw / 250) * 250;
  return Math.round(raw / 500) * 500;
}

function formatDistanceValue(m) {
  if (m <= 0) return '0 m (Immune)';
  if (m >= 1000) return `${Math.round(m).toLocaleString()} m (${(m / 1609.344).toFixed(2)} mi)`;
  return `${Math.round(m)} m (~${Math.round(m * 3.28084)} ft)`;
}

function syncDistCtrl(key, meters) {
  const ctrl = distControllers[key];
  if (!ctrl) return;
  ctrl.currentMeters = meters;
  ctrl.slider.value = String(metersToLogSlider(meters, ctrl.allowZero));
  ctrl.valEl.textContent = formatDistanceValue(meters);
  if (document.activeElement !== ctrl.numEl) {
    const unit = ctrl.unitBtn.dataset.unit || 'm';
    ctrl.numEl.value = unit === 'mi' ? String(+(meters / 1609.344).toFixed(2)) : String(Math.round(meters));
  }
}

function registerDistControl({ key, sliderId, numId, unitId, valId, allowZero = true }) {
  const slider = document.getElementById(sliderId);
  const numEl = document.getElementById(numId);
  const unitBtn = document.getElementById(unitId);
  const valEl = document.getElementById(valId);
  const ctrl = { key, slider, numEl, unitBtn, valEl, allowZero, currentMeters: 0 };
  distControllers[key] = ctrl;

  slider.addEventListener('input', () => {
    const meters = logSliderToMeters(parseInt(slider.value, 10), allowZero);
    towerSim.setSetting(key, meters);
  });

  numEl.addEventListener('input', () => {
    const raw = parseFloat(numEl.value);
    if (Number.isNaN(raw)) return;
    const unit = unitBtn.dataset.unit || 'm';
    const m = Math.max(allowZero ? 0 : DIST_MIN_NZ, Math.min(DIST_MAX_M, Math.round(unit === 'mi' ? raw * 1609.344 : raw)));
    towerSim.setSetting(key, m);
  });

  unitBtn.addEventListener('click', () => {
    const nextUnit = unitBtn.dataset.unit === 'mi' ? 'm' : 'mi';
    unitBtn.dataset.unit = nextUnit;
    unitBtn.textContent = nextUnit;
    numEl.value = nextUnit === 'mi'
      ? String(+(ctrl.currentMeters / 1609.344).toFixed(2))
      : String(Math.round(ctrl.currentMeters));
  });
}

function setMeasureTool(active) {
  measureToolActive = active;
  tdMeasureBtn.classList.toggle('active', active);
}
tdMeasureBtn.addEventListener('click', () => {
  setMeasureTool(!measureToolActive);
  if (measureToolActive) {
    setArmedKind(null);
    showToast('Measure tool active — drag anywhere on map (or Middle-Mouse anytime)');
  }
});

wireChipGroup('td-default-cat-chips', 'ucat', (val) => {
  defaultUnitTab = val;
  if (lastInspector) syncInspectorUI(lastInspector);
});
wireChipGroup('td-simspeed-chips', 'simspeed', (val) => {
  towerSim.setSetting('simSpeed', parseFloat(val));
});
wireChipGroup('td-weapon-chips', 'weapon', (val) => {
  towerSim.setSetting('weaponType', val);
});
wireChipGroup('td-def-sensor-chips', 'dsensor', (val) => {
  towerSim.setSetting('sensorType', val);
});
wireChipGroup('td-sensor-type-chips', 'stype', (val) => {
  towerSim.setSetting('sensorUnitType', val);
});
wireChipGroup('td-target-rule-chips', 'trule', (val) => {
  towerSim.setSetting('targetRule', val);
});
wireChipGroup('td-res-weapon-chips', 'resw', (val) => {
  towerSim.setSetting('resWeapon', val);
});
wireChipGroup('td-preset-chips', 'preset', (val) => {
  towerSim.setSetting('priorityPreset', val);
});

function setArmedKind(kind) {
  armedPlaceKind = kind;
  dragTowerBtn.classList.toggle('active', kind === 'tower');
  dragSensorBtn.classList.toggle('active', kind === 'sensor');
  dragFlyerBtn.classList.toggle('active', kind === 'flyer');
  dragJammerBtn.classList.toggle('active', kind === 'jammer');
  dragBaseBtn.classList.toggle('active', kind === 'base');
}

document.querySelectorAll('[data-td-drag]').forEach((btn) => {
  btn.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'tower') return;
    e.preventDefault();
    draggingKind = btn.dataset.tdDrag;
    dragStartPos = { x: e.clientX, y: e.clientY };
    controls.enabled = false;
  });
});

window.addEventListener('pointermove', (e) => {
  lastPointerPos = { x: e.clientX, y: e.clientY };
  if (state.mode !== 'tower') return;
  if (towerSim.isMeasuring()) {
    towerSim.updateMeasure(e.clientX, e.clientY, canvas.getBoundingClientRect());
    return;
  }
  if (towerSim.isDraggingExisting()) {
    towerSim.dragExisting(e.clientX, e.clientY, canvas.getBoundingClientRect());
    return;
  }
  const activeKind = draggingKind || armedPlaceKind;
  if (!activeKind) return;
  const elUnder = document.elementFromPoint(e.clientX, e.clientY);
  if (elUnder === canvas) {
    towerSim.updateGhost(activeKind, e.clientX, e.clientY, canvas.getBoundingClientRect());
  } else {
    towerSim.hideGhosts();
  }
});

window.addEventListener('pointerup', (e) => {
  if (state.mode === 'tower' && towerSim.isMeasuring()) {
    towerSim.endMeasure();
    controls.enabled = true;
  }
  if (state.mode === 'tower' && towerSim.isDraggingExisting()) {
    towerSim.endDragExisting();
    controls.enabled = true;
  }
  if (!draggingKind) return;
  const kind = draggingKind;
  draggingKind = null;
  if (state.mode === 'tower') {
    controls.enabled = true;
    const elUnder = document.elementFromPoint(e.clientX, e.clientY);
    const dist = Math.hypot(e.clientX - dragStartPos.x, e.clientY - dragStartPos.y);
    if (elUnder === canvas && dist > 12) {
      towerSim.dropUnit(kind, e.clientX, e.clientY, canvas.getBoundingClientRect());
      setArmedKind(null);
    } else if (dist <= 12) {
      setArmedKind(armedPlaceKind === kind ? null : kind);
    } else {
      towerSim.hideGhosts();
    }
  }
});

const scaleInput = document.getElementById('ctrl-td-scale');
const scaleOut = document.getElementById('val-td-scale');
scaleInput.addEventListener('input', () => {
  const m = parseFloat(scaleInput.value);
  const mi = (m / 1609).toFixed(1);
  scaleOut.textContent = `${m.toLocaleString()} m (${mi} mi)`;
  towerSim.setSetting('arenaMeters', m);
});

bindRange('ctrl-td-rate', 'val-td-rate', (v) => towerSim.setSetting('fireRate', v));

const slewInput = document.getElementById('ctrl-td-slew');
const slewOut = document.getElementById('val-td-slew');
slewInput.addEventListener('input', () => {
  const v = parseFloat(slewInput.value);
  slewOut.textContent = `${v}°/s`;
  towerSim.setSetting('slewRate', v);
});

const dwellInput = document.getElementById('ctrl-td-dwell');
const dwellOut = document.getElementById('val-td-dwell');
dwellInput.addEventListener('input', () => {
  const v = parseFloat(dwellInput.value);
  dwellOut.textContent = `${v} s`;
  towerSim.setSetting('laserDwell', v);
});

const pkInput = document.getElementById('ctrl-td-pk');
const pkOut = document.getElementById('val-td-pk');
pkInput.addEventListener('input', () => {
  const v = parseFloat(pkInput.value);
  pkOut.textContent = `${v}%`;
  towerSim.setSetting('missilePk', v);
});

const blastInput = document.getElementById('ctrl-td-blast');
const blastOut = document.getElementById('val-td-blast');
blastInput.addEventListener('input', () => {
  const v = parseFloat(blastInput.value);
  blastOut.textContent = `${v} m`;
  towerSim.setSetting('missileBlast', v);
});

document.getElementById('ctrl-td-gps').addEventListener('change', (e) => {
  towerSim.setSetting('gpsGuided', e.target.checked);
});

bindRange('ctrl-td-fhp', 'val-td-fhp', (v) => towerSim.setSetting('flyerHp', v));

const resCloseInput = document.getElementById('ctrl-td-resclose');
const resCloseOut = document.getElementById('val-td-resclose');
resCloseInput.addEventListener('input', () => {
  const v = parseFloat(resCloseInput.value);
  resCloseOut.textContent = `${v}%`;
  towerSim.setSetting('resClose', v);
});

const resFarInput = document.getElementById('ctrl-td-resfar');
const resFarOut = document.getElementById('val-td-resfar');
resFarInput.addEventListener('input', () => {
  const v = parseFloat(resFarInput.value);
  resFarOut.textContent = `${v}%`;
  towerSim.setSetting('resFar', v);
});

const resSplitInput = document.getElementById('ctrl-td-ressplit');
const resSplitOut = document.getElementById('val-td-ressplit');
resSplitInput.addEventListener('input', () => {
  const v = parseFloat(resSplitInput.value);
  resSplitOut.textContent = `${v} m`;
  towerSim.setSetting('resSplitRange', v);
});

const jRangeInput = document.getElementById('ctrl-td-jrange');
const jRangeOut = document.getElementById('val-td-jrange');
jRangeInput.addEventListener('input', () => {
  const v = parseFloat(jRangeInput.value);
  jRangeOut.textContent = `${v} m`;
  towerSim.setSetting('jammerRange', v);
});

const jPowerInput = document.getElementById('ctrl-td-jpower');
const jPowerOut = document.getElementById('val-td-jpower');
jPowerInput.addEventListener('input', () => {
  const v = parseFloat(jPowerInput.value);
  jPowerOut.textContent = `${v}%`;
  towerSim.setSetting('jammerPower', v);
});

bindRange('ctrl-td-bhp', 'val-td-bhp', (v) => towerSim.setSetting('baseHp', v));

document.getElementById('ctrl-td-c2recv').addEventListener('change', (e) => {
  towerSim.setSetting('c2Receive', e.target.checked);
});
document.getElementById('ctrl-td-sc2').addEventListener('change', (e) => {
  towerSim.setSetting('sensorC2', e.target.checked);
});

registerDistControl({ key: 'weaponRange', sliderId: 'ctrl-td-wrange', numId: 'num-td-wrange', unitId: 'unit-td-wrange', valId: 'val-td-wrange', allowZero: false });
registerDistControl({ key: 'sensorRange', sliderId: 'ctrl-td-srange', numId: 'num-td-srange', unitId: 'unit-td-srange', valId: 'val-td-srange', allowZero: true });
registerDistControl({ key: 'sensorUnitRange', sliderId: 'ctrl-td-surange', numId: 'num-td-surange', unitId: 'unit-td-surange', valId: 'val-td-surange', allowZero: true });
registerDistControl({ key: 'detectRadar', sliderId: 'ctrl-td-dradar', numId: 'num-td-dradar', unitId: 'unit-td-dradar', valId: 'val-td-dradar', allowZero: true });
registerDistControl({ key: 'detectEoir', sliderId: 'ctrl-td-deoir', numId: 'num-td-deoir', unitId: 'unit-td-deoir', valId: 'val-td-deoir', allowZero: true });
registerDistControl({ key: 'detectRf', sliderId: 'ctrl-td-drf', numId: 'num-td-drf', unitId: 'unit-td-drf', valId: 'val-td-drf', allowZero: true });
registerDistControl({ key: 'detectAcoustic', sliderId: 'ctrl-td-dacoustic', numId: 'num-td-dacoustic', unitId: 'unit-td-dacoustic', valId: 'val-td-dacoustic', allowZero: true });

const speedInput = document.getElementById('ctrl-td-speed');
const speedOut = document.getElementById('val-td-speed');
speedInput.addEventListener('input', () => {
  const v = parseFloat(speedInput.value);
  const mph = Math.round(v * 2.23694);
  speedOut.textContent = `${v} m/s (${mph} mph)`;
  towerSim.setSetting('enemySpeed', v);
});

const altInput = document.getElementById('ctrl-td-alt');
const altOut = document.getElementById('val-td-alt');
altInput.addEventListener('input', () => {
  const v = parseFloat(altInput.value);
  altOut.textContent = `${v} m (~${Math.round(v * 3.28)} ft)`;
  towerSim.setSetting('altitude', v);
});

tdPlayBtn.addEventListener('click', () => towerSim.togglePlay());
document.getElementById('btn-td-sample').addEventListener('click', () => towerSim.resetSample());
document.getElementById('btn-td-clear').addEventListener('click', () => towerSim.clearAll());
document.getElementById('btn-td-copy').addEventListener('click', () => towerSim.duplicateSelected());
document.getElementById('btn-td-deselect').addEventListener('click', () => towerSim.clearSelection());
document.getElementById('btn-td-delete').addEventListener('click', () => towerSim.deleteSelected());
tdPickTargetBtn.addEventListener('click', () => setPickPriorityMode(!pickPriorityMode));
document.getElementById('btn-td-add-target').addEventListener('click', () => {
  if (tdPrioritySelect.value) towerSim.addPriorityTarget(tdPrioritySelect.value);
});
tdPriorityList.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-prio-act]');
  if (!btn) return;
  const idx = Number(btn.dataset.prioIdx);
  const act = btn.dataset.prioAct;
  if (act === 'up') towerSim.movePriorityTarget(idx, -1);
  else if (act === 'down') towerSim.movePriorityTarget(idx, 1);
  else if (act === 'del') towerSim.removePriorityTarget(idx);
});
document.getElementById('ctrl-td-gis').addEventListener('change', (e) => {
  towerSim.setGisVisible(e.target.checked);
});
document.getElementById('ctrl-td-los').addEventListener('change', (e) => {
  towerSim.setBuildingsBlockSensors(e.target.checked);
});
document.getElementById('ctrl-td-geojson').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const gj = JSON.parse(text);
    towerSim.setGeoJson(gj, file.name);
  } catch (err) {
    showToast(`Invalid GeoJSON: ${err.message}`);
  }
  e.target.value = '';
});

// LocalStorage scenario save / recall
const SCENARIO_STORAGE_KEY = 'threejs-lab:tower-scenarios:v1';
const tdSaveNameInput = document.getElementById('td-save-name');
const tdSaveSelect = document.getElementById('td-save-select');

function readSavedScenarios() {
  try {
    const raw = localStorage.getItem(SCENARIO_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSavedScenarios(map) {
  try {
    localStorage.setItem(SCENARIO_STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    showToast('Could not write to localStorage');
    return false;
  }
}

function refreshSavedScenarioList(preferredName) {
  const map = readSavedScenarios();
  const names = Object.keys(map);
  const prev = preferredName || tdSaveSelect.value;
  tdSaveSelect.innerHTML = '';
  if (names.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No saved scenarios yet';
    tdSaveSelect.appendChild(opt);
    return;
  }
  for (const name of names) {
    const opt = document.createElement('option');
    opt.value = name;
    const item = map[name];
    const tCount = (item.towers || []).length;
    const fCount = (item.flyers || []).length;
    opt.textContent = `${name} (${tCount}T / ${fCount}F)`;
    tdSaveSelect.appendChild(opt);
  }
  if (names.includes(prev)) tdSaveSelect.value = prev;
}

document.getElementById('btn-td-save').addEventListener('click', () => {
  const map = readSavedScenarios();
  let name = tdSaveNameInput.value.trim();
  if (!name) {
    let n = Object.keys(map).length + 1;
    while (map[`Scenario ${n}`]) n++;
    name = `Scenario ${n}`;
  }
  map[name] = towerSim.exportScenario();
  if (writeSavedScenarios(map)) {
    tdSaveNameInput.value = '';
    refreshSavedScenarioList(name);
    showToast(`Saved "${name}" to local memory`);
  }
});

document.getElementById('btn-td-load').addEventListener('click', () => {
  const name = tdSaveSelect.value;
  if (!name) return;
  const map = readSavedScenarios();
  const snap = map[name];
  if (!snap) return;
  if (towerSim.importScenario(snap)) {
    showToast(`Recalled "${name}"`);
  }
});

document.getElementById('btn-td-del-save').addEventListener('click', () => {
  const name = tdSaveSelect.value;
  if (!name) return;
  const map = readSavedScenarios();
  delete map[name];
  if (writeSavedScenarios(map)) {
    refreshSavedScenarioList();
    showToast(`Deleted "${name}"`);
  }
});

refreshSavedScenarioList();
bindRange('ctrl-shader-amp', 'val-shader-amp', (v) => {
  state.shaderAmp = v;
  shaderData.uniforms.uAmp.value = v;
});
bindRange('ctrl-shader-freq', 'val-shader-freq', (v) => {
  state.shaderFreq = v;
  shaderData.uniforms.uFreq.value = v;
});
bindRange('ctrl-shader-speed', 'val-shader-speed', (v) => {
  state.shaderSpeed = v;
});

// Resize handler
window.addEventListener('resize', () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(getTargetPixelRatio());
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.setSize(w, h);
});

// Initialize scene objects
rebuildHeroMesh();
rebuildSwarm();
applyLightingSettings();
syncModeVisibility();

// Animation Loop & Live Stats
const clock = new THREE.Clock();
const dummy = new THREE.Object3D();
let simTime = 0;
let frameCounter = 0;
let fpsAccum = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!state.paused) {
    simTime += dt;
  }

  // Orbiting point lights
  pinkLight.position.set(Math.cos(simTime * 0.9) * 3.0, 1.1 + Math.sin(simTime * 1.4) * 0.5, Math.sin(simTime * 0.9) * 3.0);
  cyanLight.position.set(Math.cos(simTime * 0.9 + 2.1) * 3.0, 0.8 + Math.cos(simTime * 1.2) * 0.6, Math.sin(simTime * 0.9 + 2.1) * 3.0);
  goldLight.position.set(Math.cos(simTime * 0.9 + 4.2) * 2.6, 1.4, Math.sin(simTime * 0.9 + 4.2) * 2.6);

  // Modeler & Lighting animations
  if (heroObject && modelerGroup.visible) {
    if (state.autoSpin && !state.paused) {
      heroObject.rotation.y += dt * 0.45;
      heroObject.rotation.x = Math.sin(simTime * 0.4) * 0.12;
    }
    if (heroObject.userData.pulse > 0) {
      heroObject.userData.pulse = Math.max(0, heroObject.userData.pulse - dt * 2.5);
    }
    const pulseScale = 1 + Math.sin(heroObject.userData.pulse * Math.PI) * 0.16;
    heroObject.scale.setScalar(pulseScale);

    satellites.forEach((sat, idx) => {
      const a = simTime * 0.75 + (idx * Math.PI) / 2;
      sat.position.set(
        Math.cos(a) * 2.35,
        0.15 + Math.sin(simTime * 1.6 + idx) * 0.45,
        Math.sin(a) * 2.35
      );
      sat.rotation.y += dt * 1.1;
      if (sat.userData.pulse > 0) {
        sat.userData.pulse = Math.max(0, sat.userData.pulse - dt * 2.5);
      }
      sat.scale.setScalar(1 + Math.sin(sat.userData.pulse * Math.PI) * 0.5);
    });
  }

  // Swarm & Galaxy animations
  if (swarmData && swarmData.group.visible) {
    const inst = swarmData.instanced;
    const seeds = inst.userData.seeds;
    const count = inst.count;
    for (let i = 0; i < count; i++) {
      const baseAngle = seeds[i * 4];
      const radius = seeds[i * 4 + 1];
      const yOffset = seeds[i * 4 + 2];
      const scale = seeds[i * 4 + 3];
      const angle = baseAngle + simTime * state.swarmSpeed * (1.2 / (0.6 + radius * 0.35));
      const y = yOffset + Math.sin(simTime * 2.2 + radius * 1.5) * state.swarmWave;

      dummy.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
      dummy.rotation.set(simTime + i * 0.05, angle, 0);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    swarmData.stars.rotation.y = simTime * 0.08 * state.swarmSpeed;
  }

  // Shader Orb animation
  if (shaderData.mesh.visible) {
    shaderData.uniforms.uTime.value = simTime * state.shaderSpeed;
    shaderData.mesh.rotation.y = simTime * 0.25;
  }

  // Mini-Games & Tower Defense update
  if (state.mode === 'games' && !state.paused) {
    gameManager.update(dt);
  }
  if (state.mode === 'tower') {
    if (!state.paused) towerSim.update(dt);
    updateLiveZoomScaleBar();
  }

  if (controls.enabled) {
    controls.update();
  }

  if (state.bloom) {
    composer.render();
  } else {
    renderer.render(scene, camera);
  }

  // Update FPS / Draw Calls / Triangles HUD twice per second
  frameCounter++;
  fpsAccum += dt;
  if (fpsAccum >= 0.4) {
    const fps = Math.round(frameCounter / fpsAccum);
    statFps.textContent = String(fps);
    statCalls.textContent = String(renderer.info.render.calls);
    statTris.textContent = renderer.info.render.triangles.toLocaleString();
    frameCounter = 0;
    fpsAccum = 0;
  }
}

animate();

// Register offline Service Worker
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloadedForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloadedForUpdate) {
      reloadedForUpdate = true;
      window.location.reload();
    }
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        reg.update().catch(() => {});
        if (!offlineStatus.textContent.includes('Software')) {
          offlineStatus.textContent = 'Offline Cached • WebGL';
        }
      })
      .catch(() => {
        // Fine when opened without SW scope
      });
  });
}
