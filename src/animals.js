import * as THREE from 'three';

const TAU = Math.PI * 2;
const MAX_HEALTH = 5;
const ANIMAL_HIT_INVULNERABILITY = 0.5;
const ANIMAL_HIT_STUN = 0.18;

const SPECIES = {
  hare: { name: 'Заяц', radius: 0.34, height: 1.25, walk: 1.15, run: 5.8, flee: 8.5, hp: 5, meat: 1 },
  deer: { name: 'Олень', radius: 0.52, height: 2.05, walk: 0.9, run: 4.6, flee: 8.0, hp: 20, meat: 4 },
  boar: { name: 'Кабан', radius: 0.58, height: 1.2, walk: 0.75, run: 3.2, flee: 5.0, hp: 25, meat: 3 },
  bird: { name: 'Лесная птица', radius: 0.27, height: 0.85, walk: 2.2, run: 6.2, flee: 18, hp: 5, meat: 1 },
  sheep: { name: 'Овца', radius: 0.50, height: 1.28, walk: 0.82, run: 4.8, flee: 26, hp: 15, meat: 2 },
  wolf: { name: 'Волк', radius: 0.48, height: 1.65, walk: 1.0, run: 6.1, flee: 0, hp: 25, meat: 2 },
};

export function createWildlife(scene, world, camera, player, hud, options = {}) {
  const mobile = options.mobile === true;
  const population = mobile
    ? { hare: 3, deer: 2, boar: 1, bird: 3, sheep: 2, wolf: 1 }
    : { hare: 5, deer: 3, boar: 2, bird: 5, sheep: 3, wolf: 2 };

  const sphereGeometry = new THREE.SphereGeometry(1, mobile ? 8 : 10, mobile ? 6 : 8);
  const coneGeometry = new THREE.ConeGeometry(1, 1, 7);
  const cylinderGeometry = new THREE.CylinderGeometry(0.018, 0.026, 1, 5);
  const materials = {
    brown: new THREE.MeshStandardMaterial({ color: 0x98704c, roughness: 0.96 }),
    deer: new THREE.MeshStandardMaterial({ color: 0x98603a, roughness: 0.95 }),
    deerLight: new THREE.MeshStandardMaterial({ color: 0xd6bb91, roughness: 1 }),
    hare: new THREE.MeshStandardMaterial({ color: 0x9a8c78, roughness: 1 }),
    hareLight: new THREE.MeshStandardMaterial({ color: 0xd8c8ae, roughness: 1 }),
    pink: new THREE.MeshStandardMaterial({ color: 0xb97572, roughness: 0.92 }),
    boar: new THREE.MeshStandardMaterial({ color: 0x55463b, roughness: 1 }),
    boarLight: new THREE.MeshStandardMaterial({ color: 0x8a7562, roughness: 1 }),
    bird: new THREE.MeshStandardMaterial({ color: 0x8c5838, roughness: 0.94 }),
    birdWing: new THREE.MeshStandardMaterial({ color: 0x4e604b, roughness: 0.98 }),
    blue: new THREE.MeshStandardMaterial({ color: 0x4d7180, roughness: 0.96 }),
    wolf: new THREE.MeshStandardMaterial({ color: 0x777b79, roughness: 0.98 }),
    wolfDark: new THREE.MeshStandardMaterial({ color: 0x414747, roughness: 0.98 }),
    wolfLight: new THREE.MeshStandardMaterial({ color: 0xc5c0ad, roughness: 1 }),
    sheepWool: new THREE.MeshStandardMaterial({ color: 0xe9e5d9, roughness: 1, flatShading: true }),
    sheepWoolLight: new THREE.MeshStandardMaterial({ color: 0xf6f2e8, roughness: 1, flatShading: true }),
    sheepFace: new THREE.MeshStandardMaterial({ color: 0xb99b83, roughness: 0.98 }),
    sheepEar: new THREE.MeshStandardMaterial({ color: 0x9b7167, roughness: 0.98 }),
    sheepLeg: new THREE.MeshStandardMaterial({ color: 0x55473f, roughness: 1 }),
    muzzle: new THREE.MeshStandardMaterial({ color: 0x332b27, roughness: 0.9 }),
    hoof: new THREE.MeshStandardMaterial({ color: 0x292521, roughness: 1 }),
    antler: new THREE.MeshStandardMaterial({ color: 0xd7c5a0, roughness: 0.9 }),
    eye: new THREE.MeshStandardMaterial({ color: 0x171512, roughness: 0.36 }),
    eyeGlint: new THREE.MeshBasicMaterial({ color: 0xf2e4c9 }),
    beak: new THREE.MeshStandardMaterial({ color: 0xd3a34e, roughness: 0.88 }),
    tusk: new THREE.MeshStandardMaterial({ color: 0xe6ddc7, roughness: 0.72 }),
    hitFlash: new THREE.MeshStandardMaterial({
      color: 0xff4a4a, emissive: 0x510000, emissiveIntensity: 0.55,
      roughness: 0.9, flatShading: true,
    }),
  };

  const animals = [];
  const deathParticleSystems = [];
  const animalUpdateSnapshot = [];
  const animalGrid = new Map();
  const reusableAnimalBuckets = [];
  const nearbyAnimalScratch = [];
  const ANIMAL_GRID_CELL = 40;
  const ANIMAL_GRID_INTERVAL = 0.075;
  const ANIMAL_RENDER_DISTANCE = mobile ? 155 : 260;
  const ANIMAL_RENDER_HYSTERESIS = 24;
  function animalGridKey(cx, cz) {
    // World coordinates stay inside +/- 5600m, so this packed numeric key is collision-free.
    return (cx + 256) * 512 + (cz + 256);
  }
  let animalGridAccumulator = ANIMAL_GRID_INTERVAL;
  function rebuildAnimalGrid() {
    for (const bucket of animalGrid.values()) {
      bucket.length = 0;
      reusableAnimalBuckets.push(bucket);
    }
    animalGrid.clear();
    for (const animal of animals) {
      if (animal.dead) continue;
      const cx = Math.floor(animal.x / ANIMAL_GRID_CELL);
      const cz = Math.floor(animal.z / ANIMAL_GRID_CELL);
      const key = animalGridKey(cx, cz);
      let bucket = animalGrid.get(key);
      if (!bucket) {
        bucket = reusableAnimalBuckets.pop() || [];
        animalGrid.set(key, bucket);
      }
      bucket.push(animal);
    }
  }
  function getNearbyAnimals(x, z, radius) {
    nearbyAnimalScratch.length = 0;
    const minX = Math.floor((x - radius) / ANIMAL_GRID_CELL);
    const maxX = Math.floor((x + radius) / ANIMAL_GRID_CELL);
    const minZ = Math.floor((z - radius) / ANIMAL_GRID_CELL);
    const maxZ = Math.floor((z + radius) / ANIMAL_GRID_CELL);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cz = minZ; cz <= maxZ; cz++) {
        const bucket = animalGrid.get(animalGridKey(cx, cz));
        if (bucket) nearbyAnimalScratch.push(...bucket);
      }
    }
    return nearbyAnimalScratch;
  }
  let nextId = 1;
  let populationTimer = 0;
  let health = MAX_HEALTH;
  let biteCooldown = 0;
  let invulnerable = 0;

  function part(parent, material, position, scale, geometry = sphereGeometry) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(position[0], position[1], position[2]);
    mesh.scale.set(scale[0], scale[1], scale[2]);
    mesh.castShadow = !mobile;
    mesh.receiveShadow = false;
    mesh.userData.noCollider = true;
    parent.add(mesh);
    return mesh;
  }

  function addEye(head, side, y, z, size = 0.035) {
    part(head, materials.eye, [side * 0.145, y, z], [size, size * 1.12, size * 0.72]);
    part(head, materials.eyeGlint, [side * 0.153, y + size * 0.34, z + size * 0.55],
      [size * 0.26, size * 0.26, size * 0.18]);
  }

  function addLeg(root, material, x, y, z, length, width, hoof = false) {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, z);
    root.add(pivot);
    part(pivot, material, [0, -length * 0.47, 0], [width, length * 0.58, width * 0.92]);
    if (hoof) {
      part(pivot, materials.hoof, [0, -length * 0.91, 0.035],
        [width * 1.15, length * 0.12, width * 1.35]);
    }
    return pivot;
  }

  function addBone(parent, start, end, radius = 1) {
    const a = new THREE.Vector3(...start);
    const b = new THREE.Vector3(...end);
    const delta = b.clone().sub(a);
    const mesh = new THREE.Mesh(cylinderGeometry, materials.antler);
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize());
    mesh.scale.set(radius, delta.length(), radius);
    mesh.castShadow = !mobile;
    mesh.userData.noCollider = true;
    parent.add(mesh);
    return mesh;
  }

  function buildModel(kind) {
    const root = new THREE.Group();
    root.name = 'wildlife-' + kind;
    root.userData.noCollider = true;
    const legs = [];
    const wings = [];
    const ears = [];
    let body = null;
    let head = null;
    let tail = null;
    let neck = null;

    if (kind === 'hare') {
      body = part(root, materials.hare, [0, 0.43, -0.02], [0.25, 0.24, 0.39]);
      part(root, materials.hareLight, [0, 0.34, 0.18], [0.19, 0.16, 0.2]);
      head = new THREE.Group();
      head.position.set(0, 0.62, 0.31);
      root.add(head);
      part(head, materials.hare, [0, 0.02, 0.02], [0.18, 0.17, 0.19]);
      part(head, materials.hareLight, [0, -0.045, 0.16], [0.105, 0.085, 0.10]);
      part(head, materials.muzzle, [0, -0.035, 0.245], [0.035, 0.03, 0.025]);
      addEye(head, -1, 0.055, 0.105, 0.025);
      addEye(head, 1, 0.055, 0.105, 0.025);
      for (const side of [-1, 1]) {
        const ear = new THREE.Group();
        ear.position.set(side * 0.075, 0.27, -0.015);
        head.add(ear);
        part(ear, materials.hare, [0, 0, 0], [0.064, 0.28, 0.052]).rotation.z = side * -0.12;
        part(ear, materials.pink, [0, 0.005, 0.046], [0.027, 0.22, 0.013]).rotation.z = side * -0.12;
        ears.push({ pivot: ear, side });
      }
      tail = new THREE.Group();
      tail.position.set(0, 0.43, -0.40);
      root.add(tail);
      part(tail, materials.hareLight, [0, 0, 0], [0.105, 0.105, 0.10]);
      for (const side of [-1, 1]) {
        legs.push(addLeg(root, materials.hare, side * 0.16, 0.32, 0.23, 0.34, 0.085));
        legs.push(addLeg(root, materials.hare, side * 0.17, 0.31, -0.27, 0.33, 0.095));
      }
    } else if (kind === 'deer') {
      body = part(root, materials.deer, [0, 0.91, -0.02], [0.39, 0.42, 0.72]);
      part(root, materials.deerLight, [0, 0.68, 0.18], [0.29, 0.25, 0.44]);
      neck = part(root, materials.deer, [0, 1.22, 0.47], [0.22, 0.48, 0.25]);
      neck.rotation.x = -0.28;
      head = new THREE.Group();
      head.position.set(0, 1.52, 0.64);
      root.add(head);
      part(head, materials.deer, [0, 0.04, 0.02], [0.18, 0.21, 0.24]);
      part(head, materials.deerLight, [0, -0.08, 0.20], [0.13, 0.12, 0.20]);
      part(head, materials.muzzle, [0, -0.08, 0.34], [0.052, 0.045, 0.05]);
      addEye(head, -1, 0.09, 0.14, 0.026);
      addEye(head, 1, 0.09, 0.14, 0.026);
      for (const side of [-1, 1]) {
        const ear = new THREE.Group();
        ear.position.set(side * 0.15, 0.11, -0.02);
        head.add(ear);
        part(ear, materials.deer, [side * 0.10, 0, 0], [0.16, 0.055, 0.09]).rotation.y = side * 0.20;
        ears.push({ pivot: ear, side });
        addBone(head, [side * 0.08, 0.19, -0.015], [side * 0.13, 0.42, -0.025], 0.8);
        addBone(head, [side * 0.13, 0.35, -0.025], [side * 0.25, 0.44, 0.015], 0.75);
        addBone(head, [side * 0.13, 0.35, -0.025], [side * 0.12, 0.52, -0.11], 0.72);
        addBone(head, [side * 0.25, 0.44, 0.015], [side * 0.30, 0.56, 0.07], 0.65);
      }
      for (const side of [-1, 1]) {
        legs.push(addLeg(root, materials.deer, side * 0.23, 0.67, 0.45, 0.62, 0.064, true));
        legs.push(addLeg(root, materials.deer, side * 0.23, 0.67, -0.48, 0.62, 0.064, true));
      }
      tail = new THREE.Group();
      tail.position.set(0, 0.95, -0.72);
      root.add(tail);
      part(tail, materials.deerLight, [0, 0, 0], [0.10, 0.12, 0.18]);
    } else if (kind === 'boar') {
      body = part(root, materials.boar, [0, 0.62, -0.02], [0.48, 0.47, 0.78]);
      part(root, materials.boarLight, [0, 0.52, 0.29], [0.38, 0.32, 0.44]);
      head = new THREE.Group();
      head.position.set(0, 0.75, 0.53);
      root.add(head);
      part(head, materials.boar, [0, 0.02, 0.05], [0.34, 0.31, 0.37]);
      part(head, materials.boarLight, [0, -0.11, 0.31], [0.25, 0.17, 0.24]);
      part(head, materials.muzzle, [0, -0.08, 0.49], [0.13, 0.09, 0.08]);
      for (const side of [-1, 1]) {
        const ear = new THREE.Group();
        ear.position.set(side * 0.27, 0.20, 0.07);
        head.add(ear);
        part(ear, materials.boar, [0, 0, 0], [0.12, 0.21, 0.075]).rotation.z = side * -0.55;
        ears.push({ pivot: ear, side });
        part(head, materials.tusk, [side * 0.20, -0.16, 0.30], [0.045, 0.11, 0.045], coneGeometry).rotation.x = -0.28;
        addEye(head, side, 0.09, 0.22, 0.025);
      }
      for (const side of [-1, 1]) {
        legs.push(addLeg(root, materials.boar, side * 0.29, 0.40, 0.43, 0.38, 0.10, true));
        legs.push(addLeg(root, materials.boar, side * 0.29, 0.40, -0.45, 0.38, 0.10, true));
      }
      tail = new THREE.Group();
      tail.position.set(0, 0.70, -0.77);
      root.add(tail);
      part(tail, materials.boar, [0, 0, -0.08], [0.07, 0.07, 0.20]);
    } else if (kind === 'bird') {
      body = part(root, materials.bird, [0, 0.38, -0.02], [0.25, 0.25, 0.36]);
      part(root, materials.blue, [0, 0.39, 0.17], [0.19, 0.19, 0.22]);
      head = new THREE.Group();
      head.position.set(0, 0.57, 0.25);
      root.add(head);
      part(head, materials.bird, [0, 0.03, 0.03], [0.15, 0.15, 0.16]);
      part(head, materials.beak, [0, 0.00, 0.19], [0.065, 0.075, 0.14], coneGeometry).rotation.x = Math.PI * 0.5;
      addEye(head, -1, 0.075, 0.105, 0.022);
      addEye(head, 1, 0.075, 0.105, 0.022);
      for (const side of [-1, 1]) {
        const wing = new THREE.Group();
        wing.position.set(side * 0.16, 0.47, 0.0);
        root.add(wing);
        part(wing, materials.birdWing, [side * 0.12, 0, -0.01], [0.22, 0.075, 0.28]).rotation.z = side * 0.12;
        wings.push({ pivot: wing, side });
        legs.push(addLeg(root, materials.hoof, side * 0.10, 0.22, -0.02, 0.19, 0.035));
      }
      tail = new THREE.Group();
      tail.position.set(0, 0.43, -0.34);
      root.add(tail);
      for (let i = -1; i <= 1; i++) {
        part(tail, materials.birdWing, [i * 0.075, 0, 0], [0.065, 0.07, 0.20]).rotation.x = -0.35;
      }
    } else if (kind === 'sheep') {
      body = part(root, materials.sheepWool, [0, 0.76, -0.035], [0.43, 0.39, 0.64]);
      // Rounded fleece tufts give the sheep a soft, woolly silhouette.
      const fleece = [
        [-0.29, 0.88, 0.28, 0.22], [0.29, 0.88, 0.28, 0.22],
        [-0.35, 0.78, -0.12, 0.22], [0.35, 0.78, -0.12, 0.22],
        [-0.25, 1.02, -0.34, 0.22], [0.25, 1.02, -0.34, 0.22],
        [0, 1.10, -0.04, 0.23], [0, 0.96, 0.40, 0.19],
        [-0.18, 0.64, -0.42, 0.20], [0.18, 0.64, -0.42, 0.20],
        [0, 0.73, -0.58, 0.18],
      ];
      for (let i = 0; i < fleece.length; i++) {
        const [x, y, z, size] = fleece[i];
        part(root, i % 3 === 0 ? materials.sheepWoolLight : materials.sheepWool,
          [x, y, z], [size, size * 0.92, size]);
      }
      neck = part(root, materials.sheepWool, [0, 0.91, 0.39], [0.24, 0.28, 0.30]);
      head = new THREE.Group();
      head.position.set(0, 1.05, 0.56);
      root.add(head);
      part(head, materials.sheepFace, [0, 0.035, 0.035], [0.19, 0.20, 0.23]);
      part(head, materials.sheepFace, [0, -0.075, 0.205], [0.13, 0.105, 0.17]);
      part(head, materials.muzzle, [0, -0.035, 0.33], [0.042, 0.035, 0.025]);
      addEye(head, -1, 0.085, 0.145, 0.025);
      addEye(head, 1, 0.085, 0.145, 0.025);
      for (const side of [-1, 1]) {
        const ear = new THREE.Group();
        ear.position.set(side * 0.17, 0.13, 0.005);
        head.add(ear);
        part(ear, materials.sheepFace, [side * 0.07, 0, 0], [0.15, 0.065, 0.10]).rotation.z = side * 0.12;
        part(ear, materials.sheepEar, [side * 0.075, 0.004, 0.052], [0.105, 0.025, 0.022]).rotation.z = side * 0.12;
        ears.push({ pivot: ear, side });
      }
      for (const side of [-1, 1]) {
        legs.push(addLeg(root, materials.sheepLeg, side * 0.25, 0.53, 0.38, 0.43, 0.075));
        legs.push(addLeg(root, materials.sheepLeg, side * 0.25, 0.53, -0.43, 0.43, 0.075));
      }
      tail = new THREE.Group();
      tail.position.set(0, 0.80, -0.64);
      root.add(tail);
      part(tail, materials.sheepWoolLight, [0, -0.035, -0.075], [0.10, 0.13, 0.12]);
    } else if (kind === 'wolf') {
      body = part(root, materials.wolf, [0, 0.78, -0.02], [0.40, 0.39, 0.72]);
      part(root, materials.wolfLight, [0, 0.62, 0.31], [0.30, 0.25, 0.40]);
      neck = part(root, materials.wolf, [0, 1.03, 0.40], [0.25, 0.34, 0.30]);
      neck.rotation.x = -0.22;
      head = new THREE.Group();
      head.position.set(0, 1.16, 0.62);
      root.add(head);
      part(head, materials.wolf, [0, 0.02, 0.05], [0.23, 0.23, 0.26]);
      part(head, materials.wolfLight, [0, -0.10, 0.25], [0.15, 0.13, 0.25]);
      part(head, materials.muzzle, [0, -0.06, 0.43], [0.085, 0.07, 0.08]);
      for (const side of [-1, 1]) {
        const ear = new THREE.Group();
        ear.position.set(side * 0.14, 0.23, -0.005);
        head.add(ear);
        part(ear, materials.wolfDark, [0, 0, 0], [0.10, 0.20, 0.075], coneGeometry).rotation.z = side * 0.18;
        ears.push({ pivot: ear, side });
        addEye(head, side, 0.08, 0.16, 0.029);
      }
      for (const side of [-1, 1]) {
        legs.push(addLeg(root, materials.wolf, side * 0.25, 0.51, 0.42, 0.49, 0.085));
        legs.push(addLeg(root, materials.wolf, side * 0.25, 0.51, -0.44, 0.49, 0.085));
      }
      tail = new THREE.Group();
      tail.position.set(0, 0.90, -0.70);
      root.add(tail);
      const tailMesh = part(tail, materials.wolfDark, [0, 0, -0.12], [0.13, 0.14, 0.34]);
      tailMesh.rotation.x = -0.48;
    }

    return {
      root, body, head, neck, tail, ears, legs, wings,
      bodyRestY: body ? body.position.y : 0,
      phase: Math.random() * TAU,
    };
  }

  function isValidGround(x, z, referenceY = null) {
    if (Math.hypot(x, z) < 220) return false;
    // Keep wildlife out of the reserved wind-farm/mall site and other built areas.
    if (world.canSpawnResourceAt && !world.canSpawnResourceAt(x, z, 8)) return false;
    const y = world.heightAt(x, z);
    if (!Number.isFinite(y)) return false;
    if (world.getWaterRegionAt?.(x, z)) return false;
    if (referenceY !== null && Math.abs(y - referenceY) > 2.2) return false;
    const blocked = world.isForestBlocked?.(x, z, y, 1.5, 0.35);
    if (blocked?.blocked) return false;
    return true;
  }

  function findSpawnPosition() {
    const origin = camera.position;
    for (let attempt = 0; attempt < 48; attempt++) {
      const angle = Math.random() * TAU;
      const distance = 32 + Math.random() * 118;
      const x = origin.x + Math.cos(angle) * distance;
      const z = origin.z + Math.sin(angle) * distance;
      if (!isValidGround(x, z)) continue;
      let crowded = false;
      for (const animal of animals) {
        if (!animal.dead && Math.hypot(animal.x - x, animal.z - z) < 5.5) {
          crowded = true;
          break;
        }
      }
      if (crowded) continue;
      return { x, y: world.heightAt(x, z), z };
    }
    return null;
  }

  function spawnAnimal(kind) {
    const position = findSpawnPosition();
    if (!position) return false;
    const model = buildModel(kind);
    model.root.position.set(position.x, position.y, position.z);
    scene.add(model.root);
    animals.push({
      id: nextId++,
      kind,
      name: SPECIES[kind].name,
      root: model.root,
      legs: model.legs,
      wings: model.wings,
      body: model.body,
      head: model.head,
      neck: model.neck,
      tail: model.tail,
      ears: model.ears,
      bodyRestY: model.bodyRestY,
      phase: model.phase,
      x: position.x,
      y: position.y,
      z: position.z,
      heading: Math.random() * TAU,
      state: 'idle',
      targetX: position.x,
      targetZ: position.z,
      wanderTimer: 1 + Math.random() * 4,
      fleeTimer: 0,
      eatTimer: 0,
      energy: kind === 'wolf' ? 42 + Math.random() * 20 : 100,
      vitality: 100,
      hp: SPECIES[kind].hp,
      dead: false,
      attackTimer: 0,
      hitInvulnerableTimer: 0,
      hitFlashTimer: 0,
      hitStunTimer: 0,
      hitOriginalMaterials: [],
      panicTimer: 0,
      panicRetargetTimer: 0,
      kickCooldownTimer: 0,
      kickAnimationTimer: 0,
      birdAltitude: kind === 'bird' ? 2.2 + Math.random() * 1.4 : 0,
      birdRetargetTimer: kind === 'bird' ? Math.random() * 0.8 : 0,
      knockbackVelocityX: 0,
      knockbackVelocityY: 0,
      knockbackVelocityZ: 0,
      airborne: false,
      animationAccumulator: 0,
      aiAccumulator: 0,
    });
    const animal = animals[animals.length - 1];
    animal.root.traverse((object) => {
      if (object.isMesh) object.userData.wildlifeAnimal = animal;
    });
    return true;
  }

  function countSpecies(kind) {
    let count = 0;
    for (const animal of animals) if (!animal.dead && animal.kind === kind) count++;
    return count;
  }

  for (const kind of Object.keys(population)) {
    for (let i = 0; i < population[kind]; i++) spawnAnimal(kind);
  }

  function removeAnimal(animal) {
    if (!animal) return;
    animal.dead = true;
    scene.remove(animal.root);
    const index = animals.indexOf(animal);
    if (index >= 0) animals.splice(index, 1);
  }

  function createDeathParticles(animal) {
    const count = mobile ? 10 : 16;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const velocities = [];
    const palette = [0xe8d8b8, 0xc6b18e, 0xf4ead8, 0xaebd9b];

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * TAU;
      const speed = 0.7 + Math.random() * 1.9;
      positions[i * 3] = (Math.random() - 0.5) * 0.22;
      positions[i * 3 + 1] = Math.random() * 0.20;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 0.22;
      const color = new THREE.Color(palette[i % palette.length]);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
      velocities.push({
        x: Math.cos(angle) * speed,
        y: 1.0 + Math.random() * 2.0,
        z: Math.sin(angle) * speed,
      });
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const material = new THREE.PointsMaterial({
      size: mobile ? 0.13 : 0.17,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(geometry, material);
    points.position.set(animal.x, animal.deathBaseY + 0.08, animal.z);
    points.frustumCulled = false;
    scene.add(points);
    deathParticleSystems.push({ points, velocities, age: 0, lifetime: 0.82 });
  }

  function startDeathAnimation(animal) {
    if (!animal || animal.dead) return;
    if (!animal.hitOriginalMaterials?.length) setAnimalHitFlash(animal, true);
    animal.dead = true;
    animal.deathTimer = 0;
    animal.deathFallDuration = 0.58;
    animal.deathLifetime = 1.95;
    animal.deathRoll = Math.random() < 0.5 ? -1 : 1;
    const groundY = world.heightAt(animal.x, animal.z);
    animal.deathBaseY = Number.isFinite(groundY) ? groundY : animal.y;
    animal.deathStartY = animal.kind === 'bird' ? animal.y : animal.deathBaseY;
    animal.deathRestHeight = Math.max(0.18, Math.min(0.48, SPECIES[animal.kind].height * 0.27));
    animal.deathParticlesSpawned = false;
    animal.deathSlideX = animal.knockbackVelocityX * 0.10;
    animal.deathSlideZ = animal.knockbackVelocityZ * 0.10;
  }

  function updateDeathAnimation(animal, dt) {
    animal.deathTimer += dt;
    const progress = THREE.MathUtils.clamp(animal.deathTimer / animal.deathFallDuration, 0, 1);
    const eased = progress * progress * (3 - 2 * progress);
    const angle = eased * Math.PI * 0.5;

    animal.root.rotation.z = animal.deathRoll * angle;
    animal.root.rotation.x = Math.sin(progress * Math.PI) * 0.07;
    const deathY = THREE.MathUtils.lerp(
      animal.deathStartY ?? animal.deathBaseY,
      animal.deathBaseY + animal.deathRestHeight,
      eased
    );
    animal.root.position.set(animal.x, deathY, animal.z);

    for (let i = 0; i < animal.legs.length; i++) {
      animal.legs[i].rotation.x = (i % 2 === 0 ? 1 : -1) * Math.sin(progress * Math.PI) * 0.7;
    }

    if (progress >= 1 && !animal.deathParticlesSpawned) {
      animal.deathParticlesSpawned = true;
      createDeathParticles(animal);
    }
    if (animal.deathTimer >= animal.deathLifetime) removeAnimal(animal);
  }

  function updateDeathParticleSystems(dt) {
    for (let i = deathParticleSystems.length - 1; i >= 0; i--) {
      const effect = deathParticleSystems[i];
      effect.age += dt;
      const positions = effect.points.geometry.attributes.position;
      for (let p = 0; p < effect.velocities.length; p++) {
        const velocity = effect.velocities[p];
        velocity.y -= 4.8 * dt;
        velocity.x *= Math.exp(-1.5 * dt);
        velocity.z *= Math.exp(-1.5 * dt);
        positions.array[p * 3] += velocity.x * dt;
        positions.array[p * 3 + 1] += velocity.y * dt;
        positions.array[p * 3 + 2] += velocity.z * dt;
      }
      positions.needsUpdate = true;
      effect.points.material.opacity = Math.max(0, 0.95 * (1 - effect.age / effect.lifetime));
      if (effect.age >= effect.lifetime) {
        scene.remove(effect.points);
        effect.points.geometry.dispose();
        effect.points.material.dispose();
        deathParticleSystems.splice(i, 1);
      }
    }
  }

  function getAnimalFromObject(object) {
    let current = object;
    while (current) {
      if (current.userData?.wildlifeAnimal) return current.userData.wildlifeAnimal;
      current = current.parent;
    }
    return null;
  }

  function getMeatYield(animal) {
    return animal && SPECIES[animal.kind] ? SPECIES[animal.kind].meat : 0;
  }

  function setAnimalHitFlash(animal, enabled) {
    if (enabled) {
      animal.hitOriginalMaterials = [];
      animal.root.traverse((object) => {
        if (!object.isMesh) return;
        const original = object.material;
        animal.hitOriginalMaterials.push({ object, material: original });
        object.material = Array.isArray(original)
          ? original.map(() => materials.hitFlash)
          : materials.hitFlash;
      });
      return;
    }
    for (const entry of animal.hitOriginalMaterials || []) {
      if (entry.object) entry.object.material = entry.material;
    }
    animal.hitOriginalMaterials = [];
  }

  function damageAnimal(animal, damage = 1) {
    if (!animal || animal.dead || !animals.includes(animal)) return null;
    if (animal.hitInvulnerableTimer > 0) {
      return { dead: false, hp: animal.hp, name: animal.name, meat: 0, invulnerable: true };
    }

    const hitDamage = Number.isFinite(Number(damage))
      ? Math.max(0.1, Math.round(Number(damage) * 10) / 10)
      : 1;
    animal.hp = Math.max(0, Math.round((animal.hp - hitDamage) * 10) / 10);
    animal.state = 'hurt';
    animal.hurtTimer = ANIMAL_HIT_STUN;
    animal.hitStunTimer = ANIMAL_HIT_STUN;
    animal.hitInvulnerableTimer = ANIMAL_HIT_INVULNERABILITY;
    animal.hitFlashTimer = ANIMAL_HIT_INVULNERABILITY;
    animal.panicTimer = 1.0;
    animal.panicRetargetTimer = 0;
    setAnimalHitFlash(animal, true);

    const awayX = animal.x - camera.position.x;
    const awayZ = animal.z - camera.position.z;
    const awayLength = Math.hypot(awayX, awayZ) || 1;
    animal.knockbackVelocityX = (awayX / awayLength) * 12.5;
    animal.knockbackVelocityY = animal.kind === 'bird' ? 8.0 : 9.2;
    animal.knockbackVelocityZ = (awayZ / awayLength) * 12.5;
    animal.airborne = true;

    if (animal.hp > 0) {
      return { dead: false, hp: animal.hp, name: animal.name, meat: 0 };
    }
    const result = {
      dead: true,
      hp: 0,
      name: animal.name,
      meat: getMeatYield(animal),
      wool: animal.kind === 'sheep' && Math.random() < 0.60 ? 1 : 0,
    };
    startDeathAnimation(animal);
    return result;
  }

  function moveToward(animal, targetX, targetZ, speed, dt) {
    const dx = targetX - animal.x;
    const dz = targetZ - animal.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 0.55) return true;
    const step = Math.min(distance, speed * dt);
    const nx = animal.x + (dx / distance) * step;
    const nz = animal.z + (dz / distance) * step;
    const nextY = world.heightAt(nx, nz);
    if (!Number.isFinite(nextY) || world.getWaterRegionAt?.(nx, nz) ||
      Math.abs(nextY - animal.y) > 1.7) return false;
    const blocked = world.isForestBlocked?.(
      nx, nz, nextY, SPECIES[animal.kind].height, SPECIES[animal.kind].radius * 0.65
    );
    if (blocked?.blocked) return false;

    animal.x = nx;
    animal.y = nextY;
    animal.z = nz;
    animal.root.position.set(nx, nextY, nz);
    const desired = Math.atan2(dx, dz);
    let angleDelta = Math.atan2(
      Math.sin(desired - animal.heading),
      Math.cos(desired - animal.heading)
    );
    animal.heading += angleDelta * Math.min(1, dt * 7.5);
    animal.root.rotation.y = animal.heading;
    return distance <= step + 0.55;
  }

  function closestPrey(wolf, maxDistance = 260) {
    let best = null;
    let bestDistance = maxDistance;
    for (const animal of getNearbyAnimals(wolf.x, wolf.z, maxDistance)) {
      if (animal.dead || (animal.kind !== 'hare' && animal.kind !== 'bird' && animal.kind !== 'sheep')) continue;
      // A wolf cannot catch a bird that is already safely airborne.
      if (animal.kind === 'bird' && animal.y - wolf.y > 1.25) continue;
      const distance = Math.hypot(animal.x - wolf.x, animal.z - wolf.z);
      if (distance < bestDistance) {
        best = animal;
        bestDistance = distance;
      }
    }
    return best;
  }

  function animateModel(animal, dt, moving, speed) {
    animal.animationAccumulator = (animal.animationAccumulator || 0) + dt;
    const distanceToPlayer = Math.hypot(animal.x - camera.position.x, animal.z - camera.position.z);
    const animationInterval = distanceToPlayer < 48 ? 0 : distanceToPlayer < 125 ? 0.035 : distanceToPlayer < 260 ? 0.11 : 0.22;
    if (animationInterval > 0 && animal.animationAccumulator < animationInterval) return;
    const animationDt = animal.animationAccumulator;
    animal.animationAccumulator = 0;
    const activeMotion = moving ? 1 : 0;
    animal.phase += animationDt * (moving ? 6.5 + speed * 1.15 : 1.25);

    const gaitSpeed = moving ? Math.min(0.86, 0.18 + speed * 0.11) : 0;
    const fourLegPhases = [0, Math.PI, Math.PI, 0];
    for (let i = 0; i < animal.legs.length; i++) {
      const phaseOffset = animal.legs.length >= 4 ? fourLegPhases[i] : (i % 2) * Math.PI;
      const stride = Math.sin(animal.phase + phaseOffset) * gaitSpeed;
      const leg = animal.legs[i];
      const kickProgress = animal.kind === 'deer' && animal.kickAnimationTimer > 0
        ? Math.sin((1 - animal.kickAnimationTimer / 0.56) * Math.PI)
        : 0;
      leg.rotation.x = stride + ((i === 1 || i === 3) ? kickProgress * 1.35 : 0);
      leg.rotation.z = moving ? Math.cos(animal.phase + phaseOffset) * 0.035 : 0;
    }

    for (const wing of animal.wings) {
      const flyingBird = animal.kind === 'bird';
      const flap = flyingBird
        ? Math.sin(animal.phase * (animal.state === 'panic' ? 3.4 : 2.65)) *
          (animal.state === 'panic' || animal.state === 'flee' ? 0.92 : 0.68)
        : animal.state === 'flee' || animal.state === 'panic'
          ? Math.sin(animal.phase * 2.2) * 0.82
          : Math.sin(animal.phase * 0.8) * 0.10;
      wing.pivot.rotation.z = wing.side * (0.06 + flap);
      wing.pivot.rotation.x = flyingBird || animal.state === 'flee' || animal.state === 'panic'
        ? Math.sin(animal.phase * 2.2) * 0.18
        : 0;
    }

    const bob = animal.kind === 'hare'
      ? (moving ? Math.abs(Math.sin(animal.phase * 2)) * 0.16 : Math.sin(animal.phase * 0.55) * 0.012)
      : animal.kind === 'bird'
        ? Math.sin(animal.phase * 2.6) * (animal.state === 'panic' ? 0.13 : 0.075)
        : moving ? Math.abs(Math.sin(animal.phase * 2)) * (animal.kind === 'deer' ? 0.055 : 0.035)
          : Math.sin(animal.phase * 0.7) * 0.012;
    animal.root.position.y = animal.y + bob;
    if (animal.kind === 'bird') {
      animal.root.rotation.x = moving ? -0.10 : 0.025;
    }

    const reactingToHit = animal.hurtTimer > 0;
    if (animal.body) {
      animal.body.position.y = animal.bodyRestY + bob * (animal.kind === 'hare' ? 0.35 : 0.55);
      const kickProgress = animal.kind === 'deer' && animal.kickAnimationTimer > 0
        ? Math.sin((1 - animal.kickAnimationTimer / 0.56) * Math.PI)
        : 0;
      animal.body.rotation.x = reactingToHit ? -0.12 : kickProgress > 0.02 ? 0.13 : moving
        ? Math.sin(animal.phase * 2) * (animal.kind === 'hare' ? 0.11 : 0.035)
        : Math.sin(animal.phase * 0.55) * 0.018;
      animal.body.rotation.z = moving
        ? Math.sin(animal.phase) * 0.025 * activeMotion
        : Math.sin(animal.phase * 0.8) * 0.012;
    }

    if (animal.head) {
      const grazing = animal.state === 'eat' || animal.state === 'graze';
      const headDip = grazing ? 0.48 : Math.sin(animal.phase * (moving ? 1.6 : 0.7)) * (moving ? 0.055 : 0.035);
      const kickProgress = animal.kind === 'deer' && animal.kickAnimationTimer > 0
        ? Math.sin((1 - animal.kickAnimationTimer / 0.56) * Math.PI)
        : 0;
      animal.head.rotation.x = reactingToHit ? -0.20 : kickProgress > 0.02 ? -0.32 : headDip;
      animal.head.rotation.y = Math.sin(animal.phase * 0.42) * (moving ? 0.035 : 0.09);
    }

    if (animal.neck) {
      const baseNeckAngle = animal.kind === 'deer' ? -0.28 : -0.22;
      animal.neck.rotation.x = baseNeckAngle + Math.sin(animal.phase * 0.65) * (moving ? 0.025 : 0.045);
    }

    if (animal.tail) {
      animal.tail.rotation.x = Math.sin(animal.phase * (moving ? 1.7 : 0.8)) * (animal.kind === 'hare' ? 0.08 : 0.20);
      animal.tail.rotation.z = Math.sin(animal.phase * (moving ? 2.1 : 0.9)) * 0.16;
    }

    for (const ear of animal.ears) {
      const twitch = Math.sin(animal.phase * 1.4 + ear.side) * 0.035;
      ear.pivot.rotation.z = ear.side * (twitch +
        (animal.state === 'flee' || animal.state === 'panic' ? -0.12 : 0));
      if (animal.kind === 'hare') {
        ear.pivot.rotation.x = Math.sin(animal.phase * 0.7 + ear.side) * (moving ? 0.06 : 0.12);
      }
    }
  }

  function updatePanic(animal, dt, playerX, playerZ) {
    animal.panicTimer = Math.max(0, animal.panicTimer - dt);
    animal.panicRetargetTimer -= dt;
    if (animal.panicRetargetTimer <= 0) {
      const awayX = animal.x - playerX;
      const awayZ = animal.z - playerZ;
      const awayAngle = Math.atan2(awayX, awayZ);
      const zigzag = (Math.random() - 0.5) * 1.55;
      const angle = awayAngle + zigzag;
      const distance = 12 + Math.random() * 10;
      animal.targetX = animal.x + Math.sin(angle) * distance;
      animal.targetZ = animal.z + Math.cos(angle) * distance;
      animal.panicRetargetTimer = 0.10 + Math.random() * 0.16;
    }
    animal.state = 'panic';
    const speed = SPECIES[animal.kind].run * 3;
    const arrived = moveToward(animal, animal.targetX, animal.targetZ, speed, dt);
    if (arrived) animal.panicRetargetTimer = 0;
    animateModel(animal, dt, !arrived, speed);
    if (animal.panicTimer <= 0) {
      animal.state = 'flee';
      animal.fleeTimer = Math.max(animal.fleeTimer, 0.8);
    }
  }

  function moveBird(animal, targetX, targetZ, speed, altitude, dt) {
    const dx = targetX - animal.x;
    const dz = targetZ - animal.z;
    const distance = Math.hypot(dx, dz);
    if (distance > 0.001) {
      const step = Math.min(distance, speed * dt);
      animal.x += (dx / distance) * step;
      animal.z += (dz / distance) * step;
      const desiredHeading = Math.atan2(dx, dz);
      const delta = Math.atan2(
        Math.sin(desiredHeading - animal.heading),
        Math.cos(desiredHeading - animal.heading)
      );
      animal.heading += delta * Math.min(1, dt * 4.8);
      animal.root.rotation.y = animal.heading;
    }

    const groundY = world.heightAt(animal.x, animal.z);
    if (Number.isFinite(groundY)) {
      const wingLift = Math.sin(animal.phase * 1.4) * 0.10;
      const targetY = groundY + altitude + wingLift;
      animal.y = THREE.MathUtils.damp(animal.y, targetY, 3.6, dt);
    }
    animal.root.position.set(animal.x, animal.y, animal.z);
    return distance <= speed * dt + 0.45;
  }

  function updateBird(animal, dt, playerX, playerZ) {
    let danger = null;
    let dangerDistance = 30;
    for (const candidate of getNearbyAnimals(animal.x, animal.z, 32)) {
      if (candidate.dead || candidate.kind !== 'wolf') continue;
      const distance = Math.hypot(candidate.x - animal.x, candidate.z - animal.z);
      if (distance < dangerDistance) {
        danger = candidate;
        dangerDistance = distance;
      }
    }

    const playerDistance = Math.hypot(playerX - animal.x, playerZ - animal.z);
    const playerThreat = player.mode !== 'fly' && playerDistance < 32;
    const dangerX = danger && dangerDistance < 30 ? danger.x : playerX;
    const dangerZ = danger && dangerDistance < 30 ? danger.z : playerZ;
    const hasThreat = (danger && dangerDistance < 30) || playerThreat;

    animal.birdRetargetTimer = Math.max(0, animal.birdRetargetTimer - dt);
    let speed = SPECIES.bird.walk;
    let altitude = animal.birdAltitude;
    let moving = true;

    if (animal.panicTimer > 0) {
      animal.panicTimer = Math.max(0, animal.panicTimer - dt);
      if (animal.birdRetargetTimer <= 0) {
        const awayAngle = Math.atan2(animal.x - dangerX, animal.z - dangerZ);
        const angle = awayAngle + (Math.random() - 0.5) * 1.35;
        const distance = 20 + Math.random() * 18;
        animal.targetX = animal.x + Math.sin(angle) * distance;
        animal.targetZ = animal.z + Math.cos(angle) * distance;
        animal.birdRetargetTimer = 0.14 + Math.random() * 0.12;
      }
      animal.state = 'panic';
      speed = SPECIES.bird.run * 3;
      altitude = 5.2;
    } else if (hasThreat) {
      if (animal.birdRetargetTimer <= 0 || animal.state !== 'flee') {
        const awayAngle = Math.atan2(animal.x - dangerX, animal.z - dangerZ);
        const angle = awayAngle + (Math.random() - 0.5) * 0.55;
        const distance = 24 + Math.random() * 18;
        animal.targetX = animal.x + Math.sin(angle) * distance;
        animal.targetZ = animal.z + Math.cos(angle) * distance;
        animal.birdRetargetTimer = 0.55 + Math.random() * 0.25;
      }
      animal.state = 'flee';
      animal.fleeTimer = 2.4;
      speed = SPECIES.bird.run * 1.25;
      altitude = 4.0;
    } else if (animal.fleeTimer > 0) {
      animal.fleeTimer = Math.max(0, animal.fleeTimer - dt);
      animal.state = 'flee';
      speed = SPECIES.bird.run;
      altitude = 3.3;
    } else {
      animal.wanderTimer -= dt;
      if (animal.wanderTimer <= 0 || animal.state === 'idle') {
        const angle = Math.random() * TAU;
        const distance = 7 + Math.random() * 15;
        animal.targetX = animal.x + Math.cos(angle) * distance;
        animal.targetZ = animal.z + Math.sin(angle) * distance;
        animal.wanderTimer = 2.5 + Math.random() * 4.0;
        animal.birdAltitude = 2.0 + Math.random() * 1.7;
      }
      animal.state = 'flight';
      speed = SPECIES.bird.walk + 0.9;
      altitude = animal.birdAltitude;
    }

    const arrived = moveBird(animal, animal.targetX, animal.targetZ, speed, altitude, dt);
    if (arrived && animal.state === 'flight') animal.wanderTimer = 0;
    animateModel(animal, dt, !arrived || speed > 0, speed);
  }

  function updatePrey(animal, dt, playerX, playerZ) {
    const info = SPECIES[animal.kind];
    if (animal.kind === 'deer' && animal.kickAnimationTimer > 0) {
      animal.kickAnimationTimer = Math.max(0, animal.kickAnimationTimer - dt);
      animal.state = 'kick';
      animateModel(animal, dt, false, 0);
      return;
    }
    let threat = null;
    let threatDistance = Infinity;
    for (const candidate of getNearbyAnimals(animal.x, animal.z, 32)) {
      if (candidate.dead || candidate.kind !== 'wolf') continue;
      const distance = Math.hypot(candidate.x - animal.x, candidate.z - animal.z);
      if (distance < threatDistance) {
        threat = candidate;
        threatDistance = distance;
      }
    }

    const playerDistance = Math.hypot(playerX - animal.x, playerZ - animal.z);
    if (animal.kind === 'deer' && player.mode !== 'fly' && !player.swimming &&
      playerDistance < 1.75 && animal.kickCooldownTimer <= 0) {
      animal.kickCooldownTimer = 4.6;
      animal.kickAnimationTimer = 0.56;
      animal.state = 'kick';
      damagePlayer('deer', 0.5, animal.x, animal.z);
      hud.toast('Олень ударил копытом: потеряно половина сердца!');
      animateModel(animal, dt, false, 0);
      return;
    }
    let fleeing = false;
    let fleeX = 0, fleeZ = 0;
    if (threat && threatDistance < (animal.kind === 'bird' ? 32 : 25)) {
      fleeing = true;
      fleeX = animal.x - threat.x;
      fleeZ = animal.z - threat.z;
    } else if (player.mode !== 'fly' && playerDistance < info.flee) {
      fleeing = true;
      fleeX = animal.x - playerX;
      fleeZ = animal.z - playerZ;
    }

    if (fleeing) {
      const length = Math.hypot(fleeX, fleeZ) || 1;
      animal.targetX = animal.x + (fleeX / length) * 22;
      animal.targetZ = animal.z + (fleeZ / length) * 22;
      animal.state = 'flee';
      animal.fleeTimer = 2.2;
    } else if (animal.fleeTimer > 0) {
      animal.fleeTimer = Math.max(0, animal.fleeTimer - dt);
    } else {
      animal.wanderTimer -= dt;
      if (animal.wanderTimer <= 0 || animal.state === 'flee') {
        const angle = Math.random() * TAU;
        const distance = 4 + Math.random() * 11;
        animal.targetX = animal.x + Math.cos(angle) * distance;
        animal.targetZ = animal.z + Math.sin(angle) * distance;
        animal.wanderTimer = 3 + Math.random() * 6;
        animal.state = 'wander';
      }
    }

    const speed = animal.state === 'flee' ? info.run : info.walk;
    const arrived = moveToward(animal, animal.targetX, animal.targetZ, speed, dt);
    if (arrived && animal.state !== 'flee') animal.state = 'idle';
    if (!arrived && animal.state === 'flee' && animal.fleeTimer <= 0) animal.state = 'wander';
    animateModel(animal, dt, !arrived, speed);
  }

  function damagePlayer(source = 'wolf', damage = 1, sourceX = null, sourceZ = null) {
    if (biteCooldown > 0 || invulnerable > 0) return false;
    biteCooldown = source === 'hunger' ? 1.0 : 1.45;
    invulnerable = 0.8;
    const hitDamage = Number.isFinite(Number(damage))
      ? THREE.MathUtils.clamp(Number(damage), 0.5, 2)
      : 1;
    health = Math.max(0, Math.round((health - hitDamage) * 2) / 2);
    options.onDamage?.(source);
    player.triggerHurtAnimation?.();
    if (source !== 'hunger') {
      player.applyKnockback?.(
        sourceX, sourceZ,
        source === 'deer' ? 10.2 : 7.8,
        source === 'deer' ? 4.0 : 3.0
      );
    }
    hud.setHealth?.(health, MAX_HEALTH, true);
    if (health <= 0) {
      player.setMode('walk');
      player.respawn?.();
      health = MAX_HEALTH;
      invulnerable = 3.5;
      hud.setHealth?.(health, MAX_HEALTH, false);
      hud.toast(source === 'hunger'
        ? 'От голода вы потеряли сознание и очнулись возле дома.'
        : 'Волк загнал вас. Вы очнулись возле дома.');
    } else if (source === 'hunger') {
      hud.toast('Голод ослабляет вас. Найдите еду!');
    } else if (source === 'deer') {
      hud.toast('Олень оттолкнул вас копытом. −0,5 сердца.');
    } else {
      hud.toast('Волк укусил вас. Уходите от него!');
    }
    return true;
  }

  function healPlayer(amount = 1) {
    const before = health;
    const restored = Number.isFinite(Number(amount))
      ? Math.max(0, Number(amount))
      : 1;
    health = Math.min(MAX_HEALTH, health + restored);
    if (health > before) hud.setHealth?.(health, MAX_HEALTH, false);
    return health > before;
  }

  function updateWolf(wolf, dt, playerX, playerZ) {
    wolf.energy = Math.max(0, wolf.energy - dt * 0.24);
    wolf.attackTimer = Math.max(0, wolf.attackTimer - dt);
    const playerDistance = Math.hypot(playerX - wolf.x, playerZ - wolf.z);
    const closeToPlayer = player.mode !== 'fly' && !player.swimming &&
      playerDistance < 1.65 && Math.abs((player.feetY ?? wolf.y) - wolf.y) < 2.1;

    if (closeToPlayer && wolf.attackTimer <= 0) {
      wolf.attackTimer = 1.65;
      damagePlayer('wolf', 1, wolf.x, wolf.z);
    }

    if (wolf.energy <= 0) {
      wolf.vitality = Math.max(0, wolf.vitality - dt * 7.5);
      if (wolf.vitality <= 0) {
        removeAnimal(wolf);
        return;
      }
    }

    if (wolf.eatTimer > 0) {
      wolf.eatTimer = Math.max(0, wolf.eatTimer - dt);
      wolf.state = 'eat';
      animateModel(wolf, dt, false, 0);
      return;
    }

    let prey = wolf.energy < 86 ? closestPrey(wolf) : null;
    if (prey) {
      wolf.state = 'hunt';
      wolf.targetX = prey.x;
      wolf.targetZ = prey.z;
      const distance = Math.hypot(prey.x - wolf.x, prey.z - wolf.z);
      if (distance < 1.35) {
        const preyName = prey.name.toLowerCase();
        startDeathAnimation(prey);
        wolf.energy = Math.min(100, wolf.energy + 66);
        wolf.vitality = Math.min(100, wolf.vitality + 16);
        wolf.eatTimer = 1.8;
        hud.toast('Волк поймал: ' + preyName + '.');
        animateModel(wolf, dt, false, 0);
        return;
      }
      const arrived = moveToward(wolf, prey.x, prey.z, SPECIES.wolf.run, dt);
      animateModel(wolf, dt, !arrived, SPECIES.wolf.run);
      return;
    }

    wolf.wanderTimer -= dt;
    if (wolf.wanderTimer <= 0 || wolf.state === 'hunt') {
      const angle = Math.random() * TAU;
      const distance = 8 + Math.random() * 20;
      wolf.targetX = wolf.x + Math.cos(angle) * distance;
      wolf.targetZ = wolf.z + Math.sin(angle) * distance;
      wolf.wanderTimer = 3 + Math.random() * 5;
      wolf.state = 'wander';
    }
    const arrived = moveToward(wolf, wolf.targetX, wolf.targetZ, SPECIES.wolf.walk, dt);
    if (arrived) wolf.state = 'idle';
    animateModel(wolf, dt, !arrived, SPECIES.wolf.walk);
  }

  function update(dt) {
    biteCooldown = Math.max(0, biteCooldown - dt);
    invulnerable = Math.max(0, invulnerable - dt);
    const playerX = camera.position.x;
    const playerZ = camera.position.z;
    updateDeathParticleSystems(dt);
    animalGridAccumulator += dt;
    if (animalGridAccumulator >= ANIMAL_GRID_INTERVAL) {
      rebuildAnimalGrid();
      animalGridAccumulator %= ANIMAL_GRID_INTERVAL;
    }
    animalUpdateSnapshot.length = animals.length;
    for (let i = 0; i < animals.length; i++) animalUpdateSnapshot[i] = animals[i];

    for (const animal of animalUpdateSnapshot) {
      if (animal.dead) {
        if (Number.isFinite(animal.deathTimer)) updateDeathAnimation(animal, dt);
        continue;
      }

      animal.hitInvulnerableTimer = Math.max(0, animal.hitInvulnerableTimer - dt);
      animal.hitFlashTimer = Math.max(0, animal.hitFlashTimer - dt);
      animal.kickCooldownTimer = Math.max(0, animal.kickCooldownTimer - dt);
      if (animal.hitFlashTimer <= 0 && animal.hitOriginalMaterials?.length) {
        setAnimalHitFlash(animal, false);
      }

      animal.hitStunTimer = Math.max(0, animal.hitStunTimer - dt);
      animal.hurtTimer = animal.hitStunTimer;
      const isAirborne = animal.airborne === true;
      const distanceToPlayer = Math.hypot(animal.x - playerX, animal.z - playerZ);
      const wasVisible = animal.root.visible !== false;
      animal.root.visible = wasVisible
        ? distanceToPlayer <= ANIMAL_RENDER_DISTANCE + ANIMAL_RENDER_HYSTERESIS
        : distanceToPlayer <= ANIMAL_RENDER_DISTANCE - ANIMAL_RENDER_HYSTERESIS;
      let animalDt = dt;

      // Keep reactions, knockback and nearby wildlife at full frame rate.
      // Distant idle wildlife runs its decision/movement logic at 30Hz or 9Hz.
      if (animal.hitStunTimer <= 0 && !isAirborne && animal.panicTimer <= 0) {
        const aiInterval = distanceToPlayer < 48 ? 0 : distanceToPlayer < 125 ? 0.035 : distanceToPlayer < 260 ? 0.11 : 0.22;
        if (aiInterval > 0) {
          animal.aiAccumulator += dt;
          if (animal.aiAccumulator < aiInterval) continue;
          animalDt = animal.aiAccumulator;
        }
      }
      animal.aiAccumulator = 0;

      if (animal.hitStunTimer > 0 || isAirborne) {
        const nextX = animal.x + animal.knockbackVelocityX * dt;
        const nextZ = animal.z + animal.knockbackVelocityZ * dt;
        const groundY = world.heightAt(nextX, nextZ);
        const blocked = Number.isFinite(groundY)
          ? world.isForestBlocked?.(
            nextX, nextZ, groundY, SPECIES[animal.kind].height, SPECIES[animal.kind].radius * 0.65
          )
          : null;
        if (Number.isFinite(groundY) && !world.getWaterRegionAt?.(nextX, nextZ) && !blocked?.blocked) {
          if (animal.hitStunTimer > 0) {
            animal.x = nextX;
            animal.z = nextZ;
          } else {
            animal.knockbackVelocityX = 0;
            animal.knockbackVelocityZ = 0;
          }
          animal.knockbackVelocityY -= 9.8 * dt;
          const airborneY = animal.y + animal.knockbackVelocityY * dt;
          animal.y = Math.max(groundY, airborneY);
          if (airborneY <= groundY && animal.knockbackVelocityY < 0) {
            animal.y = groundY;
            animal.knockbackVelocityY = 0;
            animal.airborne = false;
          }
          animal.root.position.set(animal.x, animal.y, animal.z);
          if (animal.hitStunTimer > 0) {
            animal.root.rotation.y = Math.atan2(animal.knockbackVelocityX, animal.knockbackVelocityZ);
          }
        } else {
          animal.knockbackVelocityX = 0;
          animal.knockbackVelocityY = 0;
          animal.knockbackVelocityZ = 0;
          animal.airborne = false;
          if (Number.isFinite(groundY)) animal.y = groundY;
        }
        const drag = Math.exp(-4.2 * dt);
        animal.knockbackVelocityX *= drag;
        animal.knockbackVelocityZ *= drag;
        const knockbackSpeed = Math.hypot(animal.knockbackVelocityX, animal.knockbackVelocityZ);
        animateModel(animal, dt, knockbackSpeed > 0.15, knockbackSpeed);
        continue;
      }
      animal.hurtTimer = 0;

      const despawnDistance = animal.kind === 'bird' ? 420 : 360;
      if (distanceToPlayer > despawnDistance && animal.panicTimer <= 0 &&
        !isAirborne && animal.hitStunTimer <= 0) {
        removeAnimal(animal);
        continue;
      }

      if (animal.kind === 'bird') {
        updateBird(animal, animalDt, playerX, playerZ);
        continue;
      }

      if (animal.panicTimer > 0) {
        updatePanic(animal, animalDt, playerX, playerZ);
        continue;
      }
      if (animal.kind === 'wolf') updateWolf(animal, animalDt, playerX, playerZ);
      else updatePrey(animal, animalDt, playerX, playerZ);
    }

    populationTimer -= dt;
    if (populationTimer <= 0) {
      populationTimer = 8;
      for (const kind of Object.keys(population)) {
        if (countSpecies(kind) < population[kind]) {
          spawnAnimal(kind);
          break;
        }
      }
    }
  }

  function advanceBackground(seconds) {
    let remaining = Math.max(0, Number(seconds) || 0);
    // Browsers may suspend requestAnimationFrame in an inactive tab.
    // Catch up animal AI in small steps when it becomes available again.
    remaining = Math.min(remaining, 10 * 60);
    while (remaining > 0) {
      const step = Math.min(0.5, remaining);
      update(step);
      remaining -= step;
    }
  }

  function getSaveState() {
    return { health };
  }

  function restoreState(state) {
    const value = Number(state?.health);
    health = Number.isFinite(value)
      ? THREE.MathUtils.clamp(Math.round(value * 2) / 2, 0, MAX_HEALTH)
      : MAX_HEALTH;
    if (health <= 0) health = MAX_HEALTH;
    hud.setHealth?.(health, MAX_HEALTH, false);
  }

  hud.setHealth?.(health, MAX_HEALTH, false);

  return {
    update,
    advanceBackground,
    getInteractiveMeshes() { return animals.filter((animal) => !animal.dead).map((animal) => animal.root); },
    getAnimalFromObject,
    getMeatYield,
    damageAnimal,
    damagePlayer,
    healPlayer,
    get count() { return animals.length; },
    get health() { return health; },
    getSaveState,
    restoreState,
  };
}
