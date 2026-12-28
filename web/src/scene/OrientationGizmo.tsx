import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  type CSSProperties,
  type MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CanvasTexture,
  Color,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  OrthographicCamera,
  Quaternion,
  Vector3,
} from "three";

import { PREVIEW_THEME_COLORS } from "../theme/previewTheme";
import type { ResolvedTheme } from "../theme/themePreference";
import type { CameraOrientationRef } from "./LatticeScene";
import type { CameraPoseSnapshot } from "./cameraPose";
import { CameraHeadlight } from "./CameraHeadlight";
import {
  ORIENTATION_GIZMO_BASE_CAMERA_ZOOM,
  ORIENTATION_GIZMO_CAMERA_POSITION,
  ORIENTATION_GIZMO_CONE_LENGTH,
  ORIENTATION_GIZMO_CONE_RADIUS,
  ORIENTATION_GIZMO_LABEL_DISTANCE,
  ORIENTATION_GIZMO_LABEL_FONT_SIZE,
  ORIENTATION_GIZMO_LABEL_SCALE,
  ORIENTATION_GIZMO_LABEL_TEXTURE_SIZE,
  ORIENTATION_GIZMO_ORIGIN_SPHERE_RADIUS,
  ORIENTATION_GIZMO_SCALE,
  ORIENTATION_GIZMO_SHAFT_LENGTH,
  ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL,
  computeOrientationGizmoAxes,
  type OrientationGizmoAxisLabel,
  type OrientationGizmoAxisSpec,
} from "./orientationGizmoMath";
export {
  ORIENTATION_GIZMO_CAMERA_POSITION,
  ORIENTATION_GIZMO_LABEL_DISTANCE,
  ORIENTATION_GIZMO_SCALE,
  ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL,
} from "./orientationGizmoMath";
import { pickOrientationGizmoAxis } from "./orientationGizmoHitTesting";
import { PREVIEW_AMBIENT_LIGHT_INTENSITY } from "./renderAppearance";
import { INTERACTIVE_RENDERER_PARAMETERS } from "./rendererParameters";
import type { VectorTuple } from "./viewMath";

const BASE_CAMERA_ZOOM = ORIENTATION_GIZMO_BASE_CAMERA_ZOOM;
const GIZMO_CANVAS_SCALE = 2.4;
const AXIS_HIT_RADIUS_PX = 18;
const LABEL_HIT_RADIUS_PX = 24;
const LABEL_FILL_COLOR = PREVIEW_THEME_COLORS.light.gizmoLabel;
const LABEL_HALO_COLOR = PREVIEW_THEME_COLORS.light.gizmoLabelHalo;
const LABEL_HOVER_COLOR = PREVIEW_THEME_COLORS.light.gizmoLabelHover;
const LABEL_OUTLINE_WIDTH = 16.5;
const LABEL_VERTICAL_NUDGE = 1;
const SHAFT_RADIUS = 0.055;
const Y_AXIS = new Vector3(0, 1, 0);

export function OrientationGizmo({
  cameraOrientationRef,
  cellVectors,
  className,
  frameRequestRef,
  onAxisClick,
  orientationVersion = 0,
  showLabels = true,
  style,
  theme = "light",
}: {
  cameraOrientationRef: CameraOrientationRef;
  cellVectors: VectorTuple[];
  className?: string;
  frameRequestRef?: MutableRefObject<(() => void) | null>;
  onAxisClick?: (axis: OrientationGizmoAxisLabel) => void;
  orientationVersion?: number;
  showLabels?: boolean;
  style?: CSSProperties;
  theme?: ResolvedTheme;
}) {
  const previewTheme = PREVIEW_THEME_COLORS[theme];
  const visualCanvasRef = useRef<HTMLDivElement | null>(null);
  const visualCanvasRectRef = useRef<DOMRect | null>(null);
  const hoverRectRefreshFrameRef = useRef<number | null>(null);
  const hoveredAxisRef = useRef<OrientationGizmoAxisLabel | null>(null);
  const lastPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  const clickSuppressionTimeoutRef = useRef<number | null>(null);
  const axes = useMemo(() => computeOrientationGizmoAxes(cellVectors), [cellVectors]);
  const [hoveredAxis, setHoveredAxis] = useState<OrientationGizmoAxisLabel | null>(null);

  const refreshVisualCanvasRect = useCallback(() => {
    const element = visualCanvasRef.current;
    const rect = element ? element.getBoundingClientRect() : null;
    visualCanvasRectRef.current = rect;
    return rect;
  }, []);

  const pickAxisFromPointer = useCallback(
    (
      event: { clientX: number; clientY: number },
      options?: { forceRefreshRect?: boolean },
    ) => {
      const rect = options?.forceRefreshRect
        ? refreshVisualCanvasRect()
        : (visualCanvasRectRef.current ?? refreshVisualCanvasRect());
      if (!rect) {
        return null;
      }

      return pickOrientationGizmoAxis({
        axes,
        cameraOrientation: cameraOrientationRef.current,
        config: {
          axisHitRadiusPx: AXIS_HIT_RADIUS_PX,
          axisStartDistance: ORIENTATION_GIZMO_ORIGIN_SPHERE_RADIUS * 1.25,
          axisTipDistance:
            ORIENTATION_GIZMO_SHAFT_LENGTH + ORIENTATION_GIZMO_CONE_LENGTH,
          gizmoScale: ORIENTATION_GIZMO_SCALE,
          labelDistance: ORIENTATION_GIZMO_LABEL_DISTANCE,
          labelHitRadiusPx: LABEL_HIT_RADIUS_PX,
          pixelsPerWorldUnit:
            Math.min(rect.width, rect.height) *
            ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL,
        },
        pointer: {
          clientX: event.clientX,
          clientY: event.clientY,
        },
        rect,
      });
    },
    [axes, cameraOrientationRef, refreshVisualCanvasRect],
  );

  const updateHoveredAxis = useCallback((nextAxis: OrientationGizmoAxisLabel | null) => {
    if (hoveredAxisRef.current === nextAxis) {
      return;
    }

    hoveredAxisRef.current = nextAxis;
    setHoveredAxis(nextAxis);
  }, []);

  const refreshRectAndReevaluateHover = useCallback(() => {
    refreshVisualCanvasRect();
    const lastPointer = lastPointerRef.current;
    if (lastPointer) {
      updateHoveredAxis(pickAxisFromPointer(lastPointer));
    }
  }, [pickAxisFromPointer, refreshVisualCanvasRect, updateHoveredAxis]);

  const scheduleHoverRectRefresh = useCallback(() => {
    if (typeof window.requestAnimationFrame !== "function") {
      refreshRectAndReevaluateHover();
      return;
    }

    if (hoverRectRefreshFrameRef.current !== null) {
      return;
    }

    hoverRectRefreshFrameRef.current = window.requestAnimationFrame(() => {
      hoverRectRefreshFrameRef.current = null;
      refreshRectAndReevaluateHover();
    });
  }, [refreshRectAndReevaluateHover]);

  useEffect(() => {
    const element = visualCanvasRef.current;
    if (!element) {
      visualCanvasRectRef.current = null;
      return;
    }

    refreshRectAndReevaluateHover();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        refreshRectAndReevaluateHover();
      });
      resizeObserver.observe(element);
    }

    window.addEventListener("resize", refreshRectAndReevaluateHover, {
      passive: true,
    });
    window.addEventListener("scroll", refreshRectAndReevaluateHover, {
      capture: true,
      passive: true,
    });
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", refreshRectAndReevaluateHover);
      window.removeEventListener("scroll", refreshRectAndReevaluateHover, true);
      if (hoverRectRefreshFrameRef.current !== null) {
        window.cancelAnimationFrame(hoverRectRefreshFrameRef.current);
        hoverRectRefreshFrameRef.current = null;
      }
    };
  }, [refreshRectAndReevaluateHover, style]);

  useEffect(() => {
    if (!hoveredAxis) {
      return;
    }

    const previousBodyCursor = document.body.style.cursor;
    const previousDocumentCursor = document.documentElement.style.cursor;
    document.body.style.cursor = "pointer";
    document.documentElement.style.cursor = "pointer";
    return () => {
      document.body.style.cursor = previousBodyCursor;
      document.documentElement.style.cursor = previousDocumentCursor;
    };
  }, [hoveredAxis]);

  useEffect(() => {
    function handlePointerMove(event: PointerEvent) {
      lastPointerRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
      };
      updateHoveredAxis(pickAxisFromPointer(event));
      scheduleHoverRectRefresh();
    }

    function handlePointerDown(event: PointerEvent) {
      lastPointerRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
      };
      const axis = pickAxisFromPointer(event, { forceRefreshRect: true });
      if (!axis) {
        return;
      }

      updateHoveredAxis(null);
      suppressNextClickRef.current = true;
      if (clickSuppressionTimeoutRef.current) {
        window.clearTimeout(clickSuppressionTimeoutRef.current);
      }
      clickSuppressionTimeoutRef.current = window.setTimeout(() => {
        suppressNextClickRef.current = false;
        clickSuppressionTimeoutRef.current = null;
      }, 750);
      event.preventDefault();
      event.stopImmediatePropagation();
      onAxisClick?.(axis);
    }

    function handleClick(event: MouseEvent) {
      if (!suppressNextClickRef.current) {
        return;
      }

      suppressNextClickRef.current = false;
      if (clickSuppressionTimeoutRef.current) {
        window.clearTimeout(clickSuppressionTimeoutRef.current);
        clickSuppressionTimeoutRef.current = null;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    function clearHover() {
      updateHoveredAxis(null);
    }

    document.addEventListener("pointermove", handlePointerMove, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("click", handleClick, true);
    window.addEventListener("blur", clearHover);
    return () => {
      document.removeEventListener("pointermove", handlePointerMove, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("click", handleClick, true);
      window.removeEventListener("blur", clearHover);
      if (clickSuppressionTimeoutRef.current) {
        window.clearTimeout(clickSuppressionTimeoutRef.current);
      }
    };
  }, [onAxisClick, pickAxisFromPointer, scheduleHoverRectRefresh, updateHoveredAxis]);

  useEffect(() => {
    const lastPointer = lastPointerRef.current;
    if (!lastPointer) {
      return;
    }

    updateHoveredAxis(pickAxisFromPointer(lastPointer));
  }, [orientationVersion, pickAxisFromPointer, updateHoveredAxis]);

  return (
    <div
      aria-label="Orientation gizmo"
      className={className}
      style={{ ...style, overflow: "visible", pointerEvents: "none" }}
    >
      <div
        className="pointer-events-none absolute left-1/2 top-1/2"
        ref={visualCanvasRef}
        style={{
          height: `${GIZMO_CANVAS_SCALE * 100}%`,
          transform: "translate(-50%, -50%)",
          width: `${GIZMO_CANVAS_SCALE * 100}%`,
        }}
      >
        <Canvas
          orthographic
          camera={{
            position: ORIENTATION_GIZMO_CAMERA_POSITION,
            zoom: BASE_CAMERA_ZOOM,
            near: 0.1,
            far: 20,
          }}
          dpr={[1, 2]}
          frameloop="demand"
          gl={INTERACTIVE_RENDERER_PARAMETERS}
          style={{ pointerEvents: "none" }}
        >
          <ambientLight intensity={PREVIEW_AMBIENT_LIGHT_INTENSITY} />
          <CameraHeadlight />
          <OrientationGizmoFrameRequester
            frameRequestRef={frameRequestRef}
            orientationVersion={orientationVersion}
          />
          <ResponsiveGizmoCamera />
          <OrientationGizmoScene
            axes={axes}
            cameraOrientationRef={cameraOrientationRef}
            hoveredAxis={hoveredAxis}
            labelColor={previewTheme.gizmoLabel}
            labelHaloColor={previewTheme.gizmoLabelHalo}
            labelHoverColor={previewTheme.gizmoLabelHover}
            showLabelHalo={previewTheme.showGizmoLabelHalo}
            showLabels={showLabels}
          />
        </Canvas>
      </div>
    </div>
  );
}

function OrientationGizmoFrameRequester({
  frameRequestRef,
  orientationVersion,
}: {
  frameRequestRef?: MutableRefObject<(() => void) | null>;
  orientationVersion: number;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const requestFrame = useCallback(() => {
    invalidate();
  }, [invalidate]);

  useEffect(() => {
    if (!frameRequestRef) {
      return;
    }

    frameRequestRef.current = requestFrame;
    return () => {
      if (frameRequestRef.current === requestFrame) {
        frameRequestRef.current = null;
      }
    };
  }, [frameRequestRef, requestFrame]);

  useEffect(() => {
    requestFrame();
  }, [orientationVersion, requestFrame]);

  return null;
}

function ResponsiveGizmoCamera() {
  const { camera, invalidate, size } = useThree();

  useEffect(() => {
    if (!(camera instanceof OrthographicCamera)) {
      return;
    }

    camera.zoom =
      Math.min(size.width, size.height) * ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL;
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, invalidate, size.height, size.width]);

  return null;
}

function OrientationGizmoScene({
  axes,
  cameraOrientationRef,
  hoveredAxis,
  labelColor,
  labelHaloColor,
  labelHoverColor,
  showLabelHalo,
  showLabels,
}: {
  axes: OrientationGizmoAxisSpec[];
  cameraOrientationRef: CameraOrientationRef;
  hoveredAxis: OrientationGizmoAxisLabel | null;
  labelColor: string;
  labelHaloColor: string;
  labelHoverColor: string;
  showLabelHalo: boolean;
  showLabels: boolean;
}) {
  const groupRef = useRef<Group | null>(null);
  const nextRotationRef = useRef(new Quaternion());

  useFrame(() => {
    const group = groupRef.current;
    if (!group) {
      return;
    }

    group.quaternion.copy(
      nextRotationRef.current.copy(cameraOrientationRef.current).invert(),
    );
  });

  return (
    <group ref={groupRef}>
      <OrientationGizmoAxes
        axes={axes}
        hoveredAxis={hoveredAxis}
        labelColor={labelColor}
        labelHaloColor={labelHaloColor}
        labelHoverColor={labelHoverColor}
        showLabelHalo={showLabelHalo}
        showLabels={showLabels}
      />
    </group>
  );
}

export function StaticOrientationGizmoScene({
  axes,
  cameraPose,
  labelColor = LABEL_FILL_COLOR,
  labelHaloColor = LABEL_HALO_COLOR,
  showLabelHalo = true,
  showLabels = true,
}: {
  axes: OrientationGizmoAxisSpec[];
  cameraPose: CameraPoseSnapshot;
  labelColor?: string;
  labelHaloColor?: string;
  showLabelHalo?: boolean;
  showLabels?: boolean;
}) {
  const rotation = useMemo(
    () => new Quaternion(...cameraPose.quaternion).invert(),
    [cameraPose],
  );

  return (
    <group quaternion={rotation}>
      <OrientationGizmoAxes
        axes={axes}
        hoveredAxis={null}
        labelColor={labelColor}
        labelHaloColor={labelHaloColor}
        showLabelHalo={showLabelHalo}
        showLabels={showLabels}
      />
    </group>
  );
}

function OrientationGizmoAxes({
  axes,
  hoveredAxis,
  labelColor = LABEL_FILL_COLOR,
  labelHaloColor = LABEL_HALO_COLOR,
  labelHoverColor = LABEL_HOVER_COLOR,
  showLabelHalo = true,
  showLabels = true,
}: {
  axes: OrientationGizmoAxisSpec[];
  hoveredAxis: OrientationGizmoAxisLabel | null;
  labelColor?: string;
  labelHaloColor?: string;
  labelHoverColor?: string;
  showLabelHalo?: boolean;
  showLabels?: boolean;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const [fontsReadyVersion, setFontsReadyVersion] = useState(0);

  useEffect(() => {
    if (!showLabels) {
      return;
    }
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (!fonts?.ready || fonts.status === "loaded") {
      return;
    }

    let cancelled = false;
    void fonts.ready.then(() => {
      if (!cancelled) {
        setFontsReadyVersion((version) => version + 1);
        invalidate();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [invalidate, showLabels]);

  return (
    <group scale={ORIENTATION_GIZMO_SCALE}>
      {axes.map((axis) => (
        <AxisArrow
          axis={axis}
          fontsReadyVersion={fontsReadyVersion}
          hovered={axis.label === hoveredAxis}
          key={axis.label}
          labelColor={labelColor}
          labelHaloColor={labelHaloColor}
          labelHoverColor={labelHoverColor}
          showLabelHalo={showLabelHalo}
          showLabel={showLabels}
        />
      ))}
      <mesh renderOrder={4}>
        <sphereGeometry args={[ORIENTATION_GIZMO_ORIGIN_SPHERE_RADIUS, 40, 24]} />
        <meshLambertMaterial color="#f3f2ee" />
      </mesh>
    </group>
  );
}

function AxisArrow({
  axis,
  fontsReadyVersion,
  hovered,
  labelColor,
  labelHaloColor,
  labelHoverColor,
  showLabelHalo,
  showLabel,
}: {
  axis: OrientationGizmoAxisSpec;
  fontsReadyVersion: number;
  hovered: boolean;
  labelColor: string;
  labelHaloColor: string;
  labelHoverColor: string;
  showLabelHalo: boolean;
  showLabel: boolean;
}) {
  const axisRotation = useMemo(
    () => new Quaternion().setFromUnitVectors(Y_AXIS, new Vector3(...axis.direction)),
    [axis.direction],
  );
  const materialColor = hovered
    ? new Color(axis.color).lerp(new Color("#ffffff"), 0.3)
    : axis.color;
  const emissiveColor = hovered
    ? new Color(axis.color).lerp(new Color("#ffffff"), 0.5)
    : "#000000";

  return (
    <group quaternion={axisRotation}>
      <mesh position={[0, ORIENTATION_GIZMO_SHAFT_LENGTH / 2, 0]}>
        <cylinderGeometry
          args={[SHAFT_RADIUS, SHAFT_RADIUS, ORIENTATION_GIZMO_SHAFT_LENGTH, 32]}
        />
        <meshLambertMaterial
          color={materialColor}
          emissive={emissiveColor}
          emissiveIntensity={hovered ? 0.35 : 0}
        />
      </mesh>
      <mesh
        position={[
          0,
          ORIENTATION_GIZMO_SHAFT_LENGTH + ORIENTATION_GIZMO_CONE_LENGTH / 2,
          0,
        ]}
      >
        <coneGeometry
          args={[ORIENTATION_GIZMO_CONE_RADIUS, ORIENTATION_GIZMO_CONE_LENGTH, 40]}
        />
        <meshLambertMaterial
          color={materialColor}
          emissive={emissiveColor}
          emissiveIntensity={hovered ? 0.35 : 0}
        />
      </mesh>
      {showLabel ? (
        <AxisLabel
          fontsReadyVersion={fontsReadyVersion}
          hovered={hovered}
          label={axis.label}
          labelColor={labelColor}
          labelHaloColor={labelHaloColor}
          labelHoverColor={labelHoverColor}
          showHalo={showLabelHalo}
          position={[0, ORIENTATION_GIZMO_LABEL_DISTANCE, 0]}
        />
      ) : null}
    </group>
  );
}

function AxisLabel({
  fontsReadyVersion,
  hovered,
  label,
  labelColor,
  labelHaloColor,
  labelHoverColor,
  position,
  showHalo,
}: {
  fontsReadyVersion: number;
  hovered: boolean;
  label: string;
  labelColor: string;
  labelHaloColor: string;
  labelHoverColor: string;
  position: VectorTuple;
  showHalo: boolean;
}) {
  const fillTexture = useMemo(
    () => createLabelAlphaMap(label, "fill"),
    // fontsReadyVersion triggers texture regeneration once Geist finishes loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fontsReadyVersion, label],
  );
  const outlineTexture = useMemo(
    () => createLabelAlphaMap(label, "outline"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fontsReadyVersion, label],
  );
  const fillColor = hovered ? labelHoverColor : labelColor;

  useEffect(() => () => fillTexture.dispose(), [fillTexture]);
  useEffect(() => () => outlineTexture.dispose(), [outlineTexture]);

  return (
    <group position={position}>
      {showHalo ? (
        <sprite
          renderOrder={9}
          scale={[ORIENTATION_GIZMO_LABEL_SCALE, ORIENTATION_GIZMO_LABEL_SCALE, 1]}
        >
          <spriteMaterial
            alphaMap={outlineTexture}
            color={labelHaloColor}
            depthTest
            depthWrite={false}
            alphaTest={0.18}
            transparent
          />
        </sprite>
      ) : null}
      <sprite
        renderOrder={10}
        scale={[ORIENTATION_GIZMO_LABEL_SCALE, ORIENTATION_GIZMO_LABEL_SCALE, 1]}
      >
        <spriteMaterial
          alphaMap={fillTexture}
          color={fillColor}
          depthTest
          depthWrite={false}
          alphaTest={0.08}
          transparent
        />
      </sprite>
    </group>
  );
}

function createLabelAlphaMap(label: string, layer: "fill" | "outline") {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  canvas.width = ORIENTATION_GIZMO_LABEL_TEXTURE_SIZE;
  canvas.height = ORIENTATION_GIZMO_LABEL_TEXTURE_SIZE;

  if (context) {
    context.fillStyle = "#000000";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = `italic 500 ${ORIENTATION_GIZMO_LABEL_FONT_SIZE}px Geist, 'Helvetica Neue', Arial, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.miterLimit = 2;
    context.fillStyle = "#ffffff";
    if (layer === "outline") {
      drawLabelOutline(context, label);
    } else {
      context.fillText(label, canvas.width / 2, canvas.height / 2 + LABEL_VERTICAL_NUDGE);
    }
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = NoColorSpace;
  texture.generateMipmaps = true;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;

  return texture;
}

function drawLabelOutline(context: CanvasRenderingContext2D, label: string) {
  const centerX = context.canvas.width / 2;
  const centerY = context.canvas.height / 2 + LABEL_VERTICAL_NUDGE;

  context.lineWidth = LABEL_OUTLINE_WIDTH;
  context.strokeStyle = "#ffffff";
  context.strokeText(label, centerX, centerY);
}
