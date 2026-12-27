import {
  DEFAULT_STUDIO_ADJUSTMENTS,
  clampStudioAdjustments,
  computeStudioExportCropRect,
  isNeutralStudioAdjustments,
  type StudioAdjustments,
  type StudioCropPresetId,
} from "./darkroomStudio";
import type { HeatmapMode } from "./types";

export interface WebGLRenderOptions {
  lutEnabled: boolean;
  split: number;
  heatmapMode: HeatmapMode;
  dither: boolean;
  oledBlack: boolean;
  studio?: StudioAdjustments;
}

export interface WebGLContextOptions {
  preserveDrawingBuffer?: boolean;
}

export interface Export8BitOptions {
  dither: boolean;
  oledBlack: boolean;
  studio?: StudioAdjustments;
}

export interface StudioExportOptions {
  studio: StudioAdjustments;
  dither: boolean;
  oledBlack: boolean;
  cropPreset: StudioCropPresetId;
  format: "png" | "jpeg";
  quality?: number;
}

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

in vec2 a_pos;
out vec2 v_uv;

void main() {
  // Fullscreen clip-space quad [-1, 1] -> UV [0, 1] with top-left (0, 0) matching UNPACK_FLIP_Y=false
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;

uniform sampler2D u_image;
uniform sampler3D u_lut;
uniform float u_lutSize;
uniform float u_lutEnabled;
uniform float u_hasLut;
uniform float u_split;
uniform int u_heatmapMode;
uniform float u_dither;
uniform float u_oledBlack;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_dim;
uniform float u_vignette;
uniform float u_grain;

in vec2 v_uv;
out vec4 outColor;

float interleavedGradientNoise(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  vec4 src = texture(u_image, v_uv);
  vec3 color = clamp(src.rgb, 0.0, 1.0);

  bool onAfterSide = (u_split <= 0.001) || (v_uv.x >= u_split);

  if (u_lutEnabled > 0.5 && u_hasLut > 0.5 && onAfterSide) {
    // Exact half-texel inset so 0.0 -> texel 0 center and 1.0 -> texel G-1 center with zero edge drift
    vec3 lutCoord = (color * (u_lutSize - 1.0) + 0.5) / u_lutSize;
    color = clamp(texture(u_lut, lutCoord).rgb, 0.0, 1.0);
  }

  if (onAfterSide) {
    // 1. Exposure compensation
    if (abs(u_exposure) > 0.0001) {
      color = clamp(color * exp2(u_exposure * 1.15), 0.0, 1.0);
    }

    // 2. Filmic sRGB midpoint S-curve / linear contrast around 0.5
    if (abs(u_contrast) > 0.0001) {
      if (u_contrast > 0.0) {
        vec3 scurve = color * color * (3.0 - 2.0 * color);
        vec3 lin = clamp((color - 0.5) * (1.0 + u_contrast * 0.65) + 0.5, 0.0, 1.0);
        color = clamp(mix(lin, scurve, u_contrast * 0.85), 0.0, 1.0);
      } else {
        color = clamp((color - 0.5) * (1.0 + u_contrast * 1.15) + 0.5, 0.0, 1.0);
      }
    }

    // 3. Rec.709 luminance saturation mix
    if (abs(u_saturation) > 0.0001) {
      float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
      color = clamp(mix(vec3(luma), color, 1.0 + u_saturation), 0.0, 1.0);
    }

    // 4. Icon-friendly dimming
    if (u_dim > 0.0001) {
      color *= (1.0 - clamp(u_dim, 0.0, 0.95));
    }

    // 5. Smooth radial edge darkening vignette
    if (u_vignette > 0.0001) {
      float dist = length((v_uv - vec2(0.5)) * 2.0);
      float vig = smoothstep(0.32, 1.15, dist);
      color *= (1.0 - vig * u_vignette * 0.78);
    }

    // 6. OLED Pure-Black crush: smooth toe below 12/255 + true #000000 clamp below 5/255
    if (u_oledBlack > 0.5) {
      float maxC = max(color.r, max(color.g, color.b));
      if (maxC <= (5.0 / 255.0)) {
        color = vec3(0.0);
      } else if (maxC < (12.0 / 255.0)) {
        float toe = smoothstep(5.0 / 255.0, 12.0 / 255.0, maxC);
        color *= toe;
      }
    }

    // 7. Organic screen-space film grain (skipping pure OLED #000000 blacks)
    if (u_grain > 0.0001) {
      float maxC = max(color.r, max(color.g, color.b));
      bool skipOledBlack = (u_oledBlack > 0.5) && (maxC <= (0.5 / 255.0));
      if (!skipOledBlack) {
        float g1 = interleavedGradientNoise(gl_FragCoord.xy + vec2(3.7, 11.3));
        float g2 = interleavedGradientNoise(gl_FragCoord.yx + vec2(29.1, 7.9));
        float grainDelta = (g1 - g2) * (u_grain * 0.22);
        float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        float envelope = 0.65 + 0.35 * (1.0 - abs(luma * 2.0 - 1.0));
        color = clamp(color + vec3(grainDelta * envelope), 0.0, 1.0);

        if (u_oledBlack > 0.5) {
          float postGrainMax = max(color.r, max(color.g, color.b));
          if (postGrainMax <= (5.0 / 255.0)) {
            color = vec3(0.0);
          }
        }
      }
    }

    // 8. Anti-banding triangular-PDF dither
    if (u_dither > 0.5) {
      float maxC = max(color.r, max(color.g, color.b));
      bool skipPureBlack = (u_oledBlack > 0.5) && (maxC <= 0.0001);
      if (!skipPureBlack) {
        // Pair screen-space IGN with transposed offset tap for uncorrelated triangular PDF in (-1, 1)
        float n1 = interleavedGradientNoise(gl_FragCoord.xy);
        float n2 = interleavedGradientNoise(gl_FragCoord.yx + vec2(17.0, 31.0));
        float tpdf = n1 - n2;
        color = clamp(color + vec3(tpdf * (0.6 / 255.0)), 0.0, 1.0);

        if (u_oledBlack > 0.5) {
          float postMax = max(color.r, max(color.g, color.b));
          if (postMax <= (5.0 / 255.0)) {
            color = vec3(0.0);
          }
        }
      }
    }
  }

  if (u_heatmapMode > 0) {
    float maxC = max(color.r, max(color.g, color.b));
    float minC = min(color.r, min(color.g, color.b));
    bool checkBanding = (u_heatmapMode == 1) || (u_heatmapMode == 3);
    bool checkGlare = (u_heatmapMode == 2) || (u_heatmapMode == 3);

    bool isPureBlack = maxC < (0.5 / 255.0);
    bool isBanding = checkBanding && (maxC >= (0.5 / 255.0)) && (maxC <= (10.5 / 255.0));
    bool isGlare = checkGlare && (minC >= (245.5 / 255.0));

    if (isGlare) {
      // Bright vermilion-red (#ff4d4f) glare danger zone
      color = vec3(1.0, 0.30196078, 0.30980392);
    } else if (isBanding) {
      // Crisp signal emerald-lime (#22f59e) QD-OLED near-black banding zone
      color = vec3(0.13333333, 0.96078431, 0.61960784);
    } else if (isPureBlack && checkBanding) {
      // Subtle deep-indigo (#04040c) so true #000000 stands apart from 1..10/255 mush
      color = vec3(0.01568627, 0.01568627, 0.04705882);
    } else {
      // Slightly dim safe pixels so diagnostic rings leap out visually
      float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
      color = mix(vec3(luma), color, 0.55) * 0.45;
    }
  }

  outColor = vec4(color, src.a);
}
`;

// Fullscreen quad (2 triangles in clip space)
const QUAD_VERTICES = new Float32Array([
  -1, -1,
   1, -1,
  -1,  1,
  -1,  1,
   1, -1,
   1,  1,
]);

let cachedWebGL2Support: boolean | null = null;

/**
 * Checks whether the current browser environment supports WebGL2.
 */
export function isWebGL2Supported(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (cachedWebGL2Support !== null) {
    return cachedWebGL2Support;
  }
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const gl = probe.getContext("webgl2", {
      preserveDrawingBuffer: false,
      premultipliedAlpha: false,
      antialias: false,
    });
    cachedWebGL2Support = gl !== null;
    probe.width = 0;
    probe.height = 0;
    return cachedWebGL2Support;
  } catch {
    cachedWebGL2Support = false;
    return false;
  }
}

function heatmapModeToInt(mode: HeatmapMode): number {
  switch (mode) {
    case "oled-banding":
      return 1;
    case "glare":
      return 2;
    case "both":
      return 3;
    case "none":
    default:
      return 0;
  }
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("Failed to allocate WebGL2 shader object.");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || "Unknown shader compilation error.";
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile failed: ${info}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertexShader: WebGLShader,
  fragmentShader: WebGLShader
): WebGLProgram {
  const program = gl.createProgram();
  if (!program) {
    throw new Error("Failed to allocate WebGL2 program object.");
  }
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) || "Unknown program link error.";
    gl.deleteProgram(program);
    throw new Error(`WebGL2 program link failed: ${info}`);
  }
  return program;
}

function fitWithinLimit(
  width: number,
  height: number,
  maxDim: number
): { width: number; height: number } {
  if (width <= maxDim && height <= maxDim) {
    return { width, height };
  }
  const scale = maxDim / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function downscaleTexImageSource(
  source: TexImageSource,
  srcWidth: number,
  srcHeight: number,
  targetWidth: number,
  targetHeight: number
): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = targetWidth;
  out.height = targetHeight;
  const ctx = out.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to acquire Canvas2D context for texture downscale.");
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (typeof ImageData !== "undefined" && source instanceof ImageData) {
    const tmp = document.createElement("canvas");
    tmp.width = srcWidth;
    tmp.height = srcHeight;
    const tmpCtx = tmp.getContext("2d");
    if (!tmpCtx) {
      throw new Error("Unable to acquire temporary Canvas2D context.");
    }
    tmpCtx.putImageData(source, 0, 0);
    ctx.drawImage(tmp, 0, 0, targetWidth, targetHeight);
    tmp.width = 0;
    tmp.height = 0;
  } else {
    ctx.drawImage(
      source as CanvasImageSource,
      0,
      0,
      targetWidth,
      targetHeight
    );
  }
  return out;
}

interface UniformLocations {
  u_image: WebGLUniformLocation | null;
  u_lut: WebGLUniformLocation | null;
  u_lutSize: WebGLUniformLocation | null;
  u_lutEnabled: WebGLUniformLocation | null;
  u_hasLut: WebGLUniformLocation | null;
  u_split: WebGLUniformLocation | null;
  u_heatmapMode: WebGLUniformLocation | null;
  u_dither: WebGLUniformLocation | null;
  u_oledBlack: WebGLUniformLocation | null;
  u_exposure: WebGLUniformLocation | null;
  u_contrast: WebGLUniformLocation | null;
  u_saturation: WebGLUniformLocation | null;
  u_dim: WebGLUniformLocation | null;
  u_vignette: WebGLUniformLocation | null;
  u_grain: WebGLUniformLocation | null;
}

/**
 * Hardware-accelerated WebGL2 3D-LUT renderer with live Before/After split curtain,
 * QD-OLED near-black banding & glare diagnostic heatmap, and triangular-PDF ±0.6 LSB anti-banding dither.
 */
export class WebGLLutRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly imageTexture: WebGLTexture;
  private readonly lutTexture: WebGLTexture;
  private readonly uniforms: UniformLocations;
  private readonly hasFloatLinear: boolean;
  private readonly maxTextureSize: number;
  private readonly maxViewportDim: number;

  private hasImage = false;
  private hasLut = false;
  private lutGridSize = 2;
  private lutAllocatedSize = 0;
  private lutAllocatedFloat = false;
  private lutScratchF32: Float32Array | null = null;
  private lutScratchU8: Uint8Array | null = null;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, options?: WebGLContextOptions) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      preserveDrawingBuffer: options?.preserveDrawingBuffer ?? false,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });

    if (!gl) {
      throw new Error("WebGL2 is not supported on this device or browser.");
    }

    this.gl = gl;
    this.hasFloatLinear = Boolean(gl.getExtension("OES_texture_float_linear"));
    this.maxTextureSize = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || 4096;
    const viewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null;
    const maxViewport = viewportDims
      ? Math.min(viewportDims[0] || this.maxTextureSize, viewportDims[1] || this.maxTextureSize)
      : this.maxTextureSize;
    this.maxViewportDim = Math.min(this.maxTextureSize, maxViewport);

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    try {
      this.program = linkProgram(gl, vs, fs);
    } finally {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    }

    this.uniforms = {
      u_image: gl.getUniformLocation(this.program, "u_image"),
      u_lut: gl.getUniformLocation(this.program, "u_lut"),
      u_lutSize: gl.getUniformLocation(this.program, "u_lutSize"),
      u_lutEnabled: gl.getUniformLocation(this.program, "u_lutEnabled"),
      u_hasLut: gl.getUniformLocation(this.program, "u_hasLut"),
      u_split: gl.getUniformLocation(this.program, "u_split"),
      u_heatmapMode: gl.getUniformLocation(this.program, "u_heatmapMode"),
      u_dither: gl.getUniformLocation(this.program, "u_dither"),
      u_oledBlack: gl.getUniformLocation(this.program, "u_oledBlack"),
      u_exposure: gl.getUniformLocation(this.program, "u_exposure"),
      u_contrast: gl.getUniformLocation(this.program, "u_contrast"),
      u_saturation: gl.getUniformLocation(this.program, "u_saturation"),
      u_dim: gl.getUniformLocation(this.program, "u_dim"),
      u_vignette: gl.getUniformLocation(this.program, "u_vignette"),
      u_grain: gl.getUniformLocation(this.program, "u_grain"),
    };

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) {
      this.cleanupPartialInit(vao, vbo, null, null);
      throw new Error("Failed to allocate WebGL2 geometry buffers.");
    }
    this.vao = vao;
    this.vbo = vbo;

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTICES, gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(this.program, "a_pos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    const imageTex = gl.createTexture();
    const lutTex = gl.createTexture();
    if (!imageTex || !lutTex) {
      this.cleanupPartialInit(vao, vbo, imageTex, lutTex);
      throw new Error("Failed to allocate WebGL2 textures.");
    }
    this.imageTexture = imageTex;
    this.lutTexture = lutTex;

    // Initialize 1x1 placeholder 2D image texture so texture unit 0 is always renderable
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 255])
    );

    // Initialize 2x2x2 identity 3D LUT texture so texture unit 1 is always renderable
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTexture);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    const identity2x2x2 = new Uint8Array([
      0, 0, 0, 255,       255, 0, 0, 255,
      0, 255, 0, 255,     255, 255, 0, 255,
      0, 0, 255, 255,     255, 0, 255, 255,
      0, 255, 255, 255,   255, 255, 255, 255,
    ]);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA8,
      2,
      2,
      2,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      identity2x2x2
    );
    this.lutAllocatedSize = 2;
    this.lutAllocatedFloat = false;

    gl.useProgram(this.program);
    gl.uniform1i(this.uniforms.u_image, 0);
    gl.uniform1i(this.uniforms.u_lut, 1);
  }

  private cleanupPartialInit(
    vao: WebGLVertexArrayObject | null,
    vbo: WebGLBuffer | null,
    imageTex: WebGLTexture | null,
    lutTex: WebGLTexture | null
  ): void {
    const gl = this.gl;
    if (imageTex) gl.deleteTexture(imageTex);
    if (lutTex) gl.deleteTexture(lutTex);
    if (vbo) gl.deleteBuffer(vbo);
    if (vao) gl.deleteVertexArray(vao);
    gl.deleteProgram(this.program);
  }

  getMaxTextureSize(): number {
    return this.maxTextureSize;
  }

  getMaxViewportDim(): number {
    return this.maxViewportDim;
  }

  isUsingFloat32Lut(): boolean {
    return this.hasFloatLinear;
  }

  /**
   * Uploads the source wallpaper image to the GPU 2D texture.
   */
  setImage(source: TexImageSource, width: number, height: number): void {
    if (this.disposed || this.gl.isContextLost()) {
      return;
    }
    const gl = this.gl;
    let uploadSource: TexImageSource = source;
    let tempCanvas: HTMLCanvasElement | null = null;

    if (width > this.maxTextureSize || height > this.maxTextureSize) {
      const fitted = fitWithinLimit(width, height, this.maxTextureSize);
      tempCanvas = downscaleTexImageSource(
        source,
        width,
        height,
        fitted.width,
        fitted.height
      );
      uploadSource = tempCanvas;
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      uploadSource
    );

    if (tempCanvas) {
      tempCanvas.width = 0;
      tempCanvas.height = 0;
    }

    this.hasImage = true;
  }

  /**
   * Uploads an RGB Float32 3D LUT (layout ((bi * G + gi) * G + ri) * 3) to the GPU 3D texture.
   * Uses RGBA32F when OES_texture_float_linear is available, otherwise packs cleanly to RGBA8
   * so hardware trilinear gl.LINEAR filtering works reliably across all GPUs and browsers.
   */
  setLut(lutRgbFloat: Float32Array, gridSize: number): void {
    if (this.disposed || this.gl.isContextLost()) {
      return;
    }
    if (gridSize < 2) {
      throw new Error(`Invalid LUT gridSize: ${gridSize} (must be >= 2).`);
    }
    const voxelCount = gridSize * gridSize * gridSize;
    if (lutRgbFloat.length < voxelCount * 3) {
      throw new Error(
        `LUT buffer too small: expected at least ${voxelCount * 3} floats for ${gridSize}^3 LUT, got ${lutRgbFloat.length}.`
      );
    }

    const gl = this.gl;
    const rgbaLength = voxelCount * 4;

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

    if (this.hasFloatLinear) {
      if (!this.lutScratchF32 || this.lutScratchF32.length !== rgbaLength) {
        this.lutScratchF32 = new Float32Array(rgbaLength);
      }
      const packed = this.lutScratchF32;
      for (let i = 0, s = 0, d = 0; i < voxelCount; i++, s += 3, d += 4) {
        packed[d] = clamp01(lutRgbFloat[s]);
        packed[d + 1] = clamp01(lutRgbFloat[s + 1]);
        packed[d + 2] = clamp01(lutRgbFloat[s + 2]);
        packed[d + 3] = 1.0;
      }

      if (this.lutAllocatedSize === gridSize && this.lutAllocatedFloat) {
        gl.texSubImage3D(
          gl.TEXTURE_3D,
          0,
          0,
          0,
          0,
          gridSize,
          gridSize,
          gridSize,
          gl.RGBA,
          gl.FLOAT,
          packed
        );
      } else {
        gl.texImage3D(
          gl.TEXTURE_3D,
          0,
          gl.RGBA32F,
          gridSize,
          gridSize,
          gridSize,
          0,
          gl.RGBA,
          gl.FLOAT,
          packed
        );
        this.lutAllocatedSize = gridSize;
        this.lutAllocatedFloat = true;
      }
    } else {
      if (!this.lutScratchU8 || this.lutScratchU8.length !== rgbaLength) {
        this.lutScratchU8 = new Uint8Array(rgbaLength);
      }
      const packed = this.lutScratchU8;
      for (let i = 0, s = 0, d = 0; i < voxelCount; i++, s += 3, d += 4) {
        const r = lutRgbFloat[s];
        const g = lutRgbFloat[s + 1];
        const b = lutRgbFloat[s + 2];
        packed[d] = r <= 0 ? 0 : r >= 1 ? 255 : Math.round(r * 255);
        packed[d + 1] = g <= 0 ? 0 : g >= 1 ? 255 : Math.round(g * 255);
        packed[d + 2] = b <= 0 ? 0 : b >= 1 ? 255 : Math.round(b * 255);
        packed[d + 3] = 255;
      }

      if (this.lutAllocatedSize === gridSize && !this.lutAllocatedFloat) {
        gl.texSubImage3D(
          gl.TEXTURE_3D,
          0,
          0,
          0,
          0,
          gridSize,
          gridSize,
          gridSize,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          packed
        );
      } else {
        gl.texImage3D(
          gl.TEXTURE_3D,
          0,
          gl.RGBA8,
          gridSize,
          gridSize,
          gridSize,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          packed
        );
        this.lutAllocatedSize = gridSize;
        this.lutAllocatedFloat = false;
      }
    }

    this.lutGridSize = gridSize;
    this.hasLut = true;
  }

  /**
   * Resizes the WebGL drawing buffer for crisp HiDPI rendering.
   */
  resize(cssWidth: number, cssHeight: number, dpr?: number): void {
    const ratio =
      dpr !== undefined
        ? Math.max(0.5, dpr)
        : typeof window !== "undefined"
          ? window.devicePixelRatio || 1
          : 1;

    const targetW = Math.min(
      this.maxViewportDim,
      Math.max(1, Math.round(cssWidth * ratio))
    );
    const targetH = Math.min(
      this.maxViewportDim,
      Math.max(1, Math.round(cssHeight * ratio))
    );

    if (this.canvas.width !== targetW) {
      this.canvas.width = targetW;
    }
    if (this.canvas.height !== targetH) {
      this.canvas.height = targetH;
    }

    if (!this.disposed && !this.gl.isContextLost()) {
      this.gl.viewport(0, 0, targetW, targetH);
    }
  }

  /**
   * Renders the fullscreen graded quad with split curtain, anti-banding dither, and optional heatmap.
   */
  render(opts: WebGLRenderOptions): void {
    if (this.disposed || this.gl.isContextLost()) {
      return;
    }

    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    if (!this.hasImage) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTexture);

    const studio = opts.studio
      ? clampStudioAdjustments(opts.studio)
      : DEFAULT_STUDIO_ADJUSTMENTS;
    const effectiveOledBlack = Boolean(opts.oledBlack || studio.oledBlack);

    gl.uniform1f(this.uniforms.u_lutSize, this.lutGridSize);
    gl.uniform1f(this.uniforms.u_lutEnabled, opts.lutEnabled ? 1.0 : 0.0);
    gl.uniform1f(this.uniforms.u_hasLut, this.hasLut ? 1.0 : 0.0);
    gl.uniform1f(this.uniforms.u_split, clamp01(opts.split));
    gl.uniform1i(this.uniforms.u_heatmapMode, heatmapModeToInt(opts.heatmapMode));
    gl.uniform1f(this.uniforms.u_dither, opts.dither ? 1.0 : 0.0);
    gl.uniform1f(this.uniforms.u_oledBlack, effectiveOledBlack ? 1.0 : 0.0);
    gl.uniform1f(this.uniforms.u_exposure, studio.exposure);
    gl.uniform1f(this.uniforms.u_contrast, studio.contrast);
    gl.uniform1f(this.uniforms.u_saturation, studio.saturation);
    gl.uniform1f(this.uniforms.u_dim, studio.dim);
    gl.uniform1f(this.uniforms.u_vignette, studio.vignette);
    gl.uniform1f(this.uniforms.u_grain, studio.grain);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  /**
   * Releases GPU buffers, textures, and shaders owned by this renderer.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.lutScratchF32 = null;
    this.lutScratchU8 = null;

    if (!this.gl.isContextLost()) {
      const gl = this.gl;
      gl.deleteTexture(this.imageTexture);
      gl.deleteTexture(this.lutTexture);
      gl.deleteBuffer(this.vbo);
      gl.deleteVertexArray(this.vao);
      gl.deleteProgram(this.program);
    }
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  format: "png" | "jpeg" = "png",
  quality = 0.93
): Promise<Blob> {
  const mimeType = format === "jpeg" ? "image/jpeg" : "image/png";
  const clampedQuality =
    format === "jpeg"
      ? Math.max(0.1, Math.min(1, Number.isFinite(quality) ? quality : 0.93))
      : undefined;
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error(`Canvas failed to encode ${format.toUpperCase()} blob.`));
        }
      },
      mimeType,
      clampedQuality
    );
  });
}

function ignCpu(x: number, y: number): number {
  const d = x * 0.06711056 + y * 0.00583715;
  const f1 = d - Math.floor(d);
  const s = 52.9829189 * f1;
  return s - Math.floor(s);
}

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function getSourceDimensions(
  source: HTMLImageElement | ImageBitmap | HTMLCanvasElement
): { width: number; height: number } {
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    return {
      width: source.naturalWidth || source.width,
      height: source.naturalHeight || source.height,
    };
  }
  return {
    width: source.width,
    height: source.height,
  };
}

/**
 * Crops the source image and applies edge-clamped Gaussian blur (matching Lockscreen Silk
 * preview radius relative to output resolution with zero edge bleed) when needed.
 */
function prepareStudioSourceCanvas(
  source: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  srcW: number,
  srcH: number,
  cropPreset: StudioCropPresetId,
  studio: StudioAdjustments
): {
  source: HTMLImageElement | ImageBitmap | HTMLCanvasElement;
  width: number;
  height: number;
  cleanup: () => void;
} {
  const cropRect = computeStudioExportCropRect(srcW, srcH, cropPreset);
  const outW = cropRect.cw;
  const outH = cropRect.ch;
  const needsCrop =
    cropRect.sx !== 0 || cropRect.sy !== 0 || outW !== srcW || outH !== srcH;
  const needsBlur = studio.blur > 0.05;

  if (!needsCrop && !needsBlur) {
    return {
      source,
      width: srcW,
      height: srcH,
      cleanup: () => {},
    };
  }

  if (!needsBlur) {
    const cropped = document.createElement("canvas");
    cropped.width = outW;
    cropped.height = outH;
    const ctx = cropped.getContext("2d");
    if (!ctx) {
      throw new Error("Unable to acquire Canvas2D context for export crop.");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      source,
      cropRect.sx,
      cropRect.sy,
      outW,
      outH,
      0,
      0,
      outW,
      outH
    );
    return {
      source: cropped,
      width: outW,
      height: outH,
      cleanup: () => {
        cropped.width = 0;
        cropped.height = 0;
      },
    };
  }

  // Scale blur radius proportionally relative to output dimensions so 10px preview blur
  // visually matches 4K desktop & high-DPI mobile exports.
  const blurScale = Math.max(0.5, Math.min(6, Math.max(outW, outH * 0.75) / 960));
  const scaledBlur = Math.min(160, studio.blur * blurScale);
  const pad = Math.min(256, Math.max(4, Math.ceil(scaledBlur * 2.5)));

  const padded = document.createElement("canvas");
  padded.width = outW + pad * 2;
  padded.height = outH + pad * 2;
  const pCtx = padded.getContext("2d");
  if (!pCtx) {
    throw new Error("Unable to acquire Canvas2D context for padded blur export.");
  }

  pCtx.imageSmoothingEnabled = true;
  pCtx.imageSmoothingQuality = "high";
  pCtx.drawImage(
    source,
    cropRect.sx,
    cropRect.sy,
    outW,
    outH,
    pad,
    pad,
    outW,
    outH
  );

  // CLAMP_TO_EDGE border replication prevents dark/transparent Gaussian edge halos
  pCtx.imageSmoothingEnabled = false;
  pCtx.drawImage(padded, pad, pad, outW, 1, pad, 0, outW, pad);
  pCtx.drawImage(padded, pad, pad + outH - 1, outW, 1, pad, pad + outH, outW, pad);
  pCtx.drawImage(padded, pad, pad, 1, outH, 0, pad, pad, outH);
  pCtx.drawImage(padded, pad + outW - 1, pad, 1, outH, pad + outW, pad, pad, outH);
  pCtx.drawImage(padded, pad, pad, 1, 1, 0, 0, pad, pad);
  pCtx.drawImage(padded, pad + outW - 1, pad, 1, 1, pad + outW, 0, pad, pad);
  pCtx.drawImage(padded, pad, pad + outH - 1, 1, 1, 0, pad + outH, pad, pad);
  pCtx.drawImage(
    padded,
    pad + outW - 1,
    pad + outH - 1,
    1,
    1,
    pad + outW,
    pad + outH,
    pad,
    pad
  );

  const blurred = document.createElement("canvas");
  blurred.width = outW;
  blurred.height = outH;
  const bCtx = blurred.getContext("2d");
  if (!bCtx) {
    padded.width = 0;
    padded.height = 0;
    throw new Error("Unable to acquire Canvas2D context for Gaussian blur export.");
  }
  bCtx.imageSmoothingEnabled = true;
  bCtx.imageSmoothingQuality = "high";
  bCtx.filter = `blur(${scaledBlur.toFixed(2)}px)`;
  bCtx.drawImage(padded, -pad, -pad);
  bCtx.filter = "none";

  padded.width = 0;
  padded.height = 0;

  return {
    source: blurred,
    width: outW,
    height: outH,
    cleanup: () => {
      blurred.width = 0;
      blurred.height = 0;
    },
  };
}

function exportCanvas2DFallback(
  source: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  width: number,
  height: number,
  lutRgbFloat: Float32Array | null,
  gridSize: number,
  opts: {
    dither: boolean;
    oledBlack: boolean;
    studio?: StudioAdjustments;
    format: "png" | "jpeg";
    quality?: number;
  }
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Neither WebGL2 nor Canvas2D context is available for export.");
  }

  ctx.drawImage(source, 0, 0, width, height);

  const studio = opts.studio
    ? clampStudioAdjustments(opts.studio)
    : DEFAULT_STUDIO_ADJUSTMENTS;
  const effectiveOledBlack = Boolean(opts.oledBlack || studio.oledBlack);
  const useLut = Boolean(lutRgbFloat && gridSize >= 2);
  const hasStudioGrade = !isNeutralStudioAdjustments(studio);

  if (useLut || hasStudioGrade || effectiveOledBlack || opts.dither) {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    const g = gridSize;
    const gMinus1 = g - 1;
    const inv255 = 1 / 255;
    const blackCut = 5 / 255;
    const toeHi = 12 / 255;
    const ditherScale = 0.6 / 255;
    const hasExposure = Math.abs(studio.exposure) > 0.0001;
    const exposureMul = hasExposure ? Math.pow(2, studio.exposure * 1.15) : 1;
    const hasContrast = Math.abs(studio.contrast) > 0.0001;
    const hasSaturation = Math.abs(studio.saturation) > 0.0001;
    const hasDim = studio.dim > 0.0001;
    const dimMul = 1 - Math.max(0, Math.min(0.95, studio.dim));
    const hasVignette = studio.vignette > 0.0001;
    const hasGrain = studio.grain > 0.0001;
    const invW = 1 / Math.max(1, width);
    const invH = 1 / Math.max(1, height);

    for (let y = 0; y < height; y++) {
      const fragY = height - 1 - y + 0.5;
      const uvY = (y + 0.5) * invH;
      const cy = (uvY - 0.5) * 2;
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x++) {
        const idx = rowOffset + x * 4;
        let r = data[idx] * inv255;
        let gr = data[idx + 1] * inv255;
        let b = data[idx + 2] * inv255;

        if (useLut && lutRgbFloat) {
          const rf = r * gMinus1;
          const gf = gr * gMinus1;
          const bf = b * gMinus1;

          const r0 = Math.min(gMinus1, rf | 0);
          const g0 = Math.min(gMinus1, gf | 0);
          const b0 = Math.min(gMinus1, bf | 0);
          const r1 = r0 < gMinus1 ? r0 + 1 : gMinus1;
          const g1 = g0 < gMinus1 ? g0 + 1 : gMinus1;
          const b1 = b0 < gMinus1 ? b0 + 1 : gMinus1;

          const dr = rf - r0;
          const dg = gf - g0;
          const db = bf - b0;

          const i000 = ((b0 * g + g0) * g + r0) * 3;
          const i100 = ((b0 * g + g0) * g + r1) * 3;
          const i010 = ((b0 * g + g1) * g + r0) * 3;
          const i110 = ((b0 * g + g1) * g + r1) * 3;
          const i001 = ((b1 * g + g0) * g + r0) * 3;
          const i101 = ((b1 * g + g0) * g + r1) * 3;
          const i011 = ((b1 * g + g1) * g + r0) * 3;
          const i111 = ((b1 * g + g1) * g + r1) * 3;

          // Trilinear interpolation for R, G, B
          for (let c = 0; c < 3; c++) {
            const c00 = lutRgbFloat[i000 + c] * (1 - dr) + lutRgbFloat[i100 + c] * dr;
            const c10 = lutRgbFloat[i010 + c] * (1 - dr) + lutRgbFloat[i110 + c] * dr;
            const c01 = lutRgbFloat[i001 + c] * (1 - dr) + lutRgbFloat[i101 + c] * dr;
            const c11 = lutRgbFloat[i011 + c] * (1 - dr) + lutRgbFloat[i111 + c] * dr;
            const c0 = c00 * (1 - dg) + c10 * dg;
            const c1 = c01 * (1 - dg) + c11 * dg;
            const val = clamp01(c0 * (1 - db) + c1 * db);
            if (c === 0) r = val;
            else if (c === 1) gr = val;
            else b = val;
          }
        }

        if (hasExposure) {
          r = clamp01(r * exposureMul);
          gr = clamp01(gr * exposureMul);
          b = clamp01(b * exposureMul);
        }

        if (hasContrast) {
          if (studio.contrast > 0) {
            const k = studio.contrast * 0.85;
            const slope = 1 + studio.contrast * 0.65;
            const scR = r * r * (3 - 2 * r);
            const scG = gr * gr * (3 - 2 * gr);
            const scB = b * b * (3 - 2 * b);
            const lR = clamp01((r - 0.5) * slope + 0.5);
            const lG = clamp01((gr - 0.5) * slope + 0.5);
            const lB = clamp01((b - 0.5) * slope + 0.5);
            r = clamp01(lR * (1 - k) + scR * k);
            gr = clamp01(lG * (1 - k) + scG * k);
            b = clamp01(lB * (1 - k) + scB * k);
          } else {
            const slope = 1 + studio.contrast * 1.15;
            r = clamp01((r - 0.5) * slope + 0.5);
            gr = clamp01((gr - 0.5) * slope + 0.5);
            b = clamp01((b - 0.5) * slope + 0.5);
          }
        }

        if (hasSaturation) {
          const luma = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
          const sFactor = 1 + studio.saturation;
          r = clamp01(luma + (r - luma) * sFactor);
          gr = clamp01(luma + (gr - luma) * sFactor);
          b = clamp01(luma + (b - luma) * sFactor);
        }

        if (hasDim) {
          r *= dimMul;
          gr *= dimMul;
          b *= dimMul;
        }

        if (hasVignette) {
          const cx = ((x + 0.5) * invW - 0.5) * 2;
          const dist = Math.sqrt(cx * cx + cy * cy);
          const vig = smoothstepCpu(0.32, 1.15, dist);
          const vMul = 1 - vig * studio.vignette * 0.78;
          r *= vMul;
          gr *= vMul;
          b *= vMul;
        }

        if (effectiveOledBlack) {
          const maxC = Math.max(r, gr, b);
          if (maxC <= blackCut) {
            r = 0;
            gr = 0;
            b = 0;
          } else if (maxC < toeHi) {
            const toe = smoothstepCpu(blackCut, toeHi, maxC);
            r *= toe;
            gr *= toe;
            b *= toe;
          }
        }

        if (hasGrain) {
          const maxC = Math.max(r, gr, b);
          const skipOledBlack = effectiveOledBlack && maxC <= 0.5 / 255;
          if (!skipOledBlack) {
            const fragX = x + 0.5;
            const g1 = ignCpu(fragX + 3.7, fragY + 11.3);
            const g2 = ignCpu(fragY + 29.1, fragX + 7.9);
            const luma = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
            const envelope = 0.65 + 0.35 * (1 - Math.abs(luma * 2 - 1));
            const delta = (g1 - g2) * (studio.grain * 0.22) * envelope;
            r = clamp01(r + delta);
            gr = clamp01(gr + delta);
            b = clamp01(b + delta);

            if (effectiveOledBlack && Math.max(r, gr, b) <= blackCut) {
              r = 0;
              gr = 0;
              b = 0;
            }
          }
        }

        if (opts.dither) {
          const skipPureBlack = effectiveOledBlack && Math.max(r, gr, b) <= 0.0001;
          if (!skipPureBlack) {
            const fragX = x + 0.5;
            const tpdf = ignCpu(fragX, fragY) - ignCpu(fragY + 17, fragX + 31);
            const delta = tpdf * ditherScale;
            r = clamp01(r + delta);
            gr = clamp01(gr + delta);
            b = clamp01(b + delta);

            if (effectiveOledBlack && Math.max(r, gr, b) <= blackCut) {
              r = 0;
              gr = 0;
              b = 0;
            }
          }
        }

        data[idx] = Math.round(r * 255);
        data[idx + 1] = Math.round(gr * 255);
        data[idx + 2] = Math.round(b * 255);
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  return canvasToBlob(canvas, opts.format, opts.quality ?? 0.93).finally(() => {
    canvas.width = 0;
    canvas.height = 0;
  });
}

/**
 * Exports a full-resolution 8-bit PNG via hardware WebGL2 3D-LUT rendering
 * (capped safely to WebGL MAX_TEXTURE_SIZE), falling back cleanly to Canvas2D
 * if WebGL2 is unavailable.
 */
export async function exportGradedPng8Bit(
  source: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  width: number,
  height: number,
  lutRgbFloat: Float32Array | null,
  gridSize: number,
  opts: Export8BitOptions
): Promise<Blob> {
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid export dimensions: ${width}x${height}`);
  }

  const studio = opts.studio
    ? clampStudioAdjustments(opts.studio)
    : DEFAULT_STUDIO_ADJUSTMENTS;
  const effectiveOledBlack = Boolean(opts.oledBlack || studio.oledBlack);

  if (isWebGL2Supported()) {
    const canvas = document.createElement("canvas");
    let renderer: WebGLLutRenderer | null = null;
    try {
      renderer = new WebGLLutRenderer(canvas, { preserveDrawingBuffer: true });
      const limit = Math.min(
        renderer.getMaxTextureSize(),
        renderer.getMaxViewportDim()
      );
      const fitted = fitWithinLimit(width, height, limit);

      renderer.resize(fitted.width, fitted.height, 1);
      renderer.setImage(source, width, height);

      const useLut = Boolean(lutRgbFloat && gridSize >= 2);
      if (useLut && lutRgbFloat) {
        renderer.setLut(lutRgbFloat, gridSize);
      }

      renderer.render({
        lutEnabled: useLut,
        split: 0,
        heatmapMode: "none",
        dither: opts.dither,
        oledBlack: effectiveOledBlack,
        studio,
      });

      return await canvasToBlob(canvas, "png");
    } catch {
      // Fall through to Canvas2D fallback if WebGL2 context creation or export fails
    } finally {
      if (renderer) {
        renderer.dispose();
      }
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  return exportCanvas2DFallback(
    source,
    width,
    height,
    lutRgbFloat,
    gridSize,
    {
      dither: opts.dither,
      oledBlack: effectiveOledBlack,
      studio,
      format: "png",
    }
  );
}

/**
 * Exports a finished Darkroom Studio wallpaper with smart device crop, edge-clamped
 * Lockscreen Silk Gaussian blur, WebGL2 3D-LUT + Studio adjustments shader (with seamless
 * Canvas2D fallback), and lossless PNG or high-quality JPEG encoding.
 */
export async function exportStudioImage(
  image: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  lutData: Float32Array | null,
  lutGridSize: number,
  opts: StudioExportOptions
): Promise<Blob> {
  const { width: srcW, height: srcH } = getSourceDimensions(image);
  if (srcW <= 0 || srcH <= 0) {
    throw new Error(`Invalid studio export source dimensions: ${srcW}x${srcH}`);
  }

  const studio = clampStudioAdjustments(opts.studio);
  const effectiveOledBlack = Boolean(opts.oledBlack || studio.oledBlack);
  const quality = opts.quality ?? 0.93;

  const prepared = prepareStudioSourceCanvas(
    image,
    srcW,
    srcH,
    opts.cropPreset,
    studio
  );

  try {
    if (isWebGL2Supported()) {
      const canvas = document.createElement("canvas");
      let renderer: WebGLLutRenderer | null = null;
      try {
        renderer = new WebGLLutRenderer(canvas, { preserveDrawingBuffer: true });
        const limit = Math.min(
          renderer.getMaxTextureSize(),
          renderer.getMaxViewportDim()
        );
        const fitted = fitWithinLimit(prepared.width, prepared.height, limit);

        renderer.resize(fitted.width, fitted.height, 1);
        renderer.setImage(prepared.source, prepared.width, prepared.height);

        const useLut = Boolean(lutData && lutGridSize >= 2);
        if (useLut && lutData) {
          renderer.setLut(lutData, lutGridSize);
        }

        renderer.render({
          lutEnabled: useLut,
          split: 0,
          heatmapMode: "none",
          dither: opts.dither,
          oledBlack: effectiveOledBlack,
          studio,
        });

        return await canvasToBlob(canvas, opts.format, quality);
      } catch {
        // Fall through cleanly to Canvas2D fallback if WebGL2 context fails
      } finally {
        if (renderer) {
          renderer.dispose();
        }
        canvas.width = 0;
        canvas.height = 0;
      }
    }

    return await exportCanvas2DFallback(
      prepared.source,
      prepared.width,
      prepared.height,
      lutData,
      lutGridSize,
      {
        dither: opts.dither,
        oledBlack: effectiveOledBlack,
        studio,
        format: opts.format,
        quality,
      }
    );
  } finally {
    prepared.cleanup();
  }
}
