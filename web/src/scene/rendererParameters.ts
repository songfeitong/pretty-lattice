export const INTERACTIVE_RENDERER_PARAMETERS = {
  alpha: true,
  antialias: true,
  preserveDrawingBuffer: false,
} as const;

export const EXPORT_RENDERER_PARAMETERS = {
  alpha: true,
  // Offscreen exports rely on supersampling (SSAA) and non-MSAA depth-peeling
  // targets; default-framebuffer MSAA on reused WebGL2 contexts drops draw
  // calls under NVIDIA ANGLE GL-EGL.
  antialias: false,
  preserveDrawingBuffer: true,
} as const;
