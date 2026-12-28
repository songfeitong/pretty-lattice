import { describe, expect, test } from "bun:test";

describe("OrientationGizmo cached screen rect refresh (S4)", () => {
  test("refreshes cached screen rect on pointerdown and rAF-throttled pointermove after pure CSS translation", () => {
    // Run in a fresh Bun process so OrientationGizmo is unmocked (App.test.tsx mocks it).
    const script = `
      import { GlobalRegistrator } from "@happy-dom/global-registrator";
      GlobalRegistrator.register({ url: "http://127.0.0.1:5173" });
      import { mock } from "bun:test";
      import React from "react";
      import { render, act } from "@testing-library/react";
      import { Quaternion } from "three";

      mock.module("@react-three/fiber", () => ({
        Canvas: () => React.createElement("div", { "data-testid": "gizmo-canvas" }),
        useFrame: () => {},
        useThree: () => ({ camera: {}, invalidate: () => {}, size: { height: 240, width: 240 } }),
      }));

      const { OrientationGizmo } = await import("./src/scene/OrientationGizmo");

      let currentRect = {
        left: 100, top: 50, width: 240, height: 240, right: 340, bottom: 290, x: 100, y: 50, toJSON() {},
      };
      const queuedFrames = [];
      window.requestAnimationFrame = (cb) => {
        queuedFrames.push(cb);
        return queuedFrames.length;
      };
      window.cancelAnimationFrame = () => {};

      const clickedAxes = [];
      const orientationRef = { current: new Quaternion() };
      const { container, unmount } = render(
        React.createElement(OrientationGizmo, {
          cameraOrientationRef: orientationRef,
          cellVectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
          onAxisClick: (axis) => clickedAxes.push(axis),
        }),
      );

      const visualDiv = container.firstElementChild.firstElementChild;
      visualDiv.getBoundingClientRect = () => currentRect;

      // Prime initial rect cache at left=100, top=50.
      document.dispatchEvent(new PointerEvent("pointermove", { clientX: 220, clientY: 170 }));
      act(() => {
        while (queuedFrames.length > 0) queuedFrames.shift()(16);
      });
      const initialCursor = document.body.style.cursor;

      // Pure CSS/layout shift by +300px in X (same width & height, no resize/scroll event).
      currentRect = {
        left: 400, top: 50, width: 240, height: 240, right: 640, bottom: 290, x: 400, y: 50, toJSON() {},
      };

      // Move pointer onto the +a axis at the NEW shifted position (center is 520, 170; +a shaft is around x=575, y=170).
      document.dispatchEvent(new PointerEvent("pointermove", { clientX: 575, clientY: 170 }));
      // Before rAF fires, cached rect is still at left=100 so pointermove did not see hit yet,
      // and it queued an rAF refresh.
      const queuedAfterMove = queuedFrames.length;
      act(() => {
        while (queuedFrames.length > 0) queuedFrames.shift()(32);
      });
      const cursorAfterRaf = document.body.style.cursor;

      // Shift again by +200px in Y (center now 520, 370; +a shaft around x=575, y=370)
      // and click IMMEDIATELY without waiting for any rAF or pointermove.
      currentRect = {
        left: 400, top: 250, width: 240, height: 240, right: 640, bottom: 490, x: 400, y: 250, toJSON() {},
      };
      act(() => {
        document.dispatchEvent(new PointerEvent("pointerdown", { clientX: 575, clientY: 370 }));
      });

      unmount();
      console.log(JSON.stringify({
        initialCursor,
        queuedAfterMove,
        cursorAfterRaf,
        clickedAxes,
      }));
    `;

    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: `${import.meta.dir}/..`,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const result = JSON.parse(proc.stdout.toString().trim()) as {
      clickedAxes: string[];
      cursorAfterRaf: string;
      initialCursor: string;
      queuedAfterMove: number;
    };
    expect(result.initialCursor).toBe("pointer");
    expect(result.queuedAfterMove).toBe(1);
    expect(result.cursorAfterRaf).toBe("pointer");
    expect(result.clickedAxes).toEqual(["a"]);
  });
});
