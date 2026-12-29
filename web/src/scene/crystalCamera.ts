import { Matrix4, Quaternion, Vector3 } from "three";

import type {
  CrystalAxisLabel,
  CrystalCameraBasis,
  CrystalCameraPrimaryDirection,
  CrystalCameraScreenDirection,
  CrystalCameraState,
} from "../model/crystalCameraState";
import {
  computeStandardViewVectors,
  withDefaultCellVectors,
  type StandardCameraPose,
  type VectorTuple,
} from "./viewMath";

export type {
  CrystalAxisLabel,
  CrystalCameraBasis,
  CrystalCameraPrimaryDirection,
  CrystalCameraScreenDirection,
  CrystalCameraState,
} from "../model/crystalCameraState";

export interface CrystalBasisVectors {
  direct: [Vector3, Vector3, Vector3];
  reciprocal: [Vector3, Vector3, Vector3];
}

export interface CrystalCameraPose extends StandardCameraPose {
  quaternion: Quaternion;
}

export interface CrystalCameraVectors {
  outward: Vector3;
  primary: Vector3;
  right: Vector3;
  secondary: Vector3;
  up: Vector3;
}

const EPSILON = 1e-10;
const CAMERA_TARGET = new Vector3(0, 0, 0);
const CAMERA_LOCAL_FORWARD = new Vector3(0, 0, 1);
const CAMERA_LOCAL_RIGHT = new Vector3(1, 0, 0);
const CAMERA_LOCAL_UP = new Vector3(0, 1, 0);
const DEFAULT_SECONDARY_DIRECTION: Record<
  CrystalCameraScreenDirection,
  CrystalCameraScreenDirection
> = {
  outward: "right",
  right: "upward",
  upward: "outward",
};
const SCREEN_DIRECTION_INDEX: Record<CrystalCameraScreenDirection, number> = {
  right: 0,
  upward: 1,
  outward: 2,
};
const FALLBACK_DIRECT_AXES: Record<CrystalAxisLabel, VectorTuple> = {
  a: [1, 0, 0],
  b: [0, 1, 0],
  c: [0, 0, 1],
};

export function createDefaultCrystalCameraState(
  vectors: VectorTuple[] = [],
): CrystalCameraState {
  return resolveStandardCrystalCameraState(vectors, 0);
}

/**
 * Resolves the standard Naumann crystallographic camera pose with an optional
 * right-handed roll around the outward viewing vector toward the viewer.
 * Rolling by 0 degrees is an exact identity transform on every lattice system.
 */
export function resolveStandardCrystalCameraState(
  vectors: VectorTuple[],
  rollDegrees = 0,
): CrystalCameraState {
  const standardView = computeStandardViewVectors(vectors);
  const normalizedRoll = normalizeRollDegreesExact(rollDegrees);
  const rolledUp =
    normalizedRoll === 0
      ? standardView.up
      : standardView.up
          .clone()
          .applyAxisAngle(
            standardView.outward,
            degreesToRadians(normalizedRoll),
          )
          .normalize();

  return stateFromViewVectorsExact(
    vectors,
    "outward",
    "upward",
    rolledUp,
    standardView.outward,
    "direct",
  );
}

export type DirectionalCameraResolution =
  | { state: CrystalCameraState }
  | { error: "degenerate-direction" | "degenerate-up" };

/**
 * Resolves a crystallographic viewing direction (`direct` [u v w] or `reciprocal` (h k l))
 * with optional direct-lattice `up` reference (projected perpendicular to outward) and
 * right-handed `rollDegrees` around the outward viewing vector toward the viewer.
 */
export function resolveDirectionalCrystalCameraState(
  vectors: VectorTuple[],
  options: {
    basis: CrystalCameraBasis;
    direction: VectorTuple;
    rollDegrees?: number;
    up?: VectorTuple;
  },
): DirectionalCameraResolution {
  const basis = computeCrystalBasisVectors(vectors);
  const rawOutward = vectorFromBasisCoefficients(
    options.direction,
    options.basis === "reciprocal" ? basis.reciprocal : basis.direct,
  );
  if (rawOutward.length() < EPSILON) {
    return { error: "degenerate-direction" };
  }
  const outward = rawOutward.normalize();

  let baseUp: Vector3;
  if (options.up !== undefined) {
    const rawUp = vectorFromBasisCoefficients(options.up, basis.direct);
    const rawUpLength = rawUp.length();
    if (rawUpLength < EPSILON) {
      return { error: "degenerate-up" };
    }
    const projectedUp = rawUp
      .clone()
      .sub(outward.clone().multiplyScalar(rawUp.dot(outward)));
    const projectedLength = projectedUp.length();
    if (projectedLength < EPSILON * rawUpLength || projectedLength < EPSILON) {
      return { error: "degenerate-up" };
    }
    baseUp = projectedUp.normalize();
  } else {
    const anchorRight = cyclicSecondaryForPrimary(
      basis,
      outward,
      options.basis,
    );
    const frame = completeScreenFrame("outward", outward, "right", anchorRight);
    baseUp = frame.upward;
  }

  const normalizedRoll = normalizeRollDegreesExact(options.rollDegrees ?? 0);
  const rolledUp =
    normalizedRoll === 0
      ? baseUp
      : baseUp
          .clone()
          .applyAxisAngle(outward, degreesToRadians(normalizedRoll))
          .normalize();

  return {
    state: stateFromViewVectorsExact(
      vectors,
      "outward",
      "upward",
      rolledUp,
      outward,
      options.basis,
    ),
  };
}

/**
 * Serializes any CrystalCameraState to exact float64 direct-lattice `(view, up)`
 * vectors so re-resolving reproduces the exact camera quaternion.
 */
export function serializeCrystalCameraToDirectViewUp(
  vectors: VectorTuple[],
  state: CrystalCameraState,
): { up: VectorTuple; view: VectorTuple } {
  const basis = computeCrystalBasisVectors(vectors);
  const cameraVectors = computeCrystalCameraVectors(vectors, state);
  return {
    up: normalizeCoefficientsExact(
      vectorToDirectCoefficients(cameraVectors.up, basis),
    ),
    view: normalizeCoefficientsExact(
      vectorToDirectCoefficients(cameraVectors.outward, basis),
    ),
  };
}

/**
 * Compares two unit quaternions accounting for double-cover sign equivalence (q === -q).
 * Default tolerance is 1e-7 rad (~5.7e-6 deg) so real sub-0.01 deg rotations are never dropped.
 */
export function cameraQuaternionsEquivalent(
  left: Quaternion,
  right: Quaternion,
  maxAngleRadians = 1e-7,
): boolean {
  const absDot = Math.min(1, Math.abs(left.dot(right)));
  return 2 * Math.acos(absDot) <= maxAngleRadians;
}

export function defaultSecondaryDirectionForPrimary(
  primary: CrystalCameraScreenDirection,
): CrystalCameraScreenDirection {
  return DEFAULT_SECONDARY_DIRECTION[primary];
}

export function secondaryDirectionForPrimaryChange(
  currentPrimary: CrystalCameraScreenDirection,
  currentSecondary: CrystalCameraScreenDirection,
  nextPrimary: CrystalCameraScreenDirection,
): CrystalCameraScreenDirection {
  if (currentSecondary !== nextPrimary) {
    return currentSecondary;
  }

  if (currentPrimary !== nextPrimary) {
    return currentPrimary;
  }

  return defaultSecondaryDirectionForPrimary(nextPrimary);
}

export function crystalAxisDirectCoefficients(
  axis: CrystalAxisLabel,
): VectorTuple {
  return FALLBACK_DIRECT_AXES[axis];
}

export function computeCrystalBasisVectors(
  vectors: VectorTuple[],
): CrystalBasisVectors {
  const [vectorA, vectorB, vectorC] = withDefaultCellVectors(vectors);
  const a = vectorFromTuple(vectorA, new Vector3(1, 0, 0));
  const b = vectorFromTuple(vectorB, new Vector3(0, 1, 0));
  const c = vectorFromTuple(vectorC, new Vector3(0, 0, 1));
  const volume = a.dot(b.clone().cross(c));

  if (Math.abs(volume) < EPSILON) {
    return {
      direct: [a, b, c],
      reciprocal: [
        new Vector3(1, 0, 0),
        new Vector3(0, 1, 0),
        new Vector3(0, 0, 1),
      ],
    };
  }

  return {
    direct: [a, b, c],
    reciprocal: [
      b.clone().cross(c).divideScalar(volume),
      c.clone().cross(a).divideScalar(volume),
      a.clone().cross(b).divideScalar(volume),
    ],
  };
}

export function computeCrystalCameraPose(
  vectors: VectorTuple[],
  state: CrystalCameraState,
  span: number,
): CrystalCameraPose {
  const cameraVectors = computeCrystalCameraVectors(vectors, state);
  const distance = Math.max(4, span * 4);
  const cameraPosition = cameraVectors.outward.clone().multiplyScalar(distance);
  const quaternion = cameraQuaternionFromOutwardUp(
    cameraVectors.outward,
    cameraVectors.up,
  );

  return {
    cameraPosition: vectorTuple(cameraPosition),
    cameraUp: vectorTuple(cameraVectors.up),
    distance,
    outward: vectorTuple(cameraVectors.outward),
    quaternion,
    target: vectorTuple(CAMERA_TARGET),
  };
}

export function computeCrystalCameraVectors(
  vectors: VectorTuple[],
  state: CrystalCameraState,
): CrystalCameraVectors {
  const basis = computeCrystalBasisVectors(vectors);
  const primaryBasis = resolvePrimaryBasis(state.primaryBasis);
  const primary = primaryVectorForState(basis, state);
  const rawSecondary =
    primaryBasis === "reciprocal"
      ? vectorFromBasisCoefficients(state.direct, basis.direct)
      : vectorFromBasisCoefficients(state.reciprocal, basis.reciprocal);
  const fallbackSecondary = cyclicSecondaryForPrimary(
    basis,
    primary,
    primaryBasis,
  );
  const secondary = projectPerpendicular(rawSecondary, primary, fallbackSecondary);
  const screenFrame = completeScreenFrame(
    state.primary,
    primary,
    state.secondary,
    secondary,
  );

  return {
    outward: screenFrame.outward,
    primary,
    right: screenFrame.right,
    secondary,
    up: screenFrame.upward,
  };
}

export function applyCrystalCameraRoll(
  vectors: VectorTuple[],
  state: CrystalCameraState,
  rollDegrees: number,
): CrystalCameraState {
  const basis = computeCrystalBasisVectors(vectors);
  const primaryBasis = resolvePrimaryBasis(state.primaryBasis);
  const primary = primaryVectorForState(basis, state);
  const anchor = cyclicSecondaryForPrimary(basis, primary, primaryBasis);
  const rollAnchorDirection = defaultSecondaryDirectionForPrimary(
    state.primary,
  );
  const rolledAnchor = anchor
    .clone()
    .applyAxisAngle(primary, degreesToRadians(rollDegrees))
    .normalize();
  const screenFrame = completeScreenFrame(
    state.primary,
    primary,
    rollAnchorDirection,
    rolledAnchor,
  );
  const safeSecondaryDirection = normalizeSecondaryDirection(
    state.primary,
    state.secondary,
  );
  const secondary = screenVectorForDirection(
    screenFrame,
    safeSecondaryDirection,
  );

  if (primaryBasis === "reciprocal") {
    return {
      ...state,
      direct: normalizeCoefficients(vectorToDirectCoefficients(secondary, basis)),
      primaryBasis: "reciprocal",
      secondary: safeSecondaryDirection,
      rollDegrees: normalizeRollDegrees(rollDegrees),
    };
  }

  return {
    ...state,
    reciprocal: normalizeCoefficients(
      vectorToReciprocalCoefficients(secondary, basis),
    ),
    secondary: safeSecondaryDirection,
    rollDegrees: normalizeRollDegrees(rollDegrees),
  };
}

export function stateWithPrimaryDirection(
  vectors: VectorTuple[],
  quaternion: Quaternion,
  primary: CrystalCameraPrimaryDirection,
  secondary = defaultSecondaryDirectionForPrimary(primary),
  primaryBasis: CrystalCameraBasis = "direct",
): CrystalCameraState {
  const poseVectors = vectorsFromCameraQuaternion(quaternion);

  return stateFromViewVectors(
    vectors,
    primary,
    secondary,
    poseVectors.up,
    poseVectors.outward,
    primaryBasis,
  );
}

export function stateFromViewVectors(
  vectors: VectorTuple[],
  primary: CrystalCameraPrimaryDirection,
  secondary: CrystalCameraScreenDirection,
  up: Vector3,
  outward: Vector3,
  primaryBasis: CrystalCameraBasis = "direct",
): CrystalCameraState {
  return buildStateFromViewVectors(
    vectors,
    primary,
    secondary,
    up,
    outward,
    primaryBasis,
    normalizeCoefficients,
  );
}

export function stateFromViewVectorsExact(
  vectors: VectorTuple[],
  primary: CrystalCameraPrimaryDirection,
  secondary: CrystalCameraScreenDirection,
  up: Vector3,
  outward: Vector3,
  primaryBasis: CrystalCameraBasis = "direct",
): CrystalCameraState {
  return buildStateFromViewVectors(
    vectors,
    primary,
    secondary,
    up,
    outward,
    primaryBasis,
    normalizeCoefficientsExact,
  );
}

function buildStateFromViewVectors(
  vectors: VectorTuple[],
  primary: CrystalCameraPrimaryDirection,
  secondary: CrystalCameraScreenDirection,
  up: Vector3,
  outward: Vector3,
  primaryBasis: CrystalCameraBasis,
  normalizeVectorCoefficients: (coefficients: VectorTuple) => VectorTuple,
): CrystalCameraState {
  const basis = computeCrystalBasisVectors(vectors);
  const safeSecondaryDirection = normalizeSecondaryDirection(
    primary,
    secondary,
  );
  const poseVectors = screenFrameFromOutwardUp(outward, up);
  const primaryVector = screenVectorForDirection(poseVectors, primary);
  const secondaryVector = screenVectorForDirection(
    poseVectors,
    safeSecondaryDirection,
  );
  const safePrimary = normalizeOrFallback(primaryVector, new Vector3(0, 0, 1));
  const anchor = cyclicSecondaryForPrimary(basis, safePrimary, primaryBasis);
  const rollAnchorDirection = defaultSecondaryDirectionForPrimary(primary);
  const rollVector = screenVectorForDirection(poseVectors, rollAnchorDirection);
  const safeRollVector = projectPerpendicular(rollVector, safePrimary, anchor);
  const safeSecondary = projectPerpendicular(
    secondaryVector,
    safePrimary,
    anchor,
  );
  const rollDegrees = signedAngleAroundAxis(
    anchor,
    safeRollVector,
    safePrimary,
  );

  if (primaryBasis === "reciprocal") {
    return {
      direct: normalizeVectorCoefficients(
        vectorToDirectCoefficients(safeSecondary, basis),
      ),
      primary,
      primaryBasis: "reciprocal",
      reciprocal: normalizeVectorCoefficients(
        vectorToReciprocalCoefficients(safePrimary, basis),
      ),
      secondary: safeSecondaryDirection,
      rollDegrees: normalizeRollDegrees(rollDegrees),
    };
  }

  return {
    direct: normalizeVectorCoefficients(
      vectorToDirectCoefficients(safePrimary, basis),
    ),
    primary,
    reciprocal: normalizeVectorCoefficients(
      vectorToReciprocalCoefficients(safeSecondary, basis),
    ),
    secondary: safeSecondaryDirection,
    rollDegrees: normalizeRollDegrees(rollDegrees),
  };
}

export function stateWithDirectAxis(
  vectors: VectorTuple[],
  state: CrystalCameraState,
  axis: CrystalAxisLabel,
): CrystalCameraState {
  const nextState: CrystalCameraState = {
    ...state,
    direct: crystalAxisDirectCoefficients(axis),
    primaryBasis: undefined,
    secondary: defaultSecondaryDirectionForPrimary(state.primary),
  };
  delete nextState.primaryBasis;

  return applyCrystalCameraRoll(vectors, nextState, 0);
}

export function normalizeCoefficients(coefficients: VectorTuple): VectorTuple {
  const finite = coefficients.map((value) =>
    Number.isFinite(value) ? value : 0,
  ) as VectorTuple;
  const maxAbs = Math.max(...finite.map((value) => Math.abs(value)));

  if (maxAbs < EPSILON) {
    return [0, 0, 0];
  }

  return finite.map((value) => snapCoefficient(value / maxAbs)) as VectorTuple;
}

export function normalizeCoefficientsExact(
  coefficients: VectorTuple,
): VectorTuple {
  const finite = coefficients.map((value) =>
    Number.isFinite(value) ? value : 0,
  ) as VectorTuple;
  const maxAbs = Math.max(...finite.map((value) => Math.abs(value)));

  if (maxAbs < EPSILON) {
    return [0, 0, 0];
  }

  return finite.map((value) => {
    const normalized = value / maxAbs;
    return Math.abs(normalized) < 1e-15 ? 0 : normalized;
  }) as VectorTuple;
}

export function parseVectorCoefficients(
  values: readonly string[],
): VectorTuple | null {
  if (values.length !== 3) {
    return null;
  }

  const parsed = values.map((value) => Number(value.trim()));
  if (parsed.some((value) => !Number.isFinite(value))) {
    return null;
  }

  return parsed as VectorTuple;
}

/**
 * Normalizes degrees into [-180, 180) matching Python's math.remainder(value, 360)
 * without snapping small non-zero protocol angles to 0.
 */
export function normalizeRollDegreesExact(rollDegrees: number): number {
  if (!Number.isFinite(rollDegrees)) {
    return 0;
  }

  let normalized = rollDegrees % 360;
  if (normalized > 180) {
    normalized -= 360;
  } else if (normalized <= -180) {
    normalized += 360;
  }
  if (normalized === 180) {
    normalized = -180;
  }
  return Object.is(normalized, -0) ? 0 : normalized;
}

export function normalizeRollDegrees(rollDegrees: number): number {
  if (!Number.isFinite(rollDegrees)) {
    return 0;
  }

  const normalized = ((((rollDegrees + 180) % 360) + 360) % 360) - 180;
  return Math.abs(normalized) < 0.000001 ? 0 : normalized;
}

export function vectorsFromCameraQuaternion(quaternion: Quaternion): {
  outward: Vector3;
  right: Vector3;
  up: Vector3;
} {
  return {
    outward: CAMERA_LOCAL_FORWARD.clone()
      .applyQuaternion(quaternion)
      .normalize(),
    right: CAMERA_LOCAL_RIGHT.clone().applyQuaternion(quaternion).normalize(),
    up: CAMERA_LOCAL_UP.clone().applyQuaternion(quaternion).normalize(),
  };
}

function resolvePrimaryBasis(
  primaryBasis: CrystalCameraBasis | undefined,
): CrystalCameraBasis {
  return primaryBasis === "reciprocal" ? "reciprocal" : "direct";
}

function primaryVectorForState(
  basis: CrystalBasisVectors,
  state: CrystalCameraState,
): Vector3 {
  if (resolvePrimaryBasis(state.primaryBasis) === "reciprocal") {
    return coefficientsToVector(
      state.reciprocal,
      basis.reciprocal,
      new Vector3(0, 0, 1),
    ).normalize();
  }

  return coefficientsToVector(
    state.direct,
    basis.direct,
    new Vector3(0, 0, 1),
  ).normalize();
}

function cyclicSecondaryForPrimary(
  basis: CrystalBasisVectors,
  primary: Vector3,
  primaryBasis: CrystalCameraBasis = "direct",
): Vector3 {
  const safePrimary = normalizeOrFallback(primary, new Vector3(0, 0, 1));
  const coefficients =
    primaryBasis === "reciprocal"
      ? vectorToReciprocalCoefficients(safePrimary, basis)
      : vectorToDirectCoefficients(safePrimary, basis);
  const [c0, c1, c2] = coefficients;
  const cyclicDirect = directVectorFromCoefficients([c2, c0, c1], basis);

  for (const candidate of [cyclicDirect, basis.direct[2], basis.direct[0]]) {
    const projected = candidate
      .clone()
      .sub(safePrimary.clone().multiplyScalar(candidate.dot(safePrimary)));
    if (projected.lengthSq() >= EPSILON) {
      return projected.normalize();
    }
  }

  return stablePerpendicular(safePrimary);
}

function cameraQuaternionFromOutwardUp(
  outward: Vector3,
  up: Vector3,
): Quaternion {
  const {
    outward: z,
    right: x,
    upward: y,
  } = screenFrameFromOutwardUp(outward, up);
  const matrix = new Matrix4().makeBasis(x, y, z);

  return new Quaternion().setFromRotationMatrix(matrix).normalize();
}

function completeScreenFrame(
  primaryDirection: CrystalCameraScreenDirection,
  primaryVector: Vector3,
  secondaryDirection: CrystalCameraScreenDirection,
  secondaryVector: Vector3,
): Record<CrystalCameraScreenDirection, Vector3> {
  const safeSecondaryDirection = normalizeSecondaryDirection(
    primaryDirection,
    secondaryDirection,
  );
  const axes: Partial<Record<CrystalCameraScreenDirection, Vector3>> = {
    [primaryDirection]: primaryVector.clone().normalize(),
    [safeSecondaryDirection]: secondaryVector.clone().normalize(),
  };
  const missingDirection = (["right", "upward", "outward"] as const).find(
    (direction) => axes[direction] === undefined,
  )!;
  const crossSign = screenCrossSign(
    primaryDirection,
    safeSecondaryDirection,
    missingDirection,
  );
  axes[missingDirection] = axes[primaryDirection]!.clone()
    .cross(axes[safeSecondaryDirection]!)
    .multiplyScalar(crossSign)
    .normalize();

  return {
    outward: axes.outward!,
    right: axes.right!,
    upward: axes.upward!,
  };
}

function screenFrameFromOutwardUp(
  outward: Vector3,
  up: Vector3,
): Record<CrystalCameraScreenDirection, Vector3> {
  const z = normalizeOrFallback(outward, new Vector3(0, 0, 1));
  const y = projectPerpendicular(up, z, stablePerpendicular(z));
  const x = y.clone().cross(z).normalize();
  const correctedY = z.clone().cross(x).normalize();

  return {
    outward: z,
    right: x,
    upward: correctedY,
  };
}

function screenVectorForDirection(
  screenFrame: Record<CrystalCameraScreenDirection, Vector3>,
  direction: CrystalCameraScreenDirection,
): Vector3 {
  return screenFrame[direction].clone();
}

function normalizeSecondaryDirection(
  primary: CrystalCameraScreenDirection,
  secondary: CrystalCameraScreenDirection,
): CrystalCameraScreenDirection {
  return primary === secondary
    ? defaultSecondaryDirectionForPrimary(primary)
    : secondary;
}

function screenCrossSign(
  first: CrystalCameraScreenDirection,
  second: CrystalCameraScreenDirection,
  third: CrystalCameraScreenDirection,
): 1 | -1 {
  const permutation = [
    SCREEN_DIRECTION_INDEX[first],
    SCREEN_DIRECTION_INDEX[second],
    SCREEN_DIRECTION_INDEX[third],
  ];
  let inversions = 0;
  for (let left = 0; left < permutation.length; left += 1) {
    for (let right = left + 1; right < permutation.length; right += 1) {
      if (permutation[left]! > permutation[right]!) {
        inversions += 1;
      }
    }
  }

  return inversions % 2 === 0 ? 1 : -1;
}

function coefficientsToVector(
  coefficients: VectorTuple,
  basisVectors: [Vector3, Vector3, Vector3],
  fallback: Vector3,
): Vector3 {
  const vector = vectorFromBasisCoefficients(coefficients, basisVectors);

  return normalizeOrFallback(vector, fallback);
}

function vectorToDirectCoefficients(
  vector: Vector3,
  basis: CrystalBasisVectors,
): VectorTuple {
  return [
    vector.dot(basis.reciprocal[0]),
    vector.dot(basis.reciprocal[1]),
    vector.dot(basis.reciprocal[2]),
  ];
}

function vectorToReciprocalCoefficients(
  vector: Vector3,
  basis: CrystalBasisVectors,
): VectorTuple {
  return [
    vector.dot(basis.direct[0]),
    vector.dot(basis.direct[1]),
    vector.dot(basis.direct[2]),
  ];
}

function directVectorFromCoefficients(
  coefficients: VectorTuple,
  basis: CrystalBasisVectors,
): Vector3 {
  return vectorFromBasisCoefficients(coefficients, basis.direct);
}

function vectorFromBasisCoefficients(
  coefficients: VectorTuple,
  basisVectors: [Vector3, Vector3, Vector3],
): Vector3 {
  const maxAbs = Math.max(
    Math.abs(coefficients[0]),
    Math.abs(coefficients[1]),
    Math.abs(coefficients[2]),
  );
  if (!Number.isFinite(maxAbs) || maxAbs === 0) {
    return new Vector3(0, 0, 0);
  }
  const c0 = coefficients[0] / maxAbs;
  const c1 = coefficients[1] / maxAbs;
  const c2 = coefficients[2] / maxAbs;
  return basisVectors[0]
    .clone()
    .multiplyScalar(c0)
    .add(basisVectors[1].clone().multiplyScalar(c1))
    .add(basisVectors[2].clone().multiplyScalar(c2));
}

function projectPerpendicular(
  vector: Vector3,
  axis: Vector3,
  fallback: Vector3,
): Vector3 {
  const safeAxis = normalizeOrFallback(axis, new Vector3(0, 0, 1));
  const projected = vector
    .clone()
    .sub(safeAxis.clone().multiplyScalar(vector.dot(safeAxis)));

  if (projected.lengthSq() >= EPSILON) {
    return projected.normalize();
  }

  return normalizeOrFallback(fallback, stablePerpendicular(safeAxis));
}

function stablePerpendicular(axis: Vector3): Vector3 {
  const candidates = [
    new Vector3(0, 0, 1),
    new Vector3(0, 1, 0),
    new Vector3(1, 0, 0),
  ];

  for (const candidate of candidates) {
    const projected = candidate
      .clone()
      .sub(axis.clone().multiplyScalar(candidate.dot(axis)));
    if (projected.lengthSq() >= EPSILON) {
      return projected.normalize();
    }
  }

  return new Vector3(0, 1, 0);
}

function signedAngleAroundAxis(
  from: Vector3,
  to: Vector3,
  axis: Vector3,
): number {
  const safeFrom = projectPerpendicular(from, axis, stablePerpendicular(axis));
  const safeTo = projectPerpendicular(to, axis, safeFrom);
  const sin = axis.dot(safeFrom.clone().cross(safeTo));
  const cos = safeFrom.dot(safeTo);

  return radiansToDegrees(Math.atan2(sin, cos));
}

function normalizeOrFallback(vector: Vector3, fallback: Vector3): Vector3 {
  if (vector.lengthSq() < EPSILON) {
    return fallback.clone().normalize();
  }

  return vector.clone().normalize();
}

function vectorFromTuple(tuple: VectorTuple, fallback: Vector3): Vector3 {
  const vector = new Vector3(...tuple);

  return vector.lengthSq() < EPSILON ? fallback.clone() : vector;
}

function snapCoefficient(value: number): number {
  const rounded = Math.round(value);
  if (Math.abs(value - rounded) < 0.000001) {
    return rounded;
  }

  return Number(value.toFixed(4));
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function radiansToDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

function vectorTuple(vector: Vector3): VectorTuple {
  return [vector.x, vector.y, vector.z];
}
