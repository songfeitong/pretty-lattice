import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "bun:test";

import { useResetFeedbackPhase } from "../src/app/controls/useResetFeedbackPhase";

describe("useResetFeedbackPhase", () => {
  test("alternates phases on rapid triggers and resets after the timeout", async () => {
    const { result } = renderHook(() => useResetFeedbackPhase(25));

    expect(result.current.phase).toBeNull();

    act(() => {
      result.current.trigger();
    });
    expect(result.current.phase).toBe("a");

    act(() => {
      result.current.trigger();
    });
    expect(result.current.phase).toBe("b");

    act(() => {
      result.current.trigger();
    });
    expect(result.current.phase).toBe("a");

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 45));
    });
    expect(result.current.phase).toBeNull();
  });

  test("cancels pending reset timer on unmount", () => {
    const scheduledIds: number[] = [];
    const clearedIds: number[] = [];
    const originalSetTimeout = window.setTimeout;
    const originalClearTimeout = window.clearTimeout;
    let nextId = 100;

    window.setTimeout = ((callback: TimerHandler) => {
      const id = nextId++;
      scheduledIds.push(id);
      void callback;
      return id;
    }) as unknown as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      if (typeof id === "number") {
        clearedIds.push(id);
      }
    }) as typeof window.clearTimeout;

    try {
      const { result, unmount } = renderHook(() => useResetFeedbackPhase(150));

      act(() => {
        result.current.trigger();
      });
      expect(scheduledIds).toEqual([100]);

      act(() => {
        result.current.trigger();
      });
      expect(clearedIds).toEqual([100]);
      expect(scheduledIds).toEqual([100, 101]);

      unmount();
      expect(clearedIds).toEqual([100, 101]);
    } finally {
      window.setTimeout = originalSetTimeout;
      window.clearTimeout = originalClearTimeout;
    }
  });
});
