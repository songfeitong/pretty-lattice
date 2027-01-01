import type { MaterialPresetId } from "../model/materialPresets";

export type LegendSwatchKind = "sphere" | "face" | "isosurface" | "line" | "arrow";
export type LegendSwatchSizing = "uniform" | "relative";
export type LegendSwatchShading = "lit" | "unlit";

export interface LegendSwatchDash {
  gap: number;
  length: number;
}

export interface LegendSwatchSpec {
  color: string;
  dash?: LegendSwatchDash | null;
  edgeColor?: string | null;
  edgeOpacity?: number;
  edgeWidthPx?: number;
  kind: LegendSwatchKind;
  lineWidth?: number;
  material?: MaterialPresetId;
  opacity?: number;
  scale?: number;
  secondaryColor?: string | null;
  shading?: LegendSwatchShading;
}

export const RELATIVE_SWATCH_SCALE_MIN = 0.65;
export const RELATIVE_SWATCH_SCALE_MAX = 1.25;
const RELATIVE_SWATCH_EXPONENT = 0.55;

type Rgb = [number, number, number];

export function computeRelativeSwatchScales(
  radii: readonly (number | null | undefined)[],
): number[] {
  const valid = radii.filter((r): r is number => typeof r === "number" && Number.isFinite(r) && r > 0);
  if (valid.length <= 1) {
    return radii.map(() => 1);
  }
  const minR = Math.min(...valid);
  const maxR = Math.max(...valid);
  if (maxR / minR <= 1.02) {
    return radii.map(() => 1);
  }

  // Use geometric mean so relative scaling stays balanced across small and large species.
  const logMean = valid.reduce((sum, r) => sum + Math.log(r), 0) / valid.length;
  const reference = Math.exp(logMean);
  return radii.map((r) => {
    if (typeof r !== "number" || !Number.isFinite(r) || r <= 0) {
      return 1;
    }
    const scaled = (r / reference) ** RELATIVE_SWATCH_EXPONENT;
    return clamp(scaled, RELATIVE_SWATCH_SCALE_MIN, RELATIVE_SWATCH_SCALE_MAX);
  });
}

export function swatchSlotWidth(swatch: LegendSwatchSpec, baseSize: number): number {
  if (swatch.kind === "line" || swatch.kind === "arrow") {
    return Math.round(baseSize * 1.35);
  }
  if (swatch.kind === "isosurface" && swatch.secondaryColor) {
    return Math.round(baseSize * 1.3);
  }
  return baseSize;
}

export function drawLegendSwatch(
  context: CanvasRenderingContext2D,
  swatch: LegendSwatchSpec,
  x: number,
  y: number,
  slotWidth: number,
  slotHeight: number,
  baseSize: number,
  backgroundColor: string | null = "#ffffff",
): void {
  const cx = x + slotWidth / 2;
  const cy = y + slotHeight / 2;
  const opacity = clamp(swatch.opacity ?? 1, 0, 1);
  const material = swatch.material ?? "modern-matte";
  const shading = swatch.shading ?? "lit";
  const scale = clamp(swatch.scale ?? 1, 0.5, 1.35);

  context.save();
  switch (swatch.kind) {
    case "sphere":
      drawSphereSwatch(context, {
        backgroundColor,
        baseSize,
        color: swatch.color,
        cx,
        cy,
        material,
        opacity,
        scale,
        shading,
      });
      break;
    case "face":
      drawFaceSwatch(context, {
        backgroundColor,
        baseSize,
        color: swatch.color,
        cx,
        cy,
        edgeColor: swatch.edgeColor ?? null,
        edgeOpacity: clamp(swatch.edgeOpacity ?? 0.92, 0, 1),
        edgeWidthPx: swatch.edgeWidthPx,
        material,
        opacity,
        scale,
        shading,
      });
      break;
    case "isosurface":
      drawIsosurfaceSwatch(context, {
        backgroundColor,
        baseSize,
        color: swatch.color,
        cx,
        cy,
        material,
        opacity,
        scale,
        secondaryColor: swatch.secondaryColor ?? null,
        shading,
        slotWidth,
      });
      break;
    case "line":
      drawLineSwatch(context, {
        backgroundColor,
        baseSize,
        color: swatch.color,
        cx,
        cy,
        dash: swatch.dash ?? null,
        lineWidth: swatch.lineWidth ?? 1,
        material,
        opacity,
        secondaryColor: swatch.secondaryColor ?? null,
        shading,
        slotWidth,
      });
      break;
    case "arrow":
      drawArrowSwatch(context, {
        backgroundColor,
        baseSize,
        color: swatch.color,
        cx,
        cy,
        material,
        opacity,
        shading,
        slotWidth,
      });
      break;
  }
  context.restore();
}

function drawSphereSwatch(
  context: CanvasRenderingContext2D,
  options: {
    backgroundColor: string | null;
    baseSize: number;
    color: string;
    cx: number;
    cy: number;
    material: MaterialPresetId;
    opacity: number;
    scale: number;
    shading: LegendSwatchShading;
  },
): void {
  const { backgroundColor, baseSize, color, cx, cy, material, opacity, scale, shading } = options;
  if (opacity <= 1e-4) {
    return;
  }
  const diameter = baseSize * scale;
  const radius = Math.max(1, diameter / 2);
  const rgb = hexToRgb(color);
  const isFlat = shading === "unlit" || material === "2d";

  context.beginPath();
  context.arc(cx, cy, radius, 0, Math.PI * 2);

  if (isFlat) {
    context.fillStyle = rgba(rgb, opacity);
    context.fill();
  } else {
    const grad = context.createRadialGradient(
      cx + radius * 0.26,
      cy - radius * 0.28,
      radius * 0.05,
      cx - radius * 0.04,
      cy + radius * 0.04,
      radius * 1.08,
    );

    if (material === "metallic") {
      grad.addColorStop(0, rgba(mixRgb(rgb, [255, 255, 255], 0.48), opacity));
      grad.addColorStop(0.32, rgba(mixRgb(rgb, [255, 255, 255], 0.14), opacity));
      grad.addColorStop(0.64, rgba(rgb, opacity));
      grad.addColorStop(0.9, rgba(shadeRgb(rgb, 0.38), opacity));
      grad.addColorStop(1, rgba(mixRgb(rgb, [255, 255, 255], 0.12), opacity));
    } else if (material === "glossy") {
      grad.addColorStop(0, rgba(mixRgb(rgb, [255, 255, 255], 0.34), opacity));
      grad.addColorStop(0.38, rgba(mixRgb(rgb, [255, 255, 255], 0.08), opacity));
      grad.addColorStop(0.72, rgba(rgb, opacity));
      grad.addColorStop(0.94, rgba(shadeRgb(rgb, 0.28), opacity));
      grad.addColorStop(1, rgba(shadeRgb(rgb, 0.2), opacity));
    } else {
      // Restrained modern-matte / classic-matte / 2.5d velvety shading.
      const lift = material === "2-5d" ? 0.24 : 0.34;
      const depth = material === "2-5d" ? 0.18 : 0.24;
      grad.addColorStop(0, rgba(mixRgb(rgb, [255, 255, 255], lift), opacity));
      grad.addColorStop(0.4, rgba(mixRgb(rgb, [255, 255, 255], lift * 0.28), opacity));
      grad.addColorStop(0.74, rgba(rgb, opacity));
      grad.addColorStop(0.95, rgba(shadeRgb(rgb, depth), opacity));
      grad.addColorStop(1, rgba(shadeRgb(rgb, depth * 0.72), opacity));
    }

    context.fillStyle = grad;
    context.fill();

    if (material === "glossy" || material === "metallic") {
      const specRadius = radius * (material === "metallic" ? 0.34 : 0.4);
      const specCx = cx + radius * 0.29;
      const specCy = cy - radius * 0.3;
      const spec = context.createRadialGradient(
        specCx,
        specCy,
        0,
        specCx,
        specCy,
        specRadius,
      );
      const peak = (material === "metallic" ? 0.64 : 0.56) * Math.max(0.35, opacity);
      spec.addColorStop(0, `rgba(255, 255, 255, ${peak.toFixed(3)})`);
      spec.addColorStop(0.45, `rgba(255, 255, 255, ${(peak * 0.26).toFixed(3)})`);
      spec.addColorStop(1, "rgba(255, 255, 255, 0)");
      context.fillStyle = spec;
      context.fill();
    }
  }

  // Adaptive hairline rim keeps near-white atoms legible on white and dark atoms on dark.
  const rim = adaptiveRimStroke(rgb, opacity, backgroundColor, isFlat);
  if (rim) {
    const strokeWidth = Math.max(0.75, diameter * 0.055);
    context.beginPath();
    context.arc(cx, cy, Math.max(0.5, radius - strokeWidth / 2), 0, Math.PI * 2);
    context.strokeStyle = rim;
    context.lineWidth = strokeWidth;
    context.stroke();
  }
}

function drawFaceSwatch(
  context: CanvasRenderingContext2D,
  options: {
    backgroundColor: string | null;
    baseSize: number;
    color: string;
    cx: number;
    cy: number;
    edgeColor: string | null;
    edgeOpacity: number;
    edgeWidthPx?: number;
    material: MaterialPresetId;
    opacity: number;
    scale: number;
    shading: LegendSwatchShading;
  },
): void {
  const {
    backgroundColor,
    baseSize,
    color,
    cx,
    cy,
    edgeColor,
    edgeOpacity,
    edgeWidthPx,
    material,
    opacity,
    scale,
    shading,
  } = options;
  const size = baseSize * scale;
  const halfW = size * 0.48;
  const halfH = size * 0.48;
  const rgb = hexToRgb(color);
  const isFlat = shading === "unlit" || material === "2d";

  // Keep very low-opacity faces (e.g. 0.16) subtly legible inside a tiny swatch,
  // while leaving opacity === 0 genuinely unfilled (preserving explicit edges if visible).
  const fillAlpha = opacity > 1e-4 ? clamp(opacity * 0.9 + 0.08, 0.16, 0.92) : 0;

  traceRoundedDiamond(context, cx, cy, halfW, halfH, size * 0.08);

  if (fillAlpha > 0) {
    if (isFlat) {
      context.fillStyle = rgba(rgb, fillAlpha);
    } else {
      const grad = context.createLinearGradient(
        cx + halfW,
        cy - halfH,
        cx - halfW,
        cy + halfH,
      );
      grad.addColorStop(0, rgba(mixRgb(rgb, [255, 255, 255], 0.34), fillAlpha));
      grad.addColorStop(0.55, rgba(rgb, fillAlpha));
      grad.addColorStop(1, rgba(shadeRgb(rgb, 0.2), fillAlpha));
      context.fillStyle = grad;
    }
    context.fill();
  }

  const hasExplicitEdge = edgeColor !== null && edgeOpacity > 1e-4;
  if (fillAlpha <= 0 && !hasExplicitEdge) {
    return;
  }

  const borderRgb = hexToRgb(edgeColor ?? color);
  const borderAlpha = edgeColor ? edgeOpacity : clamp(Math.max(opacity + 0.32, 0.58), 0, 0.92);
  if (borderAlpha <= 1e-4) {
    return;
  }
  const scaledStroke = edgeWidthPx
    ? clamp(size * 0.075 * Math.sqrt(edgeWidthPx / 2), size * 0.075, size * 0.145)
    : size * 0.095;
  const lineWidth = Math.max(1.1, scaledStroke);

  traceRoundedDiamond(
    context,
    cx,
    cy,
    Math.max(1, halfW - lineWidth * 0.45),
    Math.max(1, halfH - lineWidth * 0.45),
    size * 0.06,
  );
  context.strokeStyle = rgba(borderRgb, borderAlpha);
  context.lineWidth = lineWidth;
  context.stroke();

  if (!edgeColor) {
    const rim = adaptiveRimStroke(borderRgb, borderAlpha, backgroundColor, true);
    if (rim) {
      context.strokeStyle = rim;
      context.lineWidth = Math.max(0.75, size * 0.045);
      context.stroke();
    }
  }
}

function drawIsosurfaceSwatch(
  context: CanvasRenderingContext2D,
  options: {
    backgroundColor: string | null;
    baseSize: number;
    color: string;
    cx: number;
    cy: number;
    material: MaterialPresetId;
    opacity: number;
    scale: number;
    secondaryColor: string | null;
    shading: LegendSwatchShading;
    slotWidth: number;
  },
): void {
  const {
    backgroundColor,
    baseSize,
    color,
    cx,
    cy,
    material,
    opacity,
    scale,
    secondaryColor,
    shading,
    slotWidth,
  } = options;
  const size = baseSize * scale;

  if (secondaryColor) {
    const r = Math.max(1.5, size * 0.35);
    const offset = Math.min(r * 0.72, slotWidth * 0.24);
    drawIsosurfaceLobe(context, cx - offset, cy, r, color, opacity, material, shading, backgroundColor);
    drawIsosurfaceLobe(
      context,
      cx + offset,
      cy,
      r,
      secondaryColor,
      opacity,
      material,
      shading,
      backgroundColor,
    );
    return;
  }

  const r = Math.max(1.5, size * 0.47);
  drawIsosurfaceLobe(context, cx, cy, r, color, opacity, material, shading, backgroundColor);
}

function drawIsosurfaceLobe(
  context: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  opacity: number,
  material: MaterialPresetId,
  shading: LegendSwatchShading,
  backgroundColor: string | null,
): void {
  if (opacity <= 1e-4) {
    return;
  }
  const rgb = hexToRgb(color);
  const isFlat = shading === "unlit" || material === "2d";
  const bodyAlpha = clamp(opacity * 0.75 + 0.16, 0.24, 0.85);

  // Fresnel-inspired glass shell: airy translucent center thickening cleanly toward the rim.
  context.beginPath();
  context.arc(cx, cy, radius, 0, Math.PI * 2);

  if (isFlat) {
    context.fillStyle = rgba(rgb, bodyAlpha * 0.72);
    context.fill();
  } else {
    const shell = context.createRadialGradient(
      cx + radius * 0.14,
      cy - radius * 0.14,
      radius * 0.08,
      cx,
      cy,
      radius,
    );
    shell.addColorStop(0, rgba(mixRgb(rgb, [255, 255, 255], 0.52), bodyAlpha * 0.42));
    shell.addColorStop(0.55, rgba(mixRgb(rgb, [255, 255, 255], 0.16), bodyAlpha * 0.68));
    shell.addColorStop(0.86, rgba(rgb, clamp(bodyAlpha * 1.05, 0, 0.92)));
    shell.addColorStop(1, rgba(shadeRgb(rgb, 0.18), clamp(bodyAlpha * 1.12, 0, 0.96)));
    context.fillStyle = shell;
    context.fill();

    // Crisp restrained crescent highlight along upper-right contour matching scene lighting.
    context.save();
    context.beginPath();
    context.arc(cx, cy, Math.max(0.5, radius * 0.74), Math.PI * 1.54, Math.PI * 1.92);
    context.strokeStyle = "rgba(255, 255, 255, 0.72)";
    context.lineWidth = Math.max(1, radius * 0.18);
    context.lineCap = "round";
    context.stroke();
    context.restore();
  }

  // Tinted shell rim so the isosurface silhouette reads distinctly as a translucent membrane.
  const rimWidth = Math.max(0.95, radius * 0.13);
  context.beginPath();
  context.arc(cx, cy, Math.max(0.5, radius - rimWidth / 2), 0, Math.PI * 2);
  context.strokeStyle = rgba(shadeRgb(rgb, 0.16), clamp(bodyAlpha + 0.25, 0.55, 0.92));
  context.lineWidth = rimWidth;
  context.stroke();

  const contrastRim = adaptiveRimStroke(rgb, bodyAlpha, backgroundColor, true);
  if (contrastRim) {
    context.strokeStyle = contrastRim;
    context.lineWidth = Math.max(0.7, radius * 0.08);
    context.stroke();
  }
}

function drawLineSwatch(
  context: CanvasRenderingContext2D,
  options: {
    backgroundColor: string | null;
    baseSize: number;
    color: string;
    cx: number;
    cy: number;
    dash: LegendSwatchDash | null;
    lineWidth: number;
    material: MaterialPresetId;
    opacity: number;
    secondaryColor: string | null;
    shading: LegendSwatchShading;
    slotWidth: number;
  },
): void {
  const {
    baseSize,
    color,
    cx,
    cy,
    dash,
    lineWidth,
    material,
    opacity,
    secondaryColor,
    shading,
    slotWidth,
  } = options;
  if (opacity <= 1e-4) {
    return;
  }
  const halfLen = Math.max(baseSize * 0.45, slotWidth * 0.46);
  const x0 = cx - halfLen;
  const x1 = cx + halfLen;
  const span = x1 - x0;
  const strokeWidth = clamp(baseSize * 0.17 * lineWidth, 1.5, baseSize * 0.34);
  const rgb = hexToRgb(color);
  const isCylinder = !dash && shading === "lit" && material !== "2d";

  context.lineCap = "round";

  if (dash && dash.length > 0 && dash.gap > 0) {
    const ratio = clamp(dash.length / (dash.length + dash.gap), 0.25, 0.72);
    // Round caps extend each dash by strokeWidth/2 on both ends, so gapPx must
    // exceed strokeWidth to guarantee an open visible gap.
    const usableSpan = Math.max(strokeWidth * 4, span - strokeWidth);
    const minGapPx = strokeWidth * 1.45;
    let cycle = usableSpan / (2 + ratio);
    let gapPx = Math.max(minGapPx, cycle * (1 - ratio));
    let dashPx = Math.max(strokeWidth * 0.5, cycle - gapPx);
    if (2 * cycle + dashPx > usableSpan) {
      cycle = (usableSpan + gapPx) / 3;
      dashPx = Math.max(strokeWidth * 0.45, cycle - gapPx);
    }
    context.beginPath();
    context.setLineDash([dashPx, gapPx]);
    context.moveTo(x0 + strokeWidth * 0.5, cy);
    context.lineTo(x1 - strokeWidth * 0.5, cy);
    if (secondaryColor) {
      const grad = context.createLinearGradient(x0, cy, x1, cy);
      grad.addColorStop(0, rgba(rgb, opacity));
      grad.addColorStop(0.49, rgba(rgb, opacity));
      grad.addColorStop(0.51, rgba(hexToRgb(secondaryColor), opacity));
      grad.addColorStop(1, rgba(hexToRgb(secondaryColor), opacity));
      context.strokeStyle = grad;
    } else {
      context.strokeStyle = rgba(rgb, opacity);
    }
    context.lineWidth = strokeWidth;
    context.stroke();
    context.setLineDash([]);
    return;
  }

  if (isCylinder) {
    const radius = strokeWidth / 2;
    const left = x0;
    const width = span;
    tracePill(context, left, cy - radius, width, strokeWidth);
    if (secondaryColor) {
      const gradX = context.createLinearGradient(left, cy, left + width, cy);
      gradX.addColorStop(0, rgba(rgb, opacity));
      gradX.addColorStop(0.49, rgba(rgb, opacity));
      gradX.addColorStop(0.51, rgba(hexToRgb(secondaryColor), opacity));
      gradX.addColorStop(1, rgba(hexToRgb(secondaryColor), opacity));
      context.fillStyle = gradX;
      context.fill();
    } else {
      context.fillStyle = rgba(rgb, opacity);
      context.fill();
    }
    const shine = context.createLinearGradient(cx, cy - radius, cx, cy + radius);
    shine.addColorStop(0, "rgba(255, 255, 255, 0.32)");
    shine.addColorStop(0.35, "rgba(255, 255, 255, 0.08)");
    shine.addColorStop(0.7, "rgba(0, 0, 0, 0)");
    shine.addColorStop(1, "rgba(0, 0, 0, 0.22)");
    context.fillStyle = shine;
    context.fill();
    return;
  }

  context.beginPath();
  context.moveTo(x0 + strokeWidth * 0.5, cy);
  context.lineTo(x1 - strokeWidth * 0.5, cy);
  if (secondaryColor) {
    const grad = context.createLinearGradient(x0, cy, x1, cy);
    grad.addColorStop(0, rgba(rgb, opacity));
    grad.addColorStop(0.49, rgba(rgb, opacity));
    grad.addColorStop(0.51, rgba(hexToRgb(secondaryColor), opacity));
    grad.addColorStop(1, rgba(hexToRgb(secondaryColor), opacity));
    context.strokeStyle = grad;
  } else {
    context.strokeStyle = rgba(rgb, opacity);
  }
  context.lineWidth = strokeWidth;
  context.stroke();
}

function drawArrowSwatch(
  context: CanvasRenderingContext2D,
  options: {
    backgroundColor: string | null;
    baseSize: number;
    color: string;
    cx: number;
    cy: number;
    material: MaterialPresetId;
    opacity: number;
    shading: LegendSwatchShading;
    slotWidth: number;
  },
): void {
  const { baseSize, color, cx, cy, material, opacity, shading, slotWidth } = options;
  if (opacity <= 1e-4) {
    return;
  }
  const halfLen = Math.max(baseSize * 0.45, slotWidth * 0.46);
  const x0 = cx - halfLen;
  const xTip = cx + halfLen;
  const headLen = Math.max(baseSize * 0.38, halfLen * 0.72);
  const headHalfH = baseSize * 0.28;
  const shaftHalfH = clamp(baseSize * 0.085, 0.9, baseSize * 0.14);
  const xHeadBase = xTip - headLen;
  const rgb = hexToRgb(color);
  const isLit = shading === "lit" && material !== "2d";

  context.beginPath();
  context.moveTo(x0, cy - shaftHalfH);
  context.lineTo(xHeadBase, cy - shaftHalfH);
  context.lineTo(xHeadBase, cy - headHalfH);
  context.lineTo(xTip, cy);
  context.lineTo(xHeadBase, cy + headHalfH);
  context.lineTo(xHeadBase, cy + shaftHalfH);
  context.lineTo(x0, cy + shaftHalfH);
  context.closePath();

  if (isLit) {
    const grad = context.createLinearGradient(cx, cy - headHalfH, cx, cy + headHalfH);
    grad.addColorStop(0, rgba(mixRgb(rgb, [255, 255, 255], 0.26), opacity));
    grad.addColorStop(0.5, rgba(rgb, opacity));
    grad.addColorStop(1, rgba(shadeRgb(rgb, 0.22), opacity));
    context.fillStyle = grad;
  } else {
    context.fillStyle = rgba(rgb, opacity);
  }
  context.fill();

  const bgRgb = hexToRgb(options.backgroundColor ?? "#ffffff");
  const bgLum = relativeLuminance(bgRgb);
  if (Math.abs(relativeLuminance(rgb) - bgLum) < 0.16) {
    context.strokeStyle =
      bgLum >= 0.5 ? "rgba(15, 23, 42, 0.22)" : "rgba(255, 255, 255, 0.26)";
    context.lineWidth = Math.max(0.75, baseSize * 0.045);
    context.stroke();
  }
}

function traceRoundedDiamond(
  context: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  cornerRadius: number,
): void {
  const vertices: [number, number][] = [
    [cx, cy - halfH],
    [cx + halfW, cy],
    [cx, cy + halfH],
    [cx - halfW, cy],
  ];
  const r = Math.min(cornerRadius, halfW * 0.35, halfH * 0.35);
  context.beginPath();
  for (let i = 0; i < vertices.length; i++) {
    const prev = vertices[(i + vertices.length - 1) % vertices.length]!;
    const curr = vertices[i]!;
    const next = vertices[(i + 1) % vertices.length]!;
    const toPrevX = prev[0] - curr[0];
    const toPrevY = prev[1] - curr[1];
    const toNextX = next[0] - curr[0];
    const toNextY = next[1] - curr[1];
    const lenPrev = Math.hypot(toPrevX, toPrevY) || 1;
    const lenNext = Math.hypot(toNextX, toNextY) || 1;
    const startX = curr[0] + (toPrevX / lenPrev) * r;
    const startY = curr[1] + (toPrevY / lenPrev) * r;
    const endX = curr[0] + (toNextX / lenNext) * r;
    const endY = curr[1] + (toNextY / lenNext) * r;
    if (i === 0) {
      context.moveTo(startX, startY);
    } else {
      context.lineTo(startX, startY);
    }
    if (typeof context.quadraticCurveTo === "function") {
      context.quadraticCurveTo(curr[0], curr[1], endX, endY);
    } else {
      context.lineTo(curr[0], curr[1]);
      context.lineTo(endX, endY);
    }
  }
  context.closePath();
}

function tracePill(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const r = Math.min(height / 2, width / 2);
  context.beginPath();
  context.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5);
  context.arc(x + width - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  context.closePath();
}

function adaptiveRimStroke(
  rgb: Rgb,
  opacity: number,
  backgroundColor: string | null,
  isFlat: boolean,
): string | null {
  const bgRgb = hexToRgb(backgroundColor ?? "#ffffff");
  const bgLum = relativeLuminance(bgRgb);
  // Effective perimeter color against background for contrast estimation.
  const effectiveRgb: Rgb = [
    rgb[0] * opacity + bgRgb[0] * (1 - opacity),
    rgb[1] * opacity + bgRgb[1] * (1 - opacity),
    rgb[2] * opacity + bgRgb[2] * (1 - opacity),
  ];
  const lumDelta = Math.abs(relativeLuminance(effectiveRgb) - bgLum);
  const proximity = clamp((0.26 - lumDelta) / 0.26, 0, 1);

  if (bgLum >= 0.5) {
    const baseAlpha = isFlat ? 0.04 : 0.07;
    const alpha = baseAlpha + proximity * 0.2;
    return `rgba(15, 23, 42, ${alpha.toFixed(3)})`;
  }
  const baseAlpha = isFlat ? 0.06 : 0.08;
  const alpha = baseAlpha + proximity * 0.22;
  return `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
}

export function hexToRgb(hex: string): Rgb {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) {
    return [128, 128, 128];
  }
  const value = match[1]!;
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

export function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function shadeRgb(rgb: Rgb, amount: number): Rgb {
  // Nonlinear darkening preserves hue richness instead of muddying warm tones to olive/gray.
  const k = clamp(amount, 0, 1);
  return [
    Math.round(rgb[0] * (1 - k * 0.78)),
    Math.round(rgb[1] * (1 - k * 0.82)),
    Math.round(rgb[2] * (1 - k * 0.74)),
  ];
}

function rgba([r, g, b]: Rgb, alpha: number): string {
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(4)})`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
