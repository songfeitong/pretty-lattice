import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { TOOL_ICON_BUTTON_CLASS } from "./surface";

export function InspectorCardAction({
  icon,
  label,
  onClick,
  tooltip,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  tooltip?: string;
}) {
  return (
    <TooltipProvider delayDuration={500}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            className={cn(
              TOOL_ICON_BUTTON_CLASS,
              "size-6 rounded-[9px] [&_svg]:size-3.25",
            )}
            onClick={onClick}
          >
            {icon}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{tooltip ?? label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
