import * as THREE from 'three';

const turn = 2 * Math.PI;
const touchGap = 0.0002;
export const cordRadius = 0.00046;
const boxFaces = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]];

// Columns follow the real sculpture surface. Their narrow cross sections let a
// strand rest on a fingertip without treating the opening between the hands as solid.
export function handSupportColumns(model, bounds) {
  const step = 0.003;
  const width = Math.ceil((bounds.max.x - bounds.min.x) / step);
  const depth = Math.ceil((bounds.max.z - bounds.min.z) / step);
  const columns = Array.from({ length: width * depth }, () => new THREE.Box3());
  const triangle = new THREE.Box3();
  const vertex = new THREE.Vector3();
  model.updateMatrixWorld(true);
  model.traverse(mesh => {
    if (!mesh.isMesh) return;
    const { index, attributes: { position } } = mesh.geometry;
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      triangle.makeEmpty();
      for (let j = i; j < i + 3; j++) {
        vertex.fromBufferAttribute(position, index ? index.getX(j) : j).applyMatrix4(mesh.matrixWorld);
        triangle.expandByPoint(vertex);
      }
      const left = Math.max(0, Math.floor((triangle.min.x - bounds.min.x) / step));
      const right = Math.min(width - 1, Math.floor((triangle.max.x - bounds.min.x) / step));
      const back = Math.max(0, Math.floor((triangle.min.z - bounds.min.z) / step));
      const front = Math.min(depth - 1, Math.floor((triangle.max.z - bounds.min.z) / step));
      for (let z = back; z <= front; z++) {
        for (let x = left; x <= right; x++) columns[z * width + x].union(triangle);
      }
    }
  });
  return columns.filter((box, index) => {
    const x = bounds.min.x + index % width * step;
    const z = bounds.min.z + Math.floor(index / width) * step;
    box.min.x = Math.max(box.min.x, x);
    box.max.x = Math.min(box.max.x, x + step);
    box.min.z = Math.max(box.min.z, z);
    box.max.z = Math.min(box.max.z, z + step);
    return !box.isEmpty();
  });
}

export function cordSpans(points) {
  const spans = [];
  for (let i = 1; i < points.length; i += 2) spans.push([points[i], points[(i + 1) % points.length]]);
  return spans;
}

function boxBottomInColumn(corners, column, shift) {
  // Clip the six faces of the rotated box against the fingertip column.
  // An approximate world AABB otherwise raises the strand on empty corners.
  const planes = [
    ['x', column.left - shift, 1], ['x', column.right - shift, -1],
    ['z', column.back, 1], ['z', column.front, -1],
  ];
  let bottom = Infinity;
  for (const face of boxFaces) {
    let polygon = face.map(index => corners[index]);
    for (const [axis, edge, direction] of planes) {
      if (!polygon.length) break;
      const clipped = [];
      let from = polygon[polygon.length - 1];
      for (const to of polygon) {
        const fromInside = (from[axis] - edge) * direction >= 0;
        const toInside = (to[axis] - edge) * direction >= 0;
        if (fromInside !== toInside) clipped.push(from.clone().lerp(to, (edge - from[axis]) / (to[axis] - from[axis])));
        if (toInside) clipped.push(to);
        from = to;
      }
      polygon = clipped;
    }
    for (const point of polygon) bottom = Math.min(bottom, point.y);
  }
  return bottom;
}

// Quasi-static position based dynamics. The guide supplies bending stiffness
// and keeps the two lobes distinct. The clasp stays fixed. Every bead and
// every exposed cord segment is a separate distance constraint, in metres.
function settleStrand(guide, chords, gravity, pendants, supportSpan = 0) {
  const points = guide.map(p => p.clone());
  const n = points.length;
  const delta = new THREE.Vector3();
  const weights = points.map((_, i) => i < 2 ? 0 : pendants.has(i >> 1) ? 0.45 : 1);
  // Pendants near the return arc pull their two suspension points level.
  const level = [...pendants].map(i => 2 * i).filter(i =>
    i > 0 && Math.abs(guide[i + 1].x - guide[i].x) > chords[i] * 0.65);
  for (let pass = 0; pass < 1800; pass++) {
    if (pass < 24) {
      for (let i = 2; i < n; i++) {
        points[i].lerp(guide[i], 0.065);
        const load = pendants.has(i >> 1) ? 2.2 : 1;
        const free = supportSpan ? Math.min(1, guide[i].distanceTo(guide[0]) / supportSpan) : 1;
        points[i].y -= gravity * load * free;
      }
    }
    let error = 0;
    for (const i of level) {
      const a = points[i], b = points[i + 1];
      delta.subVectors(b, a);
      delta.x -= Math.sign(guide[i + 1].x - guide[i].x) * chords[i];
      error = Math.max(error, delta.length());
      a.addScaledVector(delta, 0.5);
      b.addScaledVector(delta, -0.5);
    }
    for (let k = 1; k < n; k++) {
      const i = pass % 2 ? n - k : k;
      const j = (i + 1) % n;
      delta.subVectors(points[j], points[i]);
      const d = delta.length();
      const residual = d - chords[i];
      error = Math.max(error, Math.abs(residual));
      if (d < 1e-12) continue;
      delta.multiplyScalar((pass < 24 ? 1 : 1.55) * residual / (d * (weights[i] + weights[j])));
      points[i].addScaledVector(delta, weights[i]);
      points[j].addScaledVector(delta, -weights[j]);
    }
    if (pass >= 24 && error < 0.000002) return points;
  }
  return guide;
}

function hangingPath(chords, width, depth, shoulderBend, centerShift) {
  // The crown rounds across the fingers, the shoulders open out as the strand
  // falls, and the bottom returns in a single soft arc in front of the wrists.
  const lateral = angle => -Math.sin(angle) * (width - 0.065 * Math.cos(angle));
  const point = (angle, crownFall, normalizedDepth) => {
    const fall = 1 - Math.cos(angle);
    const belowCrown = fall - crownFall;
    const drop = Math.max(0, belowCrown);
    // Travel sideways along the saddle first. Only turn forward once
    // the strand has reached the outside edges of the taller fingers.
    const shoulder = -Math.expm1(-((shoulderBend * drop) ** 2.5));
    const descent = belowCrown * (0.06 + 0.94 * shoulder ** 3);
    return [lateral(angle) + centerShift * normalizedDepth * shoulder, -descent - 0.17 * (drop / 2) ** 5,
      normalizedDepth * shoulder * (1 - 0.14 * Math.min(1, drop))];
  };
  const step = turn / 48;
  function advance(sample, angle, length, size, from) {
    if (!length) return 0;
    const goal = (length / size) ** 2;
    const distance = offset => {
      const [x, y, z] = sample(angle + offset);
      return (x - from[0]) ** 2 + (y - from[1]) ** 2 + (z - from[2]) ** 2;
    };
    let high = step;
    while (high <= Math.PI && distance(high) < goal) high += step;
    if (high > Math.PI) return Infinity;
    let low = high - step;
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      if (distance(mid) < goal) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  }
  const walk = (size, points) => {
    // Center the clasp on the crown so the sequence puts the centered pendant
    // near the bottom of the main loop.
    let low = 0;
    let high = Math.PI / 2;
    const halfSpan = chords[0] / (2 * size);
    if (Math.abs(lateral(high)) < halfSpan) return Infinity;
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      if (Math.abs(lateral(mid)) < halfSpan) low = mid;
      else high = mid;
    }
    const half = (low + high) / 2;
    // The center of the actual clasp chord is the support anchor. Faster
    // shoulder drop must not move the clasp forward or lift it from the finger.
    const crownFall = 1 - Math.cos(half);
    const sample = angle => point(angle, crownFall, depth / size);
    let angle = -half;
    for (const [index, length] of chords.entries()) {
      const p = sample(angle);
      points?.push(new THREE.Vector3(...p).multiplyScalar(size));
      angle += index === 0 ? 2 * half : advance(sample, angle, length, size, p);
      if (!Number.isFinite(angle)) return Infinity;
    }
    return angle + half;
  };
  let low = Math.max(...chords) / 4;
  let high = chords.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < 36; i++) {
    const mid = (low + high) / 2;
    if (walk(mid) > turn) low = mid;
    else high = mid;
  }
  const points = [];
  return Math.abs(walk(high, points) - turn) < 1e-5 ? points : null;
}

// Trace the lower return first, then pass over and under at the front
// before wrapping behind the knuckles. +Z faces the customer.
function wrappedGuide(radius, tail, clearance, crossWidth) {
  const r = radius;
  const w = Math.min(r * 0.48, tail * 0.35, Math.max(0.014, crossWidth, tail * 0.09));
  const z = r * 0.94;
  const h = Math.min(0.048, 0.5 * r);
  const front = z + clearance;
  const controls = [
    [0, -tail, front],
    [w, -tail + w, front],
    [w * 0.88, -tail * 0.43, front],
    [0, 0, front],
    [-r * 0.75, h * 0.43, r * 0.73],
    [-r, h * 0.8, 0],
    [-r * 0.72, h, -r * 0.7],
    [0, h * 1.16, -r * 0.95],
    [r * 0.73, h, -r * 0.74],
    [r, h * 0.8, 0],
    [r * 0.72, h * 0.43, r * 0.72],
    [0, 0, z],
    [-w * 0.88, -tail * 0.43, z + clearance * 0.42],
    [-w, -tail + w, front],
  ];
  const curve = new THREE.CatmullRomCurve3(controls.map(p => new THREE.Vector3(...p)), true);
  curve.arcLengthDivisions = 320;
  return curve;
}

export function fitWrappedStrand(chords, columns, handScale, beadBoxes, pendants, triangles) {
  const length = chords.reduce((sum, span) => sum + span, 0);
  const crown = columns.map(({ min, max }) => ({
    left: min.x * handScale, right: max.x * handScale,
    back: min.z * handScale, front: max.z * handScale, top: max.y * handScale,
  }));
  const bounds = new THREE.Box3();
  for (const column of columns) bounds.union(column);
  const center = bounds.getCenter(new THREE.Vector3()).multiplyScalar(handScale);
  const size = bounds.getSize(new THREE.Vector3()).multiplyScalar(handScale);
  const start = 2 * ([...pendants][0] ?? Math.floor(chords.length / 4));
  const spans = chords.slice(start).concat(chords.slice(0, start));
  const clearance = THREE.MathUtils.clamp(Math.max(...spans) * 0.98, 0.017, 0.036);
  const base = Math.min(size.x * 0.53 + clearance * 0.34, length / 8.8);
  const candidates = [];
  for (const factor of [1, 0.97, 1.03, 0.94, 1.06, 0.88, 0.78, 0.64, 0.5]) {
    const radius = base * factor;
    let low = Math.max(0.03, radius * 0.86);
    let high = length / 2;
    const make = depth => wrappedGuide(radius, depth, clearance, clearance * 0.93);
    if (make(low).getLength() > length * 1.04) continue;
    for (let i = 0; i < 14; i++) {
      const mid = (low + high) / 2;
      if (make(mid).getLength() < length) low = mid;
      else high = mid;
    }
    const curve = make(high);
    let arc = -spans[0] / 2;
    const guide = spans.map(span => {
      const p = curve.getPointAt((arc / length + 1) % 1);
      arc += span;
      p.x += center.x;
      p.z += center.z;
      return p;
    });
    // Pin the two ends of the pendant bore horizontally at the low point.
    for (let i = 0; i < 2; i++) {
      guide[i].x = center.x + (i - 0.5) * spans[0];
      guide[i].y = -high;
      guide[i].z = center.z + radius * 0.94 + clearance;
    }
    const relaxed = settleStrand(guide, spans, Math.min(0.0006, radius * 0.008), new Set());
    if (relaxed === guide) continue;
    const points = chords.map((_, i) => relaxed[(i + chords.length - start) % chords.length]);
    const boxes = beadBoxes(points);
    for (const pair of cordSpans(points)) {
      boxes.push({ bounds: new THREE.Box3().setFromPoints(pair).expandByScalar(cordRadius) });
    }
    // A short loop surrounds the narrower, forward-leaning fingertips.
    // Try several depths so the return clears the palm before lowering it.
    const advance = Math.max(0, bounds.max.z * handScale + 0.012 - center.z - radius * 0.94);
    for (let step = 0; step <= 6; step++) {
      const shift = advance + step * 0.004;
      if (center.z + shift > radius * 0.78) continue;
      let lift = -Infinity;
      for (const { bounds: box, corners } of boxes) {
        for (const tip of crown) {
          if (tip.top - box.min.y + touchGap <= lift || box.max.x < tip.left || box.min.x > tip.right ||
              box.min.z + shift > tip.front || box.max.z + shift < tip.back) continue;
          const bottom = corners ? boxBottomInColumn(corners, {
            ...tip, back: tip.back - shift, front: tip.front - shift,
          }, 0) : box.min.y;
          lift = Math.max(lift, tip.top - bottom + touchGap);
        }
      }
      if (!Number.isFinite(lift)) continue;
      const score = Math.abs(lift + size.y * 0.47) + 0.18 * shift;
      candidates.push({ points, lift, shift, score });
    }
  }
  // A loose ring can slip past the knuckles during fine collision testing.
  // Compare nearby fits after settling, rather than suspending it mid-air.
  let best;
  for (const candidate of candidates.sort((a, b) => a.score - b.score).slice(0, 5)) {
    const offset = new THREE.Vector3(0, candidate.lift, candidate.shift);
    const points = candidate.points.map(p => p.clone().add(offset));
    const drop = contactHeight(points, beadBoxes(points), triangles, handScale, 0, 0);
    if (!Number.isFinite(drop)) continue;
    const score = Math.abs(candidate.lift - drop + size.y * 0.47) + 0.18 * candidate.shift;
    if (!best || score < best.score) {
      for (const point of points) point.y -= drop;
      best = { points, score };
      if (score < size.y * 0.05) break;
    }
  }
  return best?.points;
}

// Cache the tilted hand's triangles, including both sides of the opening.
export function handTriangles(model) {
  const triangles = [];
  model.updateMatrixWorld(true);
  model.traverse(mesh => {
    if (!mesh.isMesh) return;
    const { index, attributes: { position } } = mesh.geometry;
    const point = i => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i) : i)
      .applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      const vertices = [point(i), point(i + 1), point(i + 2)];
      triangles.push({ vertices, bounds: new THREE.Box3().setFromPoints(vertices) });
    }
  });
  return triangles.sort((a, b) => b.bounds.max.y - a.bounds.max.y);
}

// The tilted sculpture is sampled once in display coordinates. Keep the
// fingertips below the crossing and raise the hand to the first contact.
export function fitLowerLobe(points, boxes, triangles, scale) {
  const rim = Math.max(...points.map(p => p.z));
  const z = Math.max(0.004, rim * 0.09);
  const x = Math.min(0.055 * scale, rim * 0.38);
  const height = contactHeight(points, boxes, triangles, scale, x, z);
  return Number.isFinite(height) ? new THREE.Vector3(x, height, z) : null;
}

function contactHeight(points, boxes, triangles, scale, x, z) {
  for (const [start, end] of cordSpans(points)) {
    boxes.push({ bounds: new THREE.Box3().setFromPoints([start, end]).expandByScalar(cordRadius) });
  }
  let height = Infinity;
  // Refine only the triangles that could be the first surface to touch.
  function probe({ bounds, corners }, vertices, { min, max }, depth) {
    const tip = {
      left: x + min.x * scale, right: x + max.x * scale,
      back: z + min.z * scale, front: z + max.z * scale, top: max.y * scale,
    };
    if (bounds.min.y - tip.top >= height || bounds.max.x < tip.left || bounds.min.x > tip.right ||
        bounds.min.z > tip.front || bounds.max.z < tip.back) return;
    const bottom = corners ? boxBottomInColumn(corners, tip, 0) : bounds.min.y;
    if (bottom - tip.top >= height) return;
    if (!depth || min.distanceTo(max) * scale < 0.00045) {
      height = bottom - tip.top;
      return;
    }
    const [a, b, c] = vertices;
    const ab = a.clone().lerp(b, 0.5), bc = b.clone().lerp(c, 0.5), ca = c.clone().lerp(a, 0.5);
    for (const child of [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]) {
      probe({ bounds, corners }, child, new THREE.Box3().setFromPoints(child), depth - 1);
    }
  }
  for (const box of boxes) {
    for (const triangle of triangles) {
      const { min, max } = triangle.bounds;
      if (box.bounds.min.y - max.y * scale >= height) break;
      if (box.bounds.max.x < x + min.x * scale || box.bounds.min.x > x + max.x * scale ||
          box.bounds.max.z < z + min.z * scale || box.bounds.min.z > z + max.z * scale) continue;
      probe(box, triangle.vertices, triangle.bounds, 4);
    }
  }
  return height - touchGap;
}

export function fitHangingStrand(chords, columns, handScale, beadBoxes, pendants, triangles) {
  const silhouette = columns.map(({ min, max }) => ({
    left: min.x * handScale, right: max.x * handScale,
    back: min.z * handScale, front: max.z * handScale, top: max.y * handScale,
  }));
  const length = chords.reduce((sum, span) => sum + span, 0);
  const spread = THREE.MathUtils.clamp(0.42 + 0.17 * handScale / length, 0.48, 0.84);
  const frontOfHand = Math.max(...silhouette.map(column => column.front));
  let best;
  for (const [flare, sweep, bend] of [[1, 1, 2.9], [1.08, 1.04, 2.3], [1.18, 1.1, 2], [1.25, 1.2, 1.7]]) {
    const depth = (frontOfHand + 0.019) / 0.86;
    const guide = hangingPath(chords, spread * flare, depth * sweep, bend * length / 0.62, -0.10);
    if (!guide) continue;
    const points = settleStrand(guide, chords, Math.min(0.0014, length * 0.0018), pendants, 0.068 * handScale);
    const boxes = beadBoxes(points);
    for (const [entry, exit] of cordSpans(points)) {
      boxes.push({ bounds: new THREE.Box3().setFromPoints([entry, exit]).expandByScalar(cordRadius) });
    }
    // Give a bulky bead beside the clasp room to clear the fingertips while
    // keeping the clasp over the same support area.
    for (const ratio of [0, -0.19, 0.19, -0.35, 0.35]) {
      const lateralShift = ratio * chords[0];
      let lift = -Infinity;
      let crownLift = -Infinity;
      for (const [index, { bounds, corners }] of boxes.entries()) {
        for (const tip of silhouette) {
          if (bounds.max.x + lateralShift < tip.left || bounds.min.x + lateralShift > tip.right ||
            bounds.min.z > tip.front || bounds.max.z < tip.back) continue;
          const crown = index === 0 && Math.abs(tip.top) <= 0.006 * handScale;
          const rough = tip.top - bounds.min.y + touchGap;
          if (rough <= lift && (!crown || rough <= crownLift)) continue;
          const bottom = corners ? boxBottomInColumn(corners, tip, lateralShift) : bounds.min.y;
          const y = tip.top - bottom + touchGap;
          lift = Math.max(lift, y);
          if (crown) crownLift = Math.max(crownLift, y);
        }
      }
      // Prefer clasp contact over support by an adjacent shoulder bead.
      const extraLift = lift - crownLift;
      if (!Number.isFinite(crownLift)) continue;
      const score = extraLift + 0.004 * (sweep - 0.8) + Math.abs(lateralShift) * 0.45;
      if (!best || score < best.score) {
        best = { points: points.map(p => p.clone().add(new THREE.Vector3(lateralShift, lift, 0))), score };
      }
    }
  }
  if (!best) return;
  const drop = contactHeight(best.points, beadBoxes(best.points), triangles, handScale, 0, 0);
  if (Number.isFinite(drop)) for (const point of best.points) point.y -= drop;
  return best.points;
}

