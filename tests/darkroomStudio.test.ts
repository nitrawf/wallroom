import { describe, expect, it } from "vitest";
import {
  DEFAULT_STUDIO_ADJUSTMENTS,
  STUDIO_ADJUSTMENT_RANGES,
  STUDIO_CROP_PRESETS,
  STUDIO_LOOKS,
  buildStudioCssFilter,
  buildStudioExportFilename,
  clampStudioAdjustments,
  computeStudioExportCropRect,
  isNeutralStudioAdjustments,
  resolveStudioCropTargetRatio,
  type StudioAdjustments,
  type StudioCropPresetId,
} from "../src/lib/darkroomStudio";
import {
  WebGLLutRenderer,
  exportGradedPng8Bit,
  exportStudioImage,
  isWebGL2Supported,
} from "../src/lib/webglLut";

describe("DEFAULT_STUDIO_ADJUSTMENTS & clampStudioAdjustments", () => {
  it("returns exact neutral defaults when input is omitted or empty", () => {
    expect(DEFAULT_STUDIO_ADJUSTMENTS).toEqual({
      exposure: 0,
      contrast: 0,
      saturation: 0,
      dim: 0,
      vignette: 0,
      blur: 0,
      grain: 0,
      oledBlack: false,
    });
    expect(clampStudioAdjustments()).toEqual(DEFAULT_STUDIO_ADJUSTMENTS);
    expect(clampStudioAdjustments({})).toEqual(DEFAULT_STUDIO_ADJUSTMENTS);
  });

  it("clamps extreme low and high out-of-range slider values to exact bounds", () => {
    const high = clampStudioAdjustments({
      exposure: 99,
      contrast: 5,
      saturation: 12,
      dim: 1.5,
      vignette: 4.2,
      blur: 200,
      grain: 3.14,
      oledBlack: true,
    });
    expect(high).toEqual({
      exposure: STUDIO_ADJUSTMENT_RANGES.exposure.max,
      contrast: STUDIO_ADJUSTMENT_RANGES.contrast.max,
      saturation: STUDIO_ADJUSTMENT_RANGES.saturation.max,
      dim: STUDIO_ADJUSTMENT_RANGES.dim.max,
      vignette: STUDIO_ADJUSTMENT_RANGES.vignette.max,
      blur: STUDIO_ADJUSTMENT_RANGES.blur.max,
      grain: STUDIO_ADJUSTMENT_RANGES.grain.max,
      oledBlack: true,
    });

    const low = clampStudioAdjustments({
      exposure: -99,
      contrast: -5,
      saturation: -12,
      dim: -0.5,
      vignette: -1,
      blur: -10,
      grain: -0.2,
      oledBlack: false,
    });
    expect(low).toEqual({
      exposure: STUDIO_ADJUSTMENT_RANGES.exposure.min,
      contrast: STUDIO_ADJUSTMENT_RANGES.contrast.min,
      saturation: STUDIO_ADJUSTMENT_RANGES.saturation.min,
      dim: STUDIO_ADJUSTMENT_RANGES.dim.min,
      vignette: STUDIO_ADJUSTMENT_RANGES.vignette.min,
      blur: STUDIO_ADJUSTMENT_RANGES.blur.min,
      grain: STUDIO_ADJUSTMENT_RANGES.grain.min,
      oledBlack: false,
    });
  });

  it("handles NaN, Infinity, -Infinity, and -0 gracefully", () => {
    const sanitized = clampStudioAdjustments({
      exposure: Number.NaN,
      contrast: Number.POSITIVE_INFINITY,
      saturation: Number.NEGATIVE_INFINITY,
      dim: -0,
      vignette: Number.NaN,
      blur: Number.POSITIVE_INFINITY,
      grain: -0,
      oledBlack: false,
    });
    expect(sanitized).toEqual(DEFAULT_STUDIO_ADJUSTMENTS);
    expect(Object.is(sanitized.dim, -0)).toBe(false);
    expect(Object.is(sanitized.grain, -0)).toBe(false);
  });

  it("preserves valid partial adjustments while filling defaults for omitted keys", () => {
    const partial = clampStudioAdjustments({
      exposure: -0.25,
      dim: 0.3,
      blur: 12,
      oledBlack: true,
    });
    expect(partial).toEqual({
      exposure: -0.25,
      contrast: 0,
      saturation: 0,
      dim: 0.3,
      vignette: 0,
      blur: 12,
      grain: 0,
      oledBlack: true,
    });
  });
});

describe("isNeutralStudioAdjustments", () => {
  it("returns true for null, undefined, defaults, and tiny floating-point noise", () => {
    expect(isNeutralStudioAdjustments()).toBe(true);
    expect(isNeutralStudioAdjustments(null)).toBe(true);
    expect(isNeutralStudioAdjustments(DEFAULT_STUDIO_ADJUSTMENTS)).toBe(true);
    expect(
      isNeutralStudioAdjustments({
        ...DEFAULT_STUDIO_ADJUSTMENTS,
        exposure: 1e-8,
        contrast: -1e-9,
      })
    ).toBe(true);
  });

  it("returns false whenever any single adjustment or oledBlack is active", () => {
    const cases: Array<Partial<StudioAdjustments>> = [
      { exposure: 0.05 },
      { exposure: -0.05 },
      { contrast: 0.05 },
      { contrast: -0.05 },
      { saturation: -0.1 },
      { dim: 0.05 },
      { vignette: 0.1 },
      { blur: 1 },
      { grain: 0.02 },
      { oledBlack: true },
    ];

    for (const patch of cases) {
      expect(
        isNeutralStudioAdjustments(clampStudioAdjustments(patch))
      ).toBe(false);
    }
  });
});

describe("STUDIO_LOOKS", () => {
  it("exposes all 6 curated looks with valid hex swatches and in-range adjustments", () => {
    expect(STUDIO_LOOKS.map((l) => l.id)).toEqual([
      "original",
      "oled-midnight",
      "quiet-icons",
      "lockscreen-silk",
      "silver-mono",
      "warm-film",
    ]);

    for (const look of STUDIO_LOOKS) {
      expect(look.label.trim().length).toBeGreaterThan(0);
      expect(look.description.trim().length).toBeGreaterThan(0);
      expect(look.swatches).toHaveLength(3);
      for (const hex of look.swatches) {
        expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
      }

      const clamped = clampStudioAdjustments(look.adjustments);
      for (const [key, val] of Object.entries(look.adjustments)) {
        expect(clamped[key as keyof StudioAdjustments]).toBe(val);
      }

      if (look.id === "original") {
        expect(isNeutralStudioAdjustments(clamped)).toBe(true);
      } else {
        expect(isNeutralStudioAdjustments(clamped)).toBe(false);
      }
    }
  });

  it("captures the distinct signature character of each curated look", () => {
    const byId = new Map(STUDIO_LOOKS.map((l) => [l.id, clampStudioAdjustments(l.adjustments)]));

    expect(byId.get("oled-midnight")?.oledBlack).toBe(true);
    expect(byId.get("quiet-icons")?.dim).toBeGreaterThan(0.15);
    expect(byId.get("lockscreen-silk")?.blur).toBeGreaterThanOrEqual(8);
    expect(byId.get("silver-mono")?.saturation).toBe(-1);
    expect(byId.get("warm-film")?.grain).toBeGreaterThan(0.05);
  });
});

describe("STUDIO_CROP_PRESETS, resolveStudioCropTargetRatio & computeStudioExportCropRect", () => {
  it("resolves exact ratios for all 5 crop presets", () => {
    expect(STUDIO_CROP_PRESETS.map((p) => p.id)).toEqual([
      "original",
      "16:9",
      "16:10",
      "21:9",
      "9:19.5",
    ]);

    expect(resolveStudioCropTargetRatio("original")).toBeNull();
    expect(resolveStudioCropTargetRatio("16:9")).toBeCloseTo(16 / 9, 6);
    expect(resolveStudioCropTargetRatio("16:10")).toBeCloseTo(16 / 10, 6);
    expect(resolveStudioCropTargetRatio("21:9")).toBeCloseTo(21 / 9, 6);
    expect(resolveStudioCropTargetRatio("9:19.5")).toBeCloseTo(9 / 19.5, 6);
  });

  it("preserves full dimensions untouched for 'original'", () => {
    expect(computeStudioExportCropRect(3840, 2160, "original")).toEqual({
      sx: 0,
      sy: 0,
      cw: 3840,
      ch: 2160,
    });
    expect(computeStudioExportCropRect(1290, 2796, "original")).toEqual({
      sx: 0,
      sy: 0,
      cw: 1290,
      ch: 2796,
    });
  });

  it("computes accurate centered crops for 16:9, 16:10, and 21:9", () => {
    // Exact 16:9 source -> zero trim
    expect(computeStudioExportCropRect(3840, 2160, "16:9")).toEqual({
      sx: 0,
      sy: 0,
      cw: 3840,
      ch: 2160,
    });

    // Square 1600x1600 -> 16:9 trims height symmetrically
    const sqTo169 = computeStudioExportCropRect(1600, 1600, "16:9");
    expect(sqTo169).toEqual({ sx: 0, sy: 350, cw: 1600, ch: 900 });

    // 4K 16:9 -> 16:10 trims width symmetrically
    const fourKTo1610 = computeStudioExportCropRect(3840, 2160, "16:10");
    expect(fourKTo1610).toEqual({ sx: 192, sy: 0, cw: 3456, ch: 2160 });

    // 4K 16:9 -> 21:9 ultrawide trims height symmetrically
    const fourKTo219 = computeStudioExportCropRect(3840, 2160, "21:9");
    expect(fourKTo219.sx).toBe(0);
    expect(fourKTo219.cw).toBe(3840);
    expect(fourKTo219.ch).toBe(Math.round(3840 / (21 / 9)));
    expect(fourKTo219.sy).toBe(Math.round((2160 - fourKTo219.ch) / 2));
    expect(fourKTo219.cw / fourKTo219.ch).toBeCloseTo(21 / 9, 2);
  });

  it("frames portrait 9:19.5 cleanly horizontally from landscape and upper-third vertically from tall sources", () => {
    // Landscape 4K -> portrait 9:19.5 keeps full height & centers horizontally
    const landToPhone = computeStudioExportCropRect(3840, 2160, "9:19.5");
    expect(landToPhone.sy).toBe(0);
    expect(landToPhone.ch).toBe(2160);
    expect(landToPhone.cw).toBe(Math.round((2160 * 9) / 19.5));
    expect(landToPhone.sx).toBe(Math.round((3840 - landToPhone.cw) / 2));
    expect(landToPhone.cw / landToPhone.ch).toBeCloseTo(9 / 19.5, 2);

    // Extra-tall portrait (1000x3000) -> 9:19.5 trims vertically using upper-third ~34% anchor
    const tallToPhone = computeStudioExportCropRect(1000, 3000, "9:19.5");
    const expectedCh = Math.round(1000 / (9 / 19.5));
    const trimY = 3000 - expectedCh;
    expect(tallToPhone.sx).toBe(0);
    expect(tallToPhone.cw).toBe(1000);
    expect(tallToPhone.ch).toBe(expectedCh);
    expect(tallToPhone.sy).toBe(Math.round(trimY * 0.34));
    expect(tallToPhone.sy).toBeLessThan(trimY / 2);
  });

  it("always keeps crop rects strictly in-bounds across varied sizes and presets", () => {
    const presets: StudioCropPresetId[] = ["original", "16:9", "16:10", "21:9", "9:19.5"];
    const sizes: Array<[number, number]> = [
      [3840, 2160],
      [5120, 2880],
      [3440, 1440],
      [1290, 2796],
      [800, 800],
      [3, 3],
      [0, -10],
    ];

    for (const [w, h] of sizes) {
      const safeW = Math.max(1, Math.round(w));
      const safeH = Math.max(1, Math.round(h));
      for (const preset of presets) {
        const rect = computeStudioExportCropRect(w, h, preset);
        expect(rect.sx).toBeGreaterThanOrEqual(0);
        expect(rect.sy).toBeGreaterThanOrEqual(0);
        expect(rect.cw).toBeGreaterThanOrEqual(1);
        expect(rect.ch).toBeGreaterThanOrEqual(1);
        expect(rect.sx + rect.cw).toBeLessThanOrEqual(safeW);
        expect(rect.sy + rect.ch).toBeLessThanOrEqual(safeH);
      }
    }
  });
});

describe("buildStudioExportFilename", () => {
  it("strips source extensions, appends crop slug, and emits OS-safe filenames", () => {
    expect(buildStudioExportFilename("Alpine Dusk.jpg", "original", "png")).toBe(
      "alpine-dusk-studio.png"
    );
    expect(buildStudioExportFilename("Alpine Dusk.JPEG", "16:9", "jpg")).toBe(
      "alpine-dusk-studio-16x9.jpg"
    );
    expect(buildStudioExportFilename("Kyoto_Pines.webp", "16:10", "png")).toBe(
      "kyoto_pines-studio-16x10.png"
    );
    expect(buildStudioExportFilename("Nebula 4K.png", "21:9", "jpg")).toBe(
      "nebula-4k-studio-21x9.jpg"
    );
    expect(buildStudioExportFilename("Midnight City.png", "9:19.5", "png")).toBe(
      "midnight-city-studio-9x19-5.png"
    );
  });

  it("sanitizes illegal characters, empty names, and excessively long names", () => {
    const weird = buildStudioExportFilename('  Foo:Bar/Baz*?"<>|  .png ', "9:19.5", "jpg");
    expect(weird).not.toMatch(/[:/\\*?"<>|\s]/);
    expect(weird).toBe("foo-bar-baz-studio-9x19-5.jpg");

    expect(buildStudioExportFilename("   .png", "original", "png")).toBe(
      "wallroom-wallpaper-studio.png"
    );

    const longName = `${"a".repeat(140)}.png`;
    const formatted = buildStudioExportFilename(longName, "16:9", "png");
    expect(formatted.length).toBeLessThanOrEqual(72 + "-studio-16x9.png".length);
    expect(formatted.endsWith("-studio-16x9.png")).toBe(true);
  });
});

describe("buildStudioCssFilter", () => {
  it("returns 'none' for neutral adjustments and for non-CSS-only effects", () => {
    expect(buildStudioCssFilter(DEFAULT_STUDIO_ADJUSTMENTS)).toBe("none");
    expect(
      buildStudioCssFilter({
        ...DEFAULT_STUDIO_ADJUSTMENTS,
        vignette: 0.4,
        grain: 0.15,
      })
    ).toBe("none");
  });

  it("produces crisp brightness, contrast, saturate, and blur tokens for active looks", () => {
    const silk = STUDIO_LOOKS.find((l) => l.id === "lockscreen-silk")!;
    const silkFilter = buildStudioCssFilter(clampStudioAdjustments(silk.adjustments));
    expect(silkFilter).toContain("brightness(");
    expect(silkFilter).toContain("contrast(");
    expect(silkFilter).toContain("saturate(");
    expect(silkFilter).toContain("blur(10px)");

    const mono = STUDIO_LOOKS.find((l) => l.id === "silver-mono")!;
    const monoFilter = buildStudioCssFilter(clampStudioAdjustments(mono.adjustments));
    expect(monoFilter).toContain("saturate(0.000)");
    expect(monoFilter).not.toContain("blur(");

    const oled = STUDIO_LOOKS.find((l) => l.id === "oled-midnight")!;
    const oledFilter = buildStudioCssFilter(clampStudioAdjustments(oled.adjustments));
    expect(oledFilter).toContain("brightness(");
    expect(oledFilter).toContain("contrast(");
  });

  it("clamps out-of-range adjustment values before formatting CSS filters", () => {
    const clampedFilter = buildStudioCssFilter({
      exposure: 50,
      contrast: -10,
      saturation: -10,
      dim: 0,
      vignette: 0,
      blur: 999,
      grain: 0,
      oledBlack: false,
    });
    expect(clampedFilter).toContain("blur(24px)");
    expect(clampedFilter).toContain("saturate(0.000)");
  });
});

describe("webglLut module exports & Node safety", () => {
  it("exports backwards-compatible WebGL2 and Studio export APIs safely in Node", () => {
    expect(isWebGL2Supported()).toBe(false);
    expect(typeof WebGLLutRenderer).toBe("function");
    expect(typeof exportGradedPng8Bit).toBe("function");
    expect(typeof exportStudioImage).toBe("function");
  });
});
