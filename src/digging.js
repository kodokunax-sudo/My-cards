import * as THREE from 'three';

const CELL_SIZE = 1.8;
const BLOCK_HEIGHT = 1.35;
const CHUNK_CELLS = 8;
const MAX_DEPTH = 8;
const DIG_MAP_SIZE = 256;
const DIG_MAP_GROUP = 8;

const topMaterial = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 1,
  metalness: 0,
  side: THREE.DoubleSide,
});

const CRACK_PATHS = [
  [[0.50, 0.50], [0.34, 0.37], [0.28, 0.18], [0.12, 0.08]],
  [[0.50, 0.50], [0.67, 0.56], [0.82, 0.43], [0.94, 0.34]],
  [[0.34, 0.37], [0.16, 0.48], [0.07, 0.71]],
  [[0.67, 0.56], [0.75, 0.78], [0.91, 0.93]],
  [[0.50, 0.50], [0.47, 0.72], [0.33, 0.91]],
  [[0.28, 0.18], [0.42, 0.06]],
  [[0.82, 0.43], [0.91, 0.22]],
];

function cellKey(ix, iz) {
  return ix + ',' + iz;
}

function patchKey(ix, iz) {
  return Math.floor(ix / CHUNK_CELLS) + ',' + Math.floor(iz / CHUNK_CELLS);
}

function hash(ix, iz) {
  const value = Math.sin(ix * 127.1 + iz * 311.7 + 19.19) * 43758.5453;
  return value - Math.floor(value);
}

export function createDigging(scene, baseHeightAt, canDigAt = () => true) {
  const depths = new Map();
  const mapPixels = new Uint8Array(DIG_MAP_SIZE * DIG_MAP_SIZE * 4);
  const mapTexture = new THREE.DataTexture(
    mapPixels, DIG_MAP_SIZE, DIG_MAP_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType
  );
  mapTexture.magFilter = THREE.NearestFilter;
  mapTexture.minFilter = THREE.NearestFilter;
  mapTexture.generateMipmaps = false;
  mapTexture.flipY = false;
  mapTexture.colorSpace = THREE.NoColorSpace;
  mapTexture.needsUpdate = true;
  let mapOriginX = 0;
  let mapOriginZ = 0;
  let terrainMaterial = null;
  const patchMeshes = new Map();
  const debris = [];
  const debrisGeometry = new THREE.BoxGeometry(0.13, 0.13, 0.13);
  const debrisMaterial = new THREE.MeshStandardMaterial({
    color: 0x806044,
    roughness: 1,
    metalness: 0,
  });

  function spawnDebris(x, y, z) {
    // A small pooled lifetime keeps the break effect lightweight on phones.
    while (debris.length > 42) {
      const oldest = debris.shift();
      scene.remove(oldest.mesh);
    }
    for (let i = 0; i < 7; i++) {
      const mesh = new THREE.Mesh(debrisGeometry, debrisMaterial);
      mesh.position.set(
        x + (Math.random() - 0.5) * CELL_SIZE * 0.52,
        y + Math.random() * 0.32,
        z + (Math.random() - 0.5) * CELL_SIZE * 0.52
      );
      const size = 0.55 + Math.random() * 0.8;
      mesh.scale.setScalar(size);
      mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      scene.add(mesh);
      debris.push({
        mesh,
        vx: (Math.random() - 0.5) * 2.8,
        vy: 2.2 + Math.random() * 2.5,
        vz: (Math.random() - 0.5) * 2.8,
        spinX: (Math.random() - 0.5) * 10,
        spinY: (Math.random() - 0.5) * 10,
        spinZ: (Math.random() - 0.5) * 10,
        life: 0.62,
      });
    }
  }

  function updateDebris(dt) {
    for (let i = debris.length - 1; i >= 0; i--) {
      const particle = debris[i];
      const mesh = particle.mesh;
      particle.life -= dt;
      particle.vy -= 9.8 * dt;
      mesh.position.x += particle.vx * dt;
      mesh.position.y += particle.vy * dt;
      mesh.position.z += particle.vz * dt;
      mesh.rotation.x += particle.spinX * dt;
      mesh.rotation.y += particle.spinY * dt;
      mesh.rotation.z += particle.spinZ * dt;
      if (particle.life <= 0) {
        scene.remove(mesh);
        debris.splice(i, 1);
      }
    }
  }
  const crackMaterial = new THREE.LineBasicMaterial({
    color: 0x29251e,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });
  let crackMesh = null;
  let crackKey = '';
  let crackStage = -1;

  function mapPixelIndex(ix, iz) {
    const x = ix - mapOriginX;
    const z = iz - mapOriginZ;
    if (x < 0 || z < 0 || x >= DIG_MAP_SIZE || z >= DIG_MAP_SIZE) return -1;
    return (z * DIG_MAP_SIZE + x) * 4;
  }

  function publishMap() {
    terrainMaterial?.userData?.setDigMap?.(
      mapTexture, mapOriginX, mapOriginZ, DIG_MAP_SIZE, CELL_SIZE
    );
  }

  function rebuildMapPixels() {
    mapPixels.fill(0);
    for (const [key, depth] of depths) {
      if (!depth) continue;
      const [ix, iz] = key.split(',').map(Number);
      const offset = mapPixelIndex(ix, iz);
      if (offset < 0) continue;
      mapPixels[offset] = 255;
      mapPixels[offset + 3] = 255;
    }
    mapTexture.needsUpdate = true;
  }

  function syncMapCenter(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const ix = Math.floor(x / CELL_SIZE);
    const iz = Math.floor(z / CELL_SIZE);
    const nextX = Math.floor(ix / DIG_MAP_GROUP) * DIG_MAP_GROUP -
      DIG_MAP_SIZE / 2 + DIG_MAP_GROUP / 2;
    const nextZ = Math.floor(iz / DIG_MAP_GROUP) * DIG_MAP_GROUP -
      DIG_MAP_SIZE / 2 + DIG_MAP_GROUP / 2;
    if (nextX === mapOriginX && nextZ === mapOriginZ) return;
    mapOriginX = nextX;
    mapOriginZ = nextZ;
    rebuildMapPixels();
    publishMap();
  }

  function setTerrainMaterial(material) {
    terrainMaterial = material || null;
    publishMap();
  }

  function depthAt(ix, iz) {
    return depths.get(cellKey(ix, iz)) || 0;
  }

  function cellAt(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const ix = Math.floor(x / CELL_SIZE);
    const iz = Math.floor(z / CELL_SIZE);
    const centerX = (ix + 0.5) * CELL_SIZE;
    const centerZ = (iz + 0.5) * CELL_SIZE;
    const baseY = baseHeightAt(centerX, centerZ);
    if (!Number.isFinite(baseY) || !canDigAt(centerX, centerZ)) return null;
    return {
      id: cellKey(ix, iz),
      ix,
      iz,
      x: centerX,
      z: centerZ,
      y: baseY - depthAt(ix, iz) * BLOCK_HEIGHT,
      depth: depthAt(ix, iz),
      maxDepth: MAX_DEPTH,
    };
  }

  function adjustedHeightAt(x, z) {
    const base = baseHeightAt(x, z);
    if (!Number.isFinite(base)) return base;
    const ix = Math.floor(x / CELL_SIZE);
    const iz = Math.floor(z / CELL_SIZE);
    return base - depthAt(ix, iz) * BLOCK_HEIGHT;
  }

  function appendQuad(positions, colors, indices, points, color) {
    const start = positions.length / 3;
    for (const point of points) {
      positions.push(point[0], point[1], point[2]);
      colors.push(color[0], color[1], color[2]);
    }
    indices.push(start, start + 2, start + 1, start + 1, start + 2, start + 3);
  }

  function removePatch(key) {
    const old = patchMeshes.get(key);
    if (!old) return;
    scene.remove(old);
    old.geometry.dispose();
    patchMeshes.delete(key);
  }

  function rebuildPatch(px, pz) {
    const key = px + ',' + pz;
    removePatch(key);

    const positions = [];
    const colors = [];
    const indices = [];
    const startX = px * CHUNK_CELLS;
    const startZ = pz * CHUNK_CELLS;

    for (let dz = 0; dz < CHUNK_CELLS; dz++) {
      for (let dx = 0; dx < CHUNK_CELLS; dx++) {
        const ix = startX + dx;
        const iz = startZ + dz;
        const centerX = (ix + 0.5) * CELL_SIZE;
        const centerZ = (iz + 0.5) * CELL_SIZE;
        if (!canDigAt(centerX, centerZ)) continue;
        const x0 = ix * CELL_SIZE;
        const x1 = x0 + CELL_SIZE;
        const z0 = iz * CELL_SIZE;
        const z1 = z0 + CELL_SIZE;
        const raw00 = baseHeightAt(x0, z0);
        const raw10 = baseHeightAt(x1, z0);
        const raw01 = baseHeightAt(x0, z1);
        const raw11 = baseHeightAt(x1, z1);
        if (![raw00, raw10, raw01, raw11].every(Number.isFinite)) continue;

        const depth = depthAt(ix, iz);
        const y00 = raw00 - depth * BLOCK_HEIGHT + 0.055;
        const y10 = raw10 - depth * BLOCK_HEIGHT + 0.055;
        const y01 = raw01 - depth * BLOCK_HEIGHT + 0.055;
        const y11 = raw11 - depth * BLOCK_HEIGHT + 0.055;
        const variation = 0.88 + hash(ix, iz) * 0.22;
        // Excavated floors are exposed soil, not grass. Keep the palette
        // earthy brown so the hole reads as dirt from every camera angle.
        const dirtColor = [0.31 * variation, 0.205 * variation, 0.125 * variation];

        // Only excavated cells receive a new floor surface. Undug terrain
        // remains the original seamless landscape instead of becoming a
        // visible checkerboard after the first block is mined.
        if (depth > 0) {
          appendQuad(positions, colors, indices, [
            [x0, y00, z0], [x1, y10, z0],
            [x0, y01, z1], [x1, y11, z1],
          ], dirtColor);
        }

        const edge = (neighborDepth, a, b, na, nb, salt) => {
          if (depth <= neighborDepth) return;
          const topA = a - neighborDepth * BLOCK_HEIGHT + 0.055;
          const topB = b - neighborDepth * BLOCK_HEIGHT + 0.055;
          const lowA = a - depth * BLOCK_HEIGHT + 0.055;
          const lowB = b - depth * BLOCK_HEIGHT + 0.055;
          const shade = 0.84 + hash(ix + salt, iz - salt) * 0.18;
          const soilColor = [0.34 * shade, 0.235 * shade, 0.135 * shade];
          appendQuad(positions, colors, indices, [
            [na[0], topA, na[1]], [nb[0], topB, nb[1]],
            [na[0], lowA, na[1]], [nb[0], lowB, nb[1]],
          ], soilColor);
        };

        // The lower cell owns the wall, so neighbouring cells never create
        // duplicate faces. All four directions make holes connect seamlessly.
        const westDepth = depthAt(ix - 1, iz);
        const eastDepth = depthAt(ix + 1, iz);
        const northDepth = depthAt(ix, iz - 1);
        const southDepth = depthAt(ix, iz + 1);
        edge(westDepth, raw00, raw01, [x0, z0], [x0, z1], 3);
        edge(eastDepth, raw10, raw11, [x1, z0], [x1, z1], 5);
        edge(northDepth, raw00, raw10, [x0, z0], [x1, z0], 7);
        edge(southDepth, raw01, raw11, [x0, z1], [x1, z1], 11);
      }
    }

    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    const mesh = new THREE.Mesh(geometry, topMaterial);
    mesh.name = 'dig-ground-chunk-' + key;
    mesh.frustumCulled = true;
    mesh.userData.noCollider = true;
    mesh.renderOrder = 1;
    scene.add(mesh);
    patchMeshes.set(key, mesh);
  }

  function setCrack(cell, progress) {
    if (!cell) {
      clearCrack();
      return;
    }
    const key = cell.id;
    const stage = Math.max(0, Math.min(4, Math.ceil(progress * 4)));
    if (key === crackKey && stage === crackStage) return;
    clearCrack();

    const x0 = cell.ix * CELL_SIZE;
    const z0 = cell.iz * CELL_SIZE;
    const x1 = x0 + CELL_SIZE;
    const z1 = z0 + CELL_SIZE;
    const depth = depthAt(cell.ix, cell.iz);
    const positions = [];
    const addLine = (a, b) => {
      const ax = x0 + a[0] * CELL_SIZE;
      const az = z0 + a[1] * CELL_SIZE;
      const bx = x0 + b[0] * CELL_SIZE;
      const bz = z0 + b[1] * CELL_SIZE;
      const ay = (baseHeightAt(ax, az) ?? cell.y) - depth * BLOCK_HEIGHT + 0.13;
      const by = (baseHeightAt(bx, bz) ?? cell.y) - depth * BLOCK_HEIGHT + 0.13;
      positions.push(ax, ay, az, bx, by, bz);
    };

    addLine([0.025, 0.025], [0.975, 0.025]);
    addLine([0.975, 0.025], [0.975, 0.975]);
    addLine([0.975, 0.975], [0.025, 0.975]);
    addLine([0.025, 0.975], [0.025, 0.025]);
    for (let pathIndex = 0; pathIndex < stage * 2; pathIndex++) {
      const path = CRACK_PATHS[pathIndex];
      if (!path) break;
      for (let i = 0; i < path.length - 1; i++) addLine(path[i], path[i + 1]);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    crackMesh = new THREE.LineSegments(geometry, crackMaterial);
    crackMesh.name = 'dig-ground-cracks';
    crackMesh.frustumCulled = false;
    crackMesh.renderOrder = 3;
    scene.add(crackMesh);
    crackKey = key;
    crackStage = stage;
  }

  function clearCrack() {
    if (!crackMesh) {
      crackKey = '';
      crackStage = -1;
      return;
    }
    scene.remove(crackMesh);
    crackMesh.geometry.dispose();
    crackMesh = null;
    crackKey = '';
    crackStage = -1;
  }

  function dig(cell) {
    if (!cell || !Number.isInteger(cell.ix) || !Number.isInteger(cell.iz)) return null;
    const currentDepth = depthAt(cell.ix, cell.iz);
    if (currentDepth >= MAX_DEPTH) return null;
    const centerX = (cell.ix + 0.5) * CELL_SIZE;
    const centerZ = (cell.iz + 0.5) * CELL_SIZE;
    if (!canDigAt(centerX, centerZ)) return null;

    const nextDepth = currentDepth + 1;
    spawnDebris(
      centerX,
      (baseHeightAt(centerX, centerZ) ?? cell.y) - currentDepth * BLOCK_HEIGHT + 0.18,
      centerZ
    );
    depths.set(cellKey(cell.ix, cell.iz), nextDepth);
    const mapOffset = mapPixelIndex(cell.ix, cell.iz);
    if (mapOffset >= 0) {
      mapPixels[mapOffset] = 255;
      mapPixels[mapOffset + 3] = 255;
      mapTexture.needsUpdate = true;
    }
    const [px, pz] = patchKey(cell.ix, cell.iz).split(',').map(Number);
    rebuildPatch(px, pz);
    const localX = cell.ix - px * CHUNK_CELLS;
    const localZ = cell.iz - pz * CHUNK_CELLS;
    if (localX === 0) rebuildPatch(px - 1, pz);
    if (localX === CHUNK_CELLS - 1) rebuildPatch(px + 1, pz);
    if (localZ === 0) rebuildPatch(px, pz - 1);
    if (localZ === CHUNK_CELLS - 1) rebuildPatch(px, pz + 1);
    clearCrack();
    return { depth: nextDepth, maxDepth: MAX_DEPTH, x: centerX, z: centerZ };
  }

  function restore(entries) {
    depths.clear();
    mapPixels.fill(0);
    for (const mesh of patchMeshes.values()) {
      scene.remove(mesh);
      mesh.geometry.dispose();
    }
    patchMeshes.clear();
    clearCrack();
    if (!Array.isArray(entries)) return;

    const affectedPatches = new Set();
    for (const entry of entries.slice(0, 2500)) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const ix = Number(entry[0]);
      const iz = Number(entry[1]);
      const depth = Number(entry[2]);
      if (!Number.isInteger(ix) || !Number.isInteger(iz) ||
          !Number.isInteger(depth) || depth < 1 || depth > MAX_DEPTH) continue;
      const x = (ix + 0.5) * CELL_SIZE;
      const z = (iz + 0.5) * CELL_SIZE;
      if (!Number.isFinite(baseHeightAt(x, z)) || !canDigAt(x, z)) continue;
      depths.set(cellKey(ix, iz), depth);
      affectedPatches.add(patchKey(ix, iz));
    }
    rebuildMapPixels();
    publishMap();
    for (const key of affectedPatches) {
      const [px, pz] = key.split(',').map(Number);
      rebuildPatch(px, pz);
    }
  }

  return {
    cellAt,
    update: updateDebris,
    syncMapCenter,
    setTerrainMaterial,
    depthAt(x, z) {
      return depthAt(Math.floor(x / CELL_SIZE), Math.floor(z / CELL_SIZE));
    },
    heightAt: adjustedHeightAt,
    setCrack,
    clearCrack,
    dig,
    restore,
    serialize() {
      return [...depths.entries()].map(([key, depth]) => {
        const [ix, iz] = key.split(',').map(Number);
        return [ix, iz, depth];
      });
    },
    get maxDepth() { return MAX_DEPTH; },
    get cellSize() { return CELL_SIZE; },
    get blockHeight() { return BLOCK_HEIGHT; },
  };
}
