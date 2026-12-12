import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { threadTwistRadians } from './assembly.js';
import { appearanceDefaults, applySurfaceAppearance, groupCrossFaces } from './appearance.js';
import { cordRadius, cordSpans, fitHangingStrand, fitLowerLobe, fitWrappedStrand, handSupportColumns, handTriangles } from './hand-placement.js';

const vertical = new THREE.Vector3(0, 1, 0);
const front = new THREE.Vector3(0, 0, 1);
const back = new THREE.Vector3(0, 0, -1);
const defaultHandLengthMm = 180;
// La Cathédrale GLB landmarks on the same hand, in model metres.
const middleFingertip = new THREE.Vector3(0.014045, 0.174, -0.005371);
// Upper surface of the horizontal finger where the two hands meet.
const fingerJunction = new THREE.Vector3(-0.00207, 0.15728, -0.00568);
const palmBase = new THREE.Vector3(-0.023416, 0.043946, 0.041796);
const modelHandLengthMm = middleFingertip.distanceTo(palmBase) * 1000;

function basis(axis, face = vertical) {
  const reference = Math.abs(axis.dot(face)) > 0.999999 ? (face === vertical ? front : vertical) : face;
  const side = axis.clone().cross(reference).normalize();
  return new THREE.Matrix4().makeBasis(axis, side.clone().cross(axis).normalize(), side);
}

function beadPose(part, inverseThreadFrame, localEntry, scale, start, end, twist, mounted) {
  const axis = end.clone().sub(start).normalize();
  // With the strand hanging vertically, keep the long end of a cross down.
  const face = !mounted ? vertical : part.role === 'cross' && axis.x < 0 ? back : front;
  const rotation = new THREE.Quaternion().setFromRotationMatrix(basis(axis, face).multiply(inverseThreadFrame));
  if (twist) rotation.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, twist));
  const position = start.clone().sub(localEntry.clone().multiplyScalar(scale).applyQuaternion(rotation));
  return { rotation, position };
}

function boxCorners({ min, max }) {
  return [min.x, max.x].flatMap(x => [min.y, max.y].flatMap(y =>
    [min.z, max.z].map(z => new THREE.Vector3(x, y, z))));
}

export class StudioViewer {
  constructor(container, parts) {
    this.container = container;
    this.parts = parts;
    this.models = new Map();
    this.instances = new Map();
    this.surfaces = new Set();
    this.appearance = { ...appearanceDefaults };
    this.appearanceOverrides = {};
    this.handLengthMm = defaultHandLengthMm;
    this.loader = new GLTFLoader();
    if (globalThis.MeshoptDecoder) this.loader.setMeshoptDecoder(globalThis.MeshoptDecoder);
    this.compactDevice = matchMedia('(pointer: coarse) and (max-width: 950px)').matches;
    try {
      this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch (cause) {
      const error = new Error('此设备暂时无法启动互动 3D。可保留示例图，或用系统浏览器打开。', { cause });
      error.name = 'WebGLUnavailable';
      throw error;
    }
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.compactDevice ? 1.25 : 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.domElement.setAttribute('aria-label', '真实 GLB 项链三维预览');
    container.append(this.renderer.domElement);
    this.scene = new THREE.Scene();
    const room = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight(0xffebdf, 0xa36f61, 0.55));
    this.loop = new THREE.Group();
    this.scene.add(this.loop);
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.0005, 10);
    this.camera.position.set(0, 0.34, 0.2);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enablePan = false;
    this.controls.addEventListener('start', () => { this.manualView = true; });
    this.controls.addEventListener('change', () => this.render());
    this.observer = new ResizeObserver(() => {
      const aspect = this.camera.aspect;
      this.resize();
      if (this.radius && Math.abs(aspect - this.camera.aspect) > 0.01) this.reset();
      else this.render();
    });
    this.observer.observe(container);
    this.resize();
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = this.container;
    if (!width || !height) return;
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  render() {
    if (this.selectionRing) {
      const selected = this.loop.visible && this.instances.get(this.selectedKey);
      this.selectionRing.visible = Boolean(selected);
      if (selected) {
        this.selectionRing.position.copy(selected.bounds.center);
        this.selectionRing.quaternion.copy(this.camera.quaternion);
        this.selectionRing.scale.setScalar(selected.bounds.radius * 1.08);
      }
    }
    this.renderer.render(this.scene, this.camera);
  }

  setSelection(key) {
    if (this.selectedKey === key) return;
    this.selectedKey = key;
    this.render();
  }

  enableBeadPicking(onPick, onMove) {
    const canvas = this.renderer.domElement;
    const raycaster = new THREE.Raycaster();
    const pick = event => {
      const { left, top, width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const x = (event.clientX - left) / width;
      const y = (event.clientY - top) / height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      this.camera.updateMatrixWorld();
      this.loop.updateMatrixWorld(true);
      raycaster.setFromCamera(new THREE.Vector2(2 * x - 1, 1 - 2 * y), this.camera);
      const candidates = [];
      for (const { object, bounds } of this.instances.values()) {
        if (raycaster.ray.intersectsSphere(bounds)) candidates.push(object);
      }
      const hit = raycaster.intersectObjects(candidates)[0];
      if (!hit) return;
      let object = hit.object;
      while (object.parent !== this.loop) object = object.parent;
      return object.userData.beadKey;
    };
    const marker = document.createElement('span');
    marker.className = 'drop-marker';
    marker.hidden = true;
    this.container.append(marker);
    let drag;
    const pointers = new Set();
    const cancel = () => {
      if (!drag) return;
      drag.object.position.copy(drag.origin);
      drag = null;
      marker.hidden = true;
      this.controls.enabled = true;
      this.render();
    };
    this.cancelDrag = cancel;
    canvas.addEventListener('pointerdown', event => {
      pointers.add(event.pointerId);
      if (pointers.size > 1) return cancel();
      if (event.button !== 0) return;
      const key = pick(event);
      if (key == null) return;
      const { object, bounds, part } = this.instances.get(key);
      drag = { key, object, origin: object.position.clone(), center: bounds.center,
        movable: part.role !== 'clasp', x: event.clientX, y: event.clientY };
      this.controls.enabled = false;
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      if (!drag || !drag.movable) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      const rect = canvas.getBoundingClientRect();
      const p = drag.center.clone().project(this.camera);
      p.x += 2 * dx / rect.width;
      p.y -= 2 * dy / rect.height;
      drag.object.position.copy(drag.origin).add(p.unproject(this.camera)).sub(drag.center);
      marker.hidden = true;
      drag.target = null;
      let nearest = 36, index = 0;
      for (const [key, item] of this.instances) {
        index++;
        if (item.part.role === 'clasp') continue;
        const screen = item.bounds.center.clone().project(this.camera);
        const x = (1 + screen.x) * rect.width / 2, y = (1 - screen.y) * rect.height / 2;
        const d = Math.hypot(event.clientX - rect.left - x, event.clientY - rect.top - y);
        if (d >= nearest) continue;
        nearest = d;
        drag.target = key;
        marker.style.left = x + 'px';
        marker.style.top = y + 'px';
        marker.textContent = '第 ' + (item.index ?? index) + ' 颗';
        marker.hidden = false;
      }
      this.render();
    }, true);
    const finish = event => {
      pointers.delete(event.pointerId);
      if (!drag) return;
      const { key, moved, target } = drag;
      cancel();
      if (event.type !== 'pointerup') return;
      if (!moved) onPick(key);
      else if (target != null && target !== key) onMove(key, target);
    };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, finish, true);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') cancel(); });

    const ring = Array.from({ length: 64 }, (_, index) => {
      const angle = index * Math.PI / 32;
      return new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
    });
    this.selectionRing = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring),
      new THREE.LineBasicMaterial({ color: '#ffe1af', depthWrite: false, toneMapped: false }));
    this.selectionRing.renderOrder = 2;
    this.selectionRing.visible = false;
    this.scene.add(this.selectionRing);
  }

  setAppearance(overrides) {
    this.appearance = { ...appearanceDefaults, ...overrides };
    this.appearanceOverrides = overrides;
    this.renderer.toneMappingExposure = this.appearance.exposure;
    this.scene.environmentIntensity = this.appearance.environment;
    for (const surface of this.surfaces) applySurfaceAppearance(surface, this.appearance, overrides);
    this.render();
  }

  setStudioBackdrop(backdrop) {
    if (!this.shadowFloor) {
      const key = new THREE.DirectionalLight(0xfff8f2, 1.35);
      key.castShadow = true;
      const shadowSize = this.compactDevice ? 1024 : 2048;
      key.shadow.mapSize.set(shadowSize, shadowSize);
      key.shadow.radius = 3;
      key.shadow.bias = -0.0002;
      key.shadow.normalBias = 0.00028;
      this.studioKey = key;
      this.shadowFloor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
        new THREE.ShadowMaterial({ color: 0x000000, depthWrite: false }));
      this.shadowFloor.rotation.x = -Math.PI / 2;
      this.shadowFloor.receiveShadow = true;
      this.shadowFloor.visible = false;
      this.rim = new THREE.DirectionalLight(0xe4edff, 0.45);
      this.rim.position.set(1, 0.45, -1);
      this.scene.add(this.studioKey, this.studioKey.target, this.shadowFloor, this.rim);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.renderer.shadowMap.autoUpdate = false;
    }
    const dark = backdrop === 'black';
    this.dark = dark;
    this.rim.intensity = dark ? 0.95 : 0.38;
    this.studioShadowOpacity = dark ? 0.48 : 0.18;
    this.tintPlaster();
    this.shadowFloor.material.opacity = this.floorOpacity();
    this.selectionRing?.material.color.set(dark ? '#ffe1af' : '#813e35');
    this.render();
  }

  floorOpacity() {
    if (!this.hand?.visible) return this.studioShadowOpacity;
    return this.studioShadowOpacity * (this.shape === 'circle' ? 0.65 : 0.28);
  }

  tintPlaster() {
    this.handModel?.traverse(mesh => {
      if (!mesh.isMesh) return;
      mesh.material.color.set(this.dark ? '#858580' : '#aaa9a4');
      mesh.material.envMapIntensity = this.dark ? 0.28 : 0.38;
    });
  }

  updateGroundShadows() {
    if (!this.shadowFloor) return;
    const box = new THREE.Box3();
    let lowest = Infinity;
    for (const { object, box: bounds } of this.instances.values()) {
      object.updateMatrix();
      lowest = Math.min(lowest, box.copy(bounds).applyMatrix4(object.matrix).min.y);
    }
    if (this.hand?.visible) {
      this.hand.updateMatrix();
      lowest = Math.min(lowest, box.copy(this.handBounds).applyMatrix4(this.hand.matrix).min.y);
    }
    const floorY = lowest - 0.003;
    const { center, radius } = this.frameBounds;
    const extent = Math.max(0.06, radius * 1.25);
    const distance = extent * 3;
    this.shadowFloor.position.y = floorY;
    this.shadowFloor.scale.setScalar(extent * 8);
    this.shadowFloor.material.opacity = this.floorOpacity();
    this.shadowFloor.visible = true;
    this.studioKey.target.position.copy(center);
    this.studioKey.target.updateMatrixWorld();
    if (this.hand?.visible && this.shape !== 'circle') this.studioKey.position.set(-0.65, 1.2, 1.25);
    else this.studioKey.position.set(-0.52, 1.75, 0.52);
    this.studioKey.position.setLength(distance).add(center);
    const shadow = this.studioKey.shadow.camera;
    shadow.left = shadow.bottom = -extent;
    shadow.right = shadow.top = extent;
    shadow.near = distance - extent * 2;
    shadow.far = distance + extent * 2;
    shadow.updateProjectionMatrix();
    this.renderer.shadowMap.needsUpdate = true;
  }

  reset() {
    if (!this.frameBounds) return;
    this.manualView = false;
    const { center } = this.frameBounds;
    const eye = new THREE.Vector3(0.06, 1.8, 0.74);
    if (this.hand?.visible && this.shape === 'ellipse') eye.set(-0.09, 0.09, 1);
    if (this.hand?.visible && this.shape === 'figure-eight') eye.set(0.02, 0.06, 1);
    eye.normalize();
    const right = new THREE.Vector3().crossVectors(vertical, eye).normalize();
    const up = new THREE.Vector3().crossVectors(eye, right);
    const height = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * 0.89;
    const width = height * this.camera.aspect;
    const offset = new THREE.Vector3();
    let distance = 0;
    // Fit the bead bounds against the four edges of the view rather than enclosing the whole strand in a sphere.
    const fit = (point, radius) => {
      offset.subVectors(point, center);
      const depth = offset.dot(eye);
      distance = Math.max(distance,
        depth + (Math.abs(offset.dot(right)) + radius * Math.hypot(1, width)) / width,
        depth + (Math.abs(offset.dot(up)) + radius * Math.hypot(1, height)) / height);
    };
    for (const { box, object } of this.instances.values()) {
      for (const corner of boxCorners(box)) fit(corner.applyMatrix4(object.matrix), 0);
    }
    if (!this.instances.size) for (const bead of this.beadBounds) fit(bead.center, bead.radius);
    if (this.hand?.visible) {
      this.hand.updateMatrixWorld(true);
      for (const corner of boxCorners(this.handBounds)) fit(corner.applyMatrix4(this.hand.matrixWorld), 0);
    }
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(eye, distance);
    this.controls.minDistance = distance * 0.25;
    this.controls.maxDistance = distance * 4;
    this.controls.update();
    this.render();
  }

  reframe(previous) {
    const { center, radius } = this.frameBounds;
    const ratio = radius / previous.radius;
    this.camera.position.sub(previous.center).multiplyScalar(ratio).add(center);
    this.controls.target.copy(center);
    this.controls.minDistance *= ratio;
    this.controls.maxDistance *= ratio;
    this.controls.update();
    this.render();
  }

  async load(type) {
    const part = this.parts[type];
    const modelKey = (part.version ?? '') + ':' + part.file;
    if (!this.models.has(modelKey)) {
      const pending = this.fetchModel(part.file).then(gltf => {
        const oldMaterials = new Set();
        const nodes = [];
        for (const [mesh, association] of gltf.parser.associations) {
          if (!mesh.isMesh || association.nodes === undefined) continue;
          const name = gltf.parser.json.nodes[association.nodes].name;
          nodes.push(name);
          oldMaterials.add(mesh.material);
          const material = new THREE.MeshStandardMaterial();
          const materials = [material];
          const cross = part.role === 'cross';
          const role = part.mesh_roles[name];
          const split = cross && role === 'gold' && part.legacy_inset_floor_mm;
          if (split) {
            groupCrossFaces(mesh.geometry, part.legacy_inset_floor_mm);
            materials.push(material.clone());
          }
          mesh.material = split ? materials : material;
          mesh.castShadow = Boolean(this.studioKey);
          const surface = {
            materials, finish: role === 'black_box' ? 'black' : 'gold',
            inset: role === 'inset',
            half: role === 'clasp_top' ? 'top' : role === 'clasp_bottom' ? 'bottom' : null,
            defaultFlat: role?.endsWith('_box') || part.role === 'clasp' || cross,
            palette: part.effective_materials ?? part.materials,
          };
          this.surfaces.add(surface);
          applySurfaceAppearance(surface, this.appearance, this.appearanceOverrides);
        }
        if (nodes.length !== part.source_files.length || part.source_files.some(name => !nodes.includes(name))) {
          throw new Error(type + ' 的模型节点与零件配置不一致。');
        }
        oldMaterials.forEach(material => material.dispose());
        const box = new THREE.Box3().setFromObject(gltf.scene);
        return { scene: gltf.scene, bounds: box.getBoundingSphere(new THREE.Sphere()), box };
      }).catch(error => {
        this.models.delete(modelKey);
        throw error;
      });
      this.models.set(modelKey, pending);
    }
    return this.models.get(modelKey);
  }

  async fetchModel(file) {
    const url = new URL(file, document.baseURI);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    let data;
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`模型请求返回 HTTP ${response.status}`);
      data = await response.arrayBuffer();
    } finally {
      clearTimeout(timeout);
    }
    return this.loader.parseAsync(data, new URL('.', url).href);
  }

  async setDesign(beads, plan, shape, twistSpread, onProgress) {
    const version = this.version = (this.version ?? 0) + 1;
    const counts = new Map();
    for (const { type } of beads) counts.set(type, (counts.get(type) ?? 0) + 1);
    const types = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
    const models = new Map();
    let displayed = 0;
    const report = failed => onProgress?.(models.size, types.length, displayed, failed);
    report(0);
    const loadType = async type => {
      models.set(type, await this.load(type));
      if (version !== this.version) return;
      const available = [...models.keys()].reduce((sum, id) => sum + counts.get(id), 0);
      if (onProgress && available >= Math.ceil(beads.length / 4) && models.size < types.length) {
        this.renderDesign(beads, plan, shape, twistSpread, models);
        displayed = available;
      }
      report(0);
    };
    // Start the most repeated bead first so one small file can reveal much of the strand.
    const first = Promise.allSettled(types.slice(0, 1).map(loadType));
    await Promise.race([first, new Promise(resolve => setTimeout(resolve, 450))]);
    if (version !== this.version) return false;
    const [initial, remaining] = await Promise.all([first, Promise.allSettled(types.slice(1).map(loadType))]);
    if (version !== this.version) return false;
    const failures = [...initial, ...remaining].filter(result => result.status === 'rejected');
    if (models.size) this.renderDesign(beads, plan, shape, twistSpread, models);
    displayed = models.size ? this.instances.size : 0;
    report(failures.length);
    return !failures.length;
  }

  renderDesign(beads, plan, shape, twistSpread, models) {
    this.cancelDrag?.();
    const complete = beads.every(bead => models.has(bead.type));
    const components = beads.map((bead, index) => {
      const { type, key, twistSeed = key } = bead;
      if (!models.has(type)) return null;
      const { scene, bounds, box } = models.get(type);
      const part = this.parts[type];
      const { entry, exit } = part.threading;
      const localEntry = new THREE.Vector3(...entry);
      const inverseThreadFrame = basis(new THREE.Vector3(...exit).sub(localEntry).normalize()).transpose();
      const twist = part.role === 'clasp' || part.role === 'cross' ? 0 : threadTwistRadians(twistSeed, twistSpread);
      return { type, key, scene, part, bounds, box, inverseThreadFrame, localEntry, twist, scale: plan.scales[index] };
    });
    const pose = ({ part, inverseThreadFrame, localEntry, twist, scale }, index, points, mounted) =>
      beadPose(part, inverseThreadFrame, localEntry, scale, points[2 * index], points[2 * index + 1], twist, mounted);
    const handScale = this.handLengthMm / modelHandLengthMm;
    const sizing = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    const mounting = complete && this.handEnabled && shape !== 'circle';
    const lower = complete && this.handEnabled && !mounting;
    const pendants = new Set(components.flatMap((component, i) => component?.part.role === 'cross' ? [i] : []));
    const obstacles = [];
    const boxesFor = path =>
      components.map((component, index) => {
        const { position, rotation } = pose(component, index, path, true);
        matrix.compose(position, rotation, sizing.setScalar(component.scale));
        const corners = boxCorners(component.box).map(corner => corner.applyMatrix4(matrix));
        return { corners, bounds: new THREE.Box3().setFromPoints(corners) };
      });
    const wrapped = mounting && shape === 'figure-eight' &&
      fitWrappedStrand(plan.chords, this.handColumns, handScale, boxesFor, pendants, this.hangingHand.triangles);
    const mountedPath = wrapped || (mounting &&
      fitHangingStrand(plan.chords, this.junctionHand.columns, handScale, boxesFor, pendants, this.junctionHand.triangles));
    const points = mountedPath || plan.points.map(point => new THREE.Vector3(...point));
    const next = new Map();
    const beadBounds = [];
    const frame = new THREE.Box3();
    if (!complete) frame.setFromPoints(points);
    const beadBox = new THREE.Box3();
    this.loop.clear();
    this.loop.visible = true;
    for (const [index, component] of components.entries()) {
      if (!component) continue;
      const { type, key, scene, part, bounds, box, scale } = component;
      const previous = this.instances.get(key);
      const object = previous?.part === part ? previous.object : scene.clone();
      const { position, rotation } = pose(component, index, points, Boolean(mountedPath));
      object.position.copy(position);
      object.quaternion.copy(rotation);
      object.scale.setScalar(scale);
      object.updateMatrix();
      frame.union(beadBox.copy(box).applyMatrix4(object.matrix));
      if (lower) obstacles.push({
        bounds: beadBox.clone(), corners: boxCorners(box).map(p => p.applyMatrix4(object.matrix)),
      });
      const center = bounds.center.clone().multiplyScalar(scale).applyQuaternion(rotation).add(position);
      const beadRadius = bounds.radius * scale;
      beadBounds.push({ center, radius: beadRadius });
      object.userData.beadKey = key;
      next.set(key, { type, part, object, box, index: index + 1, bounds: new THREE.Sphere(center, beadRadius) });
      this.loop.add(object);
    }
    this.instances = next;
    this.addCord(points);
    const previousFrame = this.frameBounds;
    const shapeChanged = shape !== this.shape;
    const support = lower && fitLowerLobe(points, obstacles, this.lowerHand.triangles, handScale);
    const visible = Boolean(mountedPath || support);
    const handChanged = this.framedHand !== visible;
    this.shape = shape;
    this.framedHand = visible;
    if (this.hand) {
      const pose = lower ? this.lowerHand : wrapped ? this.hangingHand : this.junctionHand;
      this.handModel.position.copy(pose.position);
      this.handModel.quaternion.copy(pose.rotation);
      this.handBounds = pose.bounds;
      this.hand.position.set(0, 0, 0);
      if (support) this.hand.position.copy(support);
      this.hand.visible = this.framedHand;
      this.hand.scale.setScalar(handScale);
      this.hand.updateMatrix();
      if (visible) frame.union(beadBox.copy(this.handBounds).applyMatrix4(this.hand.matrix));
    }
    this.beadBounds = beadBounds;
    this.frameBounds = frame.getBoundingSphere(new THREE.Sphere());
    this.radius = this.frameBounds.radius;
    if (mounting || lower) this.container.dataset.handPlacement = wrapped ? 'wrapped' : mountedPath ? 'hanging' : support ? 'lower' : 'unavailable';
    else delete this.container.dataset.handPlacement;
    if (visible) this.container.dataset.handMm = String(this.handLengthMm);
    else delete this.container.dataset.handMm;
    this.updateGroundShadows();
    this.container.dataset.shape = shape;
    this.container.dataset.beads = next.size;
    if (!previousFrame || shapeChanged || handChanged || !this.manualView) this.reset();
    else this.reframe(previousFrame);
    return true;
  }

  async showPart(type, scale = 1) {
    const version = this.version = (this.version ?? 0) + 1;
    const { scene, bounds } = await this.load(type);
    if (version !== this.version) return;
    this.loop.clear();
    this.loop.visible = true;
    const copy = scene.clone();
    copy.scale.setScalar(scale);
    this.loop.add(copy);
    this.referenceLine?.geometry.dispose();
    this.referenceLine?.material.dispose();
    const threading = this.parts[type].threading;
    if (threading) {
      const geometry = new THREE.BufferGeometry().setFromPoints(
        [threading.entry, threading.exit].map(point => new THREE.Vector3(...point).multiplyScalar(scale)));
      this.referenceLine = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xf67983, depthTest: false }));
      this.referenceLine.renderOrder = 2;
      this.loop.add(this.referenceLine);
    }
    this.beadBounds = [{ center: bounds.center.clone().multiplyScalar(scale), radius: bounds.radius * scale }];
    this.radius = bounds.radius * scale;
    this.frameBounds = new THREE.Sphere(this.beadBounds[0].center, this.radius);
    this.reset();
    this.container.dataset.part = type;
  }

  addCord(points) {
    this.cordGeometry ??= new THREE.CylinderGeometry(cordRadius, cordRadius, 1, 8);
    this.cordMaterial ??= new THREE.MeshStandardMaterial({ color: '#44302e', roughness: 0.7 });
    this.cord?.dispose();
    const cord = new THREE.InstancedMesh(this.cordGeometry, this.cordMaterial, points.length / 2);
    cord.castShadow = Boolean(this.studioKey);
    const pose = new THREE.Object3D();
    for (const [index, [start, end]] of cordSpans(points).entries()) {
      const delta = end.clone().sub(start);
      pose.position.copy(start).addScaledVector(delta, 0.5);
      pose.scale.set(1, Math.max(delta.length(), Number.EPSILON), 1);
      pose.quaternion.setFromUnitVectors(vertical, delta.normalize());
      pose.updateMatrix();
      cord.setMatrixAt(index, pose.matrix);
    }
    this.cord = cord;
    this.loop.add(cord);
  }

  clear() {
    this.version = (this.version ?? 0) + 1;
    this.loop.visible = false;
    if (this.hand) this.hand.visible = false;
    if (this.shadowFloor) this.shadowFloor.visible = false;
    delete this.container.dataset.handPlacement;
    delete this.container.dataset.handMm;
    delete this.container.dataset.beads;
    this.render();
  }

  setHandLength(lengthMm) {
    this.handLengthMm = lengthMm;
  }

  async setHandReference(visible) {
    if (visible && !this.hand) {
      const { scene: model } = await this.fetchModel('./media/96e4287a17d31e2b2f6f9bdd.glb');
      this.handModel = model;
      const capture = () => {
        const bounds = new THREE.Box3().setFromObject(model, true);
        return { bounds, position: model.position.clone(), rotation: model.quaternion.clone() };
      };
      const rad = THREE.MathUtils.degToRad;
      model.rotation.set(rad(-59), rad(-29), 0, 'YXZ');
      model.rotateY(rad(-53));
      model.position.copy(middleFingertip).applyQuaternion(model.quaternion).negate();
      model.position.z -= new THREE.Box3().setFromObject(model, true).min.z;
      this.lowerHand = capture();
      this.lowerHand.triangles = handTriangles(model);
      // The wrap keeps its own upright frame, independent of the clasp seat.
      model.rotation.set(0, rad(-56), 0);
      model.position.copy(middleFingertip).applyQuaternion(model.quaternion).negate();
      this.hangingHand = capture();
      this.hangingHand.triangles = handTriangles(model);
      this.handColumns = handSupportColumns(model, this.hangingHand.bounds);
      // Keep the high fingertips toward the viewer, in front of the clasp.
      model.position.copy(fingerJunction).applyQuaternion(model.quaternion).negate();
      this.junctionHand = capture();
      this.junctionHand.columns = handSupportColumns(model, this.junctionHand.bounds);
      this.junctionHand.triangles = handTriangles(model);
      model.traverse(object => {
        if (object.isMesh) {
          object.material.roughness = 0.94;
          object.castShadow = Boolean(this.studioKey);
          object.receiveShadow = Boolean(this.studioKey);
        }
      });
      this.tintPlaster();
      this.hand = new THREE.Group();
      this.hand.add(model);
      this.hand.visible = false;
      this.scene.add(this.hand);
    }
    this.handEnabled = visible;
  }

  async thumbnail(type) {
    const { scene, bounds } = await this.load(type);
    const view = new THREE.Scene();
    view.environment = this.scene.environment;
    view.environmentIntensity = this.scene.environmentIntensity;
    view.add(scene.clone(), new THREE.HemisphereLight(0xffebdf, 0xa36f61, 0.55));
    const camera = new THREE.PerspectiveCamera(33, 1, 0.0001, 1);
    const direction = ['clasp', 'cross'].includes(this.parts[type].role) ? new THREE.Vector3(0.5, 1.8, 0.9) : new THREE.Vector3(1, 0.82, 1);
    camera.position.copy(bounds.center).add(direction.setLength(bounds.radius * 3.75));
    camera.lookAt(bounds.center);
    this.renderer.setSize(100, 100, false);
    try {
      this.renderer.render(view, camera);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 100;
      canvas.getContext('2d').drawImage(this.renderer.domElement, 0, 0, 100, 100);
      return canvas.toDataURL();
    } finally {
      this.resize();
      this.render();
    }
  }
}
