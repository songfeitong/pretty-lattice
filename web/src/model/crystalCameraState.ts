import type { VectorTuple } from "./vector";

export type CrystalCameraBasis = "direct" | "reciprocal";
export type CrystalCameraScreenDirection = "right" | "upward" | "outward";
export type CrystalCameraPrimaryDirection = CrystalCameraScreenDirection;
export type CrystalAxisLabel = "a" | "b" | "c";

export interface CrystalCameraState {
  direct: VectorTuple;
  primary: CrystalCameraPrimaryDirection;
  primaryBasis?: CrystalCameraBasis;
  reciprocal: VectorTuple;
  secondary: CrystalCameraScreenDirection;
  rollDegrees: number;
}

export type CameraCommandKind = "snap" | "animate" | "reset";

export interface CameraCommand {
  id: number;
  kind: CameraCommandKind;
  camera: CrystalCameraState;
}
