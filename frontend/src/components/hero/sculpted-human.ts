import * as THREE from 'three';

/**
 * Deforms a high-resolution sphere into an organic human head (cranial vault, temples,
 * subtle brow ridge, eye sockets, nose bridge, cheekbones, jawline, and chin).
 */
export function createSculptedHeadGeometry(): THREE.SphereGeometry {
  const geom = new THREE.SphereGeometry(0.125, 48, 36);
  const pos = geom.attributes.position;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const nx = v.x / 0.125;
    const ny = v.y / 0.125;
    const nz = v.z / 0.125;

    v.x *= 0.88;
    v.y *= 1.1;
    v.z *= 0.96;

    if (ny < 0.05) {
      const jawT = THREE.MathUtils.clamp(-ny, 0, 1);
      v.x *= 1.0 - jawT * 0.22;
      if (nz > 0) {
        v.z += Math.exp(-Math.pow((ny + 0.72) * 3.8, 2)) * Math.exp(-Math.pow(nx * 2.2, 2)) * 0.016;
      } else {
        v.z *= 1.0 - jawT * 0.26;
      }
    }

    if (nz < -0.15 && ny > -0.25) {
      v.z -= 0.016 * Math.cos(ny * 1.4);
    }

    if (Math.abs(nx) > 0.65 && ny > 0.05 && ny < 0.55) {
      v.x *= 0.95;
    }

    if (nz > 0.35) {
      const eyeMaskL = Math.exp(-Math.pow((nx + 0.34) * 3.8, 2) - Math.pow((ny - 0.06) * 4.5, 2));
      const eyeMaskR = Math.exp(-Math.pow((nx - 0.34) * 3.8, 2) - Math.pow((ny - 0.06) * 4.5, 2));
      v.z -= (eyeMaskL + eyeMaskR) * 0.011;

      const browMask = Math.exp(-Math.pow((ny - 0.22) * 5.2, 2)) * Math.exp(-Math.pow(nx * 1.5, 2));
      v.z += browMask * 0.009;

      const noseBridge = Math.exp(-Math.pow(nx * 6.5, 2)) * Math.exp(-Math.pow((ny + 0.08) * 3.4, 2));
      const noseTip = Math.exp(-Math.pow(nx * 6.0, 2)) * Math.exp(-Math.pow((ny + 0.22) * 6.2, 2));
      v.z += noseBridge * 0.019 + noseTip * 0.015;

      const cheekL = Math.exp(-Math.pow((nx + 0.48) * 3.2, 2) - Math.pow((ny + 0.16) * 3.6, 2));
      const cheekR = Math.exp(-Math.pow((nx - 0.48) * 3.2, 2) - Math.pow((ny + 0.16) * 3.6, 2));
      v.z += (cheekL + cheekR) * 0.008;

      const lips = Math.exp(-Math.pow(nx * 3.6, 2)) * Math.exp(-Math.pow((ny + 0.45) * 6.5, 2));
      v.z += lips * 0.01;
    }

    pos.setXYZ(i, v.x, v.y, v.z);
  }

  geom.computeVertexNormals();
  return geom;
}

/**
 * Deforms a sphere into textured natural short-layered hair volume without forehead clipping.
 */
export function createSculptedHairGeometry(): THREE.SphereGeometry {
  const geom = new THREE.SphereGeometry(0.136, 40, 28, 0, Math.PI * 2, 0, Math.PI * 0.52);
  const pos = geom.attributes.position;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    v.x *= 0.91;
    v.y *= 1.1;
    v.z *= 1.02;

    const ripple = 0.003 + Math.sin(v.x * 42 + v.z * 26) * 0.002;
    v.addScaledVector(v.clone().normalize(), ripple);
    pos.setXYZ(i, v.x, v.y, v.z);
  }

  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a continuous sculpted upper-body torso with natural shoulder slope,
 * chest depth, and subtle fabric fold ripples.
 */
export function createSculptedTorsoGeometry(): THREE.CylinderGeometry {
  const geom = new THREE.CylinderGeometry(0.175, 0.155, 0.46, 40, 28, false);
  const pos = geom.attributes.position;
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const ny = v.y / 0.23;
    const angle = Math.atan2(v.z, v.x);

    const widthScale = ny > 0 ? 1.12 - Math.pow(ny, 2) * 0.16 : 1.12 + ny * 0.14;
    const depthScale = 0.68 + (1 - Math.abs(ny)) * 0.08;

    v.x *= widthScale;
    v.z *= depthScale;

    if (ny > 0.45) {
      const capT = (ny - 0.45) / 0.55;
      v.y -= capT * Math.pow(Math.abs(v.x) / 0.2, 1.45) * 0.095;
      v.x *= 1.0 - capT * 0.38;
      v.z *= 1.0 - capT * 0.28;
    }

    const fold = Math.sin(angle * 4.0 + ny * 5.0) * 0.0045 * (1 - Math.abs(ny) * 0.5);
    v.x += Math.cos(angle) * fold;
    v.z += Math.sin(angle) * fold;

    pos.setXYZ(i, v.x, v.y, v.z);
  }

  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a continuous tapered sleeve mesh along a 3D CatmullRomCurve3 with capped wrist end.
 */
export function createTaperedSleeve(
  points: THREE.Vector3[],
  rStart = 0.072,
  rMid = 0.056,
  rEnd = 0.036
): { geometry: THREE.BufferGeometry; endPoint: THREE.Vector3; endTangent: THREE.Vector3 } {
  const curve = new THREE.CatmullRomCurve3(points);
  const tubularSegments = 30;
  const radialSegments = 20;
  const frames = curve.computeFrenetFrames(tubularSegments, false);

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    const p = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    let r =
      t < 0.5
        ? THREE.MathUtils.lerp(rStart, rMid, t * 2)
        : THREE.MathUtils.lerp(rMid, rEnd, (t - 0.5) * 2);
    r += Math.sin(t * Math.PI * 5) * 0.0018;

    for (let j = 0; j <= radialSegments; j++) {
      const vAngle = (j / radialSegments) * Math.PI * 2;
      const sin = Math.sin(vAngle);
      const cos = -Math.cos(vAngle);

      positions.push(
        p.x + r * (cos * N.x + sin * B.x),
        p.y + r * (cos * N.y + sin * B.y),
        p.z + r * (cos * N.z + sin * B.z)
      );
      uvs.push(j / radialSegments, t);
    }
  }

  for (let j = 1; j <= tubularSegments; j++) {
    for (let i = 1; i <= radialSegments; i++) {
      const a = (radialSegments + 1) * (j - 1) + (i - 1);
      const b = (radialSegments + 1) * j + (i - 1);
      const c = (radialSegments + 1) * j + i;
      const d = (radialSegments + 1) * (j - 1) + i;
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const endCenterIdx = positions.length / 3;
  const endPoint = curve.getPointAt(1);
  positions.push(endPoint.x, endPoint.y, endPoint.z);
  uvs.push(0.5, 1);
  const lastRingStart = tubularSegments * (radialSegments + 1);
  for (let i = 0; i < radialSegments; i++) {
    indices.push(lastRingStart + i, endCenterIdx, lastRingStart + i + 1);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();

  return {
    geometry: geom,
    endPoint,
    endTangent: curve.getTangentAt(1).normalize(),
  };
}
