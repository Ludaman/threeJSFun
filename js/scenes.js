import * as THREE from '../vendor/three/three.module.js';

/**
 * Procedural geometry builders that showcase Three.js 3D modeling without external assets.
 */
export function buildGeometry(kind, detailLevel) {
  const seg = Math.max(1, Math.min(5, detailLevel));

  switch (kind) {
    case 'torusKnot': {
      const tubular = 48 + seg * 32;
      const radial = 10 + seg * 6;
      return new THREE.TorusKnotGeometry(0.95, 0.3, tubular, radial);
    }

    case 'crystal': {
      return new THREE.IcosahedronGeometry(1.3, seg - 1);
    }

    case 'lathe': {
      // Spin a 2D curve around Y to model a symmetrical chalice/vase
      const pts = [];
      const steps = 14 + seg * 4;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const y = (t - 0.5) * 2.5;
        const radius =
          0.32 +
          0.55 * Math.sin(t * Math.PI * 1.15) +
          0.18 * Math.cos(t * Math.PI * 3.0);
        pts.push(new THREE.Vector2(Math.max(0.12, radius), y));
      }
      const geom = new THREE.LatheGeometry(pts, 16 + seg * 12);
      geom.computeVertexNormals();
      return geom;
    }

    case 'extrude': {
      // Extrude a 2D 5-point star with beveled edges into 3D
      const shape = new THREE.Shape();
      const spikes = 5;
      const outerR = 1.35;
      const innerR = 0.58;
      for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      }
      shape.closePath();

      const geom = new THREE.ExtrudeGeometry(shape, {
        depth: 0.45,
        bevelEnabled: true,
        bevelThickness: 0.14,
        bevelSize: 0.1,
        bevelSegments: 1 + seg,
        curveSegments: 8 + seg * 4
      });
      geom.center();
      return geom;
    }

    case 'terrain': {
      // Subdivided plane deformed by two interfering waves
      const divisions = 18 + seg * 12;
      const geom = new THREE.PlaneGeometry(3.2, 3.2, divisions, divisions);
      geom.rotateX(-Math.PI / 2);
      const pos = geom.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const r = Math.hypot(x, z);
        const y =
          0.42 * Math.sin(x * 2.4) * Math.cos(z * 2.4) +
          0.25 * Math.cos(r * 4.2);
        pos.setY(i, y);
      }
      geom.computeVertexNormals();
      return geom;
    }

    case 'tube': {
      // Sweep a circular cross-section along a custom 3D sinusoidal loop
      const pts = [];
      const count = 48;
      for (let i = 0; i <= count; i++) {
        const t = (i / count) * Math.PI * 2;
        pts.push(
          new THREE.Vector3(
            Math.cos(t) * (1.1 + 0.3 * Math.cos(t * 3)),
            0.55 * Math.sin(t * 3),
            Math.sin(t) * (1.1 + 0.3 * Math.cos(t * 3))
          )
        );
      }
      const curve = new THREE.CatmullRomCurve3(pts, true);
      return new THREE.TubeGeometry(curve, 40 + seg * 24, 0.22, 8 + seg * 4, true);
    }

    default:
      return new THREE.BoxGeometry(1.5, 1.5, 1.5);
  }
}

/**
 * Create a Three.js material based on the selected material mode and sliders.
 */
export function buildMaterial(matKind, opts) {
  const { color, metalness, roughness, wireframe, doubleSided } = opts;
  const side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;
  const baseColor = new THREE.Color(color);

  switch (matKind) {
    case 'standard':
      return new THREE.MeshStandardMaterial({
        color: baseColor,
        metalness,
        roughness,
        wireframe,
        side
      });

    case 'physical':
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        metalness: Math.min(0.4, metalness),
        roughness: Math.max(0.05, roughness * 0.6),
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
        iridescence: 0.65,
        iridescenceIOR: 1.3,
        wireframe,
        side
      });

    case 'toon':
      return new THREE.MeshToonMaterial({
        color: baseColor,
        wireframe,
        side
      });

    case 'normal':
      return new THREE.MeshNormalMaterial({
        wireframe,
        side
      });

    case 'hologram':
      return new THREE.MeshBasicMaterial({
        color: baseColor,
        wireframe: true,
        transparent: true,
        opacity: 0.85,
        side
      });

    case 'points':
      return new THREE.PointsMaterial({
        color: baseColor,
        size: 0.06,
        sizeAttenuation: true
      });

    default:
      return new THREE.MeshStandardMaterial({ color: baseColor, side });
  }
}

/**
 * Build an InstancedMesh crystal ring + colored spiral Points galaxy for mobile GPU scaling demo.
 */
export function createSwarmGroup(instanceCount, starCount) {
  const group = new THREE.Group();
  group.name = 'SwarmGalaxyGroup';

  // 1. InstancedMesh: hundreds/thousands of crystals in 1 draw call
  const crystalGeom = new THREE.OctahedronGeometry(0.11, 0);
  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.55,
    roughness: 0.22
  });
  const instanced = new THREE.InstancedMesh(crystalGeom, crystalMat, instanceCount);
  instanced.name = 'InstancedCrystals';

  const seeds = new Float32Array(instanceCount * 4);
  const color = new THREE.Color();
  for (let i = 0; i < instanceCount; i++) {
    const angle = (i / instanceCount) * Math.PI * 10;
    const radius = 1.1 + (i / instanceCount) * 3.4;
    const yOffset = (Math.sin(i * 1.7) * 0.5);
    const scale = 0.65 + (i % 7) * 0.12;
    seeds[i * 4] = angle;
    seeds[i * 4 + 1] = radius;
    seeds[i * 4 + 2] = yOffset;
    seeds[i * 4 + 3] = scale;

    color.setHSL(0.52 + (i / instanceCount) * 0.35, 0.85, 0.62);
    instanced.setColorAt(i, color);
  }
  instanced.instanceColor.needsUpdate = true;
  instanced.userData.seeds = seeds;
  group.add(instanced);

  // 2. THREE.Points: spiral galaxy of vertex-colored particles
  const starGeom = new THREE.BufferGeometry();
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const innerColor = new THREE.Color('#38bdf8');
  const outerColor = new THREE.Color('#f472b6');
  const tempColor = new THREE.Color();

  const arms = 4;
  for (let i = 0; i < starCount; i++) {
    const i3 = i * 3;
    const r = Math.pow(Math.random(), 0.75) * 6.2;
    const branchAngle = ((i % arms) / arms) * Math.PI * 2;
    const spin = r * 0.85;
    const scatter = (Math.random() - 0.5) * 0.45 * (1 + r * 0.18);

    positions[i3] = Math.cos(branchAngle + spin) * r + scatter;
    positions[i3 + 1] = (Math.random() - 0.5) * 0.55 * (1 - r / 7.5);
    positions[i3 + 2] = Math.sin(branchAngle + spin) * r + (Math.random() - 0.5) * 0.45;

    tempColor.copy(innerColor).lerp(outerColor, r / 6.2);
    colors[i3] = tempColor.r;
    colors[i3 + 1] = tempColor.g;
    colors[i3 + 2] = tempColor.b;
  }

  starGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starGeom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const starMat = new THREE.PointsMaterial({
    size: 0.045,
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  const stars = new THREE.Points(starGeom, starMat);
  stars.name = 'GalaxyPoints';
  group.add(stars);

  return { group, instanced, stars };
}

/**
 * Custom GLSL ShaderMaterial with 3 procedural GPU modes (0=plasma, 1=ripple, 2=cyber).
 */
export function createCustomShaderMesh() {
  const geom = new THREE.IcosahedronGeometry(1.35, 24);
  const uniforms = {
    uTime: { value: 0 },
    uAmp: { value: 0.22 },
    uFreq: { value: 3.5 },
    uMode: { value: 0 }
  };

  const vertexShader = /* glsl */ `
    uniform float uTime;
    uniform float uAmp;
    uniform float uFreq;
    uniform float uMode;

    varying vec3 vNormal;
    varying vec3 vPos;
    varying vec3 vViewDir;
    varying float vWave;

    void main() {
      vec3 p = position;
      float wave = 0.0;

      if (uMode < 0.5) {
        // Plasma interference
        wave = sin(p.x * uFreq + uTime * 2.1)
             * cos(p.y * uFreq - uTime * 1.7)
             * sin(p.z * uFreq + uTime * 1.3);
      } else if (uMode < 1.5) {
        // Concentric spherical ripple
        float d = length(p.xy);
        wave = sin(d * uFreq * 2.0 - uTime * 3.2) * 0.65;
      } else {
        // Stepped cyber pulse
        wave = sin(p.y * uFreq * 2.5 + uTime * 2.6) * 0.45
             + cos(p.x * uFreq * 1.5 - uTime * 1.5) * 0.35;
      }

      vec3 displaced = p + normal * (wave * uAmp);
      vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);

      vWave = wave;
      vPos = displaced;
      vNormal = normalize(normalMatrix * normal);
      vViewDir = normalize(-mvPos.xyz);

      gl_Position = projectionMatrix * mvPos;
    }
  `;

  const fragmentShader = /* glsl */ `
    uniform float uTime;
    uniform float uFreq;
    uniform float uMode;

    varying vec3 vNormal;
    varying vec3 vPos;
    varying vec3 vViewDir;
    varying float vWave;

    void main() {
      float fresnel = pow(1.0 - max(dot(normalize(vNormal), normalize(vViewDir)), 0.0), 2.4);
      vec3 col = vec3(0.0);

      if (uMode < 0.5) {
        vec3 a = vec3(0.12, 0.65, 0.98);
        vec3 b = vec3(0.95, 0.35, 0.72);
        vec3 c = vec3(0.42, 0.32, 0.96);
        float mixVal = 0.5 + 0.5 * sin(vWave * 3.0 + uTime);
        col = mix(a, b, mixVal);
        col = mix(col, c, 0.35 * cos(vPos.y * 2.0 - uTime));
        col += vec3(0.65, 0.9, 1.0) * fresnel * 1.15;
      } else if (uMode < 1.5) {
        vec3 deep = vec3(0.05, 0.16, 0.42);
        vec3 crest = vec3(0.22, 0.92, 0.85);
        float t = clamp(vWave * 0.8 + 0.5, 0.0, 1.0);
        col = mix(deep, crest, t);
        col += vec3(0.5, 1.0, 0.95) * fresnel * 1.1;
      } else {
        float gridX = abs(fract(vPos.x * uFreq * 0.75) - 0.5);
        float gridY = abs(fract(vPos.y * uFreq * 0.75 - uTime * 0.35) - 0.5);
        float line = smoothstep(0.08, 0.015, min(gridX, gridY));
        vec3 base = vec3(0.06, 0.07, 0.16);
        vec3 neon = vec3(0.22, 0.85, 1.0) + vec3(0.9, 0.2, 0.6) * (0.5 + 0.5 * sin(uTime + vPos.y * 2.0));
        col = mix(base, neon, line) + neon * fresnel * 0.85;
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = 'CustomShaderOrb';
  return { mesh, uniforms };
}
