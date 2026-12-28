import { useCallback, useEffect, useRef, useState } from "react";

import {
  TOOL_ICON_BUTTON_FEEDBACK_ANIMATION_MS,
  type ToolButtonFeedbackPhase,
} from "./commonPanel/controlFeedback";

export function useResetFeedbackPhase(
  durationMs = TOOL_ICON_BUTTON_FEEDBACK_ANIMATION_MS,
): {
  phase: ToolButtonFeedbackPhase;
  trigger: () => void;
} {
  const [phase, setPhase] = useState<ToolButtonFeedbackPhase>(null);
  const tickRef = useRef(0);
  const timeoutRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
      }
    },
    [],
  );

  const trigger = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
    }

    tickRef.current += 1;
    setPhase(tickRef.current % 2 === 0 ? "b" : "a");
    timeoutRef.current = window.setTimeout(() => {
      setPhase(null);
      timeoutRef.current = null;
    }, durationMs);
  }, [durationMs]);

  return { phase, trigger };
}
