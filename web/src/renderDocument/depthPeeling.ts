import {
  ACESFilmicToneMapping, Color, CustomBlending, DepthTexture, NearestFilter, NoBlending,
  OneFactor, OneMinusDstAlphaFactor, ShaderMaterial, SRGBColorSpace, UnsignedIntType,
  WebGLRenderTarget, type Camera, type Group, type Material, type Scene, type WebGLRenderer,
} from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

export const PEEL_LAYERS = 8;

// Query results only become available after yielding to the browser. This
// avoids reading up to 256 MiB of RGBA data for a single yes/no answer.
async function samplesPassed(context: WebGL2RenderingContext, query: WebGLQuery): Promise<boolean> {
  try {
    while (!context.getQueryParameter(query, context.QUERY_RESULT_AVAILABLE)) {
      if (context.isContextLost()) return false;
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    return context.getQueryParameter(query, context.QUERY_RESULT);
  } finally {
    context.deleteQuery(query);
  }
}

function depthTarget(width: number, height: number) {
  return new WebGLRenderTarget(width, height, {
    depthTexture: new DepthTexture(width, height, UnsignedIntType),
    minFilter: NearestFilter, magFilter: NearestFilter, samples: 0,
  });
}

const peelTest = `
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  const float eps = 2.0 / 16777215.0; // Two steps of a DEPTH_COMPONENT24 texture.
  if (gl_FragCoord.z >= texelFetch(opaqueDepth, pixel, 0).r - eps) discard;
  if (hasPrevious && gl_FragCoord.z <= texelFetch(previousDepth, pixel, 0).r + eps) discard;
`;

const screen = {
  vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
  depthTest: false, depthWrite: false, toneMapped: false,
};

export function createDepthPeeling(width: number, height: number) {
  const opaque = depthTarget(width, height);
  const layers = [depthTarget(width, height), depthTarget(width, height)] as const;
  const accum = new WebGLRenderTarget(width, height, { depthBuffer: false });
  const uniforms = {
    opaqueDepth: { value: opaque.depthTexture },
    previousDepth: { value: null as DepthTexture | null },
    hasPrevious: { value: false },
  };

  function prepare(material: Material, peel: boolean) {
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    // r171 defines OPAQUE for NormalBlending and forces alpha to 1. NoBlending
    // keeps material.opacity * map.a intact for straight-alpha layer storage.
    if (peel) material.blending = NoBlending;
    // On grazing triangles ANGLE/Metal's fixed-function depth can differ from
    // gl_FragCoord.z enough to peel the same pixel repeatedly. Store the value
    // we compare, except on legacy shells that rely on hardware polygon offset.
    const writeDepth = peel && !material.polygonOffset;
    material.customProgramCacheKey = () => `${key}:document:${peel}:${material.toneMapped}:${writeDepth}`;
    material.onBeforeCompile = (shader, gl) => {
      compile.call(material, shader, gl);
      // Three r171 skips canvas tone mapping and sRGB encoding on render targets.
      // Store display values directly in RGBA8 so blending matches the canvas.
      if (material.toneMapped && gl.toneMapping === ACESFilmicToneMapping) {
        shader.fragmentShader = "#include <tonemapping_pars_fragment>\n" +
          shader.fragmentShader.replace("#include <tonemapping_fragment>",
            "gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);");
      }
      if (gl.outputColorSpace === SRGBColorSpace) {
        shader.fragmentShader = shader.fragmentShader.replace("#include <colorspace_fragment>",
          "gl_FragColor = sRGBTransferOETF(gl_FragColor);");
      }
      if (peel) {
        Object.assign(shader.uniforms, uniforms);
        shader.fragmentShader = `
          uniform highp sampler2D opaqueDepth;
          uniform highp sampler2D previousDepth;
          uniform bool hasPrevious;
        ` + shader.fragmentShader.replace("#include <clipping_planes_fragment>",
          "#include <clipping_planes_fragment>\n" + peelTest + (writeDepth ? "gl_FragDepth = gl_FragCoord.z;\n" : ""));
      }
    };
  }

  const under = new ShaderMaterial({
    ...screen,
    uniforms: { layer: { value: layers[0].texture } },
    blending: CustomBlending, blendSrc: OneMinusDstAlphaFactor, blendDst: OneFactor,
    fragmentShader: `
      uniform sampler2D layer;
      void main() {
        vec4 c = texelFetch(layer, ivec2(gl_FragCoord.xy), 0);
        gl_FragColor = vec4(c.rgb * c.a, c.a);
      }`,
  });
  const over = new ShaderMaterial({
    ...screen,
    uniforms: {
      foreground: { value: accum.texture }, base: { value: opaque.texture },
      premultiplied: { value: true },
    },
    blending: NoBlending,
    fragmentShader: `
      uniform sampler2D foreground, base;
      uniform bool premultiplied;
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec4 front = texelFetch(foreground, pixel, 0);
        vec4 c = front + (1.0 - front.a) * texelFetch(base, pixel, 0);
        if (!premultiplied) c.rgb = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
        gl_FragColor = c;
      }`,
  });
  const quad = new FullScreenQuad(under);

  function render(
    gl: WebGLRenderer, scene: Scene, camera: Camera, solid: Group, translucent: Group,
    checkOverflow: boolean,
  ) {
    const { background, fog } = scene;
    const { autoClear } = gl;
    const color = gl.getClearColor(new Color());
    const alpha = gl.getClearAlpha();
    try {
      gl.autoClear = true;
      if (gl.outputColorSpace === SRGBColorSpace) {
        if (background instanceof Color) scene.background = background.clone().convertLinearToSRGB();
        if (fog) {
          scene.fog = fog.clone();
          scene.fog.color.convertLinearToSRGB();
        }
      }
      translucent.visible = false;
      gl.setRenderTarget(opaque);
      gl.render(scene, camera);

      scene.background = null;
      solid.visible = false;
      translucent.visible = true;
      gl.setClearColor(0, 0);
      quad.material = under;
      function peel(k: number) {
        const layer = layers[k % 2]!;
        uniforms.hasPrevious.value = k > 0;
        uniforms.previousDepth.value = k ? layers[(k - 1) % 2]!.depthTexture : null;
        gl.autoClear = true;
        gl.setRenderTarget(layer);
        gl.render(scene, camera);
        return layer;
      }

      for (let k = 0; k < PEEL_LAYERS; k++) {
        const layer = peel(k);
        gl.autoClear = k === 0;
        gl.setRenderTarget(accum);
        under.uniforms.layer!.value = layer.texture;
        quad.render(gl);
      }

      let overflow: Promise<boolean> | undefined;
      if (checkOverflow) {
        const context = gl.getContext() as WebGL2RenderingContext;
        const query = context.createQuery();
        if (!query) throw new Error("Could not allocate transparency occlusion query.");
        context.beginQuery(context.ANY_SAMPLES_PASSED, query);
        try {
          peel(PEEL_LAYERS);
        } finally {
          context.endQuery(context.ANY_SAMPLES_PASSED);
          context.flush();
          overflow = samplesPassed(context, query);
        }
        gl.autoClear = false;
      }

      // WebGL's default premultiplied canvas is unpremultiplied by the browser.
      over.uniforms.premultiplied!.value = gl.getContext().getContextAttributes()?.premultipliedAlpha ?? true;
      gl.setRenderTarget(null);
      quad.material = over;
      quad.render(gl);
      return overflow;
    } finally {
      gl.setRenderTarget(null);
      gl.autoClear = autoClear;
      gl.setClearColor(color, alpha);
      scene.background = background;
      scene.fog = fog;
      solid.visible = translucent.visible = true;
    }
  }

  function dispose() {
    for (const target of [opaque, ...layers, accum]) target.dispose();
    quad.dispose();
    under.dispose();
    over.dispose();
  }
  return { prepare, render, dispose };
}
