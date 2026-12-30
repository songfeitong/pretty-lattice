import { Copy, EyeOff, SquareMousePointer, X } from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

import {
  atomInspectorCopyText,
  atomSiteIndex,
  formatAtomCoordinateForDisplay,
  formatCellOffset,
  type InspectedAtomInfo,
} from "./atomInspector";
import {
  resolveAtomAppearance,
  type StyleState,
} from "../model";
import type { ElementColorOverrides } from "../model/colorSchemes";
import { InspectorCardAction } from "./InspectorCardAction";
import { GLASS_SURFACE_CLASS } from "./surface";

export function AtomInspectorCard({
  colorScheme,
  colorOverrides,
  info,
  isInspectorOpen,
  onClose,
  onHide,
  onLocateInObjects,
  style,
}: {
  colorScheme: StyleState["colorScheme"];
  colorOverrides?: ElementColorOverrides;
  info: InspectedAtomInfo;
  isInspectorOpen: boolean;
  onClose: () => void;
  onHide: (atomId: string) => void;
  onLocateInObjects?: (atomId: string) => void;
  style: StyleState;
}) {
  const { t } = useTranslation();
  const { atom, canonicalAtom } = info;
  const atomColor = resolveAtomAppearance({
    atom: canonicalAtom,
    colorOverrides,
    colorScheme,
    style,
  }).color;
  const handleCopy = useCallback(() => {
    void navigator.clipboard?.writeText(atomInspectorCopyText(info));
  }, [info]);

  return (
    <aside
      aria-label={t("atomInspector.selectedAtom")}
      className={cn(
        "absolute right-16 top-4 z-30 w-[300px] rounded-xl border px-3 py-2.5 font-mono text-xs shadow-xl shadow-foreground/10",
        "transition-[right] duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduced:transition-none",
        "max-[760px]:right-4 max-[760px]:top-14 max-[760px]:w-[calc(100vw-2rem)]",
        isInspectorOpen ? "min-[761px]:right-[388px]" : null,
        GLASS_SURFACE_CLASS,
      )}
    >
      <div className="grid h-7 grid-cols-[1.5rem_0.875rem_minmax(7rem,1fr)_1.5rem_1.5rem_1.5rem] items-center gap-2">
        <InspectorCardAction
          label={t("actions.closeAtomInfo")}
          onClick={onClose}
          icon={<X aria-hidden="true" />}
        />
        <span
          aria-hidden="true"
          className="size-3.5 shrink-0 rounded-full border border-foreground/10 shadow-sm"
          style={{ backgroundColor: atomColor }}
        />
        <span className="min-w-0 whitespace-nowrap text-[0.78rem] font-semibold text-foreground">
          {canonicalAtom.element}:{atomSiteIndex(canonicalAtom)}
        </span>

        <InspectorCardAction
          label={t("actions.hideAtom")}
          onClick={() => onHide(canonicalAtom.siteId)}
          icon={<EyeOff aria-hidden="true" />}
          tooltip={t("actions.hideAtomShortcut")}
        />
        <InspectorCardAction
          label={t("actions.copyAtomInfo")}
          onClick={handleCopy}
          icon={<Copy aria-hidden="true" />}
        />
        <InspectorCardAction
          label={t("actions.locateAtomInObjects")}
          onClick={() => onLocateInObjects?.(atom.id)}
          icon={<SquareMousePointer aria-hidden="true" />}
        />
      </div>

      <dl className="mt-2 grid grid-cols-[5.8rem_minmax(0,1fr)] gap-x-2 gap-y-1 tabular-nums">
        <dt className="whitespace-nowrap text-muted-foreground">{t("atomInspector.fractional")}</dt>
        <dd className="truncate text-right text-foreground">
          {formatAtomCoordinateForDisplay(atom.fractionalPosition)}
        </dd>
        <dt className="whitespace-nowrap text-muted-foreground">{t("atomInspector.cartesian")}</dt>
        <dd className="truncate text-right text-foreground">
          {formatAtomCoordinateForDisplay(atom.position)}
        </dd>
        <dt className="whitespace-nowrap text-muted-foreground">{t("atomInspector.cellOffset")}</dt>
        <dd className="truncate text-right text-foreground">
          {formatCellOffset(atom.imageOffset)}
        </dd>
      </dl>
    </aside>
  );
}
