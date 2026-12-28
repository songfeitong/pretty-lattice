import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Children, isValidElement, type ReactNode } from "react";
import { OrthographicCamera, Vector3 } from "three";

import type { SceneSpec } from "../src/api/scene";

class MockControls {
  enabled = true;
  maxZoom = Infinity;
  minZoom = 0;
  keyState = -1;
  mouseButtons: Record<string, unknown> = {};
  noPan = false;
  noRotate = false;
  noZoom = false;
  dynamicDampingFactor = 0.2;
  rotateSpeed = 1;
  state = -1;
  staticMoving = false;
  target = new Vector3();
  touches: Record<string, unknown> = {};
  disposeCalls = 0;
  updateCalls = 0;
  zoomSpeed = 1.2;
  private listeners = new Map<string, Set<() => void>>();

  constructor() {
    latestControls = this;
  }

  addEventListener(type: string, listener: () => void) {
    const listeners = this.listeners.get(type) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  dispose() {
    this.disposeCalls += 1;
  }

  handleResize() {}

  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchTestEvent(type: string) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener();
    }
  }

  update() {
    this.updateCalls += 1;
  }
}

class MockOrbitControls extends MockControls {}

class MockTrackballControls extends MockControls {}

let mockCamera = new OrthographicCamera();
let mockDomElement = document.createElement("canvas");
let invalidateCalls = 0;
let latestFrameCallback: ((state?: unknown, delta?: number) => void) | null = null;
let latestCanvasCameraProps: unknown = null;
let latestCanvasFrameloop: unknown = null;
let latestControls: MockControls | null = null;
let latticeSceneRenderCount = 0;

function resetMockCamera() {
  mockCamera = new OrthographicCamera();
  mockDomElement = document.createElement("canvas");
  invalidateCalls = 0;
  latestFrameCallback = null;
  latestCanvasCameraProps = null;
  latestCanvasFrameloop = null;
  latestControls = null;
  latticeSceneRenderCount = 0;
}

mock.module("@react-three/fiber", () => ({
  Canvas: ({
    camera,
    children,
    frameloop,
  }: {
    camera?: unknown;
    children: ReactNode;
    frameloop?: unknown;
  }) =>
    (() => {
      latestCanvasCameraProps = camera;
      latestCanvasFrameloop = frameloop;
      return (
        <div data-testid="lattice-canvas">
          {Children.toArray(children).filter(
            (child) =>
              isValidElement(child) &&
              typeof child.type === "function" &&
              (child.type.name === "PreviewCameraController" ||
                child.type.name === "DemandFrameInvalidator"),
          )}
        </div>
      );
    })(),
  useFrame: (callback: (state?: unknown, delta?: number) => void) => {
    latestFrameCallback = callback;
  },
  useThree: (selector?: (state: {
    camera: OrthographicCamera;
    gl: { domElement: HTMLCanvasElement };
    invalidate: () => void;
    size: { height: number; width: number };
  }) => unknown) => {
    const state = {
      camera: mockCamera,
      gl: {
        domElement: mockDomElement,
      },
      invalidate: () => {
        invalidateCalls += 1;
      },
      size: {
        height: 800,
        width: 1000,
      },
    };
    return selector ? selector(state) : state;
  },
}));

mock.module("three/examples/jsm/controls/OrbitControls.js", () => ({
  OrbitControls: MockOrbitControls,
}));

mock.module("three/examples/jsm/controls/TrackballControls.js", () => ({
  TrackballControls: MockTrackballControls,
}));

const { createDefaultComponentOpacity, createDefaultStyle } =
  await import("../src/model");
const { createCameraInteractionStore } =
  await import("../src/app/cameraInteractionStore");
const { LatticeScene } = await import("../src/scene/LatticeScene");
const {
  applyCrystalCameraRoll,
  computeCrystalCameraPose,
  computeCrystalCameraVectors,
  createDefaultCrystalCameraState,
  stateWithDirectAxis,
} = await import("../src/scene/crystalCamera");

function CountedLatticeScene(props: Parameters<typeof LatticeScene>[0]) {
  latticeSceneRenderCount += 1;
  return <LatticeScene {...props} />;
}

afterEach(() => {
  resetMockCamera();
});

describe("LatticeScene camera commands", () => {
  test("runs the main preview canvas on demand", () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    expect(latestCanvasFrameloop).toBe("demand");
  });

  test("initializes the canvas camera from the active crystal camera pose", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const aCamera = stateWithDirectAxis(scene.cell.vectors, defaultCamera, "a");
    const expectedPose = computeCrystalCameraPose(
      scene.cell.vectors,
      aCamera,
      4,
    );

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={aCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    expect(latestCanvasCameraProps).toMatchObject({
      position: expectedPose.cameraPosition,
    });
  });

  test("applies drag sensitivity to camera controls", () => {
    const scene = orthogonalScene();

    const { rerender } = render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        dragSensitivity={2}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    expect(latestControls).toBeInstanceOf(MockTrackballControls);
    expect(latestControls?.rotateSpeed).toBe(4);
    expect(latestControls?.staticMoving).toBe(false);
    expect(latestControls?.zoomSpeed).toBe(1.2);

    rerender(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        dragSensitivity={0.75}
        interactionLocked={false}
        interactionMode="orbit"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    expect(latestControls).toBeInstanceOf(MockOrbitControls);
    expect(latestControls?.rotateSpeed).toBe(0.375);
  });

  test("boosts direct trackball response when mouse inertia is disabled", () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        dragSensitivity={2}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    expect(latestControls).toBeInstanceOf(MockTrackballControls);
    expect(latestControls?.staticMoving).toBe(true);
    expect(latestControls?.rotateSpeed).toBeCloseTo(6.4);
    expect(latestControls?.zoomSpeed).toBeCloseTo(4.8);
  });

  test("disables trackball inertia when reduced motion is active", () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia
        reducedMotion
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    expect(latestControls?.staticMoving).toBe(true);
  });

  test("advances trackball inertia on every requested frame", () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={true}
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const controls = latestControls;
    expect(controls).toBeInstanceOf(MockTrackballControls);
    if (!controls) {
      return;
    }

    controls.updateCalls = 0;
    act(() => latestFrameCallback?.({}, 1 / 120));
    expect(controls.updateCalls).toBe(1);

    act(() => latestFrameCallback?.({}, 1 / 120));
    expect(controls.updateCalls).toBe(2);
  });

  test("does not request another demand frame when the camera is static", () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    invalidateCalls = 0;
    act(() => latestFrameCallback?.());

    expect(invalidateCalls).toBe(0);
  });

  test("requests a demand frame when controls report a change", () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    invalidateCalls = 0;
    act(() => latestControls?.dispatchTestEvent("change"));

    expect(invalidateCalls).toBeGreaterThan(0);
  });

  test("flushes no-inertia trackball pointer moves before the next demand frame", async () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const controls = latestControls;
    expect(controls).toBeInstanceOf(MockTrackballControls);
    if (!controls) {
      return;
    }

    await act(async () => {
      fireEvent.pointerDown(mockDomElement, { pointerId: 1 });
    });
    controls.updateCalls = 0;
    invalidateCalls = 0;

    await act(async () => {
      fireEvent.pointerMove(mockDomElement, { pointerId: 1 });
      await Promise.resolve();
    });
    expect(controls.updateCalls).toBe(1);
    expect(invalidateCalls).toBe(1);

    await act(async () => {
      fireEvent.pointerMove(mockDomElement, { pointerId: 1 });
      await Promise.resolve();
    });
    expect(controls.updateCalls).toBe(2);
  });

  test("skips redundant trackball frame updates after no-inertia event flushes", async () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const controls = latestControls;
    expect(controls).toBeInstanceOf(MockTrackballControls);
    if (!controls) {
      return;
    }

    await act(async () => {
      fireEvent.pointerDown(mockDomElement, { pointerId: 1 });
    });
    controls.updateCalls = 0;

    await act(async () => {
      fireEvent.pointerMove(mockDomElement, { pointerId: 1 });
      await Promise.resolve();
    });
    expect(controls.updateCalls).toBe(1);

    act(() => latestFrameCallback?.({}, 1 / 60));
    expect(controls.updateCalls).toBe(1);
  });

  test("flushes no-inertia trackball wheel events before the next demand frame", () => {
    const scene = orthogonalScene();

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={createDefaultCrystalCameraState(scene.cell.vectors)}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const controls = latestControls;
    expect(controls).toBeInstanceOf(MockTrackballControls);
    if (!controls) {
      return;
    }

    controls.updateCalls = 0;
    invalidateCalls = 0;

    act(() => {
      fireEvent.wheel(mockDomElement, { deltaY: 120 });
    });
    expect(controls.updateCalls).toBe(1);
    expect(invalidateCalls).toBe(1);

    act(() => latestFrameCallback?.({}, 1 / 60));
    expect(controls.updateCalls).toBe(1);
  });

  test("requests a demand frame when preview render props change", () => {
    const scene = orthogonalScene();
    const props = {
      cameraCommandVersion: 0,
      cameraInteractionStore: createCameraInteractionStore(),
      cameraState: createDefaultCrystalCameraState(scene.cell.vectors),
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      resetCounter: 0,
      scene,
      style: createDefaultStyle(),
    };

    const { rerender } = render(<LatticeScene {...props} />);

    invalidateCalls = 0;
    rerender(<LatticeScene {...props} showAtoms={false} />);

    expect(invalidateCalls).toBeGreaterThan(0);

    invalidateCalls = 0;
    rerender(
      <LatticeScene
        {...props}
        showAtoms={false}
        showUnitCell={false}
      />,
    );

    expect(invalidateCalls).toBeGreaterThan(0);
  });

  test("applies each command pose in the same render instead of lagging one command behind", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const aCamera = stateWithDirectAxis(scene.cell.vectors, defaultCamera, "a");
    const bCamera = stateWithDirectAxis(scene.cell.vectors, defaultCamera, "b");
    const props = {
      cameraCommandVersion: 0,
      cameraInteractionStore: createCameraInteractionStore(),
      cameraState: defaultCamera,
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      resetCounter: 0,
      scene,
      style: createDefaultStyle(),
    };

    const { rerender } = render(<LatticeScene {...props} />);

    rerender(
      <LatticeScene
        {...props}
        cameraCommandVersion={1}
        cameraState={aCamera}
      />,
    );
    expect(mockCamera.position.x).toBeGreaterThan(0);
    expect(Math.abs(mockCamera.position.y)).toBeLessThan(1e-8);
    expect(Math.abs(mockCamera.position.z)).toBeLessThan(1e-8);

    rerender(
      <LatticeScene
        {...props}
        cameraCommandVersion={2}
        cameraState={bCamera}
      />,
    );
    expect(Math.abs(mockCamera.position.x)).toBeLessThan(1e-8);
    expect(mockCamera.position.y).toBeGreaterThan(0);
    expect(Math.abs(mockCamera.position.z)).toBeLessThan(1e-8);
  });

  test("animates flagged camera commands from the current pose to the target pose", () => {
    let now = 0;
    const nowSpy = spyOn(performance, "now").mockImplementation(() => now);
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const aCamera = stateWithDirectAxis(scene.cell.vectors, defaultCamera, "a");
    const props = {
      cameraAnimatedCommandVersion: 0,
      cameraCommandVersion: 0,
      cameraInteractionStore: createCameraInteractionStore(),
      cameraState: defaultCamera,
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      resetCounter: 0,
      scene,
      style: createDefaultStyle(),
    };
    const animationActiveChanges: boolean[] = [];

    try {
      const { rerender } = render(<LatticeScene {...props} />);
      expectVectorClose(mockCamera.position, standardCameraPosition());

      rerender(
        <LatticeScene
          {...props}
          cameraAnimatedCommandVersion={1}
          cameraCommandVersion={1}
          cameraState={aCamera}
          onCameraCommandAnimationActiveChange={(isActive) => {
            animationActiveChanges.push(isActive);
          }}
        />,
      );
      expectVectorClose(mockCamera.position, standardCameraPosition());
      expect(animationActiveChanges).toEqual([true]);

      now = 130;
      act(() => latestFrameCallback?.());
      expect(mockCamera.position.x).toBeGreaterThan(0);
      expect(mockCamera.position.z).toBeGreaterThan(0);

      now = 280;
      act(() => latestFrameCallback?.());
      expect(mockCamera.position.x).toBeGreaterThan(0);
      expect(Math.abs(mockCamera.position.y)).toBeLessThan(1e-8);
      expect(Math.abs(mockCamera.position.z)).toBeLessThan(1e-8);
      expect(animationActiveChanges).toEqual([true, false]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test("applies flagged camera commands immediately with reduced motion", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const aCamera = stateWithDirectAxis(scene.cell.vectors, defaultCamera, "a");
    const props = {
      cameraAnimatedCommandVersion: 0,
      cameraCommandVersion: 0,
      cameraInteractionStore: createCameraInteractionStore(),
      cameraState: defaultCamera,
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      reducedMotion: true,
      resetCounter: 0,
      scene,
      style: createDefaultStyle(),
    };
    const { rerender } = render(<LatticeScene {...props} />);

    rerender(
      <LatticeScene
        {...props}
        cameraAnimatedCommandVersion={1}
        cameraCommandVersion={1}
        cameraState={aCamera}
      />,
    );

    expect(mockCamera.position.x).toBeGreaterThan(0);
    expect(Math.abs(mockCamera.position.y)).toBeLessThan(1e-8);
    expect(Math.abs(mockCamera.position.z)).toBeLessThan(1e-8);
  });

  test("applies external zoom without advancing control damping", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const cameraInteractionStore = createCameraInteractionStore();
    const props = {
      cameraCommandVersion: 0,
      cameraInteractionStore,
      cameraState: defaultCamera,
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      resetCounter: 0,
      scene,
      style: createDefaultStyle(),
    };

    render(<LatticeScene {...props} />);
    const controls = latestControls;
    expect(controls).not.toBeNull();
    if (!controls) {
      return;
    }

    controls.updateCalls = 0;
    const initialZoom = mockCamera.zoom;
    act(() => cameraInteractionStore.requestViewScale(2));

    expect(mockCamera.zoom).toBeCloseTo(initialZoom * 2);
    expect(controls.updateCalls).toBe(0);
  });

  test("applies external zoom without rerendering the preview tree", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const cameraInteractionStore = createCameraInteractionStore();

    render(
      <CountedLatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={cameraInteractionStore}
        cameraState={defaultCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const initialRenderCount = latticeSceneRenderCount;
    act(() => cameraInteractionStore.requestViewScale(2));

    expect(latticeSceneRenderCount).toBe(initialRenderCount);
  });

  test("syncs control zoom to the interaction store without emitting commands", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const cameraInteractionStore = createCameraInteractionStore();
    const viewScaleSnapshots: number[] = [];
    cameraInteractionStore.subscribeViewScale(() => {
      viewScaleSnapshots.push(cameraInteractionStore.getViewScaleSnapshot());
    });
    const initialCommandVersion =
      cameraInteractionStore.getViewScaleCommandSnapshot().version;

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={cameraInteractionStore}
        cameraState={defaultCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const initialZoom = mockCamera.zoom;
    mockCamera.zoom = initialZoom * 1.006;
    act(() => latestControls?.dispatchTestEvent("change"));
    expect(viewScaleSnapshots).toHaveLength(1);
    expect(viewScaleSnapshots[0]).toBeCloseTo(1.006);
    expect(cameraInteractionStore.getViewScaleCommandSnapshot().version).toBe(
      initialCommandVersion,
    );
  });

  test("keeps the view scale snapshot aligned if a controls change event is missed", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const cameraInteractionStore = createCameraInteractionStore();
    const viewScaleSnapshots: number[] = [];
    cameraInteractionStore.subscribeViewScale(() => {
      viewScaleSnapshots.push(cameraInteractionStore.getViewScaleSnapshot());
    });
    const initialCommandVersion =
      cameraInteractionStore.getViewScaleCommandSnapshot().version;

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={cameraInteractionStore}
        cameraState={defaultCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const initialZoom = mockCamera.zoom;
    mockCamera.zoom = initialZoom * 1.006;
    act(() => latestFrameCallback?.());

    expect(viewScaleSnapshots).toHaveLength(1);
    expect(viewScaleSnapshots[0]).toBeCloseTo(1.006);
    expect(cameraInteractionStore.getViewScaleCommandSnapshot().version).toBe(
      initialCommandVersion,
    );
  });

  test("keeps missed control zoom snapshots out of preview tree renders", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const cameraInteractionStore = createCameraInteractionStore();

    render(
      <CountedLatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={cameraInteractionStore}
        cameraState={defaultCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    const initialRenderCount = latticeSceneRenderCount;
    const initialZoom = mockCamera.zoom;
    mockCamera.zoom = initialZoom * 1.006;
    act(() => latestFrameCallback?.());

    expect(latticeSceneRenderCount).toBe(initialRenderCount);
  });

  test("applies camera state commands from the interaction store without rerendering", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const cameraInteractionStore = createCameraInteractionStore();
    const rolledCamera = applyCrystalCameraRoll(
      scene.cell.vectors,
      defaultCamera,
      90,
    );

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={cameraInteractionStore}
        cameraState={defaultCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    expectVectorClose(
      mockCamera.up,
      computeCrystalCameraVectors(scene.cell.vectors, defaultCamera).up,
    );

    act(() => cameraInteractionStore.requestCameraState(rolledCamera));

    expectVectorClose(
      mockCamera.up,
      computeCrystalCameraVectors(scene.cell.vectors, rolledCamera).up,
    );
  });

  test("keeps user camera interaction active until controls settle", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const interactionChanges: {
      isActive: boolean;
      quaternionW: number | null;
    }[] = [];

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={defaultCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        onCameraControlsInteractionActiveChange={(
          isActive,
          quaternionSnapshot,
        ) => {
          interactionChanges.push({
            isActive,
            quaternionW: quaternionSnapshot?.w ?? null,
          });
        }}
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    if (latestControls) {
      latestControls.state = 0;
    }
    act(() => latestControls?.dispatchTestEvent("start"));
    act(() => latestControls?.dispatchTestEvent("end"));
    expect(interactionChanges).toEqual([{ isActive: true, quaternionW: null }]);

    mockCamera.quaternion.set(0, 0, 0.15, 0.85).normalize();
    act(() => latestFrameCallback?.());
    expect(interactionChanges).toEqual([{ isActive: true, quaternionW: null }]);

    mockCamera.quaternion.set(0, 0, 0.25, 0.75).normalize();
    act(() => latestFrameCallback?.());
    expect(interactionChanges).toEqual([{ isActive: true, quaternionW: null }]);

    act(() => latestFrameCallback?.());

    expect(interactionChanges).toEqual([
      { isActive: true, quaternionW: null },
      { isActive: false, quaternionW: mockCamera.quaternion.w },
    ]);
  });

  test("does not report pure zoom controls as camera direction interaction", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const interactionChanges: boolean[] = [];

    render(
      <LatticeScene
        cameraCommandVersion={0}
        cameraInteractionStore={createCameraInteractionStore()}
        cameraState={defaultCamera}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        onCameraControlsInteractionActiveChange={(isActive) => {
          interactionChanges.push(isActive);
        }}
        resetCounter={0}
        scene={scene}
        style={createDefaultStyle()}
      />,
    );

    act(() => latestControls?.dispatchTestEvent("start"));
    act(() => latestControls?.dispatchTestEvent("end"));
    if (latestControls) {
      latestControls.state = 1;
    }
    act(() => latestControls?.dispatchTestEvent("start"));
    act(() => latestControls?.dispatchTestEvent("end"));

    expect(interactionChanges).toEqual([]);
  });

  test("updates drag sensitivity and mouse inertia in place without recreating controls", () => {
    const scene = orthogonalScene();
    const baseProps = {
      cameraCommandVersion: 0,
      cameraInteractionStore: createCameraInteractionStore(),
      cameraState: createDefaultCrystalCameraState(scene.cell.vectors),
      componentOpacity: createDefaultComponentOpacity(),
      dragSensitivity: 1,
      interactionLocked: false,
      interactionMode: "trackball" as const,
      mouseInertia: true,
      resetCounter: 0,
      scene,
      style: createDefaultStyle(),
    };

    const { rerender } = render(<LatticeScene {...baseProps} />);
    const initialControls = latestControls;
    expect(initialControls).toBeInstanceOf(MockTrackballControls);
    expect(initialControls?.disposeCalls).toBe(0);
    expect(initialControls?.rotateSpeed).toBeCloseTo(2);
    expect(initialControls?.staticMoving).toBe(false);

    rerender(<LatticeScene {...baseProps} dragSensitivity={2.5} />);
    expect(latestControls).toBe(initialControls);
    expect(initialControls?.disposeCalls).toBe(0);
    expect(initialControls?.rotateSpeed).toBeCloseTo(5);

    rerender(
      <LatticeScene
        {...baseProps}
        dragSensitivity={2.5}
        mouseInertia={false}
      />,
    );
    expect(latestControls).toBe(initialControls);
    expect(initialControls?.disposeCalls).toBe(0);
    expect(initialControls?.staticMoving).toBe(true);
    expect(initialControls?.rotateSpeed).toBeCloseTo(8);
  });
});

function orthogonalScene(): SceneSpec {
  return {
    atoms: [
      {
        element: "Si",
        fractionalPosition: [0, 0, 0],
        id: "Si-0",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [0, 0, 0],
        siteId: "Si-0",
        siteIndex: 0,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    bonds: [],
    bondFamilies: [],
    cell: {
      vectors: [
        [2, 0, 0],
        [0, 3, 0],
        [0, 0, 4],
      ],
    },
    polyhedra: [],
    summary: {
      atomCount: 1,
      cell: {
        a: "2.00",
        alpha: "90.00",
        b: "3.00",
        beta: "90.00",
        c: "4.00",
        gamma: "90.00",
      },
      formula: "Si",
      symmetry: {
        available: false,
        crystalSystem: null,
        latticeSystem: null,
        pointGroup: null,
        pointGroupSchoenflies: null,
        spaceGroup: null,
        spaceGroupNumber: null,
      },
    },
  };
}

function standardCameraPosition() {
  const distance = 16;
  return new Vector3(
    (distance * 6) / Math.sqrt(41),
    (distance * 2) / Math.sqrt(41),
    distance / Math.sqrt(41),
  );
}

function expectVectorClose(actual: Vector3, expected: Vector3) {
  expect(actual.x).toBeCloseTo(expected.x);
  expect(actual.y).toBeCloseTo(expected.y);
  expect(actual.z).toBeCloseTo(expected.z);
}
