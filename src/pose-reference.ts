export type PoseAngles = [yaw: number, pitch: number, roll: number];
type Quaternion = [w: number, x: number, y: number, z: number];

const radiansPerDegree = Math.PI / 180;

function orientation([yaw, pitch, roll]: PoseAngles): Quaternion {
  const [z, y, x] = [yaw, pitch, roll].map(angle => angle * radiansPerDegree / 2);
  const [cz, cy, cx] = [Math.cos(z), Math.cos(y), Math.cos(x)];
  const [sz, sy, sx] = [Math.sin(z), Math.sin(y), Math.sin(x)];
  return [
    cz * cy * cx + sz * sy * sx,
    cz * cy * sx - sz * sy * cx,
    cz * sy * cx + sz * cy * sx,
    sz * cy * cx - cz * sy * sx,
  ];
}

function multiply([aw, ax, ay, az]: Quaternion, [bw, bx, by, bz]: Quaternion): Quaternion {
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

function degrees([w, x, y, z]: Quaternion): PoseAngles {
  const sinPitch = 2 * (w * y - z * x);
  if (Math.abs(sinPitch) >= 1 - 1e-12) {
    // At vertical pitch there is only one observable yaw/roll angle.
    const yaw = 2 * Math.atan2(z, w) / radiansPerDegree;
    return [((yaw + 540) % 360) - 180, Math.sign(sinPitch) * 90, 0];
  }
  return [
    Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) / radiansPerDegree,
    Math.asin(sinPitch) / radiansPerDegree,
    Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) / radiansPerDegree,
  ];
}

export function relativeTo(reference: PoseAngles): (sample: PoseAngles) => PoseAngles {
  const [w, x, y, z] = orientation(reference);
  const inverse: Quaternion = [w, -x, -y, -z];
  return sample => degrees(multiply(inverse, orientation(sample)));
}
