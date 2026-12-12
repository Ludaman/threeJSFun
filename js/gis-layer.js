import * as THREE from '../vendor/three/three.module.js';

/**
 * Merge an array of non-indexed BufferGeometries (position + normal) into 1 geometry
 * so hundreds of 3D GIS buildings render in a single WebGL draw call.
 */
function mergeSimpleGeometries(geoms) {
  if (geoms.length === 0) return null;
  let totalVerts = 0;
  for (const g of geoms) {
    totalVerts += g.attributes.position.count;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const g of geoms) {
    const pos = g.attributes.position.array;
    const norm = g.attributes.normal.array;
    positions.set(pos, offset);
    normals.set(norm, offset);
    offset += pos.length;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Liang-Barsky segment clipping against [-half, +half] x [-half, +half].
 */
function clipSegment(x0, z0, x1, z1, half) {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;

  const checks = [
    [-dx, x0 + half],
    [dx, half - x0],
    [-dz, z0 + half],
    [dz, half - z0]
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [x0 + t0 * dx, z0 + t0 * dz, x0 + t1 * dx, z0 + t1 * dz];
}

function findMapCenter(geojson) {
  let bMinLat = Infinity, bMaxLat = -Infinity, bMinLon = Infinity, bMaxLon = -Infinity;
  let hasBuildings = false;
  let fMinLat = Infinity, fMaxLat = -Infinity, fMinLon = Infinity, fMaxLon = -Infinity;
  let hasAny = false;

  for (const f of geojson.features || []) {
    if (!f.geometry || !f.geometry.coordinates) continue;
    let pt = f.geometry.coordinates;
    while (Array.isArray(pt[0])) pt = pt[0];
    if (typeof pt[0] !== 'number' || typeof pt[1] !== 'number') continue;

    const [lon, lat] = pt;
    hasAny = true;
    if (lon < fMinLon) fMinLon = lon;
    if (lon > fMaxLon) fMaxLon = lon;
    if (lat < fMinLat) fMinLat = lat;
    if (lat > fMaxLat) fMaxLat = lat;

    if (f.properties && f.properties.building) {
      hasBuildings = true;
      if (lon < bMinLon) bMinLon = lon;
      if (lon > bMaxLon) bMaxLon = lon;
      if (lat < bMinLat) bMinLat = lat;
      if (lat > bMaxLat) bMaxLat = lat;
    }
  }

  if (hasBuildings) {
    return { lat0: (bMinLat + bMaxLat) / 2, lon0: (bMinLon + bMaxLon) / 2 };
  }
  if (hasAny) {
    return { lat0: (fMinLat + fMaxLat) / 2, lon0: (fMinLon + fMaxLon) / 2 };
  }
  return { lat0: 0, lon0: 0 };
}

function parseBuildingHeight(props) {
  if (!props) return 7;
  if (props.height) {
    const h = parseFloat(String(props.height));
    if (Number.isFinite(h) && h > 0) return Math.min(180, h);
  }
  if (props['building:levels']) {
    const lv = parseFloat(String(props['building:levels']));
    if (Number.isFinite(lv) && lv > 0) return Math.min(180, lv * 3.5);
  }
  return 7;
}

/**
 * Build a 1:1 meter-accurate 3D GIS layer (buildings, roads, water) from a GeoJSON object,
 * clipped to [-halfMeters, +halfMeters] around the median building coordinate.
 */
export function buildGisGroup(geojson, halfMeters) {
  const group = new THREE.Group();
  group.name = 'GisMapLayer';

  const { lat0, lon0 } = findMapCenter(geojson);
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const kz = 110540;

  const toMeters = ([lon, lat]) => [(lon - lon0) * kx, -(lat - lat0) * kz];

  const buildingGeoms = [];
  const waterPolyGeoms = [];
  const aeroPolyGeoms = [];
  const roadSegments = [];
  const waterSegments = [];
  const aeroCenterSegments = [];

  let buildingCount = 0;
  let roadCount = 0;
  let waterCount = 0;
  let aeroCount = 0;

  const pushPolygonRings = (rings, targetList, height) => {
    const outer = rings[0];
    if (!outer || outer.length < 3) return false;

    const pts = outer.map(toMeters);
    // Keep polygon if at least one vertex is within the arena bounds
    const inBounds = pts.some(([x, z]) => Math.abs(x) <= halfMeters && Math.abs(z) <= halfMeters);
    if (!inBounds) return false;

    const shape = new THREE.Shape();
    shape.moveTo(pts[0][0], -pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      shape.lineTo(pts[i][0], -pts[i][1]);
    }
    shape.closePath();

    for (let hIdx = 1; hIdx < rings.length; hIdx++) {
      const holeRing = rings[hIdx];
      if (!holeRing || holeRing.length < 3) continue;
      const holePts = holeRing.map(toMeters);
      const hole = new THREE.Path();
      hole.moveTo(holePts[0][0], -holePts[0][1]);
      for (let i = 1; i < holePts.length; i++) hole.lineTo(holePts[i][0], -holePts[i][1]);
      hole.closePath();
      shape.holes.push(hole);
    }

    let geom;
    if (height > 0) {
      geom = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
    } else {
      geom = new THREE.ShapeGeometry(shape);
    }
    geom.rotateX(-Math.PI / 2);
    const nonIdx = geom.index ? geom.toNonIndexed() : geom;
    if (nonIdx !== geom) geom.dispose();
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    targetList.push(nonIdx);
    return true;
  };

  const pushLineCoords = (coords, targetSegments) => {
    let added = false;
    for (let i = 0; i < coords.length - 1; i++) {
      const [x0, z0] = toMeters(coords[i]);
      const [x1, z1] = toMeters(coords[i + 1]);
      const clipped = clipSegment(x0, z0, x1, z1, halfMeters);
      if (clipped) {
        targetSegments.push(clipped[0], 0, clipped[1], clipped[2], 0, clipped[3]);
        added = true;
      }
    }
    return added;
  };

  const pushAeroRibbon = (coords, widthMeters) => {
    let added = false;
    const hw = widthMeters / 2;
    for (let i = 0; i < coords.length - 1; i++) {
      const [x0, z0] = toMeters(coords[i]);
      const [x1, z1] = toMeters(coords[i + 1]);
      const clipped = clipSegment(x0, z0, x1, z1, halfMeters);
      if (!clipped) continue;
      const [ax, az, bx, bz] = clipped;
      aeroCenterSegments.push(ax, 0, az, bx, 0, bz);

      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 0.1) continue;
      const nx = (-dz / len) * hw;
      const nz = (dx / len) * hw;

      const geom = new THREE.BufferGeometry();
      const verts = new Float32Array([
        ax + nx, 0, az + nz,
        ax - nx, 0, az - nz,
        bx + nx, 0, bz + nz,
        bx + nx, 0, bz + nz,
        ax - nx, 0, az - nz,
        bx - nx, 0, bz - nz
      ]);
      const norms = new Float32Array([
        0, 1, 0, 0, 1, 0, 0, 1, 0,
        0, 1, 0, 0, 1, 0, 0, 1, 0
      ]);
      geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(norms, 3));
      aeroPolyGeoms.push(geom);
      added = true;
    }
    return added;
  };

  for (const f of geojson.features || []) {
    if (!f.geometry || !f.geometry.coordinates) continue;
    const props = f.properties || {};
    const { type, coordinates } = f.geometry;

    if (props.building) {
      const h = parseBuildingHeight(props);
      if (type === 'Polygon') {
        if (pushPolygonRings(coordinates, buildingGeoms, h)) buildingCount++;
      } else if (type === 'MultiPolygon') {
        let any = false;
        for (const poly of coordinates) {
          if (pushPolygonRings(poly, buildingGeoms, h)) any = true;
        }
        if (any) buildingCount++;
      }
    } else if (props.waterway || props.natural === 'water') {
      if (type === 'Polygon') {
        if (pushPolygonRings(coordinates, waterPolyGeoms, 0)) waterCount++;
      } else if (type === 'MultiPolygon') {
        let any = false;
        for (const poly of coordinates) {
          if (pushPolygonRings(poly, waterPolyGeoms, 0)) any = true;
        }
        if (any) waterCount++;
      } else if (type === 'LineString') {
        if (pushLineCoords(coordinates, waterSegments)) waterCount++;
      } else if (type === 'MultiLineString') {
        let any = false;
        for (const line of coordinates) {
          if (pushLineCoords(line, waterSegments)) any = true;
        }
        if (any) waterCount++;
      }
    } else if (props.highway) {
      if (type === 'LineString') {
        if (pushLineCoords(coordinates, roadSegments)) roadCount++;
      } else if (type === 'MultiLineString') {
        let any = false;
        for (const line of coordinates) {
          if (pushLineCoords(line, roadSegments)) any = true;
        }
        if (any) roadCount++;
      }
    } else if (props.aeroway && props.aeroway !== 'aerodrome') {
      const aeroKind = props.aeroway;
      const parsedW = parseFloat(String(props.width || ''));
      const ribbonW = Number.isFinite(parsedW) && parsedW > 0
        ? parsedW
        : aeroKind === 'runway' ? 46 : aeroKind === 'taxiway' ? 18 : 12;

      if (type === 'Polygon') {
        if (pushPolygonRings(coordinates, aeroPolyGeoms, 0)) aeroCount++;
      } else if (type === 'MultiPolygon') {
        let any = false;
        for (const poly of coordinates) {
          if (pushPolygonRings(poly, aeroPolyGeoms, 0)) any = true;
        }
        if (any) aeroCount++;
      } else if (type === 'LineString') {
        if (pushAeroRibbon(coordinates, ribbonW)) aeroCount++;
      } else if (type === 'MultiLineString') {
        let any = false;
        for (const line of coordinates) {
          if (pushAeroRibbon(line, ribbonW)) any = true;
        }
        if (any) aeroCount++;
      }
    }
  }

  let buildingsMesh = null;
  const mergedBuildings = mergeSimpleGeometries(buildingGeoms);
  if (mergedBuildings) {
    buildingsMesh = new THREE.Mesh(
      mergedBuildings,
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.78,
        metalness: 0.15
      })
    );
    buildingsMesh.position.y = 0.2;
    buildingsMesh.name = 'GisBuildings';
    group.add(buildingsMesh);
  }

  const mergedWater = mergeSimpleGeometries(waterPolyGeoms);
  if (mergedWater) {
    const waterMesh = new THREE.Mesh(
      mergedWater,
      new THREE.MeshBasicMaterial({
        color: 0x0369a1,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide
      })
    );
    waterMesh.position.y = 0.24;
    group.add(waterMesh);
  }

  if (roadSegments.length > 0) {
    const roadGeom = new THREE.BufferGeometry();
    roadGeom.setAttribute('position', new THREE.Float32BufferAttribute(roadSegments, 3));
    const roadLines = new THREE.LineSegments(
      roadGeom,
      new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.75 })
    );
    roadLines.position.y = 0.22;
    group.add(roadLines);
  }

  if (waterSegments.length > 0) {
    const wGeom = new THREE.BufferGeometry();
    wGeom.setAttribute('position', new THREE.Float32BufferAttribute(waterSegments, 3));
    const wLines = new THREE.LineSegments(
      wGeom,
      new THREE.LineBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.85 })
    );
    wLines.position.y = 0.26;
    group.add(wLines);
  }

  const mergedAero = mergeSimpleGeometries(aeroPolyGeoms);
  if (mergedAero) {
    const aeroMesh = new THREE.Mesh(
      mergedAero,
      new THREE.MeshStandardMaterial({
        color: 0x475569,
        roughness: 0.85,
        metalness: 0.1,
        side: THREE.DoubleSide
      })
    );
    aeroMesh.position.y = 0.25;
    group.add(aeroMesh);
  }

  if (aeroCenterSegments.length > 0) {
    const aGeom = new THREE.BufferGeometry();
    aGeom.setAttribute('position', new THREE.Float32BufferAttribute(aeroCenterSegments, 3));
    const aLines = new THREE.LineSegments(
      aGeom,
      new THREE.LineBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.9 })
    );
    aLines.position.y = 0.29;
    group.add(aLines);
  }

  return {
    group,
    buildingsMesh,
    stats: {
      buildings: buildingCount,
      roads: roadCount,
      water: waterCount,
      aeroways: aeroCount,
      centerLat: lat0,
      centerLon: lon0
    }
  };
}
