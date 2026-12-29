import { Eye, EyeOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { clampAtomOpacity } from "../../model";
import { TOOL_ICON_BUTTON_CLASS } from "../surface";
import {
  CompactNumberCell,
  parseFiniteNumber,
  parsePositiveNumber,
} from "./CompactNumberInput";

const RADIUS_STEP = 0.01;
const OPACITY_STEP = 1;

export const OBJECT_CONTROL_GRID_CLASS =
  "grid grid-cols-[minmax(0,1fr)_2.75rem_2.75rem_1.5rem] items-center gap-2";

export function ObjectRadiusCell({
  ariaLabel,
  clampValue,
  onCommit,
  value,
}: {
  ariaLabel: string;
  clampValue: (value: number) => number;
  onCommit: (value: number) => void;
  value: number;
}) {
  return (
    <CompactNumberCell
      ariaLabel={ariaLabel}
      clampValue={clampValue}
      className="w-[42px] justify-self-center px-1.5"
      formatValue={formatRadiusValue}
      inputMode="decimal"
      parseValue={parsePositiveNumber}
      step={RADIUS_STEP}
      value={value}
      onCommit={onCommit}
    />
  );
}

export function ObjectOpacityCell({
  ariaLabel,
  onCommit,
  value,
}: {
  ariaLabel: string;
  onCommit: (value: number) => void;
  value: number;
}) {
  return (
    <CompactNumberCell
      ariaLabel={ariaLabel}
      clampValue={clampRoundedOpacity}
      className="w-9 justify-self-center px-1.5"
      formatValue={formatOpacityValue}
      inputMode="numeric"
      parseValue={parseFiniteNumber}
      step={OPACITY_STEP}
      value={value}
      onCommit={onCommit}
    />
  );
}

export function ObjectVisibilityButton({
  ariaLabel,
  onToggle,
  visible,
}: {
  ariaLabel: string;
  onToggle: () => void;
  visible: boolean;
}) {
  const Icon = visible ? Eye : EyeOff;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={ariaLabel}
      aria-pressed={visible}
      className={cn(
        TOOL_ICON_BUTTON_CLASS,
        "size-6 rounded-[8px] [&_svg]:size-3.5",
        visible ? "text-foreground" : "text-muted-foreground/55",
      )}
      onClick={onToggle}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}

function formatRadiusValue(value: number): string {
  return value.toFixed(2);
}

function clampRoundedOpacity(value: number): number {
  return Math.round(clampAtomOpacity(value));
}

function formatOpacityValue(value: number): string {
  return String(clampRoundedOpacity(value));
}
