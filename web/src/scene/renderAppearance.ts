import type { MaterialPresetId } from "../model/materialPresets";

export const PREVIEW_AMBIENT_LIGHT_INTENSITY = 0.68;
export const PREVIEW_HEADLIGHT_INTENSITY = 1.78;

export function lambertLegendSwatchBackground(
  color: string,
  materialPreset: MaterialPresetId = "modern-matte",
): string {
  if (materialPreset === "2d") {
    return color;
  }
  if (materialPreset === "glossy" || materialPreset === "metallic") {
    const highlight =
      materialPreset === "metallic"
        ? "radial-gradient(circle at 66% 30%, rgba(255, 255, 255, 0.62) 0%, rgba(255, 255, 255, 0.16) 24%, rgba(255, 255, 255, 0) 44%)"
        : "radial-gradient(circle at 66% 30%, rgba(255, 255, 255, 0.56) 0%, rgba(255, 255, 255, 0.14) 26%, rgba(255, 255, 255, 0) 48%)";
    const depth =
      materialPreset === "metallic"
        ? "radial-gradient(circle at 64% 34%, rgba(255, 255, 255, 0.24) 0%, rgba(0, 0, 0, 0) 56%, rgba(0, 0, 0, 0.30) 92%, rgba(255, 255, 255, 0.10) 100%)"
        : "radial-gradient(circle at 64% 34%, rgba(255, 255, 255, 0.20) 0%, rgba(0, 0, 0, 0) 62%, rgba(0, 0, 0, 0.22) 100%)";
    return `${highlight}, ${depth}, ${color}`;
  }
  const lift = materialPreset === "2-5d" ? 0.28 : 0.38;
  const shadow = materialPreset === "2-5d" ? 0.13 : 0.18;
  return `radial-gradient(circle at 65% 32%, rgba(255, 255, 255, ${lift}) 0%, rgba(255, 255, 255, 0.08) 38%, rgba(0, 0, 0, 0) 64%, rgba(0, 0, 0, ${shadow}) 100%), ${color}`;
}
