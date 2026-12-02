import * as THREE from 'three';
import { createDigging } from './digging.js';
import { configureDynamicInstanceBuffer, queueInstanceBufferRange, flushInstanceBuffer } from './gpu-buffers.js';
import { generateForestChunkData } from './chunk-generation.js';
import { generateTerrainChunkData } from './terrain-generation.js';
import {
  POOL_RADIUS, POOL_BOTTOM_Y, WATER_Y, GRASS_RADIUS, PLAZA_RADIUS,
} from './config.js';

const TERRAIN_WORKER_PROTOCOL = 3;
const TAU = Math.PI * 2;
const MALL_SITE = Object.freeze({ x: 520, z: -1250, baseY: 28, clearRadius: 1420, fieldRadius: 1720 });
const HILLS = [
  [-3050, -1950, 760, 78], [2380, -2380, 820, 108],
  [2820, 2180, 880, 94], [-3280, 2900, 730, 86],
  [300, -4050, 690, 92], [-4250, -750, 640, 76],
  [4420, 850, 580, 72], [900, 3970, 620, 84],
  [-1150, -3250, 540, 58], [1650, 950, 520, 48],
  [-650, -920, 520, 116], [720, 680, 540, 138],
  [-1850, 2350, 590, 132], [1220, -1580, 660, 142],
  [2450, 820, 700, 158], [-2850, 1850, 640, 146],
];

const RIDGES = [
  [-5100, -4200, -3150, -2500, 230, 132],
  [250, -5250, 1850, -3650, 270, 158],
  [1780, -1050, 3850, 1650, 250, 150],
  [-4550, 1050, -2920, 3700, 245, 128],
  [-1650, 3900, 250, 5050, 210, 105],
  [2650, 3150, 4450, 4300, 180, 96],
  [-3500, -500, -2550, 1250, 165, 88],
];

function seededRandom(seed = 914207) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function smoothstep(a, b, x) {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(x, z, seed) {
  const value = Math.sin(x * 127.1 + z * 311.7 + seed * 74.7) * 43758.5453123;
  return value - Math.floor(value);
}

function valueNoise(x, z, seed = 1) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx0 = x - ix, fz0 = z - iz;
  const fx = fx0 * fx0 * fx0 * (fx0 * (fx0 * 6 - 15) + 10);
  const fz = fz0 * fz0 * fz0 * (fz0 * (fz0 * 6 - 15) + 10);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(a, b, fx),
    THREE.MathUtils.lerp(c, d, fx),
    fz
  );
}

const RIVER_WATER_WIDTH_SCALE = 1.2;

function mainRiverX(z) {
  return -900 + 840 * Math.sin(z / 1200);
}

function mainRiverStation(x, z) {
  let station = z;
  for (let i = 0; i < 4; i++) {
    const angle = station / 1200;
    const centerX = mainRiverX(station);
    const slope = 0.7 * Math.cos(angle);
    const curve = -(840 / (1200 * 1200)) * Math.sin(angle);
    const dx = x - centerX;
    const dz = z - station;
    const derivative = -dx * slope - dz;
    const second = 1 + slope * slope - dx * curve;
    station = THREE.MathUtils.clamp(station - derivative / Math.max(0.2, second), -5000, 5000);
  }
  return {
    station,
    distance: Math.hypot(x - mainRiverX(station), z - station),
  };
}

function mainRiverLateralDistance(x, z) {
  return mainRiverStation(x, z).distance;
}

function mainRiverHalfWidth(z) {
  const pools = Math.max(
    gaussian(z, -2850, 420),
    gaussian(z, 250, 520),
    gaussian(z, 2380, 460)
  );
  const pinch = Math.max(
    gaussian(z, -1580, 300),
    gaussian(z, 1280, 320),
    gaussian(z, 3550, 280)
  );
  return THREE.MathUtils.clamp(
    14 + 4.2 * Math.sin(z / 960 + 0.8) + 2.1 * Math.sin(z / 370) +
      pools * 5.2 - pinch * 5.4,
    9.2, 23.5
  );
}

function tributaryZ(x) {
  return 4200 + 180 * Math.sin(x / 650);
}

function tributaryStation(x, z) {
  let station = x;
  for (let i = 0; i < 4; i++) {
    const angle = station / 650;
    const centerZ = tributaryZ(station);
    const slope = (180 / 650) * Math.cos(angle);
    const curve = -(180 / (650 * 650)) * Math.sin(angle);
    const dx = x - station;
    const dz = z - centerZ;
    const derivative = dx - dz * slope;
    const second = 1 + slope * slope - dz * curve;
    station = THREE.MathUtils.clamp(station - derivative / Math.max(0.2, second), -3200, 3200);
  }
  return {
    station,
    distance: Math.hypot(x - station, z - tributaryZ(station)),
  };
}

function tributaryLateralDistance(x, z) {
  return tributaryStation(x, z).distance;
}

function tributaryHalfWidth(x) {
  const widePool = Math.max(gaussian(x, -1450, 430), gaussian(x, 900, 400));
  const narrowBar = Math.max(gaussian(x, -300, 280), gaussian(x, 2050, 300));
  return THREE.MathUtils.clamp(
    10.8 + 2.8 * Math.sin(x / 720 - 0.4) + widePool * 3.8 - narrowBar * 3.0,
    7.2, 17.5
  );
}

function gaussian(value, center, width) {
  const t = (value - center) / width;
  return Math.exp(-0.5 * t * t);
}

// Water levels and channel depth are measured from the actual terrain on
// both sides of each river. The terrain is sampled before the channel is cut,
// so these values cannot depend on a fixed world-space Y level or recurse.
function createRiverProfiles(baseHeightAt) {
  function measureBanks(centerX, centerZ, normalX, normalZ, waterHalfWidth) {
    const nearOffset = waterHalfWidth + 3.5;
    const shoulderOffset = waterHalfWidth + 48;
    const sample = (offset) => baseHeightAt(
      centerX + normalX * offset,
      centerZ + normalZ * offset
    ) ?? 0;
    const nearLeft = sample(nearOffset);
    const nearRight = sample(-nearOffset);
    const shoulderLeft = sample(shoulderOffset);
    const shoulderRight = sample(-shoulderOffset);
    const meanNear = (nearLeft + nearRight) * 0.5;
    const meanShoulder = (shoulderLeft + shoulderRight) * 0.5;
    const bankRise = Math.max(
      0,
      meanShoulder - meanNear,
      shoulderLeft - nearLeft,
      shoulderRight - nearRight
    );
    return {
      lowerBank: Math.min(nearLeft, nearRight),
      bankRise,
      bankDifference: Math.abs(nearLeft - nearRight),
    };
  }

  function mainBankData(station) {
    const slope = 0.7 * Math.cos(station / 1200);
    const normalLength = Math.hypot(1, slope);
    const width = mainRiverHalfWidth(station) * RIVER_WATER_WIDTH_SCALE;
    return measureBanks(
      mainRiverX(station), station,
      1 / normalLength, -slope / normalLength, width
    );
  }

  function tributaryBankData(station) {
    const slope = (180 / 650) * Math.cos(station / 650);
    const normalLength = Math.hypot(slope, 1);
    const width = tributaryHalfWidth(station) * RIVER_WATER_WIDTH_SCALE;
    return measureBanks(
      station, tributaryZ(station),
      -slope / normalLength, 1 / normalLength, width
    );
  }

  const mainSurfaceFromBanks = (station) => {
    const banks = mainBankData(station);
    // The water sits just below the lower of the two banks. Small ripples
    // remain, but the shoreline itself determines the actual water height.
    return banks.lowerBank - 0.32 +
      0.045 * Math.sin(station / 510) +
      0.025 * Math.sin(station / 177);
  };

  const mainDepthFromBanks = (station) => {
    const banks = mainBankData(station);
    const width = mainRiverHalfWidth(station) * RIVER_WATER_WIDTH_SCALE;
    return THREE.MathUtils.clamp(
      3.8 + width * 0.24 + banks.bankRise * 0.95 + banks.bankDifference * 0.12,
      5.2, 23
    );
  };

  const tributarySurfaceFromBanks = (station) => {
    const banks = tributaryBankData(station);
    return banks.lowerBank - 0.30 +
      0.035 * Math.sin(station / 430 + 0.4);
  };

  const tributaryDepthFromBanks = (station) => {
    const banks = tributaryBankData(station);
    const width = tributaryHalfWidth(station) * RIVER_WATER_WIDTH_SCALE;
    return THREE.MathUtils.clamp(
      3.4 + width * 0.24 + banks.bankRise * 0.9 + banks.bankDifference * 0.10,
      4.8, 19
    );
  };

  // The tributary physically crosses the main river. Both water meshes and
  // both riverbeds must share one elevation/depth at that exact junction.
  let junctionX = -1100;
  for (let i = 0; i < 8; i++) junctionX = mainRiverX(tributaryZ(junctionX));
  const junctionStation = tributaryZ(junctionX);
  const junctionSurface = Math.min(
    mainSurfaceFromBanks(junctionStation),
    tributarySurfaceFromBanks(junctionX)
  );
  const junctionDepth = Math.max(
    mainDepthFromBanks(junctionStation),
    tributaryDepthFromBanks(junctionX)
  );

  const mainJoinBlend = (station) =>
    1 - smoothstep(90, 620, Math.abs(station - junctionStation));
  const tributaryJoinBlend = (station) =>
    1 - smoothstep(90, 620, Math.abs(station - junctionX));

  const mainSurface = (station) => THREE.MathUtils.lerp(
    mainSurfaceFromBanks(station), junctionSurface, mainJoinBlend(station)
  );
  const mainDepth = (station) => THREE.MathUtils.lerp(
    mainDepthFromBanks(station), junctionDepth, mainJoinBlend(station)
  );
  const tributarySurface = (station) => THREE.MathUtils.lerp(
    tributarySurfaceFromBanks(station), junctionSurface, tributaryJoinBlend(station)
  );
  const tributaryDepth = (station) => THREE.MathUtils.lerp(
    tributaryDepthFromBanks(station), junctionDepth, tributaryJoinBlend(station)
  );

  return {
    mainSurface,
    mainDepth,
    tributarySurface,
    tributaryDepth,
  };
}

function distanceToSegment2D(px, pz, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len2 = dx * dx + dz * dz || 1;
  const t = THREE.MathUtils.clamp(((px - a.x) * dx + (pz - a.z) * dz) / len2, 0, 1);
  return Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t));
}

function distanceToPolyline(x, z, points) {
  let best = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    best = Math.min(best, distanceToSegment2D(x, z, points[i], points[i + 1]));
  }
  return best;
}

function registerChunkMesh(mesh, renderables, maxDistance, occlusionCandidate = false) {
  mesh.frustumCulled = true;
  if (mesh.isInstancedMesh) mesh.computeBoundingSphere();
  else mesh.geometry.computeBoundingSphere();
  mesh.userData.maxDrawDistance = maxDistance;
  mesh.userData.occlusionCandidate = occlusionCandidate;
  renderables.push(mesh);
  renderables.occlusionCuller?.register?.(mesh);
}

function removeChunkMesh(root, renderables) {
  if (!root) return;
  const cleanup = (object) => {
    if (!object?.isMesh) return;
    renderables?.occlusionCuller?.unregister?.(object);
    const index = renderables?.indexOf(object) ?? -1;
    if (index >= 0) renderables.splice(index, 1);
    if (object.userData?.chunkOwnsGeometry) object.geometry?.dispose?.();
  };
  if (typeof root.traverse === 'function') root.traverse(cleanup);
  else cleanup(root);
  root.parent?.remove(root);
  root.dispose?.();
}

function createTerrainMaterial() {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.98,
    metalness: 0,
  });
  let terrainShader = null;
  let pendingDigMap = {
    texture: null, originX: 0, originZ: 0, size: 256, cellSize: 1.8,
  };
  material.userData.setDigMap = (texture, originX, originZ, size, cellSize) => {
    pendingDigMap = { texture, originX, originZ, size, cellSize };
    if (!terrainShader) return;
    terrainShader.uniforms.uDigMap.value = texture;
    terrainShader.uniforms.uDigMapOrigin.value.set(originX, originZ);
    terrainShader.uniforms.uDigMapSize.value = size;
    terrainShader.uniforms.uDigCellSize.value = cellSize;
  };

  // Small tileable grass/soil textures are generated locally so the scene
  // needs no external image downloads. World-space UVs keep scale consistent.
  const textureSize = 256;
  const colorPixels = new Uint8Array(textureSize * textureSize * 4);
  const bumpPixels = new Uint8Array(textureSize * textureSize * 4);
  for (let y = 0; y < textureSize; y++) {
    for (let x = 0; x < textureSize; x++) {
      const u = x / textureSize;
      const v = y / textureSize;
      const wave = Math.sin((u * 13 + Math.sin(v * Math.PI * 6) * 0.22) * Math.PI * 2);
      const cross = Math.cos((v * 9 + Math.sin(u * Math.PI * 8) * 0.18) * Math.PI * 2);
      const hash = hash2(x, y, 127);
      const fine = hash2(x * 3, y * 3, 131);
      const blade = Math.pow(Math.max(0, Math.sin((u * 71 + Math.sin(v * Math.PI * 14) * 0.65) * Math.PI * 2)), 10);
      const grain = wave * 0.34 + cross * 0.22 + (hash - 0.5) * 0.30 + (fine - 0.5) * 0.14;
      const shade = THREE.MathUtils.clamp(0.5 + grain * 0.42 - blade * 0.22, 0, 1);
      const index = (y * textureSize + x) * 4;
      colorPixels[index] = Math.round(226 + shade * 27);
      colorPixels[index + 1] = Math.round(232 + shade * 23);
      colorPixels[index + 2] = Math.round(213 + shade * 31);
      colorPixels[index + 3] = 255;

      const relief = THREE.MathUtils.clamp(128 + grain * 44 - blade * 36, 0, 255);
      bumpPixels[index] = relief;
      bumpPixels[index + 1] = relief;
      bumpPixels[index + 2] = relief;
      bumpPixels[index + 3] = 255;
    }
  }

  const grassTexture = new THREE.DataTexture(
    colorPixels, textureSize, textureSize, THREE.RGBAFormat, THREE.UnsignedByteType
  );
  grassTexture.wrapS = THREE.RepeatWrapping;
  grassTexture.wrapT = THREE.RepeatWrapping;
  grassTexture.magFilter = THREE.LinearFilter;
  grassTexture.minFilter = THREE.LinearMipmapLinearFilter;
  grassTexture.generateMipmaps = true;
  grassTexture.colorSpace = THREE.SRGBColorSpace;
  grassTexture.needsUpdate = true;

  const grassBump = new THREE.DataTexture(
    bumpPixels, textureSize, textureSize, THREE.RGBAFormat, THREE.UnsignedByteType
  );
  grassBump.wrapS = THREE.RepeatWrapping;
  grassBump.wrapT = THREE.RepeatWrapping;
  grassBump.magFilter = THREE.LinearFilter;
  grassBump.minFilter = THREE.LinearMipmapLinearFilter;
  grassBump.generateMipmaps = true;
  grassBump.needsUpdate = true;

  material.map = grassTexture;
  material.bumpMap = grassBump;
  material.bumpScale = 0.075;

  const noiseGLSL = `
    float terrainHash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }
    float terrainNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(terrainHash(i), terrainHash(i + vec2(1.0, 0.0)), f.x),
        mix(terrainHash(i + vec2(0.0, 1.0)), terrainHash(i + vec2(1.0, 1.0)), f.x),
        f.y
      );
    }

    float riverGaussian(float x, float centre, float width) {
      float t = (x - centre) / width;
      return exp(-0.5 * t * t);
    }

    float terrainMainWidth(float station) {
      float pools = max(
        riverGaussian(station, -2850.0, 420.0),
        max(riverGaussian(station, 250.0, 520.0), riverGaussian(station, 2380.0, 460.0))
      );
      float pinch = max(
        riverGaussian(station, -1580.0, 300.0),
        max(riverGaussian(station, 1280.0, 320.0), riverGaussian(station, 3550.0, 280.0))
      );
      return clamp(
        14.0 + 4.2 * sin(station / 960.0 + 0.8) + 2.1 * sin(station / 370.0) +
        pools * 5.2 - pinch * 5.4, 9.2, 23.5
      );
    }

    float terrainMainDistance(vec2 p, out float station) {
      station = p.y;
      for (int i = 0; i < 2; i++) {
        float angle = station / 1200.0;
        float centreX = -900.0 + 840.0 * sin(angle);
        float slope = 0.7 * cos(angle);
        float curve = -(840.0 / 1440000.0) * sin(angle);
        float dx = p.x - centreX;
        float dz = p.y - station;
        float derivative = -dx * slope - dz;
        float second = 1.0 + slope * slope - dx * curve;
        station = clamp(station - derivative / max(0.2, second), -5000.0, 5000.0);
      }
      vec2 centre = vec2(-900.0 + 840.0 * sin(station / 1200.0), station);
      return length(p - centre);
    }

    float terrainTributaryWidth(float station) {
      float widePool = max(
        riverGaussian(station, -1450.0, 430.0),
        riverGaussian(station, 900.0, 400.0)
      );
      float narrowBar = max(
        riverGaussian(station, -300.0, 280.0),
        riverGaussian(station, 2050.0, 300.0)
      );
      return clamp(
        10.8 + 2.8 * sin(station / 720.0 - 0.4) +
        widePool * 3.8 - narrowBar * 3.0, 7.2, 17.5
      );
    }

    float terrainTributaryDistance(vec2 p, out float station) {
      station = p.x;
      for (int i = 0; i < 2; i++) {
        float angle = station / 650.0;
        float centreZ = 4200.0 + 180.0 * sin(angle);
        float slope = (180.0 / 650.0) * cos(angle);
        float curve = -(180.0 / 422500.0) * sin(angle);
        float dx = p.x - station;
        float dz = p.y - centreZ;
        float derivative = dx - dz * slope;
        float second = 1.0 + slope * slope - dz * curve;
        station = clamp(station - derivative / max(0.2, second), -3200.0, 3200.0);
      }
      vec2 centre = vec2(station, 4200.0 + 180.0 * sin(station / 650.0));
      return length(p - centre);
    }
  `;

  material.onBeforeCompile = (shader) => {
    terrainShader = shader;
    shader.uniforms.uDigMap = { value: pendingDigMap.texture };
    shader.uniforms.uDigMapOrigin = {
      value: new THREE.Vector2(pendingDigMap.originX, pendingDigMap.originZ),
    };
    shader.uniforms.uDigMapSize = { value: pendingDigMap.size };
    shader.uniforms.uDigCellSize = { value: pendingDigMap.cellSize };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTerrainWorld;
        varying vec3 vTerrainNormal;
      `)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vTerrainWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainNormal = normalize(mat3(modelMatrix) * objectNormal);
      `);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTerrainWorld;
        varying vec3 vTerrainNormal;
        uniform sampler2D uDigMap;
        uniform vec2 uDigMapOrigin;
        uniform float uDigMapSize;
        uniform float uDigCellSize;
        ${noiseGLSL}
      `)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 digCell = floor(vTerrainWorld.xz / uDigCellSize);
          vec2 digPixel = digCell - uDigMapOrigin;
          if (digPixel.x >= 0.0 && digPixel.y >= 0.0 &&
              digPixel.x < uDigMapSize && digPixel.y < uDigMapSize) {
            vec2 digUv = (digPixel + vec2(0.5)) / uDigMapSize;
            if (texture2D(uDigMap, digUv).r > 0.0) discard;
          }
        }
        {
          vec2 p = vTerrainWorld.xz;
          float macroNoise = terrainNoise(p * 0.018);
          float midNoise = terrainNoise(p * 0.15);
          float fineNoise = terrainNoise(p * 0.92);
          float flecks = terrainNoise(p * 2.7);
          float bladeLines = 1.0 - smoothstep(0.02, 0.18,
            abs(sin(p.x * 2.9 + sin(p.y * 0.73) * 1.7 + terrainNoise(p * 0.42) * 2.0)));
          float groundDetail = macroNoise * 0.16 + midNoise * 0.22 +
            fineNoise * 0.18 + flecks * 0.08 + bladeLines * 0.035;
          diffuseColor.rgb *= 0.76 + groundDetail;

          float slope = 1.0 - clamp(vTerrainNormal.y, 0.0, 1.0);
          float exposedRock = smoothstep(0.38, 0.78, slope);
          vec3 earthyRock = vec3(0.29, 0.285, 0.245) * (0.88 + fineNoise * 0.2);
          diffuseColor.rgb = mix(diffuseColor.rgb, earthyRock, exposedRock * 0.32);

          float soilSpeckle = smoothstep(0.72, 0.96, flecks) * (1.0 - exposedRock);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.25, 0.22, 0.16), soilSpeckle * 0.12);

          // Sandy riverbanks are painted directly into the terrain material.
          // This uses the same centreline/width equations as the water mesh,
          // so there is no separate strip that can float above or detach from shore.
          float mainEdgeDistance = 100000.0;
          float sideEdgeDistance = 100000.0;
          float mainSand = 0.0;
          float sideSand = 0.0;

          // Skip centreline projection almost everywhere on the map.
          if (abs(p.x - (-900.0 + 840.0 * sin(p.y / 1200.0))) < 72.0) {
            float mainStation;
            float mainDistance = terrainMainDistance(p, mainStation);
            float mainWidth = terrainMainWidth(mainStation);
            float mainWaterWidth = mainWidth * 1.2;
            mainEdgeDistance = mainDistance - mainWaterWidth;
            // Extend the existing sand band inward by 40% of the original
            // river half-width, measured from the new water edge.
            float mainSandInner = mainWaterWidth - mainWidth * 0.4;
            mainSand = smoothstep(mainSandInner - 2.4, mainSandInner + 2.8, mainDistance) *
              (1.0 - smoothstep(mainWidth + 14.0, mainWidth + 34.0, mainDistance));
          }

          if (abs(p.y - (4200.0 + 180.0 * sin(p.x / 650.0))) < 58.0) {
            float sideStation;
            float sideDistance = terrainTributaryDistance(p, sideStation);
            float sideWidth = terrainTributaryWidth(sideStation);
            float sideWaterWidth = sideWidth * 1.2;
            sideEdgeDistance = sideDistance - sideWaterWidth;
            float sideSandInner = sideWaterWidth - sideWidth * 0.4;
            sideSand = smoothstep(sideSandInner - 2.2, sideSandInner + 2.6, sideDistance) *
              (1.0 - smoothstep(sideWidth + 12.0, sideWidth + 30.0, sideDistance));
          }

          float sandMask = max(mainSand, sideSand);
          float sandGrain = terrainNoise(p * 0.11);
          float sandPatch = terrainNoise(p * 0.027 + vec2(17.3, 5.7));
          vec3 sandGold = vec3(0.66, 0.48, 0.25);
          vec3 sandOrange = vec3(0.53, 0.30, 0.16);
          vec3 sandPale = vec3(0.77, 0.65, 0.43);
          vec3 sandGrey = vec3(0.40, 0.39, 0.34);
          vec3 sandColor = mix(sandOrange, sandGold, smoothstep(0.18, 0.82, sandGrain));
          sandColor = mix(sandColor, sandPale, smoothstep(0.64, 0.94, sandGrain) * 0.48);
          sandColor = mix(sandColor, sandGrey, smoothstep(0.78, 0.94, sandPatch) * 0.56);
          float wetEdge = 1.0 - smoothstep(0.6, 6.5,
            min(mainEdgeDistance, sideEdgeDistance));
          sandColor = mix(sandColor * 0.72, sandColor, 1.0 - wetEdge * 0.58);
          sandColor *= 0.9 + sandGrain * 0.18;
          diffuseColor.rgb = mix(diffuseColor.rgb, sandColor, sandMask * 0.98);
        }
      `);
  };
  return material;
}

function createRenderedTerrainSampler(heightAt) {
  const chunksPerAxis = 14;
  const cellsPerChunk = 64;
  const step = (GRASS_RADIUS * 2) / (chunksPerAxis * cellsPerChunk);
  const vertexHeight = (x, z) => {
    const h = heightAt(x, z) ?? 0;
    const underPlaza = 1 - smoothstep(PLAZA_RADIUS - 8, PLAZA_RADIUS + 26, Math.hypot(x, z));
    return h - 0.62 * underPlaza;
  };

  return (x, z) => {
    const radial = Math.hypot(x, z);
    if (radial > GRASS_RADIUS || radial < POOL_RADIUS + 1.0) return null;

    // Sample the exact pair of triangles used by createTerrain(), rather than
    // sampling the smooth source function between rendered vertices.
    const gx = THREE.MathUtils.clamp((x + GRASS_RADIUS) / step, 0, chunksPerAxis * cellsPerChunk - 1e-5);
    const gz = THREE.MathUtils.clamp((z + GRASS_RADIUS) / step, 0, chunksPerAxis * cellsPerChunk - 1e-5);
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const tx = gx - ix;
    const tz = gz - iz;
    const x0 = -GRASS_RADIUS + ix * step;
    const z0 = -GRASS_RADIUS + iz * step;
    const a = vertexHeight(x0, z0);
    const b = vertexHeight(x0 + step, z0);
    const c = vertexHeight(x0, z0 + step);
    const d = vertexHeight(x0 + step, z0 + step);

    if (tx + tz <= 1) return a * (1 - tx - tz) + b * tx + c * tz;
    return b * (1 - tz) + c * (1 - tx) + d * (tx + tz - 1);
  };
}

function createFlowingWaterMaterial(baseColor) {
  let compiledShader = null;
  const material = new THREE.MeshStandardMaterial({
    color: baseColor,
    roughness: 0.42,
    metalness: 0.0,
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFlowTime = { value: 0 };
    compiledShader = shader;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vFlowWorld;
      `)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vFlowWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uFlowTime;
        varying vec3 vFlowWorld;
      `)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          float longWave = sin(vFlowWorld.x * 0.19 + vFlowWorld.z * 0.31 + uFlowTime * 1.25);
          float crossWave = sin(vFlowWorld.z * 0.57 - vFlowWorld.x * 0.09 - uFlowTime * 0.82);
          float glint = pow(max(0.0, longWave * 0.55 + crossWave * 0.45), 5.0);
          diffuseColor.rgb *= 0.88 + longWave * 0.045 + crossWave * 0.035;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.66, 0.84, 0.84), glint * 0.2);
        }
      `);
  };
  material.userData.setTime = (time) => {
    if (compiledShader) compiledShader.uniforms.uFlowTime.value = time;
  };
  return material;
}

function createBaseTerrainHeightFunction(routePoints) {
  return (x, z) => {
    if (Math.hypot(x, z) > GRASS_RADIUS + 30) return null;

    const broad = (valueNoise(x / 1750, z / 1750, 11) - 0.5) * 104;
    const rolling = (valueNoise(x / 520, z / 520, 17) - 0.5) * 42;
    const detail = (valueNoise(x / 175, z / 175, 23) - 0.5) * 16;
    const fineRelief = (valueNoise(x / 86, z / 86, 29) - 0.5) * 5.8;
    const microRelief = (valueNoise(x / 48, z / 48, 37) - 0.5) * 5.0 +
      (valueNoise(x / 21, z / 21, 41) - 0.5) * 1.8 +
      (valueNoise(x / 9, z / 9, 43) - 0.5) * 0.55;
    const ridgeNoise = 1 - Math.abs(valueNoise(x / 760, z / 760, 31) * 2 - 1);
    let height = broad + rolling + detail + fineRelief + microRelief + (ridgeNoise - 0.44) * 23;

    for (const [hx, hz, radius, peak] of HILLS) {
      const dx = x - hx, dz = z - hz;
      height += peak * Math.exp(-(dx * dx + dz * dz) / (2 * radius * radius));
    }

    for (const [ax, az, bx, bz, width, peak] of RIDGES) {
      const dx = bx - ax, dz = bz - az;
      const lengthSq = dx * dx + dz * dz;
      const t = THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / lengthSq, 0, 1);
      const nearestX = ax + dx * t, nearestZ = az + dz * t;
      const distance = Math.hypot(x - nearestX, z - nearestZ);
      const endFade = Math.min(1, 0.28 + Math.min(t, 1 - t) * 4.2);
      height += peak * Math.exp(-(distance * distance) / (2 * width * width)) * endFade;
    }

    const parkBlend = 1 - smoothstep(210, 390, Math.hypot(x, z));
    const houseBlend = 1 - smoothstep(38, 82, Math.hypot(x + 1600, z - 900));
    const trailBlend = 1 - smoothstep(12, 34, distanceToPolyline(x, z, routePoints));
    const protectedFlat = Math.max(parkBlend, houseBlend, trailBlend);
    height *= 1 - protectedFlat;

    const gullyNoise = valueNoise(x / 610, z / 610, 49);
    const gully = Math.pow(Math.max(0, 1 - Math.abs(gullyNoise * 2 - 1)), 5);
    const shallowErosion = Math.pow(Math.max(0, 1 - Math.abs(valueNoise(x / 245, z / 245, 53) * 2 - 1)), 4);
    height -= (gully * 10.5 + shallowErosion * 2.2) * (1 - protectedFlat);

    const ravines = [
      [-3900, -1800, -2600, -650, 34, 7.5],
      [900, -4300, 2050, -2750, 28, 6.2],
      [2500, 900, 3900, 2450, 31, 8.0],
      [-3050, 2550, -1450, 3650, 25, 5.8],
      [400, 1450, 1550, 2750, 22, 5.2],
    ];
    let erosion = 0;
    for (const [ax, az, bx, bz, width, depth] of ravines) {
      const distance = distanceToSegment2D(x, z, { x: ax, z: az }, { x: bx, z: bz });
      const channel = Math.exp(-Math.pow(distance / width, 2) * 1.7);
      const shoulder = Math.exp(-Math.pow(distance / (width * 2.8), 2) * 0.75);
      erosion = Math.max(erosion, channel * depth + shoulder * depth * 0.22);
    }
    height -= erosion * (1 - protectedFlat);
    const fieldX = x - MALL_SITE.x;
    const fieldZ = z - MALL_SITE.z;
    const hill = (cx, cz, rx, rz, peak) => peak * Math.exp(-0.5 * (
      ((fieldX - cx) / rx) ** 2 + ((fieldZ - cz) / rz) ** 2
    ));
    const meadowHeight = 12 +
      hill(-650, -300, 440, 380, 24) +
      hill(600, -250, 500, 430, 22) +
      hill(0, -1050, 380, 460, 17) +
      (valueNoise(x / 420, z / 420, 211) - 0.5) * 5 +
      (valueNoise(x / 760, z / 760, 223) - 0.5) * 3;
    const fieldBlend = 1 - smoothstep(1150, MALL_SITE.fieldRadius, Math.hypot(fieldX, fieldZ));
    height = THREE.MathUtils.lerp(height, meadowHeight, fieldBlend);
    const mallBlend = 1 - smoothstep(188, 292, Math.hypot(fieldX, fieldZ));
    height = THREE.MathUtils.lerp(height, MALL_SITE.baseY, mallBlend);
    return THREE.MathUtils.clamp(height, -65, 225);
  };
}

function createHeightFunction(baseHeightAt, riverProfiles, bridgeDeckTopY) {
  return (x, z) => {
    if (Math.hypot(x, z) > GRASS_RADIUS + 30) return null;
    let height = baseHeightAt(x, z) ?? 0;

    const mainStation = mainRiverStation(x, z);
    const mainWidth = mainRiverHalfWidth(mainStation.station);
    const mainSurface = riverProfiles.mainSurface(mainStation.station);
    const mainDepth = riverProfiles.mainDepth(mainStation.station);
    const mainDistance = mainStation.distance;
    const mainWaterWidth = mainWidth * RIVER_WATER_WIDTH_SCALE;
    const mainProfile = mainDistance <= mainWaterWidth
      ? mainSurface - mainDepth +
        smoothstep(mainWidth * 0.28, mainWaterWidth, mainDistance) * mainDepth
      : mainSurface + smoothstep(mainWaterWidth, mainWaterWidth + 18, mainDistance) * 1.45;
    const mainBankBlend = 1 - smoothstep(mainWaterWidth + 15, mainWaterWidth + 58, mainDistance);
    height = THREE.MathUtils.lerp(height, mainProfile, mainBankBlend);

    const sideStation = tributaryStation(x, z);
    const sideWidth = tributaryHalfWidth(sideStation.station);
    const sideSurface = riverProfiles.tributarySurface(sideStation.station);
    const sideDepth = riverProfiles.tributaryDepth(sideStation.station);
    const sideDistance = sideStation.distance;
    const sideWaterWidth = sideWidth * RIVER_WATER_WIDTH_SCALE;
    const sideProfile = sideDistance <= sideWaterWidth
      ? sideSurface - sideDepth +
        smoothstep(sideWidth * 0.28, sideWaterWidth, sideDistance) * sideDepth
      : sideSurface + smoothstep(sideWaterWidth, sideWaterWidth + 16, sideDistance) * 1.25;
    const tributaryBankBlend = 1 - smoothstep(sideWaterWidth + 14, sideWaterWidth + 52, sideDistance);
    height = THREE.MathUtils.lerp(height, sideProfile, tributaryBankBlend);

    // Only the bridge approach is lowered. Outside its feathered footprint,
    // preserve the unmodified local terrain elevation.
    const bridgeApproachX = 1 - smoothstep(45, 190, Math.abs(x + 692));
    const bridgeApproachZ = 1 - smoothstep(8, 22, Math.abs(z - 300));
    const bridgeApproachBlend = bridgeApproachX * bridgeApproachZ;
    const bridgeTarget = THREE.MathUtils.lerp(height, bridgeDeckTopY - 0.18, bridgeApproachBlend);
    height = Math.min(height, bridgeTarget);

    return THREE.MathUtils.clamp(height, -65, 225);
  };
}

function createWorldChunkStreamer({ mobile = false, scene, renderables } = {}) {
  const jobs = [];
  const LOAD_RADIUS = mobile ? 1250 : 1480;
  const UNLOAD_RADIUS = mobile ? 1900 : 2200;
  // Keep the first launch bounded on desktop too. Remaining terrain and
  // river chunks are streamed in as the player moves.
  const initialJobLimit = mobile ? 8 : 16;
  let loaded = 0;
  let unloadedTotal = 0;
  let currentPlayerX = -1600;
  let currentPlayerZ = 900;

  function enqueue(x, z, type, build, onUnload = null) {
    jobs.push({ x, z, type, build, onUnload, done: false, loading: false, promise: null, object: null, order: jobs.length });
  }

  function nearbyJobs(x, z) {
    return jobs.filter((job) => !job.done && !job.loading && Math.hypot(job.x - x, job.z - z) <= LOAD_RADIUS)
      .sort((a, b) => {
        const da = Math.hypot(a.x - x, a.z - z);
        const db = Math.hypot(b.x - x, b.z - z);
        const priority = { terrain: 0, river: 1, forest: 2, rocks: 3, cover: 4 };
        return (priority[a.type] || 0) - (priority[b.type] || 0) || da - db || a.order - b.order;
      });
  }

  function buildOne(job) {
    if (!job || job.done || job.loading) return job?.promise || null;
    let result;
    try { result = job.build(); }
    catch (error) {
      job.done = true;
      console.error('[World streaming] Chunk failed:', job.type, job.x, job.z, error);
      return null;
    }
    if (result && typeof result.then === 'function') {
      job.loading = true;
      job.promise = Promise.resolve(result).then((object) => {
        const resolved = object || null;
        const distance = Math.hypot(job.x - currentPlayerX, job.z - currentPlayerZ);
        if (resolved && distance > UNLOAD_RADIUS) {
          job.onUnload?.(resolved);
          removeChunkMesh(resolved, renderables);
          job.object = null;
          job.done = false;
          return null;
        }
        job.object = resolved;
        job.done = true;
        if (job.object) loaded++;
        return job.object;
      }).catch((error) => {
        job.done = true;
        job.object = null;
        console.error('[World streaming] Async chunk failed:', job.type, job.x, job.z, error);
        return null;
      }).finally(() => {
        job.loading = false;
        job.promise = null;
      });
      return job.promise;
    }
    job.object = result || null;
    job.done = true;
    if (job.object) loaded++;
    return null;
  }

  function pendingNear(x, z) {
    let count = 0;
    for (const job of jobs) {
      if (!job.done && Math.hypot(job.x - x, job.z - z) <= LOAD_RADIUS) count++;
    }
    return count;
  }

  function unloadFar(x, z, maxUnloads = 2) {
    let count = 0;
    for (const job of jobs) {
      if (count >= maxUnloads) break;
      if (!job.done || job.loading || !job.object) continue;
      if (Math.hypot(job.x - x, job.z - z) <= UNLOAD_RADIUS) continue;
      const object = job.object;
      job.onUnload?.(object);
      removeChunkMesh(object, renderables);
      job.object = null;
      job.done = false;
      loaded = Math.max(0, loaded - 1);
      unloadedTotal++;
      count++;
    }
    return count;
  }

  return {
    enqueue,
    prime(x, z, count = 2) {
      const nearby = nearbyJobs(x, z);
      for (let i = 0; i < Math.min(count, nearby.length); i++) buildOne(nearby[i]);
    },
    async preloadNearby(x, z, onProgress = () => {}) {
      currentPlayerX = x;
      currentPlayerZ = z;
      const nearby = nearbyJobs(x, z);
      const buildLimit = Math.min(nearby.length, initialJobLimit);
      for (let i = 0; i < buildLimit; i++) {
        const job = nearby[i];
        const task = buildOne(job);
        if (task) await task;
        const yieldInterval = mobile ? 1 : 2;
        if (i % yieldInterval === yieldInterval - 1 || i === buildLimit - 1) {
          onProgress(mobile
            ? 'Готовим стартовую область... ' + Math.round((i + 1) / buildLimit * 100) + '%'
            : 'Подготавливаем ближайший мир... ' + Math.round((i + 1) / buildLimit * 100) + '%');
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }
      if (mobile && nearby.length > buildLimit) onProgress('Стартовая область готова. Остальной мир будет подгружаться во время игры.');
      return buildLimit;
    },
    update(x, z) {
      currentPlayerX = x;
      currentPlayerZ = z;
      unloadFar(x, z, mobile ? 1 : 2);
      const nearby = nearbyJobs(x, z);
      if (nearby.length) buildOne(nearby[0]);
      return this.updateProgress(x, z);
    },
    updateProgress(x, z) {
      const pending = pendingNear(x, z);
      return { loaded, pending, percent: pending ? Math.round(loaded / (loaded + pending) * 100) : 100 };
    },
    unloadFar,
    get loaded() { return loaded; },
    get unloaded() { return unloadedTotal; },
    get progress() { return { loaded, pending: jobs.filter((job) => !job.done).length, unloaded: unloadedTotal }; },
  };
}

function createTerrain(scene, heightAt, renderables, streamer, terrainBuildOptions = {}) {
  const chunksPerAxis = 14;
  const cellsPerChunk = 64;
  const chunkSize = (GRASS_RADIUS * 2) / chunksPerAxis;
  const low = new THREE.Color(0x3c5a32);
  const grass = new THREE.Color(0x557542);
  const high = new THREE.Color(0x64704b);
  const rock = new THREE.Color(0x777461);
  const material = createTerrainMaterial();
  const chunks = [];
  let terrainWorker = null;
  let nextRequestId = 1;
  const requests = new Map();

  try {
    if (typeof Worker === 'function') {
      terrainWorker = new Worker(new URL('./terrain-worker.js', import.meta.url), { type: 'module' });
      terrainWorker.addEventListener('message', (event) => {
        const message = event.data || {};
        const request = requests.get(message.id);
        if (!request) return;
        requests.delete(message.id);
        const data = message.data;
        const isIndexBuffer = (value) => value instanceof Uint16Array || value instanceof Uint32Array;
        const vertexCount = data?.positions instanceof Float32Array ? data.positions.length / 3 : 0;
        const buffersValid = Boolean(
          data &&
          data.positions instanceof Float32Array &&
          data.colors instanceof Float32Array &&
          data.uvs instanceof Float32Array &&
          data.normals instanceof Float32Array &&
          isIndexBuffer(data.indices) &&
          isIndexBuffer(data.lowIndices) &&
          Number.isInteger(vertexCount) && vertexCount > 0 &&
          data.colors.length === vertexCount * 3 &&
          data.uvs.length === vertexCount * 2 &&
          data.normals.length === vertexCount * 3 &&
          data.indices.length > 0 &&
          data.indices.every((index) => index < vertexCount) &&
          data.lowIndices.every((index) => index < vertexCount) &&
          Number.isFinite(data.centerX) &&
          Number.isFinite(data.centerZ)
        );
        if (message.error || message.protocol !== TERRAIN_WORKER_PROTOCOL || !buffersValid) {
          // A page can outlive a service-worker update. If an old Worker is
          // still running, rebuild with the current generator instead of
          // creating BufferAttributes from missing arrays.
          try { request.resolve(generateTerrainChunkData(request.options)); }
          catch (error) { request.reject(error); }
          return;
        }
        request.resolve(message.data);
      });
      terrainWorker.addEventListener('error', () => {
        terrainWorker?.terminate();
        terrainWorker = null;
        for (const [id, request] of requests) {
          requests.delete(id);
          try { request.resolve(generateTerrainChunkData(request.options)); }
          catch (error) { request.reject(error); }
        }
      });
    }
  } catch (error) {
    terrainWorker = null;
    console.warn('[Terrain worker] Background generation unavailable; using local generation.', error);
  }

  function requestTerrainData(options) {
    if (!terrainWorker) return Promise.resolve().then(() => generateTerrainChunkData(options));
    const id = nextRequestId++;
    return new Promise((resolve, reject) => {
      requests.set(id, { resolve, reject, options });
      try { terrainWorker.postMessage({ id, options }); }
      catch (error) {
        requests.delete(id);
        try { resolve(generateTerrainChunkData(options)); }
        catch (fallbackError) { reject(fallbackError); }
      }
    });
  }

  function onNextFrame(build) {
    return new Promise((resolve, reject) => {
      const run = () => { try { resolve(build()); } catch (error) { reject(error); } };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else setTimeout(run, 0);
    });
  }

  function createTerrainMeshes(data) {
    if (!data) return null;
    const geometry = new THREE.BufferGeometry();
    // Worker indexes are transferred as typed arrays. BufferGeometry.setIndex()
    // accepts a BufferAttribute or a plain JS Array, not a raw typed array. Wrap
    // typed indexes explicitly so WebGLAttributes can read index.array.byteLength.
    const isIndexBuffer = (value) => value instanceof Uint16Array || value instanceof Uint32Array;
    const asIndexAttribute = (value) => {
      if (value?.isBufferAttribute) return value;
      if (isIndexBuffer(value)) return new THREE.BufferAttribute(value, 1);
      return value; // Keep ordinary JS arrays compatible with BufferGeometry.setIndex().
    };
    const lowIndices = isIndexBuffer(data.lowIndices) ? data.lowIndices : data.indices;
    const vertexCount = data.positions instanceof Float32Array ? data.positions.length / 3 : 0;
    if (!(data.positions instanceof Float32Array) ||
      !(data.colors instanceof Float32Array) ||
      !(data.uvs instanceof Float32Array) ||
      !isIndexBuffer(data.indices) ||
      !isIndexBuffer(lowIndices) ||
      !Number.isInteger(vertexCount) || vertexCount <= 0 ||
      data.colors.length !== vertexCount * 3 ||
      data.uvs.length !== vertexCount * 2 ||
      data.indices.length === 0) {
      geometry.dispose();
      console.warn('[Terrain] Invalid worker buffers; skipping malformed chunk.', data?.cx, data?.cz);
      return null;
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    geometry.setIndex(asIndexAttribute(data.indices));
    if (data.normals instanceof Float32Array && data.normals.length === data.positions.length) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    } else {
      // Compatibility fallback for terrain data generated by the previous
      // Worker protocol. Prefer its full padded index, when available.
      geometry.setIndex(asIndexAttribute(data.normalIndices || data.indices));
      geometry.computeVertexNormals();
      geometry.setIndex(asIndexAttribute(data.indices));
    }
    geometry.translate(-data.centerX, 0, -data.centerZ);

    const lowGeometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      lowGeometry.setAttribute(name, new THREE.BufferAttribute(attribute.array.slice(), attribute.itemSize, attribute.normalized));
    }
    lowGeometry.setIndex(asIndexAttribute(lowIndices));
    // Keep terrain attributes as regular BufferAttributes. The custom interleaved
    // VBO path can produce a missing backing array on some WebGL/Three.js paths,
    // which makes the terrain mesh fail during reflection/depth uploads.
    lowGeometry.computeBoundingSphere();
    geometry.computeBoundingSphere();

    const lod = new THREE.Group();
    lod.name = `terrain-lod-${data.cx}-${data.cz}`;
    lod.position.set(data.centerX, 0, data.centerZ);
    lod.userData.chunkType = 'terrain';

    const groupId = `terrain-${data.cx}-${data.cz}`;
    const metadata = {
      distanceLodGroup: groupId, distanceLodSwitch: 1650,
      distanceLodCenterX: data.centerX, distanceLodCenterZ: data.centerZ,
    };
    const detailed = new THREE.Mesh(geometry, material);
    detailed.receiveShadow = true;
    detailed.castShadow = false;
    detailed.userData.noCollider = true;
    detailed.userData.chunkOwnsGeometry = true;
    detailed.userData.distanceLodGroup = metadata.distanceLodGroup;
    detailed.userData.distanceLodLevel = 0;
    detailed.userData.distanceLodSwitch = metadata.distanceLodSwitch;
    detailed.userData.distanceLodCenterX = metadata.distanceLodCenterX;
    detailed.userData.distanceLodCenterZ = metadata.distanceLodCenterZ;
    detailed.name = `terrain-high-${data.cx}-${data.cz}`;
    registerChunkMesh(detailed, renderables, 6200);

    const distant = new THREE.Mesh(lowGeometry, material);
    distant.receiveShadow = false;
    distant.castShadow = false;
    distant.userData.noCollider = true;
    distant.userData.chunkOwnsGeometry = true;
    distant.userData.distanceLodGroup = metadata.distanceLodGroup;
    distant.userData.distanceLodLevel = 1;
    distant.userData.distanceLodSwitch = metadata.distanceLodSwitch;
    distant.userData.distanceLodCenterX = metadata.distanceLodCenterX;
    distant.userData.distanceLodCenterZ = metadata.distanceLodCenterZ;
    distant.name = `terrain-low-${data.cx}-${data.cz}`;
    registerChunkMesh(distant, renderables, 6200);
    lod.add(detailed, distant);
    scene.add(lod);
    chunks.push(lod);
    return lod;
  }

  const chunkCoordinates = [];
  for (let cz = 0; cz < chunksPerAxis; cz++) {
    for (let cx = 0; cx < chunksPerAxis; cx++) chunkCoordinates.push({ cx, cz });
  }
  chunkCoordinates.sort((a, b) => {
    const ax = -GRASS_RADIUS + (a.cx + 0.5) * chunkSize;
    const az = -GRASS_RADIUS + (a.cz + 0.5) * chunkSize;
    const bx = -GRASS_RADIUS + (b.cx + 0.5) * chunkSize;
    const bz = -GRASS_RADIUS + (b.cz + 0.5) * chunkSize;
    return Math.hypot(ax + 1600, az - 900) - Math.hypot(bx + 1600, bz - 900);
  });

  const workerOptions = {
    chunkSize, cellsPerChunk, grassRadius: GRASS_RADIUS, poolRadius: POOL_RADIUS,
    plazaRadius: PLAZA_RADIUS, routePoints: terrainBuildOptions.routePoints || [],
    bridgeDeckTopY: terrainBuildOptions.bridgeDeckTopY ?? 0,
    colors: {
      low: [low.r, low.g, low.b], grass: [grass.r, grass.g, grass.b],
      high: [high.r, high.g, high.b], rock: [rock.r, rock.g, rock.b],
    },
  };
  for (const { cx, cz } of chunkCoordinates) {
    const originX = -GRASS_RADIUS + cx * chunkSize;
    const originZ = -GRASS_RADIUS + cz * chunkSize;
    const options = { ...workerOptions, cx, cz, originX, originZ };
    streamer.enqueue(originX + chunkSize * 0.5, originZ + chunkSize * 0.5, 'terrain', () =>
      requestTerrainData(options).then((data) => onNextFrame(() => createTerrainMeshes(data))),
      (lod) => {
        const index = chunks.indexOf(lod);
        if (index >= 0) chunks.splice(index, 1);
      }
    );
  }
  return chunks;
}

function makeRibbon(points, halfWidth, y, heightAt = null, tangentPoints = points, indexOffset = 0) {
  const positions = [];
  const indices = [];
  for (let i = 0; i < points.length; i++) {
    const globalIndex = i + indexOffset;
    const prev = tangentPoints[Math.max(0, globalIndex - 1)];
    const next = tangentPoints[Math.min(tangentPoints.length - 1, globalIndex + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const length = Math.hypot(dx, dz) || 1;
    const nx = -dz / length;
    const nz = dx / length;
    const p = points[i];
    const width = typeof halfWidth === 'function' ? halfWidth(p) : halfWidth;
    const level = typeof y === 'function' ? y(p) : y;
    const leftX = p.x + nx * width, leftZ = p.z + nz * width;
    const rightX = p.x - nx * width, rightZ = p.z - nz * width;
    positions.push(
      leftX, heightAt ? (heightAt(leftX, leftZ) ?? level) : level, leftZ,
      rightX, heightAt ? (heightAt(rightX, rightZ) ?? level) : level, rightZ
    );
    if (i < points.length - 1) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}


function addShorelineChunks(scene, points, halfWidthAt, surfaceAt, sampledTerrainAt, analyticTerrainAt, name, streamer = null) {
  const rows = [-0.9, 0, 1.5, 4, 7.5, 12, 18, 26];
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.98,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const wetSand = new THREE.Color(0x716650);
  const sand = new THREE.Color(0xa88f65);
  const drySand = new THREE.Color(0x94845f);
  const grassEdge = new THREE.Color(0x65764d);
  const color = new THREE.Color();
  const normal = new THREE.Vector3();
  const meshes = [];
  const pointsPerChunk = 24;

  for (let start = 0, part = 0; start < points.length - 1; start += pointsPerChunk, part++) {
    const end = Math.min(points.length - 1, start + pointsPerChunk);
    const anchor = points[Math.floor((start + end) * 0.5)];
    const buildPart = () => {
    const count = end - start + 1;
    const positions = [];
    const colors = [];
    const indices = [];

    for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
      const side = sideIndex === 0 ? -1 : 1;
      const sideOffset = sideIndex * count * rows.length;
      for (let i = 0; i < count; i++) {
        const globalIndex = start + i;
        const previous = points[Math.max(0, globalIndex - 1)];
        const next = points[Math.min(points.length - 1, globalIndex + 1)];
        const tangentX = next.x - previous.x;
        const tangentZ = next.z - previous.z;
        const tangentLength = Math.hypot(tangentX, tangentZ) || 1;
        normal.set(-tangentZ / tangentLength, 0, tangentX / tangentLength);
        const point = points[globalIndex];
        const waterHalfWidth = halfWidthAt(point);
        const surfaceY = surfaceAt(point);
        const shorelineNoise = (valueNoise(point.x / 54, point.z / 54, 117 + side * 9) - 0.5) * 1.1;

        for (let row = 0; row < rows.length; row++) {
          const offset = rows[row] + (row > 1 ? shorelineNoise * (row / (rows.length - 1)) : 0);
          const lateral = waterHalfWidth + offset;
          const x = point.x + normal.x * lateral * side;
          const z = point.z + normal.z * lateral * side;
          const sampledY = sampledTerrainAt(x, z);
          const analyticY = analyticTerrainAt(x, z);
          let y;

          if (offset <= 0) {
            // The first strip tucks just beneath the water surface, hiding tiny gaps.
            y = surfaceY - 0.12 + (offset + 0.9) * 0.11;
          } else {
            // Follow the smooth height function near the water, then merge into
            // the exact triangles used by the visible terrain mesh.
            const smoothGround = (analyticY ?? sampledY ?? surfaceY + 1.4) + 0.025;
            const renderedGround = (sampledY ?? analyticY ?? surfaceY + 1.4) + 0.025;
            const merge = smoothstep(17, 26, offset);
            y = Math.max(surfaceY + 0.018, THREE.MathUtils.lerp(smoothGround, renderedGround, merge));
          }

          positions.push(x, y, z);

          const progress = THREE.MathUtils.clamp((offset + 0.9) / 26.9, 0, 1);
          if (progress < 0.30) color.copy(wetSand).lerp(sand, progress / 0.30);
          else if (progress < 0.76) color.copy(sand).lerp(drySand, (progress - 0.30) / 0.46);
          else color.copy(drySand).lerp(grassEdge, (progress - 0.76) / 0.24);
          const grain = 0.94 + valueNoise(x / 13, z / 13, 129) * 0.12;
          colors.push(color.r * grain, color.g * grain, color.b * grain);
        }
      }

      for (let i = 0; i < count - 1; i++) {
        for (let row = 0; row < rows.length - 1; row++) {
          const a = sideOffset + i * rows.length + row;
          const b = a + 1;
          const c = sideOffset + (i + 1) * rows.length + row;
          const d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const bank = new THREE.Mesh(geometry, material);
    bank.name = name + "-" + part;
    bank.renderOrder = 1;
    bank.receiveShadow = true;
    bank.castShadow = false;
    bank.frustumCulled = true;
    bank.userData.noCollider = true;
    bank.userData.chunkOwnsGeometry = true;
    bank.geometry.computeBoundingSphere();
    scene.add(bank);
    meshes.push(bank);
    return bank;
    };
    if (streamer) streamer.enqueue(anchor.x, anchor.z, 'river', buildPart, (mesh) => {
      const index = meshes.indexOf(mesh);
      if (index >= 0) meshes.splice(index, 1);
    });
    else buildPart();
  }

  return meshes;
}

function pointInReservedArea(x, z, routePoints) {
  if (Math.hypot(x, z) < 245) return true;
  if (Math.hypot(x + 1600, z - 900) < 62) return true;
  if (Math.hypot(x - MALL_SITE.x, z - MALL_SITE.z) < MALL_SITE.clearRadius) return true;
  if (distanceToPolyline(x, z, routePoints) < 22) return true;
  if (Math.abs(x - mainRiverX(z)) < 70) return true;
  if (Math.abs(z - tributaryZ(x)) < 52) return true;
  return false;
}

function createChunkRandom(cx, cz, salt = 1) {
  const seed = (
    Math.imul(cx | 0, 73856093) ^
    Math.imul(cz | 0, 19349663) ^
    Math.imul(salt | 0, 83492791)
  ) >>> 0;
  return seededRandom(seed || 1);
}

function createForests(scene, heightAt, routePoints, rnd, renderables) {
  const trees = [];
  const treeById = new Map();
  const depletedIds = new Map();
  const damagedHealth = new Map();
  const TREE_RESPAWN_MS = 10 * 60 * 1000;
  const chunkSize = 640;
  const cell = 16;
  const half = GRASS_RADIUS - 80;
  const collisionCellSize = 16;
  const collisionGrid = new Map();
  const chunks = new Map();
  const generated = new Set();
  const pendingChunks = new Map();
  let unloadTick = 0;
  let lastPlayerX = -1600, lastPlayerZ = 900;
  let nextWorkerRequestId = 1;
  let forestWorker = null;
  const workerRequests = new Map();
  try {
    if (typeof Worker === 'function') {
      forestWorker = new Worker(new URL('./chunk-worker.js', import.meta.url), { type: 'module' });
      forestWorker.addEventListener('message', (event) => {
        const message = event.data || {};
        const request = workerRequests.get(message.id);
        if (!request) return;
        workerRequests.delete(message.id);
        try {
          request.resolve(Array.isArray(message.trees) ? message.trees : generateForestChunkData(request.options));
        } catch (error) { request.reject(error); }
      });
      forestWorker.addEventListener('error', () => {
        forestWorker?.terminate();
        forestWorker = null;
        for (const [id, request] of workerRequests) {
          workerRequests.delete(id);
          try { request.resolve(generateForestChunkData(request.options)); }
          catch (error) { request.reject(error); }
        }
      });
    }
  } catch (error) {
    forestWorker = null;
    console.warn('[World worker] Background generation unavailable; using local generation.', error);
  }
  function generateCandidates(options) {
    if (!forestWorker) return Promise.resolve().then(() => generateForestChunkData(options));
    const id = nextWorkerRequestId++;
    return new Promise((resolve, reject) => {
      workerRequests.set(id, { resolve, reject, options });
      try { forestWorker.postMessage({ id, options }); }
      catch (error) {
        workerRequests.delete(id);
        try { resolve(generateForestChunkData(options)); }
        catch (fallbackError) { reject(fallbackError); }
      }
    });
  }

  const chunkBuildQueue = [];
  let chunkBuildFrameScheduled = false;
  function processChunkBuildQueue() {
    chunkBuildFrameScheduled = false;
    const job = chunkBuildQueue.shift();
    if (job) {
      try { job.resolve(job.build()); }
      catch (error) { job.reject(error); }
    }
    if (chunkBuildQueue.length) scheduleChunkBuildFrame();
  }
  function scheduleChunkBuildFrame() {
    if (chunkBuildFrameScheduled) return;
    chunkBuildFrameScheduled = true;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(processChunkBuildQueue);
    else setTimeout(processChunkBuildQueue, 0);
  }
  function scheduleChunkBuild(build) {
    return new Promise((resolve, reject) => {
      chunkBuildQueue.push({ build, resolve, reject });
      scheduleChunkBuildFrame();
    });
  }
  const trunkGeometry = new THREE.CylinderGeometry(0.25, 0.48, 8, 7);
  const crownGeometries = [
    new THREE.IcosahedronGeometry(5.3, 0),
    new THREE.DodecahedronGeometry(5.0, 0),
    new THREE.SphereGeometry(4.8, 8, 6),
    new THREE.OctahedronGeometry(5.0, 0),
    new THREE.TetrahedronGeometry(5.2, 0),
    new THREE.ConeGeometry(4.9, 10.8, 7, 1),
    new THREE.ConeGeometry(5.4, 12.2, 6, 2),
    new THREE.ConeGeometry(4.4, 13.6, 9, 2),
  ];
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: 0x59432f, roughness: 1 });
  const crownMaterials = Array.from({ length: 8 }, () =>
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.98, flatShading: true })
  );
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  function addTreeToCollision(tree) {
    tree.radius = 0.48 * tree.scale;
    tree.seed = tree.rotation;
    tree.minY = tree.y;
    tree.maxY = tree.y + 8 * tree.scale;
    tree.respawnAt = depletedIds.get(tree.id) || 0;
    tree.removed = tree.respawnAt > Date.now();
    const savedHealth = damagedHealth.get(tree.id);
    if (savedHealth && !tree.removed) tree.health = savedHealth;
    if (!tree.removed) depletedIds.delete(tree.id);
    const cx = Math.floor(tree.x / collisionCellSize);
    const cz = Math.floor(tree.z / collisionCellSize);
    const key = `${cx},${cz}`;
    let bucket = collisionGrid.get(key);
    if (!bucket) { bucket = []; collisionGrid.set(key, bucket); }
    bucket.push(tree);
    treeById.set(tree.id, tree);
    trees.push(tree);
  }

  function generateChunk(cx, cz) {
    const key = `${cx},${cz}`;
    if (generated.has(key)) return pendingChunks.get(key) || Promise.resolve(false);
    generated.add(key);
    const request = generateCandidates({ cx, cz, chunkSize, cell, half, routePoints }).then((candidates) =>
      scheduleChunkBuild(() => {
      const centerX = (cx + 0.5) * chunkSize;
      const centerZ = (cz + 0.5) * chunkSize;
      if (Math.hypot(centerX - lastPlayerX, centerZ - lastPlayerZ) > 1960) {
        generated.delete(key);
        return false;
      }
      const bucket = { trees: [], variants: [[], [], [], [], [], [], [], []], interactiveMeshes: [] };
      for (const candidate of candidates) {
        if (Math.hypot(candidate.x - MALL_SITE.x, candidate.z - MALL_SITE.z) < MALL_SITE.clearRadius) continue;
        const tree = { ...candidate, y: heightAt(candidate.x, candidate.z) ?? 0 };
        bucket.trees.push(tree);
        bucket.variants[(tree.pine ? 5 : 0) + tree.variant].push(tree);
        addTreeToCollision(tree);
      }
      if (!bucket.trees.length) { chunks.set(key, bucket); return true; }
      const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, bucket.trees.length);
      configureDynamicInstanceBuffer(trunks);
      trunks.userData.noCollider = true;
      trunks.userData.treeInstances = bucket.trees;
      for (let i = 0; i < bucket.trees.length; i++) {
        const tree = bucket.trees[i];
        quaternion.setFromAxisAngle(up, tree.rotation);
        position.set(tree.x, tree.y + 4 * tree.scale, tree.z);
        scale.set(tree.scale, tree.scale, tree.scale);
        if (tree.removed) matrix.makeScale(0, 0, 0); else matrix.compose(position, quaternion, scale);
        trunks.setMatrixAt(i, matrix);
        tree.trunkMesh = trunks;
        tree.trunkInstanceId = i;
      }
      trunks.instanceMatrix.needsUpdate = true;
      trunks.castShadow = true; trunks.receiveShadow = true;
      trunks.name = `forest-trunks-${key}`;
      registerChunkMesh(trunks, renderables, 2800, true);
      scene.add(trunks); bucket.interactiveMeshes.push(trunks);
      for (let variant = 0; variant < bucket.variants.length; variant++) {
        const group = bucket.variants[variant];
        if (!group.length) continue;
        const crowns = new THREE.InstancedMesh(crownGeometries[variant], crownMaterials[variant], group.length);
        configureDynamicInstanceBuffer(crowns);
        for (let i = 0; i < group.length; i++) {
          const tree = group[i];
          quaternion.setFromAxisAngle(up, tree.rotation);
          const crownY = tree.pine ? [9.4, 10.0, 10.6][tree.variant] : [8.0, 8.1, 7.8, 8.2, 8.0][tree.variant];
          const width = tree.pine ? [1.16, 1.12, 1.04][tree.variant] : [1.25, 1.22, 1.34, 1.12, 1.28][tree.variant];
          const height = tree.pine ? [1.08, 1.16, 1.24][tree.variant] : [1.12, 1.05, 0.82, 1.12, 1.18][tree.variant];
          position.set(tree.x, tree.y + crownY * tree.scale, tree.z);
          scale.set(tree.scale * width, tree.scale * height, tree.scale * width);
          if (tree.removed) matrix.makeScale(0, 0, 0); else matrix.compose(position, quaternion, scale);
          crowns.setMatrixAt(i, matrix);
          const baseHue = tree.pine ? 0.315 : 0.295;
          const hueRange = tree.pine ? 0.022 : 0.035;
          crowns.setColorAt(i, new THREE.Color().setHSL(baseHue + tree.hue * hueRange,
            tree.pine ? 0.58 + tree.hue * 0.12 : 0.54 + tree.hue * 0.12,
            (tree.pine ? 0.14 : 0.17) + tree.hue * (tree.pine ? 0.055 : 0.065)));
          tree.crownMesh = crowns; tree.crownInstanceId = i;
        }
        crowns.instanceMatrix.needsUpdate = true;
        if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
        crowns.userData.noCollider = true; crowns.castShadow = true; crowns.receiveShadow = true;
        crowns.name = `forest-crowns-${key}-${variant}`;
        crowns.userData.treeInstances = group;
        crowns.userData.distanceLodGroup = `forest-${key}`;
        crowns.userData.distanceLodLevel = 0;
        crowns.userData.distanceLodSwitch = 1550;
        crowns.userData.distanceLodCenterX = (cx + 0.5) * chunkSize;
        crowns.userData.distanceLodCenterZ = (cz + 0.5) * chunkSize;
        registerChunkMesh(crowns, renderables, 2800, true);
        scene.add(crowns); bucket.interactiveMeshes.push(crowns);
      }

      const lowCrowns = new THREE.InstancedMesh(crownGeometries[4], crownMaterials[4], bucket.trees.length);
      configureDynamicInstanceBuffer(lowCrowns);
      lowCrowns.userData.noCollider = true;
      lowCrowns.userData.treeInstances = bucket.trees;
      lowCrowns.name = `forest-crowns-low-${key}`;
      lowCrowns.userData.distanceLodGroup = `forest-${key}`;
      lowCrowns.userData.distanceLodLevel = 1;
      lowCrowns.userData.distanceLodSwitch = 1550;
      lowCrowns.userData.distanceLodCenterX = (cx + 0.5) * chunkSize;
      lowCrowns.userData.distanceLodCenterZ = (cz + 0.5) * chunkSize;
      for (let i = 0; i < bucket.trees.length; i++) {
        const tree = bucket.trees[i];
        const crownY = tree.pine ? [9.4, 10.0, 10.6][tree.variant] : [8.0, 8.1, 7.8, 8.2, 8.0][tree.variant];
        const width = tree.pine ? [1.16, 1.12, 1.04][tree.variant] : [1.25, 1.22, 1.34, 1.12, 1.28][tree.variant];
        const height = tree.pine ? [1.08, 1.16, 1.24][tree.variant] : [1.12, 1.05, 0.82, 1.12, 1.18][tree.variant];
        quaternion.setFromAxisAngle(up, tree.rotation);
        position.set(tree.x, tree.y + crownY * tree.scale, tree.z);
        scale.set(tree.scale * width, tree.scale * height, tree.scale * width);
        if (tree.removed) matrix.makeScale(0, 0, 0); else matrix.compose(position, quaternion, scale);
        lowCrowns.setMatrixAt(i, matrix);
        const baseHue = tree.pine ? 0.315 : 0.295;
        lowCrowns.setColorAt(i, new THREE.Color().setHSL(
          baseHue + tree.hue * (tree.pine ? 0.022 : 0.035),
          tree.pine ? 0.58 + tree.hue * 0.12 : 0.54 + tree.hue * 0.12,
          (tree.pine ? 0.14 : 0.17) + tree.hue * (tree.pine ? 0.055 : 0.065)
        ));
        tree.crownLodMesh = lowCrowns;
        tree.crownLodInstanceId = i;
      }
      lowCrowns.instanceMatrix.needsUpdate = true;
      if (lowCrowns.instanceColor) lowCrowns.instanceColor.needsUpdate = true;
      lowCrowns.castShadow = false;
      lowCrowns.receiveShadow = false;
      registerChunkMesh(lowCrowns, renderables, 2800, true);
      scene.add(lowCrowns);
      bucket.interactiveMeshes.push(lowCrowns);

      chunks.set(key, bucket);
      return true;
    })).catch((error) => {
      generated.delete(key);
      console.error('[World worker] Forest chunk failed:', key, error);
      return false;
    }).finally(() => { pendingChunks.delete(key); });
    pendingChunks.set(key, request);
    return request;
  }
  function forestCollision(x, z, feetY, height, radius, resolve = false) {
    let px = x, pz = z, changed = false;
    const iterations = resolve ? 4 : 1;
    for (let iteration = 0; iteration < iterations; iteration++) {
      let pushed = false;
      const minCellX = Math.floor((px - radius - 1) / collisionCellSize);
      const maxCellX = Math.floor((px + radius + 1) / collisionCellSize);
      const minCellZ = Math.floor((pz - radius - 1) / collisionCellSize);
      const maxCellZ = Math.floor((pz + radius + 1) / collisionCellSize);
      for (let gx = minCellX; gx <= maxCellX; gx++) {
        for (let gz = minCellZ; gz <= maxCellZ; gz++) {
          const bucket = collisionGrid.get(`${gx},${gz}`);
          if (!bucket) continue;
          for (const tree of bucket) {
            if (tree.removed || feetY + height <= tree.minY + 0.035 || feetY >= tree.maxY) continue;
            let dx = px - tree.x, dz = pz - tree.z;
            let distance = Math.hypot(dx, dz);
            const combinedRadius = radius + tree.radius;
            if (distance >= combinedRadius) continue;
            if (distance < 0.0001) {
              dx = Math.cos(tree.seed); dz = Math.sin(tree.seed); distance = 1;
            }
            if (!resolve) return { blocked: true, x: px, z: pz, changed };
            const penetration = combinedRadius - distance + 0.015;
            px += (dx / distance) * penetration;
            pz += (dz / distance) * penetration;
            pushed = changed = true;
          }
        }
      }
      if (!pushed) break;
    }
    return { blocked: changed, x: px, z: pz, changed };
  }

  function writeTreeInstances(tree) {
    quaternion.setFromAxisAngle(up, tree.rotation);
    position.set(tree.x, tree.y + 4 * tree.scale, tree.z);
    scale.set(tree.scale, tree.scale, tree.scale); matrix.compose(position, quaternion, scale);
    tree.trunkMesh?.setMatrixAt(tree.trunkInstanceId, matrix);
    const variant = tree.variant;
    const crownY = tree.pine ? [9.4, 10.0, 10.6][variant] : [8.0, 8.1, 7.8, 8.2, 8.0][variant];
    const width = tree.pine ? [1.16, 1.12, 1.04][variant] : [1.25, 1.22, 1.34, 1.12, 1.28][variant];
    const height = tree.pine ? [1.08, 1.16, 1.24][variant] : [1.12, 1.05, 0.82, 1.12, 1.18][variant];
    position.set(tree.x, tree.y + crownY * tree.scale, tree.z);
    scale.set(tree.scale * width, tree.scale * height, tree.scale * width); matrix.compose(position, quaternion, scale);
    tree.crownMesh?.setMatrixAt(tree.crownInstanceId, matrix);
    tree.crownLodMesh?.setMatrixAt(tree.crownLodInstanceId, matrix);
    if (tree.trunkMesh) {
      queueInstanceBufferRange(tree.trunkMesh, tree.trunkInstanceId);
      flushInstanceBuffer(tree.trunkMesh);
    }
    if (tree.crownMesh) {
      queueInstanceBufferRange(tree.crownMesh, tree.crownInstanceId);
      flushInstanceBuffer(tree.crownMesh);
    }
    if (tree.crownLodMesh) {
      queueInstanceBufferRange(tree.crownLodMesh, tree.crownLodInstanceId);
      flushInstanceBuffer(tree.crownLodMesh);
    }
  }
  const fallingTrees = [];
  function createFallingTree(tree) {
    const variantIndex = (tree.pine ? 5 : 0) + tree.variant;
    const root = new THREE.Group();
    root.name = 'falling-tree-' + tree.id;
    root.position.set(tree.x, tree.y, tree.z);
    root.rotation.y = tree.rotation;
    root.userData.noCollider = true;
    const tilt = new THREE.Group();
    root.add(tilt);
    const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
    trunk.position.y = 4 * tree.scale;
    trunk.scale.setScalar(tree.scale);
    trunk.castShadow = true;
    trunk.userData.noCollider = true;
    tilt.add(trunk);
    const isPine = tree.pine;
    const crownY = isPine ? [9.4, 10.0, 10.6][tree.variant] : [8.0, 8.1, 7.8, 8.2, 8.0][tree.variant];
    const width = isPine ? [1.16, 1.12, 1.04][tree.variant] : [1.25, 1.22, 1.34, 1.12, 1.28][tree.variant];
    const height = isPine ? [1.08, 1.16, 1.24][tree.variant] : [1.12, 1.05, 0.82, 1.12, 1.18][tree.variant];
    const crownMaterial = crownMaterials[variantIndex].clone();
    crownMaterial.color.setHSL(
      (isPine ? 0.315 : 0.295) + tree.hue * (isPine ? 0.022 : 0.035),
      isPine ? 0.58 + tree.hue * 0.12 : 0.54 + tree.hue * 0.12,
      (isPine ? 0.14 : 0.17) + tree.hue * (isPine ? 0.055 : 0.065)
    );
    const crown = new THREE.Mesh(crownGeometries[variantIndex], crownMaterial);
    crown.position.set(0, crownY * tree.scale, 0);
    crown.scale.set(tree.scale * width, tree.scale * height, tree.scale * width);
    crown.castShadow = true;
    crown.userData.noCollider = true;
    tilt.add(crown);
    scene.add(root);
    fallingTrees.push({
      root, tilt, crownMaterial,
      direction: Math.random() < 0.5 ? -1 : 1,
      age: 0, duration: 1.18, lifetime: 1.52,
    });
  }

  function updateFallingTrees(dt) {
    for (let i = fallingTrees.length - 1; i >= 0; i--) {
      const tree = fallingTrees[i];
      tree.age += dt;
      const progress = THREE.MathUtils.clamp(tree.age / tree.duration, 0, 1);
      const eased = progress * progress * (3 - 2 * progress);
      tree.tilt.rotation.z = tree.direction * eased * 1.48;
      tree.tilt.rotation.x = Math.sin(progress * Math.PI) * 0.035;
      if (tree.age >= tree.lifetime) {
        scene.remove(tree.root);
        tree.crownMaterial.dispose();
        fallingTrees.splice(i, 1);
      }
    }
  }

  function restoreTree(tree) {
    if (!tree) return false;
    tree.removed = false; tree.respawnAt = 0; tree.health = undefined;
    depletedIds.delete(tree.id); damagedHealth.delete(tree.id);
    writeTreeInstances(tree); return true;
  }
  function removeTree(tree, respawnAt = Date.now() + TREE_RESPAWN_MS, animateFall = false) {
    if (!tree) return false;
    tree.respawnAt = Math.max(Date.now() + 1000, Number(respawnAt) || Date.now() + TREE_RESPAWN_MS);
    depletedIds.set(tree.id, tree.respawnAt);
    damagedHealth.delete(tree.id);
    if (tree.removed) return true;
    if (animateFall) createFallingTree(tree);
    tree.removed = true; const zeroScale = new THREE.Matrix4().makeScale(0, 0, 0);
    tree.trunkMesh?.setMatrixAt(tree.trunkInstanceId, zeroScale);
    tree.crownMesh?.setMatrixAt(tree.crownInstanceId, zeroScale);
    tree.crownLodMesh?.setMatrixAt(tree.crownLodInstanceId, zeroScale);
    if (tree.trunkMesh) {
      queueInstanceBufferRange(tree.trunkMesh, tree.trunkInstanceId);
      flushInstanceBuffer(tree.trunkMesh);
    }
    if (tree.crownMesh) {
      queueInstanceBufferRange(tree.crownMesh, tree.crownInstanceId);
      flushInstanceBuffer(tree.crownMesh);
    }
    if (tree.crownLodMesh) {
      queueInstanceBufferRange(tree.crownLodMesh, tree.crownLodInstanceId);
      flushInstanceBuffer(tree.crownLodMesh);
    }
    return true;
  }
  function respawnReadyTrees() {
    const now = Date.now(); let restored = 0;
    for (const [id, due] of depletedIds) {
      if (now < due) continue;
      const tree = treeById.get(id);
      if (tree) { restoreTree(tree); restored++; }
      else depletedIds.delete(id);
    }
    return restored;
  }

  function unloadFar(x, z, maxDistance = 1960, maxUnloads = 2) {
    let unloaded = 0;
    for (const [key, bucket] of chunks) {
      if (unloaded >= maxUnloads) break;
      const [cx, cz] = key.split(',').map(Number);
      const centerX = (cx + 0.5) * chunkSize;
      const centerZ = (cz + 0.5) * chunkSize;
      if (Math.hypot(centerX - x, centerZ - z) <= maxDistance) continue;

      for (const mesh of bucket.interactiveMeshes) removeChunkMesh(mesh, renderables);
      const removedTrees = new Set(bucket.trees);
      for (const tree of bucket.trees) {
        treeById.delete(tree.id);
        tree.trunkMesh = null;
        tree.crownMesh = null;
        tree.crownLodMesh = null;
        const cellX = Math.floor(tree.x / collisionCellSize);
        const cellZ = Math.floor(tree.z / collisionCellSize);
        const cellKey = `${cellX},${cellZ}`;
        const cellBucket = collisionGrid.get(cellKey);
        if (cellBucket) {
          const index = cellBucket.indexOf(tree);
          if (index >= 0) cellBucket.splice(index, 1);
          if (!cellBucket.length) collisionGrid.delete(cellKey);
        }
      }
      for (let i = trees.length - 1; i >= 0; i--) {
        if (removedTrees.has(trees[i])) trees.splice(i, 1);
      }
      chunks.delete(key);
      generated.delete(key);
      unloaded++;
    }
    return unloaded;
  }

  function isNearTree(x, z, clearance = 8) {
    const minCellX = Math.floor((x - clearance) / collisionCellSize);
    const maxCellX = Math.floor((x + clearance) / collisionCellSize);
    const minCellZ = Math.floor((z - clearance) / collisionCellSize);
    const maxCellZ = Math.floor((z + clearance) / collisionCellSize);
    for (let gx = minCellX; gx <= maxCellX; gx++) {
      for (let gz = minCellZ; gz <= maxCellZ; gz++) {
        const bucket = collisionGrid.get(`${gx},${gz}`);
        if (!bucket) continue;
        for (const tree of bucket) {
          if (!tree.removed && Math.hypot(x - tree.x, z - tree.z) < clearance + tree.radius) return true;
        }
      }
    }
    return false;
  }

  function getInteractiveMeshes(x, z) {
    const cx = Math.floor(x / chunkSize);
    const cz = Math.floor(z / chunkSize);
    const nearby = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = chunks.get(`${cx + dx},${cz + dz}`);
        if (bucket) nearby.push(...bucket.interactiveMeshes);
      }
    }
    return nearby;
  }

  function updateNear(x, z, maxBuilds = 1) {
    lastPlayerX = x; lastPlayerZ = z;
    if (++unloadTick >= 24) { unloadTick = 0; unloadFar(x, z, 1960, 2); }
    const cx = Math.floor(x / chunkSize);
    const cz = Math.floor(z / chunkSize);
    const candidates = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const gx = cx + dx, gz = cz + dz;
        const centerX = (gx + 0.5) * chunkSize;
        const centerZ = (gz + 0.5) * chunkSize;
        if (Math.hypot(centerX - x, centerZ - z) > 1320) continue;
        if (!generated.has(`${gx},${gz}`)) candidates.push({ x: centerX, z: centerZ, gx, gz });
      }
    }
    candidates.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    for (let i = 0; i < Math.min(maxBuilds, candidates.length); i++) {
      generateChunk(candidates[i].gx, candidates[i].gz);
    }
    const restoredTrees = respawnReadyTrees();
    return { pending: candidates.length - Math.min(maxBuilds, candidates.length), generated: generated.size, restored: restoredTrees };
  }

  updateNear(-1600, 900, 1);
  return {
    async preloadNearby(x, z, maxBuilds = 3) {
      updateNear(x, z, maxBuilds);
      await Promise.all([...pendingChunks.values()]);
    },
    get count() { return trees.length; },
    get chunks() { return chunks.size; },
    get pendingCount() { return pendingChunks.size; },
    meshes: [],
    getInteractiveMeshes,
    trees,
    update(dt) { updateFallingTrees(Math.max(0, Math.min(Number(dt) || 0, 0.1))); },
    fell(tree) { return removeTree(tree, undefined, true); },
    updateNear,
    unloadFar,
    remove: removeTree,
    removeById(entry) {
      const id = typeof entry === 'object' && entry ? Number(entry.id) : Number(entry);
      if (!Number.isInteger(id) || id < 0) return false;
      const now = Date.now();
      const stored = entry && typeof entry === 'object' ? Number(entry.respawnAt) : 0;
      const due = Number.isFinite(stored) && stored > 0 ? stored : (typeof entry === 'number' ? now + TREE_RESPAWN_MS : 0);
      const tree = treeById.get(id);
      if (!due || due <= now) { depletedIds.delete(id); if (tree && tree.removed) restoreTree(tree); return true; }
      depletedIds.set(id, due); if (tree) removeTree(tree, due); return true;
    },
    get depletedIds() { return Array.from(depletedIds, ([id, respawnAt]) => ({ id, respawnAt })); },
    get damagedTrees() {
      const entries = new Map(damagedHealth);
      for (const tree of trees) {
        if (!tree.removed && Number.isFinite(tree.health) && tree.health > 0 && tree.health < 12) {
          entries.set(tree.id, tree.health);
        }
      }
      return Array.from(entries, ([id, health]) => ({ id, health }));
    },
    setHealthById(entry) {
      const id = Number(entry && entry.id);
      const health = Number(entry && entry.health);
      if (!Number.isInteger(id) || id < 0 || !Number.isFinite(health) || health <= 0 || health >= 12) return false;
      damagedHealth.set(id, Math.max(1, Math.min(11, health)));
      const tree = treeById.get(id);
      if (tree && !tree.removed) tree.health = damagedHealth.get(id);
      return true;
    },
    isNearTree,
    isBlocked(x, feetY, z, radius, height) {
      return forestCollision(x, z, feetY, height, radius, false).blocked;
    },
    resolve(x, z, feetY, radius, height) {
      return forestCollision(x, z, feetY, height, radius, true);
    },
  };
}


function createGroundCover(scene, heightAt, routePoints, rnd, renderables) {
  const chunkSize = 640;
  const SHRUB_RESPAWN_MS = 5 * 60 * 1000;
  const generated = new Set();
  const chunkContents = new Map();
  const meshes = [];
  const shrubMeshes = [];
  let unloadTick = 0;
  const shrubById = new Map();
  const depleted = new Map();
  const damaged = new Map();
  const grassGeometry = new THREE.ConeGeometry(0.32, 1.65, 3, 1);

  // One bush is a merged cluster of several low-poly foliage lobes. This is
  // still one instanced draw call per chunk, but reads clearly as a shrub.
  function makeShrubGeometry() {
    const parts = [
      { radius: 0.78, x: 0, y: 0.76, z: 0, sx: 1.0, sy: 1.0, sz: 1.0 },
      { radius: 0.68, x: -0.54, y: 0.40, z: 0.02, sx: 1.04, sy: 0.88, sz: 0.98 },
      { radius: 0.69, x: 0.54, y: 0.42, z: -0.02, sx: 1.02, sy: 0.90, sz: 1.0 },
      { radius: 0.58, x: 0.02, y: 0.31, z: 0.46, sx: 1.0, sy: 0.84, sz: 0.92 },
    ];
    const vertices = [];
    const indices = [];
    for (const part of parts) {
      const geometry = new THREE.DodecahedronGeometry(part.radius, 0);
      geometry.applyMatrix4(new THREE.Matrix4().makeScale(part.sx, part.sy, part.sz));
      geometry.applyMatrix4(new THREE.Matrix4().makeTranslation(part.x, part.y, part.z));
      const positionAttribute = geometry.getAttribute('position');
      const indexAttribute = geometry.getIndex();
      const base = vertices.length / 3;
      for (let i = 0; i < positionAttribute.count; i++) {
        vertices.push(
          positionAttribute.getX(i),
          positionAttribute.getY(i),
          positionAttribute.getZ(i)
        );
      }
      if (indexAttribute) {
        for (let i = 0; i < indexAttribute.count; i++) indices.push(base + indexAttribute.getX(i));
      } else {
        for (let i = 0; i < positionAttribute.count; i++) indices.push(base + i);
      }
      geometry.dispose();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }

  const shrubGeometry = makeShrubGeometry();
  const grassMaterial = new THREE.MeshStandardMaterial({ color: 0x557b3d, roughness: 1, flatShading: true });
  const shrubMaterial = new THREE.MeshStandardMaterial({ color: 0x507d3b, roughness: 1, flatShading: true });
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  function writeShrub(shrub, queueBufferUpdate = false) {
    if (!shrub.active) {
      matrix.makeScale(0, 0, 0);
    } else {
      quaternion.setFromAxisAngle(up, shrub.angle);
      position.set(shrub.x, shrub.y + shrub.sy * 0.62, shrub.z);
      scale.set(shrub.sx, shrub.sy, shrub.sz);
      matrix.compose(position, quaternion, scale);
    }
    shrub.mesh.setMatrixAt(shrub.instanceId, matrix);
    if (queueBufferUpdate) queueInstanceBufferRange(shrub.mesh, shrub.instanceId);
  }

  function generateChunk(cx, cz) {
    const key = `${cx},${cz}`;
    if (generated.has(key)) return false;
    generated.add(key);
    const chunkMeshesForCell = [];
    const random = createChunkRandom(cx, cz, 83);
    const grass = [];
    const shrubs = [];
    const left = cx * chunkSize, top = cz * chunkSize;
    let tries = 0;
    while (grass.length < 32 && tries++ < 150) {
      const x = left + random() * chunkSize;
      const z = top + random() * chunkSize;
      if (Math.hypot(x, z) < 250 || Math.hypot(x, z) > GRASS_RADIUS - 330) continue;
      if (pointInReservedArea(x, z, routePoints) || random() < 0.12) continue;
      if (valueNoise(x / 185, z / 185, 83) < 0.37) continue;
      const y = heightAt(x, z);
      if (!Number.isFinite(y)) continue;
      grass.push({ x, z, y, size: 0.48 + random() * 0.82, angle: random() * TAU, hue: random() });
    }

    // Shrubs are common ground cover, not a rare decoration. Relaxing the old
    // rejection thresholds and more than doubling the quota fills the park.
    tries = 0;
    while (shrubs.length < 25 && tries++ < 220) {
      const x = left + random() * chunkSize;
      const z = top + random() * chunkSize;
      if (Math.hypot(x, z) < 265 || Math.hypot(x, z) > GRASS_RADIUS - 350) continue;
      if (pointInReservedArea(x, z, routePoints) || random() < 0.14) continue;
      const forestMask = valueNoise(x / 1250, z / 1250, 71) * 0.62 +
        valueNoise(x / 2650, z / 2650, 73) * 0.38;
      if (forestMask > 0.72) continue;
      const y = heightAt(x, z);
      if (!Number.isFinite(y)) continue;
      const id = `${key}:${shrubs.length}`;
      shrubs.push({
        id, x, z, y,
        sx: 0.88 + random() * 0.52,
        sy: 0.72 + random() * 0.52,
        sz: 0.88 + random() * 0.54,
        angle: random() * TAU,
        hue: random(),
        active: true,
        hp: damaged.get(id) || 2,
        due: 0,
      });
    }

    if (grass.length) {
      const mesh = new THREE.InstancedMesh(grassGeometry, grassMaterial, grass.length);
      for (let i = 0; i < grass.length; i++) {
        const item = grass[i];
        quaternion.setFromAxisAngle(up, item.angle);
        position.set(item.x, item.y + item.size * 0.58, item.z);
        scale.set(item.size * 0.78, item.size, item.size * 0.78);
        matrix.compose(position, quaternion, scale);
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, new THREE.Color().setHSL(
          0.24 + item.hue * 0.08, 0.34 + item.hue * 0.22, 0.20 + item.hue * 0.12
        ));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.userData.noCollider = true;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.name = `wild-grass-${key}`;
      registerChunkMesh(mesh, renderables, 1700, true);
      scene.add(mesh);
      meshes.push(mesh);
      chunkMeshesForCell.push(mesh);
    }

    if (shrubs.length) {
      const mesh = new THREE.InstancedMesh(shrubGeometry, shrubMaterial, shrubs.length);
      mesh.name = `wild-shrubs-${key}`;
      mesh.userData.noCollider = true;
      mesh.userData.shrubInstances = shrubs;
      mesh.userData.chunkCenterX = (cx + 0.5) * chunkSize;
      mesh.userData.chunkCenterZ = (cz + 0.5) * chunkSize;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      configureDynamicInstanceBuffer(mesh);
      const now = Date.now();
      for (let i = 0; i < shrubs.length; i++) {
        const shrub = shrubs[i];
        shrub.mesh = mesh;
        shrub.instanceId = i;
        const due = depleted.get(shrub.id) || 0;
        if (due > now) {
          shrub.active = false;
          shrub.due = due;
        } else {
          depleted.delete(shrub.id);
        }
        writeShrub(shrub);
        mesh.setColorAt(i, new THREE.Color().setHSL(
          0.25 + shrub.hue * 0.07,
          0.42 + shrub.hue * 0.18,
          0.24 + shrub.hue * 0.10
        ));
        shrubById.set(shrub.id, shrub);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      registerChunkMesh(mesh, renderables, 2200, true);
      scene.add(mesh);
      meshes.push(mesh);
      shrubMeshes.push(mesh);
      chunkMeshesForCell.push(mesh);
    }
    chunkContents.set(key, { meshes: chunkMeshesForCell, shrubs });
    return true;
  }

  function removeShrub(shrub, respawnAt = Date.now() + SHRUB_RESPAWN_MS) {
    if (!shrub || !shrub.active || !shrub.mesh) return false;
    shrub.active = false;
    shrub.hp = 0;
    shrub.due = respawnAt;
    damaged.delete(shrub.id);
    depleted.set(shrub.id, respawnAt);
    writeShrub(shrub, true);
    flushInstanceBuffer(shrub.mesh);
    shrub.mesh.computeBoundingSphere();
    return true;
  }

  function restoreDepleted(entries) {
    const now = Date.now();
    const changedMeshes = new Set();
    for (const entry of Array.isArray(entries) ? entries : []) {
      const id = String(entry && typeof entry === 'object' ? entry.id : entry);
      const respawnAt = Number(entry && typeof entry === 'object' ? entry.respawnAt : now + SHRUB_RESPAWN_MS);
      if (!id || id === 'undefined' || !Number.isFinite(respawnAt) || respawnAt <= now) continue;
      depleted.set(id, respawnAt);
      damaged.delete(id);
      const shrub = shrubById.get(id);
      if (!shrub || !shrub.active) continue;
      shrub.active = false;
      shrub.hp = 0;
      shrub.due = respawnAt;
      writeShrub(shrub, true);
      changedMeshes.add(shrub.mesh);
    }
    for (const mesh of changedMeshes) {
      flushInstanceBuffer(mesh);
      mesh.computeBoundingSphere();
    }
  }

  function unloadFar(x, z, maxDistance = 1760, maxUnloads = 2) {
    let unloaded = 0;
    for (const [key, chunk] of chunkContents) {
      if (unloaded >= maxUnloads) break;
      const [cx, cz] = key.split(',').map(Number);
      const centerX = (cx + 0.5) * chunkSize;
      const centerZ = (cz + 0.5) * chunkSize;
      if (Math.hypot(centerX - x, centerZ - z) <= maxDistance) continue;

      for (const mesh of chunk.meshes) {
        removeChunkMesh(mesh, renderables);
        let index = meshes.indexOf(mesh);
        if (index >= 0) meshes.splice(index, 1);
        index = shrubMeshes.indexOf(mesh);
        if (index >= 0) shrubMeshes.splice(index, 1);
      }
      for (const shrub of chunk.shrubs) {
        shrubById.delete(shrub.id);
        shrub.mesh = null;
        shrub.instanceId = -1;
      }
      chunkContents.delete(key);
      generated.delete(key);
      unloaded++;
    }
    return unloaded;
  }

  function updateNear(x, z, maxBuilds = 1) {
    if (++unloadTick >= 24) { unloadTick = 0; unloadFar(x, z, 1760, 2); }
    const now = Date.now();
    const respawnMeshes = new Set();
    for (const shrub of shrubById.values()) {
      if (shrub.active || !shrub.due || now < shrub.due) continue;
      shrub.active = true;
      shrub.hp = 2;
      shrub.due = 0;
      depleted.delete(shrub.id);
      damaged.delete(shrub.id);
      writeShrub(shrub, true);
      respawnMeshes.add(shrub.mesh);
    }
    for (const mesh of respawnMeshes) {
      flushInstanceBuffer(mesh);
      mesh.computeBoundingSphere();
    }

    const cx = Math.floor(x / chunkSize), cz = Math.floor(z / chunkSize);
    const candidates = [];
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      const gx = cx + dx, gz = cz + dz;
      const centerX = (gx + 0.5) * chunkSize, centerZ = (gz + 0.5) * chunkSize;
      if (Math.hypot(centerX - x, centerZ - z) <= 1120 && !generated.has(`${gx},${gz}`)) {
        candidates.push({ gx, gz, d: Math.hypot(centerX - x, centerZ - z) });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (let i = 0; i < Math.min(maxBuilds, candidates.length); i++) generateChunk(candidates[i].gx, candidates[i].gz);
    return { pending: candidates.length - Math.min(maxBuilds, candidates.length), generated: generated.size };
  }

  function getInteractiveMeshes(x, z) {
    return shrubMeshes.filter((mesh) =>
      Math.hypot(mesh.userData.chunkCenterX - x, mesh.userData.chunkCenterZ - z) <= chunkSize * 0.82
    );
  }

  updateNear(-1600, 900, 1);
  return {
    get grass() { return generated.size * 32; },
    get shrubs() { return Array.from(shrubById.values()).filter((shrub) => shrub.active).length; },
    get chunks() { return generated.size; },
    meshes,
    updateNear,
    unloadFar,
    getInteractiveMeshes,
    remove: removeShrub,
    removeById(entry) {
      const id = String(entry && typeof entry === 'object' ? entry.id : entry);
      const stored = entry && typeof entry === 'object' ? Number(entry.respawnAt) : 0;
      const respawnAt = Number.isFinite(stored) && stored > 0 ? stored : Date.now() + SHRUB_RESPAWN_MS;
      const shrub = shrubById.get(id);
      if (shrub) return removeShrub(shrub, respawnAt);
      if (!id || id === 'undefined' || respawnAt <= Date.now()) return false;
      depleted.set(id, respawnAt);
      return true;
    },
    restoreDepleted,
    get depletedIds() {
      const now = Date.now();
      return Array.from(depleted, ([id, respawnAt]) => ({ id, respawnAt }))
        .filter((entry) => entry.respawnAt > now);
    },
    get damagedIds() {
      return Array.from(damaged, ([id, hp]) => ({ id, hp }));
    },
    setHealthById(entry) {
      const id = String(entry && entry.id);
      const hp = Number(entry && entry.hp);
      if (!id || id === 'undefined' || !Number.isFinite(hp) || hp < 1 || hp >= 2) return false;
      damaged.set(id, hp);
      const shrub = shrubById.get(id);
      if (shrub && shrub.active) shrub.hp = hp;
      return true;
    },
  };
}


function createRocks(scene, heightAt, routePoints, rnd, renderables, waterRegions = []) {
  const chunkSize = 640, ROCK_COUNT = 1500, ROCK_RESPAWN_MS = 5 * 60 * 1000;
  const generated = new Set(), meshes = [], chunkMeshes = new Map(), rocksByChunk = new Map();
  const rockById = new Map(), depleted = new Map();
  let unloadTick = 0;
  const geometry = new THREE.IcosahedronGeometry(1, 1);
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.98, flatShading: true });
  const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3(), scale = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const colors = [0x777568, 0x827d6b, 0x686d6c, 0x999286, 0x747b80].map(v => new THREE.Color(v));
  const waterAt = (x, z) => waterRegions.find(region => region && region.contains(x, z)) || null;
  function addRock(rock) {
    const key = Math.floor(rock.x / chunkSize) + ',' + Math.floor(rock.z / chunkSize);
    let bucket = rocksByChunk.get(key); if (!bucket) { bucket = []; rocksByChunk.set(key, bucket); }
    bucket.push(rock); rockById.set(rock.id, rock);
  }
  for (let id = 0; id < ROCK_COUNT; id++) {
    let placed = null; const wet = id % 4 === 0;
    for (let attempt = 0; attempt < 360 && !placed; attempt++) {
      let x, z;
      if (wet) {
        const region = waterRegions[id % 32 === 0 ? 0 : 1] || waterRegions[0]; if (!region) break;
        if (region.id === 'river') { z = -4300 + rnd() * 8600; x = mainRiverX(z) + (rnd() * 2 - 1) * mainRiverHalfWidth(z) * 1.12; }
        else { x = -2700 + rnd() * 5400; z = tributaryZ(x) + (rnd() * 2 - 1) * tributaryHalfWidth(x) * 1.12; }
        if (!region.contains(x, z)) continue;
      } else {
        const angle = rnd() * TAU, minR = 300, maxR = GRASS_RADIUS - 420;
        const radius = Math.sqrt(minR * minR + rnd() * (maxR * maxR - minR * minR));
        x = Math.cos(angle) * radius; z = Math.sin(angle) * radius;
        if (pointInReservedArea(x, z, routePoints) || waterAt(x, z)) continue;
      }
      const y = heightAt(x, z); if (!Number.isFinite(y)) continue;
      const big = id % 11 === 0, size = big ? 1.25 + rnd() * 0.95 : 0.48 + rnd() * 0.98;
      placed = { id, x, y, z, size, sx: size * (0.82 + rnd() * 0.42), sy: size * (0.55 + rnd() * 0.32),
        sz: size * (0.82 + rnd() * 0.42), angle: rnd() * TAU, hp: big ? 18 : 10, maxHp: big ? 18 : 10,
        active: true, respawnAt: 0, mesh: null, instanceId: -1 };
    }
    if (placed) addRock(placed);
  }
  function writeRock(rock) {
    if (!rock.mesh || rock.instanceId < 0) return;
    if (!rock.active) matrix.makeScale(0, 0, 0);
    else { quaternion.setFromAxisAngle(up, rock.angle); position.set(rock.x, rock.y + rock.sy * 0.38, rock.z);
      scale.set(rock.sx, rock.sy, rock.sz); matrix.compose(position, quaternion, scale); }
    rock.mesh.setMatrixAt(rock.instanceId, matrix);
  }
  function generateChunk(cx, cz) {
    const key = cx + ',' + cz; if (generated.has(key)) return false; generated.add(key);
    const data = rocksByChunk.get(key) || []; if (!data.length) return true;
    const mesh = new THREE.InstancedMesh(geometry, material, data.length);
    mesh.name = 'mineable-decorative-stones-' + key;
    configureDynamicInstanceBuffer(mesh);
    mesh.userData.noCollider = true; mesh.userData.rockInstances = data;
    mesh.castShadow = false; mesh.receiveShadow = true;
    for (let i = 0; i < data.length; i++) {
      const rock = data[i]; rock.mesh = mesh; rock.instanceId = i;
      if (rock.respawnAt > Date.now()) rock.active = false;
      else if (rock.respawnAt) { rock.respawnAt = 0; rock.active = true; depleted.delete(rock.id); }
      writeRock(rock); mesh.setColorAt(i, colors[rock.id % colors.length]);
    }
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere(); registerChunkMesh(mesh, renderables, 1750, true);
    scene.add(mesh); meshes.push(mesh); chunkMeshes.set(key, mesh); return true;
  }
  function removeRock(rock, due = Date.now() + ROCK_RESPAWN_MS) {
    if (!rock) return false; if (!rock.active) return true;
    rock.active = false; rock.respawnAt = Math.max(Date.now() + 1000, Number(due) || Date.now() + ROCK_RESPAWN_MS);
    depleted.set(rock.id, rock.respawnAt); writeRock(rock);
    if (rock.mesh) {
      queueInstanceBufferRange(rock.mesh, rock.instanceId);
      flushInstanceBuffer(rock.mesh);
    }
    return true;
  }
  function getInteractiveMeshes(x, z) {
    const cx = Math.floor(x / chunkSize), cz = Math.floor(z / chunkSize), result = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const mesh = chunkMeshes.get((cx + dx) + ',' + (cz + dz)); if (mesh) result.push(mesh);
    }
    return result;
  }
  function unloadFar(x, z, maxDistance = 1840, maxUnloads = 2) {
    let unloaded = 0;
    for (const key of [...generated]) {
      if (unloaded >= maxUnloads) break;
      const [cx, cz] = key.split(',').map(Number);
      const centerX = (cx + 0.5) * chunkSize;
      const centerZ = (cz + 0.5) * chunkSize;
      if (Math.hypot(centerX - x, centerZ - z) <= maxDistance) continue;

      const mesh = chunkMeshes.get(key);
      if (mesh) {
        removeChunkMesh(mesh, renderables);
        const index = meshes.indexOf(mesh);
        if (index >= 0) meshes.splice(index, 1);
      }
      for (const rock of rocksByChunk.get(key) || []) {
        rock.mesh = null;
        rock.instanceId = -1;
      }
      chunkMeshes.delete(key);
      generated.delete(key);
      unloaded++;
    }
    return unloaded;
  }

  function updateNear(x, z, maxBuilds = 1) {
    if (++unloadTick >= 24) { unloadTick = 0; unloadFar(x, z, 1840, 2); }
    const cx = Math.floor(x / chunkSize), cz = Math.floor(z / chunkSize), candidates = [];
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      const gx = cx + dx, gz = cz + dz, px = (gx + 0.5) * chunkSize, pz = (gz + 0.5) * chunkSize, d = Math.hypot(px - x, pz - z);
      if (d <= 1160 && !generated.has(gx + ',' + gz)) candidates.push({ gx, gz, d });
    }
    candidates.sort((a, b) => a.d - b.d);
    for (let i = 0; i < Math.min(maxBuilds, candidates.length); i++) generateChunk(candidates[i].gx, candidates[i].gz);
    const now = Date.now(), changed = new Set();
    for (const [id, due] of depleted) {
      if (now < due) continue;
      const rock = rockById.get(id);
      if (!rock) { depleted.delete(id); continue; }
      rock.active = true; rock.respawnAt = 0; rock.hp = rock.maxHp;
      depleted.delete(id); writeRock(rock);
      if (rock.mesh) { queueInstanceBufferRange(rock.mesh, rock.instanceId); changed.add(rock.mesh); }
    }
    for (const mesh of changed) { flushInstanceBuffer(mesh); mesh.computeBoundingSphere(); }
    return { pending: candidates.length - Math.min(maxBuilds, candidates.length), generated: generated.size };
  }
  updateNear(-1600, 900, 1);
  return {
    get boulders() { return Array.from(rockById.values()).filter(rock => rock.size > 1.25).length; },
    get stones() { return rockById.size; }, get count() { return rockById.size; },
    get activeCount() { return Array.from(rockById.values()).filter(rock => rock.active).length; },
    meshes, updateNear, unloadFar, getInteractiveMeshes, remove: removeRock,
    get chunks() { return generated.size; },
    removeById(entry) {
      const id = typeof entry === 'object' && entry ? Number(entry.id) : Number(entry);
      if (!Number.isInteger(id) || id < 0) return false;
      const rock = rockById.get(id), stored = entry && typeof entry === 'object' ? Number(entry.respawnAt) : 0, now = Date.now();
      const due = Number.isFinite(stored) && stored > 0 ? stored : (typeof entry === 'number' ? now + ROCK_RESPAWN_MS : 0);
      if (!due || due <= now) { depleted.delete(id); if (rock) { rock.active = true; rock.respawnAt = 0; rock.hp = rock.maxHp; writeRock(rock); } return true; }
      depleted.set(id, due);
      if (rock) {
        rock.active = false; rock.respawnAt = due; writeRock(rock);
        if (rock.mesh) { queueInstanceBufferRange(rock.mesh, rock.instanceId); flushInstanceBuffer(rock.mesh); }
      }
      return true;
    },
    get depletedIds() { return Array.from(depleted, ([id, respawnAt]) => ({ id, respawnAt })); },
    get damagedIds() {
      return Array.from(rockById.values())
        .filter((rock) => rock.active && rock.hp > 0 && rock.hp < rock.maxHp)
        .map((rock) => ({ id: rock.id, hp: rock.hp }));
    },
    setHealthById(entry) {
      const id = Number(entry && entry.id);
      const hp = Number(entry && entry.hp);
      const rock = rockById.get(id);
      if (!rock || !Number.isFinite(hp) || hp <= 0 || hp >= rock.maxHp || !rock.active) return false;
      rock.hp = Math.max(1, Math.min(rock.maxHp - 1, Math.floor(hp)));
      return true;
    },
  };
}


function mallOutlinePoint(angle, radiusX, radiusZ, phase = 0, inner = false) {
  const xWave = 1 +
    (inner ? 0.018 : 0.085) * Math.sin(angle * 3 + phase) +
    (inner ? 0.012 : 0.038) * Math.cos(angle * 5 - phase * 0.7);
  const zWave = 1 +
    (inner ? 0.025 : 0.068) * Math.cos(angle * 2 + phase * 0.6) +
    0.024 * Math.sin(angle * 4 - phase);
  return {
    x: radiusX * xWave * Math.cos(angle),
    z: radiusZ * zWave * Math.sin(angle),
  };
}

function createMallShape(radiusX, radiusZ, innerRadiusX = null, innerRadiusZ = null, phase = 0) {
  const steps = 96;
  const shape = new THREE.Shape();
  for (let i = 0; i <= steps; i++) {
    const point = mallOutlinePoint((i / steps) * TAU, radiusX, radiusZ, phase);
    if (i === 0) shape.moveTo(point.x, -point.z);
    else shape.lineTo(point.x, -point.z);
  }
  shape.closePath();

  if (innerRadiusX && innerRadiusZ) {
    const hole = new THREE.Path();
    for (let i = steps; i >= 0; i--) {
      const point = mallOutlinePoint((i / steps) * TAU, innerRadiusX, innerRadiusZ, phase + 0.35, true);
      if (i === steps) hole.moveTo(point.x, -point.z);
      else hole.lineTo(point.x, -point.z);
    }
    hole.closePath();
    shape.holes.push(hole);
  }
  return shape;
}

function addMallFloor(parent, shape, y, material, name) {
  const geometry = new THREE.ShapeGeometry(shape, 96);
  geometry.rotateX(-Math.PI / 2);
  const floor = new THREE.Mesh(geometry, material);
  floor.name = name;
  floor.position.y = y;
  floor.receiveShadow = true;
  floor.userData.walkable = true;
  floor.userData.noCollider = true;
  parent.add(floor);
  return floor;
}

function addMallWallBand(parent, options) {
  const {
    radiusX, radiusZ, height, floorY = 0, phase = 0,
    material, name, segments = 56, entranceAngle = null,
    entranceHalfWidth = 0.11, inner = false, panelDepth = 1.1,
  } = options;
  const averageRadius = (radiusX + radiusZ) * 0.5;
  const panelWidth = Math.max(4.4, (TAU * averageRadius / segments) * (inner ? 1.04 : 1.1));
  const panelGeometry = new THREE.BoxGeometry(panelWidth, height, panelDepth);
  const panels = new THREE.InstancedMesh(panelGeometry, material, segments);
  panels.name = name;
  panels.castShadow = false;
  panels.receiveShadow = false;

  const position = new THREE.Vector3();
  const scale = new THREE.Vector3(1, 1, 1);
  const quaternion = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  const up = new THREE.Vector3(0, 1, 0);
  let count = 0;

  for (let i = 0; i < segments; i++) {
    const angle = ((i + 0.5) / segments) * TAU;
    if (entranceAngle !== null) {
      const delta = Math.atan2(Math.sin(angle - entranceAngle), Math.cos(angle - entranceAngle));
      if (Math.abs(delta) < entranceHalfWidth) continue;
    }
    const point = mallOutlinePoint(angle, radiusX, radiusZ, phase, inner);
    const before = mallOutlinePoint(angle - 0.025, radiusX, radiusZ, phase, inner);
    const after = mallOutlinePoint(angle + 0.025, radiusX, radiusZ, phase, inner);
    const tangentX = after.x - before.x;
    const tangentZ = after.z - before.z;
    const yaw = Math.atan2(-tangentZ, tangentX);

    position.set(point.x, floorY + height * 0.5, point.z);
    quaternion.setFromAxisAngle(up, yaw);
    matrix.compose(position, quaternion, scale);
    panels.setMatrixAt(count++, matrix);
  }

  panels.count = count;
  panels.instanceMatrix.needsUpdate = true;
  panels.computeBoundingSphere();
  parent.add(panels);
  return panels;
}

function addMallLoop(parent, radiusX, radiusZ, y, phase, tubeRadius, material, name) {
  const points = [];
  for (let i = 0; i < 144; i++) {
    const angle = (i / 144) * TAU;
    const point = mallOutlinePoint(angle, radiusX, radiusZ, phase);
    points.push(new THREE.Vector3(point.x, y, point.z));
  }
  const curve = new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.28);
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 240, tubeRadius, 7, true), material);
  mesh.name = name;
  mesh.userData.noCollider = true;
  parent.add(mesh);
  return mesh;
}

function addMallOrbit(parent, radiusX, radiusZ, baseY, amplitude, phase, tubeRadius, material, name) {
  const points = [];
  for (let i = 0; i < 180; i++) {
    const angle = (i / 180) * TAU;
    const x = radiusX * Math.cos(angle) + 10 * Math.sin(angle * 3 + phase);
    const z = radiusZ * Math.sin(angle) + 8 * Math.cos(angle * 2 - phase);
    const y = baseY + amplitude * Math.sin(angle * 2 + phase) + 4.5 * Math.sin(angle * 5 - phase);
    points.push(new THREE.Vector3(x, y, z));
  }
  const curve = new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.3);
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 300, tubeRadius, 8, true), material);
  mesh.name = name;
  mesh.userData.noCollider = true;
  parent.add(mesh);
  return mesh;
}

function addMallRingLevel(parent, options) {
  const {
    radiusX, radiusZ, innerRadiusX, innerRadiusZ, floorY, height,
    phase = 0, entranceAngle = null, name,
    floorMaterial, roofMaterial, glassMaterial,
  } = options;
  const shape = createMallShape(radiusX, radiusZ, innerRadiusX, innerRadiusZ, phase);
  addMallFloor(parent, shape, floorY, floorMaterial, name + '-walkable-floor');

  addMallWallBand(parent, {
    radiusX, radiusZ, height, floorY, phase,
    material: glassMaterial,
    name: name + '-outer-glass-wall',
    segments: 56,
    entranceAngle,
    entranceHalfWidth: 0.105,
  });

  const roofGeometry = new THREE.ShapeGeometry(shape, 96);
  roofGeometry.rotateX(-Math.PI / 2);
  const roof = new THREE.Mesh(roofGeometry, roofMaterial);
  roof.name = name + '-roof';
  roof.position.y = floorY + height;
  roof.receiveShadow = true;
  roof.userData.noCollider = true;
  parent.add(roof);
}


function createWindFarm(scene, heightAt) {
  const towerMaterial = new THREE.MeshStandardMaterial({
    color: 0xe7ecee, roughness: 0.72, metalness: 0.16,
  });
  const bladeMaterial = new THREE.MeshStandardMaterial({
    color: 0xf4f6f5, roughness: 0.48, metalness: 0.08,
  });
  const nacelleMaterial = new THREE.MeshStandardMaterial({
    color: 0xd9e0e2, roughness: 0.62, metalness: 0.2,
  });
  const concreteMaterial = new THREE.MeshStandardMaterial({
    color: 0x777d78, roughness: 0.94,
  });

  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(-1.8, 2.2);
  bladeShape.lineTo(-1.45, 10);
  bladeShape.lineTo(-0.82, 27);
  bladeShape.lineTo(-0.38, 35);
  bladeShape.lineTo(0.38, 35.5);
  bladeShape.lineTo(0.92, 27);
  bladeShape.lineTo(1.55, 9);
  bladeShape.lineTo(1.85, 2.0);
  bladeShape.closePath();
  const bladeGeometry = new THREE.ShapeGeometry(bladeShape);

  const specs = [
    { x: -500, z: -1520, height: 116, length: 1, speed: 0.19, phase: 0.2 },
    { x: 1510, z: -1610, height: 121, length: 1.03, speed: -0.17, phase: 1.1 },
    { x: 560, z: -2590, height: 86, length: 0.76, speed: 0.23, phase: 2.0 },
  ];
  const rotors = [];
  const turbines = [];

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const turbine = new THREE.Group();
    turbine.name = "wind-farm-turbine-" + (i + 1);
    turbine.position.set(spec.x, heightAt(spec.x, spec.z) ?? MALL_SITE.baseY, spec.z);

    const foundation = new THREE.Mesh(
      new THREE.CylinderGeometry(5.2, 6.0, 0.9, 16),
      concreteMaterial
    );
    foundation.name = "wind-turbine-foundation";
    foundation.position.y = 0.45;
    foundation.userData.noCollider = true;
    foundation.receiveShadow = true;
    turbine.add(foundation);

    const tower = new THREE.Mesh(
      new THREE.CylinderGeometry(1.75 * spec.length, 3.8 * spec.length, spec.height, 18, 1),
      towerMaterial
    );
    tower.name = "wind-turbine-tower";
    tower.position.y = spec.height * 0.5 + 0.9;
    tower.castShadow = true;
    tower.receiveShadow = true;
    turbine.add(tower);

    const nacelle = new THREE.Mesh(
      new THREE.BoxGeometry(8.5 * spec.length, 4.7 * spec.length, 13 * spec.length),
      nacelleMaterial
    );
    nacelle.name = "wind-turbine-nacelle";
    nacelle.position.set(0, spec.height + 0.9, 3.0 * spec.length);
    nacelle.castShadow = true;
    nacelle.userData.noCollider = true;
    turbine.add(nacelle);

    const rotor = new THREE.Group();
    rotor.name = "wind-turbine-rotor";
    rotor.position.set(0, spec.height + 0.9, -4.1 * spec.length);

    const hub = new THREE.Mesh(
      new THREE.SphereGeometry(2.8 * spec.length, 18, 12),
      bladeMaterial
    );
    hub.name = "wind-turbine-hub";
    hub.userData.noCollider = true;
    rotor.add(hub);

    for (let bladeIndex = 0; bladeIndex < 3; bladeIndex++) {
      const blade = new THREE.Mesh(bladeGeometry, bladeMaterial);
      blade.name = "wind-turbine-blade-" + (bladeIndex + 1);
      blade.rotation.z = bladeIndex * (Math.PI * 2 / 3);
      blade.scale.setScalar(spec.length);
      blade.castShadow = true;
      blade.userData.noCollider = true;
      rotor.add(blade);
    }

    turbine.add(rotor);
    scene.add(turbine);
    rotors.push({ rotor, speed: spec.speed, phase: spec.phase });
    turbines.push(turbine);
  }

  return {
    turbines,
    update(time) {
      for (const item of rotors) {
        item.rotor.rotation.z = item.phase + time * item.speed;
      }
    },
  };
}

function createShoppingMall(scene, baseY = MALL_SITE.baseY) {
  const mall = new THREE.Group();
  mall.name = 'orbita-shopping-center';
  mall.position.set(MALL_SITE.x, baseY, MALL_SITE.z);
  mall.userData.landmark = 'ОРБИТА · торговый центр';

  const plazaMaterial = new THREE.MeshStandardMaterial({
    color: 0x263647, roughness: 0.68, metalness: 0.24,
    emissive: 0x07121d, emissiveIntensity: 0.42,
  });
  const floorMaterial = new THREE.MeshStandardMaterial({
    color: 0x536d7d, roughness: 0.38, metalness: 0.38,
    emissive: 0x0a2632, emissiveIntensity: 0.5,
  });
  const roofMaterial = new THREE.MeshStandardMaterial({
    color: 0x142437, roughness: 0.28, metalness: 0.72,
    emissive: 0x0a2941, emissiveIntensity: 0.72,
  });
  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x9bd9ef, emissive: 0x0b344b, emissiveIntensity: 0.72,
    metalness: 0.34, roughness: 0.16, transparent: true,
    opacity: 0.62, depthWrite: false, side: THREE.DoubleSide,
  });
  const neonCyan = new THREE.MeshBasicMaterial({ color: 0x48eaff, toneMapped: false });
  const neonBlue = new THREE.MeshBasicMaterial({ color: 0x5588ff, toneMapped: false });
  const neonPink = new THREE.MeshBasicMaterial({ color: 0xff63d7, toneMapped: false });
  const neonGold = new THREE.MeshBasicMaterial({ color: 0xffd18a, toneMapped: false });

  const plazaShape = createMallShape(158, 122, null, null, 0.3);
  addMallFloor(mall, plazaShape, 0.045, plazaMaterial, 'orbita-mall-outdoor-plaza');
  addMallLoop(mall, 157, 121, 0.16, 0.3, 0.78, neonCyan, 'orbita-plaza-cyan-outline');
  addMallLoop(mall, 144, 109, 0.18, 1.0, 0.32, neonPink, 'orbita-plaza-inner-outline');

  addMallRingLevel(mall, {
    radiusX: 108, radiusZ: 83, innerRadiusX: 47, innerRadiusZ: 33,
    floorY: 0.22, height: 14.8, phase: 0.25, entranceAngle: 2.35,
    name: 'orbita-lower-level',
    floorMaterial, roofMaterial, glassMaterial,
  });

  const courtyardMaterial = new THREE.MeshStandardMaterial({
    color: 0x344c5e, roughness: 0.3, metalness: 0.36,
    emissive: 0x102f3d, emissiveIntensity: 0.8,
  });
  addMallFloor(mall, createMallShape(44, 30, null, null, 0.1), 0.24, courtyardMaterial, 'orbita-atrium-courtyard');

  const upper = new THREE.Group();
  upper.name = 'orbita-offset-upper-ring';
  upper.position.set(13, 15.15, -7);
  upper.rotation.y = 0.22;
  upper.scale.setScalar(0.78);
  addMallRingLevel(upper, {
    radiusX: 96, radiusZ: 72, innerRadiusX: 40, innerRadiusZ: 27,
    floorY: 0.1, height: 11.2, phase: 1.4, entranceAngle: null,
    name: 'orbita-upper-level',
    floorMaterial, roofMaterial, glassMaterial,
  });
  mall.add(upper);

  const domeMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x83dcf5, emissive: 0x124b65, emissiveIntensity: 0.8,
    metalness: 0.16, roughness: 0.12, transparent: true,
    opacity: 0.43, depthWrite: false, side: THREE.DoubleSide,
  });
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(28, 40, 18, 0, TAU, 0, Math.PI / 2),
    domeMaterial
  );
  dome.name = 'orbita-glass-atrium-dome';
  dome.position.y = 0.28;
  dome.userData.noCollider = true;
  mall.add(dome);

  const atriumRim = new THREE.Mesh(
    new THREE.TorusGeometry(27.5, 0.95, 10, 72),
    neonCyan
  );
  atriumRim.name = 'orbita-atrium-rim-light';
  atriumRim.rotation.x = Math.PI / 2;
  atriumRim.position.y = 0.45;
  atriumRim.userData.noCollider = true;
  mall.add(atriumRim);

  const atriumSpire = new THREE.Mesh(
    new THREE.CylinderGeometry(2.5, 7.5, 31, 12, 1, false),
    new THREE.MeshBasicMaterial({ color: 0x7deaff, toneMapped: false })
  );
  atriumSpire.name = 'orbita-atrium-light-spire';
  atriumSpire.position.set(0, 15.6, 0);
  atriumSpire.userData.noCollider = true;
  mall.add(atriumSpire);

  const spireOrb = new THREE.Mesh(
    new THREE.SphereGeometry(4.2, 20, 14),
    new THREE.MeshBasicMaterial({ color: 0xffb5f0, toneMapped: false })
  );
  spireOrb.position.set(0, 32, 0);
  spireOrb.userData.noCollider = true;
  mall.add(spireOrb);

  addMallLoop(mall, 111, 85, 15.1, 0.25, 1.05, neonCyan, 'orbita-lower-roof-light');
  addMallLoop(mall, 80, 60, 27.1, 1.4, 0.9, neonPink, 'orbita-upper-roof-light');
  addMallOrbit(mall, 139, 103, 27, 16, 0.55, 1.65, neonBlue, 'orbita-giant-blue-orbit');
  addMallOrbit(mall, 123, 92, 35, 18, 2.15, 1.2, neonPink, 'orbita-crossing-pink-orbit');

  const entranceAngle = 2.35;
  const entrancePoint = mallOutlinePoint(entranceAngle, 108, 83, 0.25);
  const before = mallOutlinePoint(entranceAngle - 0.03, 108, 83, 0.25);
  const after = mallOutlinePoint(entranceAngle + 0.03, 108, 83, 0.25);
  const tangent = new THREE.Vector2(after.x - before.x, after.z - before.z).normalize();
  const normal = new THREE.Vector2(entrancePoint.x / 108, entrancePoint.z / 83).normalize();
  const landingOffset = 36;
  mall.userData.teleportPoint = {
    x: MALL_SITE.x + entrancePoint.x + normal.x * landingOffset,
    y: baseY + 0.045,
    z: MALL_SITE.z + entrancePoint.z + normal.y * landingOffset,
  };

  const archCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(entrancePoint.x - tangent.x * 13, 8.5, entrancePoint.z - tangent.y * 13),
    new THREE.Vector3(entrancePoint.x - tangent.x * 12, 16.5, entrancePoint.z - tangent.y * 12),
    new THREE.Vector3(entrancePoint.x, 20.5, entrancePoint.z),
    new THREE.Vector3(entrancePoint.x + tangent.x * 12, 16.5, entrancePoint.z + tangent.y * 12),
    new THREE.Vector3(entrancePoint.x + tangent.x * 13, 8.5, entrancePoint.z + tangent.y * 13),
  ]);
  const arch = new THREE.Mesh(new THREE.TubeGeometry(archCurve, 64, 0.9, 8, false), neonGold);
  arch.name = 'orbita-main-entrance-light-arch';
  arch.userData.noCollider = true;
  mall.add(arch);

  const signCanvas = document.createElement('canvas');
  signCanvas.width = 1024;
  signCanvas.height = 256;
  const context = signCanvas.getContext('2d');
  if (context) {
    context.fillStyle = '#081a2b';
    context.fillRect(0, 0, signCanvas.width, signCanvas.height);
    context.strokeStyle = '#4feaff';
    context.lineWidth = 12;
    context.strokeRect(12, 12, signCanvas.width - 24, signCanvas.height - 24);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.shadowColor = '#55eaff';
    context.shadowBlur = 30;
    context.fillStyle = '#e6fbff';
    context.font = 'bold 112px Arial, sans-serif';
    context.fillText('ОРБИТА', 512, 104);
    context.shadowBlur = 12;
    context.fillStyle = '#ff9ae6';
    context.font = 'bold 43px Arial, sans-serif';
    context.fillText('ТОРГОВЫЙ ЦЕНТР', 512, 199);
  }
  const signTexture = new THREE.CanvasTexture(signCanvas);
  signTexture.colorSpace = THREE.SRGBColorSpace;
  signTexture.minFilter = THREE.LinearMipmapLinearFilter;
  signTexture.magFilter = THREE.LinearFilter;
  signTexture.generateMipmaps = true;
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(34, 8),
    new THREE.MeshBasicMaterial({ map: signTexture, toneMapped: false, side: THREE.DoubleSide })
  );
  sign.name = 'orbita-neon-sign';
  sign.position.set(
    entrancePoint.x + normal.x * 1.6,
    23.2,
    entrancePoint.z + normal.y * 1.6
  );
  sign.rotation.y = Math.atan2(normal.x, normal.y);
  sign.userData.noCollider = true;
  mall.add(sign);

  const lampPoleGeometry = new THREE.CylinderGeometry(0.32, 0.48, 7.5, 8);
  const lampPoleMaterial = new THREE.MeshStandardMaterial({
    color: 0x233d50, metalness: 0.8, roughness: 0.24,
  });
  const lampPoles = new THREE.InstancedMesh(lampPoleGeometry, lampPoleMaterial, 8);
  const lampBulbs = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1.55, 12, 8),
    neonCyan,
    8
  );
  const lampMatrix = new THREE.Matrix4();
  const lampPosition = new THREE.Vector3();
  const lampScale = new THREE.Vector3(1, 1, 1);
  const lampRotation = new THREE.Quaternion();
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * TAU + 0.2;
    const point = mallOutlinePoint(angle, 145, 110, 0.3);
    lampPosition.set(point.x, 3.75, point.z);
    lampRotation.identity();
    lampMatrix.compose(lampPosition, lampRotation, lampScale);
    lampPoles.setMatrixAt(i, lampMatrix);
    lampPosition.set(point.x, 7.9, point.z);
    lampMatrix.compose(lampPosition, lampRotation, lampScale);
    lampBulbs.setMatrixAt(i, lampMatrix);
  }
  lampPoles.instanceMatrix.needsUpdate = true;
  lampBulbs.instanceMatrix.needsUpdate = true;
  lampPoles.userData.noCollider = true;
  lampBulbs.userData.noCollider = true;
  lampPoles.name = 'orbita-plaza-light-posts';
  lampBulbs.name = 'orbita-plaza-light-globes';
  mall.add(lampPoles, lampBulbs);

  const cyanLight = new THREE.PointLight(0x64eaff, 34, 230, 1.8);
  cyanLight.position.set(-28, 18, -8);
  cyanLight.castShadow = false;
  mall.add(cyanLight);
  const pinkLight = new THREE.PointLight(0xff70dc, 25, 190, 1.8);
  pinkLight.position.set(34, 19, 22);
  pinkLight.castShadow = false;
  mall.add(pinkLight);
  const atriumLight = new THREE.PointLight(0x9ceeff, 22, 145, 1.7);
  atriumLight.position.set(0, 23, 0);
  atriumLight.castShadow = false;
  mall.add(atriumLight);

  scene.add(mall);
  return mall;
}

function createHouse(scene, materials, baseY = 0) {
  const house = new THREE.Group();
  house.position.set(-1600, baseY, 900);
  scene.add(house);

  const wall = materials.wall;
  const trim = materials.trim;
  const wood = materials.wood;
  const glass = materials.glass;

  const floor = new THREE.Mesh(new THREE.BoxGeometry(17, 0.35, 13), materials.floor);
  floor.position.set(0, 0.1, 0);
  floor.receiveShadow = true;
  floor.userData.walkable = true;
  house.add(floor);

  const wallHeight = 4.25;
  const wallY = 0.35 + wallHeight * 0.5;
  const sideWall = (x, z, sx, sz) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, wallHeight, sz), wall);
    mesh.position.set(x, wallY, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    house.add(mesh);
  };

  sideWall(0, -6.25, 17, 0.5);
  sideWall(-8.25, 0, 0.5, 13);
  sideWall(8.25, -4.45, 0.5, 4.4);
  sideWall(8.25, 4.45, 0.5, 4.4);

  const lintel = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.55, 3.9), trim);
  lintel.position.set(8.25, 4.0, 0);
  lintel.castShadow = true;
  house.add(lintel);

  for (const z of [-1.75, 1.75]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.72, 4.1, 0.42), trim);
    post.position.set(8.27, 2.35, z);
    post.castShadow = true;
    house.add(post);
  }

  const roofShape = new THREE.Shape();
  roofShape.moveTo(-9.1, 4.45);
  roofShape.lineTo(0, 7.25);
  roofShape.lineTo(9.1, 4.45);
  roofShape.closePath();
  const roofGeo = new THREE.ExtrudeGeometry(roofShape, {
    depth: 13.8, bevelEnabled: false, steps: 1,
  });
  roofGeo.translate(0, 0, -6.9);
  const roof = new THREE.Mesh(roofGeo, materials.roof);
  roof.castShadow = true;
  roof.receiveShadow = true;
  house.add(roof);

  for (const z of [-3.8, 3.8]) {
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.5, 1.9), glass);
    pane.position.set(8.27, 2.65, z);
    house.add(pane);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.8, 2.2), trim);
    frame.position.set(8.2, 2.65, z);
    frame.castShadow = true;
    house.add(frame);
  }

  const bed = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.55, 2.6), wood);
  bed.position.set(-4.1, 0.55, -3.0);
  bed.castShadow = true;
  house.add(bed);

  const tableTop = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.18, 1.5), wood);
  tableTop.position.set(-2.7, 1.15, 2.8);
  tableTop.castShadow = true;
  house.add(tableTop);
  for (const x of [-3.55, -1.85]) {
    for (const z of [2.25, 3.35]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.1, 0.15), wood);
      leg.position.set(x, 0.62, z);
      house.add(leg);
    }
  }

  const chimney = new THREE.Mesh(new THREE.BoxGeometry(1.2, 3.0, 1.2), trim);
  chimney.position.set(-5.3, 5.1, -2.8);
  chimney.castShadow = true;
  house.add(chimney);

  const lamp = new THREE.PointLight(0xffc77e, 3.5, 22, 2);
  lamp.position.set(0, 3.45, 0);
  house.add(lamp);

  const porch = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.25, 7.2), materials.path);
  porch.position.set(10.7, 0.12, 0);
  porch.receiveShadow = true;
  porch.userData.walkable = true;
  house.add(porch);

  return {
    house,
    spawn: {
      x: -1600,
      y: baseY + 0.30,
      z: 903.8,
      lookAt: { x: 0, y: 24, z: 0 },
    },
  };
}

function addRibbonChunks(scene, points, halfWidth, y, material, name, options = {}, streamer = null) {
  const meshes = [];
  const pointsPerChunk = 24;
  for (let start = 0, part = 0; start < points.length - 1; start += pointsPerChunk, part++) {
    const end = Math.min(points.length - 1, start + pointsPerChunk);
    const anchor = points[Math.floor((start + end) * 0.5)];
    const buildPart = () => {
      const mesh = new THREE.Mesh(
        makeRibbon(points.slice(start, end + 1), halfWidth, y, options.heightAt ?? null, points, start), material
      );
      mesh.name = `${name}-${part}`;
      mesh.frustumCulled = true;
      mesh.geometry.computeBoundingSphere();
      mesh.userData.noCollider = true;
      mesh.userData.chunkOwnsGeometry = true;
      if (options.walkable) mesh.userData.walkable = true;
      if (options.receiveShadow) mesh.receiveShadow = true;
      if (options.renderOrder !== undefined) mesh.renderOrder = options.renderOrder;
      scene.add(mesh);
      meshes.push(mesh);
      return mesh;
    };
    if (streamer) streamer.enqueue(anchor.x, anchor.z, 'river', buildPart, (mesh) => {
      const index = meshes.indexOf(mesh);
      if (index >= 0) meshes.splice(index, 1);
    });
    else buildPart();
  }
  return meshes;
}

function createRiver(scene, rnd, heightAt, analyticHeightAt, riverProfiles, streamer) {
  const centerX = mainRiverX;
  const points = [];
  for (let i = 0; i <= 1800; i++) {
    const z = -4500 + (9000 * i) / 1800;
    points.push({ x: centerX(z), z });
  }

  // Water alone widens by 20%. The terrain cross-section and shoreline
  // elevation keep their original width.
  const mainWidthAt = (point) => mainRiverHalfWidth(point.z) * RIVER_WATER_WIDTH_SCALE;
  const mainLevelAt = (point) => riverProfiles.mainSurface(point.z);
  const waterMaterial = createFlowingWaterMaterial(0x286d7d);
  const water = addRibbonChunks(scene, points, mainWidthAt, mainLevelAt, waterMaterial,
    'main-river-water', { noCollider: true, renderOrder: 2 }, streamer);
  const banks = addShorelineChunks(
    scene, points, mainWidthAt, mainLevelAt, heightAt, analyticHeightAt, 'main-river-bank', streamer
  );

  const bedMaterial = new THREE.MeshStandardMaterial({ color: 0x8a7659, roughness: 1 });
  const riverBedHeight = (x, z) => (heightAt(x, z) ?? (riverProfiles.mainSurface(z) - riverProfiles.mainDepth(z))) + 0.045;
  const bed = addRibbonChunks(scene, points, 5.8, -3.25, bedMaterial,
    'main-river-bed', { walkable: true, receiveShadow: true, heightAt: riverBedHeight }, streamer);


  return {
    water, banks, bed, waterMaterial, centerX, halfWidth: 14.2,
    region: {
      id: 'river',
      surfaceY: riverProfiles.mainSurface(300),
      surfaceAt: (x, z) => riverProfiles.mainSurface(mainRiverStation(x, z).station),
      bottomY: riverProfiles.mainSurface(300) - riverProfiles.mainDepth(300) + 0.08,
      bottomAt: (x, z) => {
        const station = mainRiverStation(x, z).station;
        return riverProfiles.mainSurface(station) - riverProfiles.mainDepth(station) + 0.08;
      },
      exitFeetY: riverProfiles.mainSurface(300) + 2.4 - 0.55,
      exitHeight: 0.95,
      contains: (x, z) => {
        const station = mainRiverStation(x, z);
        return station.distance <= mainRiverHalfWidth(station.station) * RIVER_WATER_WIDTH_SCALE + 0.1;
      },
    },
  };
}

function createTributary(scene, heightAt, analyticHeightAt, riverProfiles, streamer) {
  const centerZ = tributaryZ;
  const points = [];
  for (let i = 0; i <= 1120; i++) {
    const x = -2800 + (5600 * i) / 1120;
    points.push({ x, z: centerZ(x) });
  }

  const tributaryWidthAt = (point) => tributaryHalfWidth(point.x) * RIVER_WATER_WIDTH_SCALE;
  const tributaryLevelAt = (point) => riverProfiles.tributarySurface(point.x);
  const waterMaterial = createFlowingWaterMaterial(0x327987);
  const water = addRibbonChunks(scene, points, tributaryWidthAt, tributaryLevelAt, waterMaterial,
    'tributary-water', { noCollider: true, renderOrder: 2 }, streamer);
  const banks = addShorelineChunks(
    scene, points, tributaryWidthAt, tributaryLevelAt, heightAt, analyticHeightAt, 'tributary-bank', streamer
  );

  const bedMaterial = new THREE.MeshStandardMaterial({ color: 0x8e7b60, roughness: 1 });
  const tributaryBedHeight = (x, z) => (heightAt(x, z) ?? (riverProfiles.tributarySurface(x) - riverProfiles.tributaryDepth(x))) + 0.045;
  const bed = addRibbonChunks(scene, points, 4.4, -2.55, bedMaterial,
    'tributary-bed', { walkable: true, receiveShadow: true, heightAt: tributaryBedHeight }, streamer);

  return {
    water, banks, bed, waterMaterial,
    region: {
      id: 'south-river',
      surfaceY: riverProfiles.tributarySurface(0),
      surfaceAt: (x, z) => riverProfiles.tributarySurface(tributaryStation(x, z).station),
      bottomY: riverProfiles.tributarySurface(0) - riverProfiles.tributaryDepth(0) + 0.08,
      bottomAt: (x, z) => {
        const station = tributaryStation(x, z).station;
        return riverProfiles.tributarySurface(station) - riverProfiles.tributaryDepth(station) + 0.08;
      },
      exitFeetY: riverProfiles.tributarySurface(0) - 0.55,
      exitHeight: 0.95,
      contains: (x, z) => {
        const station = tributaryStation(x, z);
        return station.distance <= tributaryHalfWidth(station.station) * RIVER_WATER_WIDTH_SCALE + 0.1;
      },
    },
  };
}

export async function createWorld(scene, onProgress = () => {}, options = {}) {
  const mobileMode = options.mobile === true;
  const rnd = seededRandom();
  const routePoints = [
    { x: -1588, z: 900 },
    { x: -1320, z: 760 },
    { x: -1050, z: 545 },
    { x: -785, z: 300 },
    { x: -750, z: 300 },
    { x: -630, z: 300 },
    { x: -600, z: 300 },
    { x: -360, z: 205 },
    { x: 0, z: 190 },
  ];

  // Build the path curve once in XZ. The terrain flattening and visible road
  // use this same sampled centreline, eliminating curve-vs-polyline drift.
  const routeCurve = new THREE.CatmullRomCurve3(
    routePoints.map((point) => new THREE.Vector3(point.x, 0, point.z)),
    false, 'centripetal'
  );
  const routeGroundPoints = routeCurve.getPoints(120).map((point) => ({ x: point.x, z: point.z }));
  const baseHeightAt = createBaseTerrainHeightFunction(routeGroundPoints);
  const riverProfiles = createRiverProfiles(baseHeightAt);
  const BRIDGE_DECK_TOP_Y = riverProfiles.mainSurface(300) + 2.4;
  const BRIDGE_VERTICAL_OFFSET = BRIDGE_DECK_TOP_Y - 1.08;
  const analyticHeightAt = createHeightFunction(baseHeightAt, riverProfiles, BRIDGE_DECK_TOP_Y);
  const heightAt = createRenderedTerrainSampler(analyticHeightAt);
  const renderables = [];
  const streamer = createWorldChunkStreamer({ mobile: mobileMode, scene, renderables });
  let streamTick = 0;
  const terrain = createTerrain(scene, analyticHeightAt, renderables, streamer, { routePoints: routeGroundPoints, bridgeDeckTopY: BRIDGE_DECK_TOP_Y });

  // The road sits only 7cm above the sampled ground: no hovering strip and
  // no large artificial flattening mismatch at the inside of bends.
  const roadSurfaceY = (x, z) => {
    const groundY = (heightAt(x, z) ?? 0) + 0.07;
    const approachBlend = 1 - smoothstep(45, 150, Math.abs(x + 692));
    const pathCorridor = 1 - smoothstep(7, 14, Math.abs(z - 300));
    const rampY = THREE.MathUtils.lerp(groundY, BRIDGE_DECK_TOP_Y + 0.04, approachBlend);
    return THREE.MathUtils.lerp(groundY, rampY, pathCorridor);
  };

  const roadPoints = routeCurve.getPoints(480).map((point) => ({ x: point.x, z: point.z }));
  const road = addRibbonChunks(
    scene, roadPoints, 3.8, 0.065,
    new THREE.MeshStandardMaterial({ color: 0x8f8065, roughness: 1 }),
    'house-to-fountain-road',
    { walkable: true, receiveShadow: true, heightAt: roadSurfaceY }
  );

  const bridge = new THREE.Group();
  bridge.position.set(-692, BRIDGE_VERTICAL_OFFSET, 300);
  const bridgeDeck = new THREE.Mesh(new THREE.BoxGeometry(90, 0.30, 10), new THREE.MeshStandardMaterial({
    color: 0x715239, roughness: 0.9,
  }));
  // Deck top is lowered together with the bridge group by three metres.
  bridgeDeck.position.y = 0.93;
  bridgeDeck.castShadow = true;
  bridgeDeck.receiveShadow = true;
  bridgeDeck.userData.walkable = true;
  bridge.add(bridgeDeck);

  const railMaterial = new THREE.MeshStandardMaterial({ color: 0x503a2b, roughness: 0.95 });
  for (const z of [-4.8, 4.8]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(90, 0.8, 0.28), railMaterial);
    rail.position.set(0, 1.28, z);
    rail.castShadow = true;
    bridge.add(rail);
  }
  for (let x = -42; x <= 42; x += 10) {
    for (const z of [-4.6, 4.6]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.2, 0.32), railMaterial);
      post.position.set(x, 1.55, z);
      post.castShadow = true;
      bridge.add(post);
    }
  }
  scene.add(bridge);

  const houseBase = heightAt(-1600, 900) ?? 0;
  const house = createHouse(scene, {
    wall: new THREE.MeshStandardMaterial({ color: 0xb9a17e, roughness: 0.92 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x634a34, roughness: 0.9 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x805b3e, roughness: 0.9 }),
    floor: new THREE.MeshStandardMaterial({ color: 0x8a7359, roughness: 0.96 }),
    roof: new THREE.MeshStandardMaterial({ color: 0x56433a, roughness: 0.92 }),
    path: new THREE.MeshStandardMaterial({ color: 0x8a7659, roughness: 0.95 }),
    glass: new THREE.MeshStandardMaterial({
      color: 0x87bfd0, emissive: 0x172d38, transparent: true, opacity: 0.42,
    }),
  }, houseBase);

  const mallBase = heightAt(MALL_SITE.x, MALL_SITE.z) ?? MALL_SITE.baseY;
  const shoppingCenter = createShoppingMall(scene, mallBase);
  const windFarm = createWindFarm(scene, heightAt);

  const river = createRiver(scene, rnd, heightAt, analyticHeightAt, riverProfiles, streamer);
  const tributary = createTributary(scene, heightAt, analyticHeightAt, riverProfiles, streamer);
  onProgress('Готовим только ближайшие участки...');
  const forests = createForests(scene, heightAt, routePoints, rnd, renderables);
  const groundCover = createGroundCover(scene, heightAt, routePoints, rnd, renderables);
  const rocks = createRocks(scene, heightAt, routePoints, rnd, renderables, [river.region, tributary.region]);
  const distanceLodStates = new Map();
  const lodBoundingSphere = new THREE.Sphere();
  const lastLodCameraPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
  let lastLodUpdateAt = -Infinity;
  let lastLodCameraFar = NaN;
  function updateChunkDistanceLod(cameraPosition, cameraFar = Infinity) {
    const now = performance.now();
    const moved = lastLodCameraPosition.distanceTo(cameraPosition);
    if (now - lastLodUpdateAt < 100 && moved < 6 && cameraFar === lastLodCameraFar) return;
    lastLodUpdateAt = now;
    lastLodCameraPosition.copy(cameraPosition);
    lastLodCameraFar = cameraFar;
    const groups = new Map();
    const presentGroups = new Set();
    for (const mesh of renderables) {
      const data = mesh.userData || {};
      if (data.distanceLodGroup) {
        let group = groups.get(data.distanceLodGroup);
        if (!group) { group = []; groups.set(data.distanceLodGroup, group); }
        group.push(mesh);
        presentGroups.add(data.distanceLodGroup);
        continue;
      }
      const maxDrawDistance = Number(data.maxDrawDistance);
      if (!Number.isFinite(maxDrawDistance) || !mesh.geometry) continue;
      mesh.updateWorldMatrix(true, false);
      const bounds = mesh.boundingSphere || mesh.geometry.boundingSphere;
      if (!bounds) continue;
      lodBoundingSphere.copy(bounds).applyMatrix4(mesh.matrixWorld);
      const distance = Math.max(0, lodBoundingSphere.center.distanceTo(cameraPosition) - lodBoundingSphere.radius);
      const limit = Math.min(maxDrawDistance, Number(cameraFar) || Infinity);
      const wasVisible = data.distanceVisible !== false;
      const visible = wasVisible ? distance <= limit + 70 : distance <= limit - 70;
      data.distanceVisible = visible;
      mesh.visible = !data.renderBufferQuarantined && visible;
    }
    for (const [groupId, meshes] of groups) {
      const data = meshes[0].userData;
      const distance = Math.hypot(
        (Number(data.distanceLodCenterX) || 0) - cameraPosition.x,
        (Number(data.distanceLodCenterZ) || 0) - cameraPosition.z
      );
      const switchDistance = Math.max(100, Number(data.distanceLodSwitch) || 1500);
      const wasLow = distanceLodStates.get(groupId) === true;
      const useLow = wasLow ? distance >= switchDistance - 100 : distance > switchDistance + 100;
      distanceLodStates.set(groupId, useLow);
      for (const mesh of meshes) {
        const item = mesh.userData || {};
        const maxDrawDistance = Number(item.maxDrawDistance) || Infinity;
        const withinRange = distance <= Math.min(maxDrawDistance, Number(cameraFar) || Infinity) + 60;
        const visible = withinRange && item.distanceLodLevel === (useLow ? 1 : 0);
        item.distanceVisible = visible;
        mesh.visible = !item.renderBufferQuarantined && visible;
      }
    }
    for (const groupId of distanceLodStates.keys()) {
      if (!presentGroups.has(groupId)) distanceLodStates.delete(groupId);
    }
  }

  const canSpawnResourceAt = (x, z, clearance = 9) => {
    if (Math.hypot(x, z) < 285 || Math.hypot(x + 1600, z - 900) < 92) return false;
    if (pointInReservedArea(x, z, routePoints)) return false;
    const main = mainRiverStation(x, z);
    if (main.distance < mainRiverHalfWidth(main.station) * RIVER_WATER_WIDTH_SCALE + clearance) return false;
    const side = tributaryStation(x, z);
    if (side.distance < tributaryHalfWidth(side.station) * RIVER_WATER_WIDTH_SCALE + clearance) return false;
    if (forests.isNearTree(x, z, clearance)) return false;
    return Number.isFinite(heightAt(x, z));
  };

  const canDigAt = (x, z) => {
    // Keep the fountain, water, road, bridge and tree roots protected, but let
    // players dig near the starting house instead of blocking a 92m radius.
    if (Math.hypot(x, z) < 285) return false;
    if (Math.hypot(x + 1600, z - 900) < 14) return false;
    if (pointInReservedArea(x, z, routePoints)) return false;
    const main = mainRiverStation(x, z);
    if (main.distance < mainRiverHalfWidth(main.station) * RIVER_WATER_WIDTH_SCALE + 2.5) return false;
    const side = tributaryStation(x, z);
    if (side.distance < tributaryHalfWidth(side.station) * RIVER_WATER_WIDTH_SCALE + 2.5) return false;
    if (forests.isNearTree(x, z, 2.5)) return false;
    return Number.isFinite(heightAt(x, z));
  };
  const digging = createDigging(scene, heightAt, canDigAt);
  const digAwareHeightAt = (x, z) => digging.heightAt(x, z);

  // Prepare a playable spawn area, not the entire nearby bubble. All
  // remaining terrain, forest, cover and rock chunks stream in during play.
  await streamer.preloadNearby(-1600, 900, onProgress);
  const initialChunkBuilds = mobileMode ? 3 : 7;
  await forests.preloadNearby(-1600, 900, initialChunkBuilds);
  groundCover.updateNear(-1600, 900, initialChunkBuilds);
  rocks.updateNear(-1600, 900, initialChunkBuilds);
  onProgress('Ближайшая область готова.');
  const terrainMaterial = terrain[0]?.children?.[0]?.material || terrain.find((mesh) => mesh?.material)?.material || null;
  digging.setTerrainMaterial(terrainMaterial);
  digging.syncMapCenter(-1600, 900);

  return {
    house: house.house,
    shoppingCenter,
    windFarm,
    spawn: house.spawn,
    river,
    tributary,
    forests,
    groundCover,
    isForestBlocked: forests.isBlocked,
    resolveForestPosition: forests.resolve,
    rocks,
    terrain,
    renderables,
    route: road,
    bridge,
    heightAt: digAwareHeightAt,
    canSpawnResourceAt,
    canDigAt,
    digging,
    update(time, playerPosition = { x: -1600, z: 900 }, cameraFar = Infinity) {
      digging.syncMapCenter(playerPosition.x, playerPosition.z);
      river.waterMaterial.userData.setTime(time);
      tributary.waterMaterial.userData.setTime(time);
      windFarm.update(time);
      streamTick++;
       if (mobileMode) {
         // Spread chunk construction over more frames on phones to avoid
         // repeated long main-thread stalls while the player is moving.
         const phase = streamTick % 12;
         if (phase === 0) streamer.update(playerPosition.x, playerPosition.z);
         else if (phase === 3) forests.updateNear(playerPosition.x, playerPosition.z, 1);
         else if (phase === 6) groundCover.updateNear(playerPosition.x, playerPosition.z, 1);
         else if (phase === 9) rocks.updateNear(playerPosition.x, playerPosition.z, 1);
       } else if (streamTick % 4 === 0) streamer.update(playerPosition.x, playerPosition.z);
       else if (streamTick % 4 === 1) forests.updateNear(playerPosition.x, playerPosition.z, 1);
       else if (streamTick % 4 === 2) groundCover.updateNear(playerPosition.x, playerPosition.z, 1);
       else rocks.updateNear(playerPosition.x, playerPosition.z, 1);
       const terrainProgress = streamer.updateProgress(playerPosition.x, playerPosition.z);
      const forestProgress = forests.updateNear(playerPosition.x, playerPosition.z, 0);
      const coverProgress = groundCover.updateNear(playerPosition.x, playerPosition.z, 0);
      const rockProgress = rocks.updateNear(playerPosition.x, playerPosition.z, 0);
       updateChunkDistanceLod(playerPosition, cameraFar);
      return {
        pending: terrainProgress.pending + forestProgress.pending +
          coverProgress.pending + rockProgress.pending + forests.pendingCount,
        percent: terrainProgress.percent,
      };
    },
    get streamingProgress() { return streamer.progress; },
    get chunkStats() {
      return {
        terrain: streamer.loaded,
        forest: forests.chunks,
        cover: groundCover.chunks,
        rocks: rocks.chunks,
      };
    },
    getWaterRegionAt(x, z) {
      return this.waterRegions.find((region) => region.contains(x, z)) || null;
    },
    waterRegions: [
      {
        id: 'fountain',
        surfaceY: WATER_Y,
        bottomY: POOL_BOTTOM_Y,
        exitFeetY: WATER_Y + 1.9,
        exitHeight: 1.9,
        contains: (x, z) => Math.hypot(x, z) < POOL_RADIUS - 2.0,
      },
      river.region,
      tributary.region,
    ],
  };
}
