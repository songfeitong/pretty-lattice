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
  extend: () => {},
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
  await import("../src/model/cameraInteractionStore");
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{ camera: aCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        dragSensitivity={2}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        dragSensitivity={0.75}
        interactionLocked={false}
        interactionMode="orbit"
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        dragSensitivity={2}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia
        reducedMotion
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={true}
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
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
        cameraCommand={{
          camera: createDefaultCrystalCameraState(scene.cell.vectors),
          id: 0,
          kind: "reset",
        }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        mouseInertia={false}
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
      cameraCommand: {
        camera: createDefaultCrystalCameraState(scene.cell.vectors),
        id: 0,
        kind: "reset" as const,
      },
      cameraInteractionStore: createCameraInteractionStore(),
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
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
      cameraCommand: { camera: defaultCamera, id: 0, kind: "reset" as const },
      cameraInteractionStore: createCameraInteractionStore(),
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      scene,
      style: createDefaultStyle(),
    };

    const { rerender } = render(<LatticeScene {...props} />);

    rerender(
      <LatticeScene
        {...props}
        cameraCommand={{ camera: aCamera, id: 1, kind: "snap" }}
      />,
    );
    expect(mockCamera.position.x).toBeGreaterThan(0);
    expect(Math.abs(mockCamera.position.y)).toBeLessThan(1e-8);
    expect(Math.abs(mockCamera.position.z)).toBeLessThan(1e-8);

    rerender(
      <LatticeScene
        {...props}
        cameraCommand={{ camera: bCamera, id: 2, kind: "snap" }}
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
      cameraCommand: { camera: defaultCamera, id: 0, kind: "reset" as const },
      cameraInteractionStore: createCameraInteractionStore(),
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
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
          cameraCommand={{ camera: aCamera, id: 1, kind: "animate" }}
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
      cameraCommand: { camera: defaultCamera, id: 0, kind: "reset" as const },
      cameraInteractionStore: createCameraInteractionStore(),
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      reducedMotion: true,
      scene,
      style: createDefaultStyle(),
    };
    const { rerender } = render(<LatticeScene {...props} />);

    rerender(
      <LatticeScene
        {...props}
        cameraCommand={{ camera: aCamera, id: 1, kind: "animate" }}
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
      cameraCommand: { camera: defaultCamera, id: 0, kind: "reset" as const },
      cameraInteractionStore,
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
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
        cameraCommand={{ camera: defaultCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={cameraInteractionStore}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{ camera: defaultCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={cameraInteractionStore}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{ camera: defaultCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={cameraInteractionStore}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{ camera: defaultCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={cameraInteractionStore}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{ camera: defaultCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={cameraInteractionStore}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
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
        cameraCommand={{ camera: defaultCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={createCameraInteractionStore()}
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
        cameraCommand={{ camera: defaultCamera, id: 0, kind: "reset" }}
        cameraInteractionStore={createCameraInteractionStore()}
        componentOpacity={createDefaultComponentOpacity()}
        interactionLocked={false}
        interactionMode="trackball"
        onCameraControlsInteractionActiveChange={(isActive) => {
          interactionChanges.push(isActive);
        }}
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

  test("updates drag sensitivity in place and recreates TrackballControls when mouse inertia toggles", () => {
    const scene = orthogonalScene();
    const cameraInteractionStore = createCameraInteractionStore();
    const baseProps = {
      cameraCommand: {
        camera: createDefaultCrystalCameraState(scene.cell.vectors),
        id: 0,
        kind: "reset" as const,
      },
      cameraInteractionStore,
      componentOpacity: createDefaultComponentOpacity(),
      dragSensitivity: 1,
      interactionLocked: false,
      interactionMode: "trackball" as const,
      mouseInertia: true,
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
    const recreatedControls = latestControls;
    expect(recreatedControls).toBeInstanceOf(MockTrackballControls);
    expect(recreatedControls).not.toBe(initialControls);
    expect(initialControls?.disposeCalls).toBe(1);
    expect(recreatedControls?.disposeCalls).toBe(0);
    expect(recreatedControls?.staticMoving).toBe(true);
    expect(recreatedControls?.rotateSpeed).toBeCloseTo(8);

    // Ensure the controls "change" listener re-attaches to the recreated instance.
    invalidateCalls = 0;
    act(() => recreatedControls?.dispatchTestEvent("change"));
    expect(invalidateCalls).toBeGreaterThan(0);

    // OrbitControls does not use Trackball inertia, so toggling mouseInertia stays in place.
    rerender(
      <LatticeScene
        {...baseProps}
        dragSensitivity={2.5}
        interactionMode="orbit"
        mouseInertia={false}
      />,
    );
    const orbitControls = latestControls;
    expect(orbitControls).toBeInstanceOf(MockOrbitControls);
    expect(orbitControls?.disposeCalls).toBe(0);

    rerender(
      <LatticeScene
        {...baseProps}
        dragSensitivity={2.5}
        interactionMode="orbit"
        mouseInertia={true}
      />,
    );
    expect(latestControls).toBe(orbitControls);
    expect(orbitControls?.disposeCalls).toBe(0);
  });

  test("re-enabling mouse inertia in real TrackballControls produces zero residual rotation", () => {
    // Run in a fresh Bun process so Three.js TrackballControls is unmocked.
    const script = `
      import { GlobalRegistrator } from "@happy-dom/global-registrator";
      GlobalRegistrator.register({ url: "http://127.0.0.1:5173" });
      import React from "react";
      import { render, act } from "@testing-library/react";
      import { OrthographicCamera } from "three";
      import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
      import { useCameraControls } from "./src/scene/useCameraControls";

      const camera = new OrthographicCamera(-10, 10, 10, -10, 0.01, 1000);
      camera.position.set(0, 0, 16);
      camera.up.set(0, 1, 0);
      camera.lookAt(0, 0, 0);
      const domElement = document.createElement("canvas");
      domElement.getBoundingClientRect = () => ({
        left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON() {}
      });
      domElement.setPointerCapture = () => {};
      domElement.releasePointerCapture = () => {};
      document.body.appendChild(domElement);

      let api = null;
      function Harness({ mouseInertia }) {
        api = useCameraControls({
          camera,
          domElement,
          dragSensitivity: 1,
          effectiveMouseInertia: mouseInertia,
          effectiveSafeArea: { bottom: 0, left: 0, right: 0, top: 0 },
          fitZoom: 1,
          interactionLocked: false,
          interactionMode: "trackball",
          onCancelAnimation: () => {},
          onControlsChange: () => {},
          requestFrame: () => {},
          resetCounter: 0,
          viewportHeight: 400,
          viewportWidth: 400,
        });
        return null;
      }

      const { rerender, unmount } = render(React.createElement(Harness, { mouseInertia: false }));
      const firstControls = api.controlsRef.current;
      if (!(firstControls instanceof TrackballControls)) {
        throw new Error("Expected real TrackballControls instance.");
      }

      // Simulate a drag while inertia is disabled (staticMoving = true), which
      // causes Three.js r171 TrackballControls to record non-zero _lastAngle.
      function makePointerEvent(type, x, y) {
        const event = new PointerEvent(type, {
          button: 0, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", bubbles: true
        });
        Object.defineProperties(event, {
          pageX: { value: x },
          pageY: { value: y },
        });
        return event;
      }

      domElement.dispatchEvent(makePointerEvent("pointerdown", 200, 200));
      domElement.dispatchEvent(makePointerEvent("pointermove", 280, 230));
      firstControls.update();
      domElement.dispatchEvent(makePointerEvent("pointerup", 280, 230));

      const draggedQuat = camera.quaternion.clone();
      const recordedAngle = firstControls._lastAngle;
      if (!(recordedAngle > 0)) {
        throw new Error("Expected Three.js TrackballControls to record stale _lastAngle during staticMoving drag.");
      }

      // Toggle mouse inertia back ON: controls must recreate and produce zero residual rotation.
      act(() => {
        rerender(React.createElement(Harness, { mouseInertia: true }));
      });
      const secondControls = api.controlsRef.current;
      if (secondControls === firstControls) {
        throw new Error("Expected TrackballControls to be recreated when inertia toggles.");
      }

      for (let i = 0; i < 10; i += 1) {
        secondControls.update();
      }
      const residualAngle = draggedQuat.angleTo(camera.quaternion);
      unmount();
      console.log(JSON.stringify({ recordedAngle, residualAngle }));
    `;
    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: `${import.meta.dir}/..`,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const parsed = JSON.parse(proc.stdout.toString().trim()) as {
      recordedAngle: number;
      residualAngle: number;
    };
    expect(parsed.recordedAngle).toBeGreaterThan(0);
    expect(parsed.residualAngle).toBeCloseTo(0, 10);
  });

  test("B2: toggling reducedMotion after manual rotation preserves camera orientation with zero jump, while snap-completing an active animation", () => {
    let now = 0;
    const nowSpy = spyOn(performance, "now").mockImplementation(() => now);
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const aCamera = stateWithDirectAxis(scene.cell.vectors, defaultCamera, "a");
    const baseProps = {
      cameraCommand: { camera: defaultCamera, id: 0, kind: "reset" as const },
      cameraInteractionStore: createCameraInteractionStore(),
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      mouseInertia: true,
      reducedMotion: false,
      scene,
      style: createDefaultStyle(),
    };

    try {
      const { rerender } = render(<LatticeScene {...baseProps} />);

      // Simulate manual user rotation (~90+ degrees away from stale cameraCommand.camera).
      mockCamera.position.set(0, 16, 0);
      mockCamera.up.set(1, 0, 0);
      mockCamera.lookAt(0, 0, 0);
      const manualQuaternion = mockCamera.quaternion.clone();
      const manualPosition = mockCamera.position.clone();

      // Toggle reducedMotion ON: must NOT re-apply stale cameraCommand (0 deg jump).
      rerender(<LatticeScene {...baseProps} reducedMotion={true} />);
      expect(mockCamera.quaternion.angleTo(manualQuaternion)).toBeCloseTo(0, 10);
      expectVectorClose(mockCamera.position, manualPosition);

      // Toggle reducedMotion OFF: still 0 deg jump.
      rerender(<LatticeScene {...baseProps} reducedMotion={false} />);
      expect(mockCamera.quaternion.angleTo(manualQuaternion)).toBeCloseTo(0, 10);
      expectVectorClose(mockCamera.position, manualPosition);

      // Start an active animated camera command, advance partway, then toggle reducedMotion ON:
      // only the active in-flight animation should snap-complete to its target pose.
      const animationChanges: boolean[] = [];
      rerender(
        <LatticeScene
          {...baseProps}
          cameraCommand={{ camera: aCamera, id: 1, kind: "animate" }}
          onCameraCommandAnimationActiveChange={(isActive) => {
            animationChanges.push(isActive);
          }}
          reducedMotion={false}
        />,
      );
      now = 80;
      act(() => latestFrameCallback?.());
      expect(animationChanges).toEqual([true]);

      rerender(
        <LatticeScene
          {...baseProps}
          cameraCommand={{ camera: aCamera, id: 1, kind: "animate" }}
          onCameraCommandAnimationActiveChange={(isActive) => {
            animationChanges.push(isActive);
          }}
          reducedMotion={true}
        />,
      );
      expect(animationChanges).toEqual([true, false]);
      expect(mockCamera.position.x).toBeGreaterThan(0);
      expect(Math.abs(mockCamera.position.y)).toBeLessThan(1e-8);
      expect(Math.abs(mockCamera.position.z)).toBeLessThan(1e-8);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test("B6: Reset View and Reset All during active real TrackballControls wheel inertia both land at exact viewScale === 1", () => {
    // Run in a fresh Bun process so Three.js TrackballControls is unmocked.
    const script = `
      import { GlobalRegistrator } from "@happy-dom/global-registrator";
      GlobalRegistrator.register({ url: "http://127.0.0.1:5173" });
      import React from "react";
      import { render, act } from "@testing-library/react";
      import { OrthographicCamera } from "three";
      import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
      import { mock } from "bun:test";

      const camera = new OrthographicCamera(-10, 10, 10, -10, 0.01, 1000);
      const domElement = document.createElement("canvas");
      domElement.getBoundingClientRect = () => ({
        left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {}
      });
      domElement.setPointerCapture = () => {};
      domElement.releasePointerCapture = () => {};
      document.body.appendChild(domElement);

      let frameCallback = null;
      mock.module("@react-three/fiber", () => ({
        useFrame: (cb) => { frameCallback = cb; },
        useThree: () => ({
          camera,
          gl: { domElement },
          invalidate: () => {},
          size: { width: 1000, height: 800 },
        }),
      }));

      const { PreviewCameraController } = await import("./src/scene/PreviewCameraController");
      const { createCameraInteractionStore } = await import("./src/model/cameraInteractionStore");
      const { computeSceneLayout, previewSafeAreaForViewport } = await import("./src/scene/sceneLayout");
      const { createDefaultCrystalCameraState } = await import("./src/scene/crystalCamera");
      const { computeCameraFitZoom } = await import("./src/scene/viewMath");

      const scene = {
        atoms: [{
          element: "Si", fractionalPosition: [0, 0, 0], id: "Si-0", imageOffset: [0, 0, 0],
          imageReasons: [], isPeriodicImage: false, position: [0, 0, 0], siteId: "Si-0",
          siteIndex: 0, visibilityDependencies: [], visibilityDependencyGroups: [],
        }],
        bondAlgorithm: "crystal-nn",
        bonds: [],
        bondFamilies: [],
        cell: { vectors: [[2, 0, 0], [0, 3, 0], [0, 0, 4]] },
        connectivity: "ready",
        polyhedra: [],
        summary: {
          atomCount: 1,
          cell: { a: "2", alpha: "90", b: "3", beta: "90", c: "4", gamma: "90" },
          formula: "Si",
          symmetry: { available: false, crystalSystem: null, latticeSystem: null, pointGroup: null, pointGroupSchoenflies: null, spaceGroup: null, spaceGroupNumber: null },
        },
      };
      const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
      const layout = computeSceneLayout(scene);
      const safeArea = { bottom: 0, left: 0, right: 0, top: 0 };
      const fitZoom = computeCameraFitZoom(
        layout.cameraFitBounds,
        1000,
        800,
        previewSafeAreaForViewport(safeArea, 1000),
      );
      const store = createCameraInteractionStore();

      function makeProps(commandId) {
        return {
          cameraCommand: { camera: defaultCamera, id: commandId, kind: "reset" },
          cameraInteractionStore: store,
          cameraPose: layout.cameraPose,
          cellVectors: scene.cell.vectors,
          dragSensitivity: 1,
          interactionLocked: false,
          interactionMode: "trackball",
          layout,
          mouseInertia: true,
          reducedMotion: false,
          safeArea,
        };
      }

      const { rerender, unmount } = render(React.createElement(PreviewCameraController, makeProps(0)));

      // 1. Simulate active wheel inertia, then trigger Reset View.
      domElement.dispatchEvent(new WheelEvent("wheel", { deltaY: 240, bubbles: true }));
      act(() => frameCallback?.());
      const scaleDuringInertia1 = store.getViewScaleSnapshot();

      act(() => {
        store.requestViewScale(1);
        rerender(React.createElement(PreviewCameraController, makeProps(1)));
      });
      for (let i = 0; i < 10; i += 1) {
        act(() => frameCallback?.());
      }
      const scaleAfterResetView = store.getViewScaleSnapshot();
      const cameraScaleAfterResetView = camera.zoom / fitZoom;

      // 2. Simulate active wheel inertia again, then trigger Reset All.
      domElement.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
      act(() => frameCallback?.());
      const scaleDuringInertia2 = store.getViewScaleSnapshot();

      act(() => {
        store.requestViewScale(1);
        rerender(React.createElement(PreviewCameraController, makeProps(2)));
      });
      for (let i = 0; i < 10; i += 1) {
        act(() => frameCallback?.());
      }
      const scaleAfterResetAll = store.getViewScaleSnapshot();
      const cameraScaleAfterResetAll = camera.zoom / fitZoom;

      unmount();
      console.log(JSON.stringify({
        scaleDuringInertia1,
        scaleAfterResetView,
        cameraScaleAfterResetView,
        scaleDuringInertia2,
        scaleAfterResetAll,
        cameraScaleAfterResetAll,
      }));
    `;
    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: `${import.meta.dir}/..`,
      stderr: "pipe",
      stdout: "pipe",
    });
    if (proc.exitCode !== 0) {
      throw new Error(proc.stderr.toString());
    }
    const parsed = JSON.parse(proc.stdout.toString().trim()) as {
      scaleDuringInertia1: number;
      scaleAfterResetView: number;
      cameraScaleAfterResetView: number;
      scaleDuringInertia2: number;
      scaleAfterResetAll: number;
      cameraScaleAfterResetAll: number;
    };
    expect(parsed.scaleDuringInertia1).not.toBeCloseTo(1, 2);
    expect(parsed.scaleAfterResetView).toBeCloseTo(1, 10);
    expect(parsed.cameraScaleAfterResetView).toBeCloseTo(1, 10);
    expect(parsed.scaleDuringInertia2).not.toBeCloseTo(1, 2);
    expect(parsed.scaleAfterResetAll).toBeCloseTo(1, 10);
    expect(parsed.cameraScaleAfterResetAll).toBeCloseTo(1, 10);
  });

  test("B6 residual: reset command restores DEFAULT_VIEW_SCALE even if an inertia frame overwrote the store snapshot before commit", () => {
    const scene = orthogonalScene();
    const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    const cameraInteractionStore = createCameraInteractionStore();
    const props = {
      cameraCommand: { camera: defaultCamera, id: 0, kind: "reset" as const },
      cameraInteractionStore,
      componentOpacity: createDefaultComponentOpacity(),
      interactionLocked: false,
      interactionMode: "trackball" as const,
      scene,
      style: createDefaultStyle(),
    };

    const { rerender } = render(<LatticeScene {...props} />);
    const initialZoom = mockCamera.zoom;

    // Simulate an intervening inertia frame overwriting the store snapshot before reset commits.
    cameraInteractionStore.setViewScaleSnapshot(0.945537);
    mockCamera.zoom = initialZoom * 0.945537;
    mockCamera.updateProjectionMatrix();

    rerender(
      <LatticeScene
        {...props}
        cameraCommand={{ camera: defaultCamera, id: 1, kind: "reset" }}
      />,
    );

    expect(cameraInteractionStore.getViewScaleSnapshot()).toBeCloseTo(1, 10);
    expect(mockCamera.zoom).toBeCloseTo(initialZoom, 10);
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
    bondAlgorithm: "crystal-nn",
    bonds: [],
    bondFamilies: [],
    cell: {
      vectors: [
        [2, 0, 0],
        [0, 3, 0],
        [0, 0, 4],
      ],
    },
    connectivity: "ready",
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
