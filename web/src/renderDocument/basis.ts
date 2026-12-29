import { Vector3 } from "three";

import type { Vec3 } from "./schema";

function direction(v: Vec3) {
  const scale = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));
  if (!scale) throw new Error("Invalid RenderDocument at /camera: zero direction.");
  return new Vector3(v[0] / scale, v[1] / scale, v[2] / scale);
}

export function cameraBasis(outward: Vec3, up: Vec3) {
  const n = direction(outward);
  const r = direction(up).cross(n);
  if (Math.hypot(r.x, r.y, r.z) < 1e-10) throw new Error("Invalid RenderDocument at /camera: collinear up and outward.");
  n.normalize();
  r.normalize();
  return { n, r, u: new Vector3().crossVectors(n, r) };
}
