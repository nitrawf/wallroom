import type {
  HarmonyRule,
  Polarity,
  SurfaceArchetype,
  ThemePaletteSpec,
} from "./types";
import {
  hexToRgb01,
  oklabToSrgb,
  oklchToSrgbGamutMapped,
  rgb01ToHex,
  srgbToOklab,
  srgbToOklch,
} from "./oklab";
import { kmeansOklab } from "./analyzer";

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function oklchToHex(L: number, C: number, H: number): string {
  const [r, g, b] = oklchToSrgbGamutMapped(L, C, H);
  return rgb01ToHex(r, g, b);
}

// ---------------------------------------------------------------------------
// 12 Curated High-Craft Theme Palettes
// ---------------------------------------------------------------------------

export const CURATED_THEMES: ThemePaletteSpec[] = [
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    group: "developer",
    tagline: "Soothing deep-indigo espresso base with pastel mauve, sapphire & soft teal accents",
    mood: "Velvety indigo twilight landscapes, pastel lavender clouds, cozy studio interiors & painted mountain valleys",
    polarity: "dark",
    oledBlack: false,
    minDarkRatio: 0.15,
    lumaRange: [0.1, 0.5],
    chromaRange: [0.03, 0.19],
    palette: [
      "#11111b",
      "#1e1e2e",
      "#313244",
      "#cba6f7",
      "#89b4fa",
      "#f5c2e7",
      "#94e2d5",
      "#cdd6f4",
    ],
    gradeStrength: 0.36,
    protectHighlights: 0.65,
    preserveLuminance: 0.85,
    wallhavenQueries: [
      ["minimalist mountains twilight illustration", "1e1e2e"],
      ["pastel night sky landscape art", ""],
      ["purple blue dusk clouds digital art", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_landscapes",
      "Featured_pictures_of_night_scenes",
    ],
    optionalQuery: "pastel twilight minimalist mountains lavender indigo night landscape",
  },
  {
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    group: "developer",
    tagline: "Crisp morning milk-glass paper with lavender, sapphire blue & sunlit peach inks",
    mood: "Airy sunlit cloudscapes, pastel morning architectural studies, clean botanical watercolor & calm horizon art",
    polarity: "light",
    oledBlack: false,
    minDarkRatio: 0.0,
    lumaRange: [0.58, 0.94],
    chromaRange: [0.02, 0.17],
    palette: [
      "#eff1f5",
      "#e6e9ef",
      "#ccd0da",
      "#8839ef",
      "#1e66f5",
      "#fe640b",
      "#179299",
      "#4c4f69",
    ],
    gradeStrength: 0.28,
    protectHighlights: 0.8,
    preserveLuminance: 0.9,
    wallhavenQueries: [
      ["pastel light clouds minimalist", ""],
      ["bright minimalist illustration sky", ""],
      ["soft daylight landscape painting", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_clouds",
      "Featured_pictures_of_landscapes",
    ],
    optionalQuery: "bright airy pastel morning clouds soft daylight minimalist illustration",
  },
  {
    id: "gruvbox-dark",
    name: "Gruvbox Dark",
    group: "developer",
    tagline: "Smoked charcoal espresso warmed by ochre gold, burnt amber & olive-sage print tones",
    mood: "Warm ochre & terracotta desert mesas, brutalist concrete, autumn pine forests & retro screenprint art",
    polarity: "dark",
    oledBlack: false,
    minDarkRatio: 0.16,
    lumaRange: [0.12, 0.5],
    chromaRange: [0.03, 0.16],
    palette: [
      "#1d2021",
      "#282828",
      "#504945",
      "#d79921",
      "#fabd2f",
      "#fe8019",
      "#98971a",
      "#ebdbb2",
    ],
    gradeStrength: 0.38,
    protectHighlights: 0.65,
    preserveLuminance: 0.84,
    wallhavenQueries: [
      ["firewatch landscape illustration", ""],
      ["desert canyon sunset photography", ""],
      ["autumn misty forest warm dark", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_deserts",
      "Featured_pictures_of_sunsets",
    ],
    optionalQuery: "warm amber desert canyon autumn forest brutalist concrete retro print",
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    group: "developer",
    tagline: "Rain-washed midnight indigo lit by electric storm blue, violet & crisp cyan reflections",
    mood: "Nocturnal Tokyo streets after rain, moody urban architecture, storm-blue neon horizons & twilight skies",
    polarity: "dark",
    oledBlack: false,
    minDarkRatio: 0.2,
    lumaRange: [0.08, 0.44],
    chromaRange: [0.04, 0.22],
    palette: [
      "#16161e",
      "#1a1b26",
      "#24283b",
      "#7aa2f7",
      "#bb9af7",
      "#7dcfff",
      "#f7768e",
      "#c0caf5",
    ],
    gradeStrength: 0.36,
    protectHighlights: 0.65,
    preserveLuminance: 0.85,
    wallhavenQueries: [
      ["tokyo night rain photography", "1a1b26"],
      ["cyberpunk city blue night art", ""],
      ["dark neon street reflection japan", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_night_scenes",
      "Featured_pictures_of_Japan",
    ],
    optionalQuery: "moody midnight tokyo rain street blue violet neon skyline",
  },
  {
    id: "nord",
    name: "Nord",
    group: "developer",
    tagline: "Arctic polar-night slate paired with frosted glacier cyan, fjord blue & aurora moss",
    mood: "Misty Scandinavian fjords, glacial twilight ridges, winter pine silhouettes & soft northern-lights skies",
    polarity: "dark",
    oledBlack: false,
    minDarkRatio: 0.14,
    lumaRange: [0.14, 0.54],
    chromaRange: [0.02, 0.14],
    palette: [
      "#2e3440",
      "#3b4252",
      "#4c566a",
      "#88c0d0",
      "#81a1c1",
      "#5e81ac",
      "#a3be8c",
      "#eceff4",
    ],
    gradeStrength: 0.36,
    protectHighlights: 0.72,
    preserveLuminance: 0.86,
    wallhavenQueries: [
      ["nordic fjord misty mountains", "2e3440"],
      ["iceland twilight snow mountain", ""],
      ["aurora borealis pine lake night", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_mountains",
      "Featured_pictures_of_forests",
    ],
    nasaQuery: "earth night aurora iss",
    optionalQuery: "nordic arctic fjord snow mountain misty slate blue twilight aurora",
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    group: "developer",
    tagline: "Plum-charcoal dusk softened by dusty rose petals, iris lavender, pine foam & warm gold",
    mood: "Dreamy twilight botanicals, rose-tinted alpine alpenglow, moody editorial still lifes & dusk coastlines",
    polarity: "dark",
    oledBlack: false,
    minDarkRatio: 0.18,
    lumaRange: [0.1, 0.48],
    chromaRange: [0.02, 0.16],
    palette: [
      "#191724",
      "#1f1d2e",
      "#26233a",
      "#ebbcba",
      "#c4a7e7",
      "#9ccfd8",
      "#f6c177",
      "#e0def4",
    ],
    gradeStrength: 0.36,
    protectHighlights: 0.68,
    preserveLuminance: 0.85,
    wallhavenQueries: [
      ["pink dusk mountain night illustration", ""],
      ["moody lavender rose twilight sky", ""],
      ["alena aenami twilight landscape", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_sunsets",
      "Featured_pictures_of_landscapes",
    ],
    optionalQuery: "dusky plum twilight rose alpenglow misty coast moody pastel",
  },
  {
    id: "kanagawa",
    name: "Kanagawa",
    group: "developer",
    tagline: "Sumi-ink indigo shadows illuminated by Hokusai wave blue, autumn vermilion & antique gold",
    mood: "Japanese coastal twilight, stylized woodblock ocean waves, lantern-lit temple mists & cedar peaks",
    polarity: "dark",
    oledBlack: false,
    minDarkRatio: 0.18,
    lumaRange: [0.1, 0.48],
    chromaRange: [0.03, 0.16],
    palette: [
      "#16161d",
      "#1f1f28",
      "#2a2a37",
      "#7e9cd8",
      "#957fb8",
      "#c34043",
      "#dca561",
      "#dcd7ba",
    ],
    gradeStrength: 0.36,
    protectHighlights: 0.68,
    preserveLuminance: 0.85,
    wallhavenQueries: [
      ["japanese ocean wave dark art", ""],
      ["dark mount fuji night illustration", ""],
      ["moody japan temple mist night", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_Japan",
      "Featured_pictures_of_landscapes",
    ],
    optionalQuery: "japanese indigo ocean wave dark sumi ink autumn lantern twilight",
  },
  {
    id: "oled-continuum",
    name: "OLED Continuum",
    group: "oled",
    tagline: "True #000000 QD-OLED abyss with sculpted refractive glass, deep-space nebulae & cyan-violet light",
    mood: "Pure-black QD-OLED sculpted 3D glass ribbons, James Webb deep-space nebulae & crisp luminous arcs",
    polarity: "dark",
    oledBlack: true,
    minDarkRatio: 0.35,
    lumaRange: [0.04, 0.34],
    chromaRange: [0.03, 0.24],
    palette: [
      "#000000",
      "#080912",
      "#6775e4",
      "#8c5cd6",
      "#00d4ff",
      "#fd4663",
    ],
    gradeStrength: 0.42,
    protectHighlights: 0.6,
    preserveLuminance: 0.82,
    wallhavenQueries: [
      ["abstract 3d glass dark", "000000"],
      ["minimalist dark oled", "000000"],
      ["nebula space deep black", "000000"],
    ],
    wikimediaCategories: ["Featured_pictures_of_astronomy"],
    nasaQuery: "webb nebula deep space",
    optionalQuery: "pure black background abstract 3d glass neon cyan violet deep space",
  },
  {
    id: "leica-noir",
    name: "Leica Noir",
    group: "oled",
    tagline: "Silver-gelatin monochrome darkroom print in true #000000 OLED black with a single darkroom red dot",
    mood: "High-contrast black-and-white architectural studies, stark alpine peaks, fog & silver-gelatin darkroom light",
    polarity: "dark",
    oledBlack: true,
    minDarkRatio: 0.32,
    lumaRange: [0.0, 0.38],
    chromaRange: [0.0, 0.05],
    palette: [
      "#000000",
      "#141414",
      "#2a2a2a",
      "#7c8088",
      "#d8dce2",
      "#c92a2a",
    ],
    gradeStrength: 0.24,
    protectHighlights: 0.78,
    preserveLuminance: 0.9,
    wallhavenQueries: [
      ["black and white monochrome architecture dark", "000000"],
      ["monochrome mountain dark photography", "000000"],
      ["black and white minimalist shadow", "000000"],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_architecture",
      "Featured_pictures_of_mountains",
    ],
    optionalQuery: "high contrast black and white monochrome architecture dark shadows silver gelatin",
  },
  {
    id: "braun-atelier",
    name: "Braun Atelier",
    group: "editorial",
    tagline: "Sunlit Dieter Rams alabaster chassis, matte graphite geometry & a single signal-orange cue",
    mood: "Minimalist Bauhaus & modernist concrete facades, warm limestone daylight shadows & calm negative space",
    polarity: "light",
    oledBlack: false,
    minDarkRatio: 0.0,
    lumaRange: [0.6, 0.93],
    chromaRange: [0.01, 0.16],
    palette: [
      "#f2efe9",
      "#e5e2da",
      "#beb7aa",
      "#585246",
      "#1e1a13",
      "#ea5b0c",
      "#417350",
    ],
    gradeStrength: 0.22,
    protectHighlights: 0.85,
    preserveLuminance: 0.92,
    wallhavenQueries: [
      ["minimalist architecture concrete daylight", ""],
      ["bauhaus modern architecture", ""],
      ["minimalist white building shadow", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_architecture",
      "Featured_pictures_of_clouds",
    ],
    optionalQuery: "minimalist bauhaus concrete architecture warm alabaster daylight shadow",
  },
  {
    id: "kyoto-washi",
    name: "Kyoto Washi",
    group: "editorial",
    tagline: "Handmade warm mulberry washi paper, aizome indigo wash & restrained vermilion hanko seal",
    mood: "Misty Japanese mountain ink washes, cedar temples in morning fog & museum ukiyo-e woodblock prints",
    polarity: "light",
    oledBlack: false,
    minDarkRatio: 0.0,
    lumaRange: [0.54, 0.92],
    chromaRange: [0.02, 0.18],
    palette: [
      "#f2efea",
      "#e5e2dc",
      "#beb8ab",
      "#3b578a",
      "#b83a29",
      "#685528",
      "#1d1a14",
    ],
    gradeStrength: 0.24,
    protectHighlights: 0.84,
    preserveLuminance: 0.92,
    wallhavenQueries: [
      ["japan mist mountain photography light", ""],
      ["ukiyo-e woodblock print japanese", ""],
      ["minimalist sumi-e ink wash painting", ""],
    ],
    wikimediaCategories: [
      "Featured_pictures_of_Japan",
      "Ukiyo-e_prints_by_Utagawa_Hiroshige",
    ],
    optionalQuery: "misty kyoto cedar mountain morning light japanese woodblock sumi-e ink",
  },
  {
    id: "acid-pop",
    name: "Acid Pop",
    group: "editorial",
    tagline: "Bauhaus warm cream canvas electrified by cobalt blue, hot coral pink, acid mint & sunshine gold",
    mood: "Playful Neo-Pop & Bauhaus geometric art, crisp daylight architectural color-blocking & kinetic graphic posters",
    polarity: "light",
    oledBlack: false,
    minDarkRatio: 0.0,
    lumaRange: [0.54, 0.94],
    chromaRange: [0.06, 0.34],
    palette: [
      "#fff9f0",
      "#f4e8ff",
      "#2b4eff",
      "#ff2e7a",
      "#00b380",
      "#ffb703",
      "#18132e",
    ],
    gradeStrength: 0.3,
    protectHighlights: 0.78,
    preserveLuminance: 0.88,
    wallhavenQueries: [
      ["colorful geometric abstract bright", ""],
      ["bauhaus colorful minimalist vector", ""],
      ["colorful modern architecture sky", ""],
    ],
    wikimediaCategories: ["Featured_pictures_of_architecture"],
    optionalQuery: "colorful bauhaus pop art geometric cobalt coral mint cream daylight",
  },
];

export function getThemeById(id: string): ThemePaletteSpec {
  return CURATED_THEMES.find((theme) => theme.id === id) ?? CURATED_THEMES[0];
}

// ---------------------------------------------------------------------------
// OKLCH Custom Theme Generator (Exact Harmony Rules & Surface Archetypes)
// ---------------------------------------------------------------------------

interface SurfaceSpec {
  label: string;
  polarity: Polarity;
  oledBlack: boolean;
  baseL: number;
  baseC: number;
  baseH: number;
  elevStep: number;
  midStep: number;
  tintBias: number;
}

const SURFACE_SPECS: Record<SurfaceArchetype, SurfaceSpec> = {
  "oled-void": {
    label: "OLED Void",
    polarity: "dark",
    oledBlack: true,
    baseL: 0.0,
    baseC: 0.0,
    baseH: 0.0,
    elevStep: 0.182,
    midStep: 0.34,
    tintBias: 0.15,
  },
  "matte-dark": {
    label: "Matte Dark",
    polarity: "dark",
    oledBlack: false,
    baseL: 0.218,
    baseC: 0.006,
    baseH: 271.1,
    elevStep: 0.056,
    midStep: 0.19,
    tintBias: 0.7,
  },
  "warm-espresso": {
    label: "Warm Espresso",
    polarity: "dark",
    oledBlack: false,
    baseL: 0.1838,
    baseC: 0.0052,
    baseH: 67.5,
    elevStep: 0.06,
    midStep: 0.2,
    tintBias: 0.55,
  },
  "cool-slate": {
    label: "Cool Slate",
    polarity: "dark",
    oledBlack: false,
    baseL: 0.2066,
    baseC: 0.0142,
    baseH: 253.2,
    elevStep: 0.058,
    midStep: 0.195,
    tintBias: 0.65,
  },
  "warm-paper": {
    label: "Warm Paper",
    polarity: "light",
    oledBlack: false,
    baseL: 0.9535,
    baseC: 0.0131,
    baseH: 82.4,
    elevStep: -0.044,
    midStep: -0.17,
    tintBias: 0.5,
  },
  "gallery-white": {
    label: "Gallery White",
    polarity: "light",
    oledBlack: false,
    baseL: 0.9703,
    baseC: 0.007,
    baseH: 88.6,
    elevStep: -0.042,
    midStep: -0.17,
    tintBias: 0.3,
  },
};

function blendSurfaceOklch(
  baseL: number,
  baseC: number,
  baseH: number,
  tintH: number,
  tintStrength: number,
): [number, number, number] {
  const baseRad = (baseH * Math.PI) / 180.0;
  let a = baseC * Math.cos(baseRad);
  let b = baseC * Math.sin(baseRad);
  if (tintStrength > 0) {
    const tRad = (tintH * Math.PI) / 180.0;
    a += tintStrength * Math.cos(tRad);
    b += tintStrength * Math.sin(tRad);
  }
  const C = Math.min(0.036, Math.hypot(a, b));
  const H = C > 1e-7 ? ((Math.atan2(b, a) * 180.0) / Math.PI + 360.0) % 360.0 : 0.0;
  return [baseL, C, H];
}

function deriveHarmonyLch(
  primaryLch: [number, number, number],
  harmony: HarmonyRule,
): [[number, number, number], [number, number, number]] {
  const [pL, pC, pH] = primaryLch;

  if (harmony === "monochrome-dot") {
    return [
      [pL, 0.0, 0.0],
      [pL, 0.0, 0.0],
    ];
  }

  const baseC = pC >= 0.015 ? Math.max(pC, 0.08) : 0.005;
  let secH: number;
  let terH: number;
  let secScale: number;
  let terScale: number;

  if (harmony === "warm-cool") {
    if (pH < 125.0 || pH >= 330.0) {
      secH = (pH + 155.0) % 360.0;
      terH = (secH + 35.0) % 360.0;
    } else {
      const t = clamp((pH - 125.0) / 205.0, 0.0, 1.0);
      secH = 82.0 - t * 44.0;
      terH = (secH + 34.0) % 360.0;
    }
    secScale = 0.84;
    terScale = 0.76;
  } else if (harmony === "split-complementary") {
    secH = (pH + 150.0) % 360.0;
    terH = (pH + 210.0) % 360.0;
    secScale = 0.86;
    terScale = 0.78;
  } else if (harmony === "complementary") {
    secH = (pH + 180.0) % 360.0;
    terH = (pH + 30.0) % 360.0;
    secScale = 0.68;
    terScale = 0.66;
  } else {
    // analogous
    secH = (pH + 35.0) % 360.0;
    terH = (pH + 325.0) % 360.0;
    secScale = 0.82;
    terScale = 0.75;
  }

  let secC = baseC * secScale;
  let terC = baseC * terScale;
  if (harmony === "complementary") {
    secC = Math.min(secC, 0.145);
    terC = Math.min(terC, 0.135);
  }

  return [
    [pL, secC, secH],
    [pL, terC, terH],
  ];
}

function tuneAccentHex(
  lch: [number, number, number],
  polarity: Polarity,
  achromatic = false,
): string {
  const [L, C, H] = lch;
  if (achromatic || C < 0.012) {
    const targetL = polarity === "dark" ? clamp(L, 0.68, 0.82) : clamp(L, 0.34, 0.46);
    return oklchToHex(targetL, Math.min(C, 0.006), H);
  }
  if (polarity === "dark") {
    const targetL = clamp(L, 0.68, 0.82);
    const targetC = Math.min(C, 0.21);
    return oklchToHex(targetL, targetC, H);
  }
  const targetL = clamp(L, 0.44, 0.56);
  const targetC = Math.min(C, 0.2);
  return oklchToHex(targetL, targetC, H);
}

function hueDescriptor(hueDeg: number, chroma: number): string {
  if (chroma < 0.02) return "monochrome";
  const h = ((hueDeg % 360) + 360) % 360;
  if (h < 28 || h >= 340) return "crimson";
  if (h < 62) return "amber";
  if (h < 105) return "gold";
  if (h < 165) return "emerald";
  if (h < 218) return "cyan";
  if (h < 275) return "cobalt";
  if (h < 318) return "violet";
  return "rose";
}

export function generateOklchTheme(opts: {
  seedHex: string;
  secondaryHex?: string;
  harmony: HarmonyRule;
  surface: SurfaceArchetype;
  name?: string;
}): ThemePaletteSpec {
  const surf = SURFACE_SPECS[opts.surface] ?? SURFACE_SPECS["matte-dark"];
  const [sr, sg, sb] = hexToRgb01(opts.seedHex);
  const primaryLch = srgbToOklch(sr, sg, sb);
  const [pL, pC, pH] = primaryLch;

  let [secLch, terLch] = deriveHarmonyLch(primaryLch, opts.harmony);
  if (opts.secondaryHex) {
    try {
      const [r2, g2, b2] = hexToRgb01(opts.secondaryHex);
      secLch = srgbToOklch(r2, g2, b2);
    } catch {
      // fall back to harmony-derived secondary
    }
  }

  const isMonoDot = opts.harmony === "monochrome-dot";
  const tintStrength = surf.oledBlack || isMonoDot ? 0.0 : surf.tintBias * Math.min(0.016, pC * 0.1);

  const baseHex = surf.oledBlack
    ? "#000000"
    : oklchToHex(...blendSurfaceOklch(surf.baseL, surf.baseC, surf.baseH, pH, tintStrength));

  const elevL = clamp(surf.baseL + surf.elevStep, 0.16, 0.94);
  const elevHex = oklchToHex(
    ...blendSurfaceOklch(elevL, surf.baseC * 1.15, surf.baseH, pH, tintStrength * 1.1),
  );

  const midL = clamp(surf.baseL + surf.midStep, 0.28, 0.8);
  const midHex = oklchToHex(
    ...blendSurfaceOklch(midL, surf.baseC * 1.25, surf.baseH, pH, tintStrength * 1.2),
  );

  const primaryHex = tuneAccentHex([pL, pC, pH], surf.polarity, false);
  const secondaryHex = isMonoDot
    ? oklchToHex(surf.polarity === "dark" ? 0.58 : 0.48, 0.0, 0.0)
    : tuneAccentHex(secLch, surf.polarity, false);
  const tertiaryHex = isMonoDot
    ? oklchToHex(surf.polarity === "dark" ? 0.8 : 0.3, 0.0, 0.0)
    : tuneAccentHex(terLch, surf.polarity, false);

  const inkHex =
    surf.polarity === "dark"
      ? oklchToHex(surf.oledBlack ? 0.9 : 0.92, isMonoDot ? 0.0 : 0.012, pH)
      : oklchToHex(0.22, isMonoDot ? 0.0 : 0.014, pH);

  const palette = Array.from(
    new Set([baseHex, elevHex, midHex, primaryHex, secondaryHex, tertiaryHex, inkHex]),
  );

  const hueWord = hueDescriptor(pH, pC);
  const primaryHexNoHash = primaryHex.slice(1);
  const displayName =
    opts.name?.trim() || `${surf.label} · ${hueWord[0].toUpperCase()}${hueWord.slice(1)}`;
  const slug =
    "custom-" +
    displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36);

  const wallhavenQueries: Array<[string, string]> = surf.oledBlack
    ? [
        [`minimalist dark ${hueWord}`, "000000"],
        [`abstract 3d ${hueWord} black`, "000000"],
        [`nebula dark space ${hueWord}`, "000000"],
      ]
    : surf.polarity === "light"
      ? [
          [`minimalist light ${hueWord} architecture`, ""],
          [`bright pastel ${hueWord} landscape`, ""],
          [`editorial ${hueWord} paper art`, ""],
        ]
      : [
          [`dark moody ${hueWord} landscape`, primaryHexNoHash],
          [`minimalist twilight ${hueWord} art`, ""],
          [`atmospheric ${hueWord} night photography`, ""],
        ];

  return {
    id: slug || "custom-oklch",
    name: displayName,
    group: "custom",
    tagline: `OKLCH ${opts.harmony.replace("-", " ")} harmony on ${surf.label.toLowerCase()} surfaces`,
    mood: `Custom ${surf.polarity}-mode OKLCH palette anchored in ${hueWord} (${opts.seedHex.toLowerCase()}) with ${opts.harmony} counterpoint`,
    polarity: surf.polarity,
    oledBlack: surf.oledBlack,
    minDarkRatio: surf.oledBlack ? 0.34 : surf.polarity === "dark" ? 0.16 : 0.0,
    lumaRange: surf.oledBlack
      ? [0.02, 0.36]
      : surf.polarity === "light"
        ? [0.54, 0.94]
        : [0.1, 0.5],
    chromaRange: isMonoDot
      ? [0.0, 0.07]
      : surf.polarity === "light"
        ? [0.02, 0.22]
        : [0.02, 0.22],
    palette,
    gradeStrength: surf.oledBlack ? 0.4 : surf.polarity === "light" ? 0.26 : 0.36,
    protectHighlights: surf.polarity === "light" ? 0.82 : 0.68,
    preserveLuminance: surf.polarity === "light" ? 0.9 : 0.85,
    wallhavenQueries,
    wikimediaCategories:
      surf.polarity === "light"
        ? ["Featured_pictures_of_architecture", "Featured_pictures_of_clouds"]
        : ["Featured_pictures_of_landscapes", "Featured_pictures_of_night_scenes"],
    optionalQuery: `${surf.polarity} ${hueWord} minimalist atmospheric wallpaper`,
  };
}

// ---------------------------------------------------------------------------
// Flexible Hex Palette Parser (CSS, Base16 YAML, Kitty, Alacritty, TOML, Raw)
// ---------------------------------------------------------------------------

function normalizeHexMatch(hexDigits: string): string {
  const lower = hexDigits.toLowerCase();
  if (lower.length === 3) {
    return "#" + lower[0] + lower[0] + lower[1] + lower[1] + lower[2] + lower[2];
  }
  return "#" + lower.slice(0, 6);
}

/**
 * Extract unique lowercase `#rrggbb` colors preserving first-seen order from
 * raw hex lists, CSS custom properties, Base16 YAML, Kitty, Alacritty, or TOML snippets.
 */
export function parseHexPaletteInput(raw: string): string[] {
  if (!raw || typeof raw !== "string") return [];

  const seen = new Set<string>();
  const out: string[] = [];

  const add = (digits: string) => {
    const norm = normalizeHexMatch(digits);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  };

  // Single left-to-right pass preserving source order across all supported formats:
  // 1) #rrggbb or #rrggbbaa
  // 2) #rgb
  // 3) 0xrrggbb (Alacritty YAML)
  // 4) Keyed bare 6-digit hex (Base16 YAML: base00: "1d2021", color0 = 'ffffff', etc.)
  // 5) Unprefixed 6-digit hex token containing at least one digit (or uniform like 000000/ffffff)
  const tokenRe =
    /#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?(?![0-9a-fA-F])|#([0-9a-fA-F]{3})(?![0-9a-fA-F])|\b0[xX]([0-9a-fA-F]{6})(?![0-9a-fA-F])|(?:\b(?:base[0-9a-fA-F]{2}|color\d{1,2}|foreground|background|cursor|accent|primary|secondary|tertiary|surface|outline|text|bg|fg)\s*[:=]\s*["']?)([0-9a-fA-F]{6})(?=["'\s,;\])}]|$)|(?:^|[\s,;"'\[(:=])([0-9a-fA-F]{6})(?=$|[\s,;"'\])};])/gm;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(raw)) !== null) {
    if (m[1]) {
      add(m[1]);
    } else if (m[2]) {
      add(m[2]);
    } else if (m[3]) {
      add(m[3]);
    } else if (m[4]) {
      add(m[4]);
    } else if (m[5]) {
      const tok = m[5].toLowerCase();
      // Reject English words made solely of a-f letters (e.g. "coffee", "facade", "decade")
      const hasDigit = /\d/.test(tok);
      const isUniform = /^([0-9a-f])\1{5}$/.test(tok);
      if (hasDigit || isUniform) {
        add(tok);
      }
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// OKLab K-Means Screenshot Theme Extractor
// ---------------------------------------------------------------------------

interface LabCluster {
  L: number;
  a: number;
  b: number;
  chroma: number;
  weight: number;
  hex: string;
}

function oklabDist(a: [number, number, number], b: [number, number, number]): number {
  const dL = a[0] - b[0];
  const dA = (a[1] - b[1]) * 1.8;
  const dB = (a[2] - b[2]) * 1.8;
  return Math.sqrt(dL * dL + dA * dA + dB * dB);
}

/**
 * Extract a cohesive 6-7 color ThemePaletteSpec from an arbitrary desktop screenshot
 * or reference image via OKLab k-means clustering, automatic dark/light polarity
 * detection, and QD-OLED pure-black sensing.
 */
export function extractThemeFromScreenshot(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): ThemePaletteSpec {
  const totalPixels = Math.max(1, width * height);
  const step = Math.max(1, Math.floor(totalPixels / 2400));
  const sampleCount = Math.ceil(totalPixels / step);

  const samples = new Float32Array(sampleCount * 3);
  const lumas = new Float32Array(sampleCount);
  const inv255 = 1.0 / 255.0;

  let sumL = 0.0;
  let darkCount = 0;
  let pureBlackCount = 0;
  let sumChroma = 0.0;

  for (let si = 0, pi = 0; pi < totalPixels && si < sampleCount; pi += step, si++) {
    const off = pi * 4;
    const r8 = rgba[off];
    const g8 = rgba[off + 1];
    const b8 = rgba[off + 2];

    if (r8 === 0 && g8 === 0 && b8 === 0) {
      pureBlackCount++;
    }

    const [L, a, b] = srgbToOklab(r8 * inv255, g8 * inv255, b8 * inv255);
    samples[si * 3] = L;
    samples[si * 3 + 1] = a;
    samples[si * 3 + 2] = b;
    lumas[si] = L;
    sumL += L;
    if (L < 0.14) darkCount++;
    sumChroma += Math.hypot(a, b);
  }

  const meanL = sumL / sampleCount;
  const darkRatio = darkCount / sampleCount;
  const pureBlackRatio = pureBlackCount / sampleCount;
  const meanChroma = sumChroma / sampleCount;

  const sortedL = Float32Array.from(lumas).sort();
  const medianL = sortedL[Math.floor(sampleCount / 2)];

  const polarity: Polarity = meanL * 0.5 + medianL * 0.5 >= 0.54 ? "light" : "dark";
  const oledBlack =
    polarity === "dark" && (pureBlackRatio >= 0.18 || (darkRatio >= 0.45 && medianL < 0.16));

  const { centers, weights } = kmeansOklab(samples, 8, 10);
  const clusters: LabCluster[] = [];
  for (let c = 0; c < weights.length; c++) {
    if (weights[c] <= 0) continue;
    const L = centers[c * 3];
    const a = centers[c * 3 + 1];
    const b = centers[c * 3 + 2];
    const [r, g, bRgb] = oklabToSrgb(L, a, b);
    clusters.push({
      L,
      a,
      b,
      chroma: Math.hypot(a, b),
      weight: weights[c],
      hex: rgb01ToHex(r, g, bRgb),
    });
  }

  const selected: Array<{ lab: [number, number, number]; hex: string; chroma: number }> = [];
  const tryAdd = (hex: string, lab: [number, number, number], minDist: number): boolean => {
    if (selected.some((s) => s.hex === hex)) return false;
    if (selected.some((s) => oklabDist(s.lab, lab) < minDist)) return false;
    selected.push({ lab, hex, chroma: Math.hypot(lab[1], lab[2]) });
    return true;
  };

  if (oledBlack) {
    tryAdd("#000000", [0, 0, 0], 0.0);
  }

  // 1. Anchor base surface from dominant dark/light extreme
  const significant = clusters.filter((c) => c.weight >= 0.025);
  const pool = significant.length > 0 ? significant : clusters;
  const baseSorted = [...pool].sort((a, b) =>
    polarity === "dark" ? a.L - b.L : b.L - a.L,
  );
  if (baseSorted[0]) {
    tryAdd(baseSorted[0].hex, [baseSorted[0].L, baseSorted[0].a, baseSorted[0].b], 0.06);
  }

  // 2. Pick up to 3 vivid, well-separated chromatic accents
  const bySalience = [...clusters].sort(
    (a, b) => b.chroma * Math.sqrt(b.weight + 0.01) - a.chroma * Math.sqrt(a.weight + 0.01),
  );
  let accentCount = 0;
  for (const cl of bySalience) {
    if (accentCount >= 3) break;
    if (cl.chroma < 0.028) continue;
    if (tryAdd(cl.hex, [cl.L, cl.a, cl.b], 0.075)) {
      accentCount++;
    }
  }

  // 3. Fill remaining slots up to 6-7 anchors by cluster weight
  const byWeight = [...clusters].sort((a, b) => b.weight - a.weight);
  for (const cl of byWeight) {
    if (selected.length >= 7) break;
    tryAdd(cl.hex, [cl.L, cl.a, cl.b], 0.06);
  }

  // 4. Pad gently if the screenshot had very few distinct colors (e.g. minimalist capture)
  const fallbackTargets =
    polarity === "dark"
      ? [
          [0.18, 0.008],
          [0.34, 0.012],
          [0.55, 0.015],
          [0.75, 0.012],
          [0.9, 0.008],
        ]
      : [
          [0.94, 0.008],
          [0.82, 0.012],
          [0.64, 0.014],
          [0.44, 0.014],
          [0.22, 0.01],
        ];
  const refHue = selected.find((s) => s.chroma > 0.02)
    ? (() => {
        const s = selected.find((x) => x.chroma > 0.02)!;
        return ((Math.atan2(s.lab[2], s.lab[1]) * 180) / Math.PI + 360) % 360;
      })()
    : 240;

  for (const [tL, tC] of fallbackTargets) {
    if (selected.length >= 6) break;
    const hex = oklchToHex(tL, tC, refHue);
    const [r, g, b] = hexToRgb01(hex);
    tryAdd(hex, srgbToOklab(r, g, b), 0.05);
  }

  // Sort cleanly: OLED #000000 pinned first, then ordered by polarity lightness
  selected.sort((a, b) => {
    if (oledBlack && a.hex === "#000000") return -1;
    if (oledBlack && b.hex === "#000000") return 1;
    return polarity === "dark" ? a.lab[0] - b.lab[0] : b.lab[0] - a.lab[0];
  });

  const palette = selected.slice(0, 7).map((s) => s.hex);
  const topAccent =
    [...selected].sort((a, b) => b.chroma - a.chroma)[0] ?? selected[selected.length - 1];
  const topHueDeg =
    topAccent && topAccent.chroma > 0.015
      ? ((Math.atan2(topAccent.lab[2], topAccent.lab[1]) * 180) / Math.PI + 360) % 360
      : 0;
  const hueWord = hueDescriptor(topHueDeg, topAccent?.chroma ?? 0);

  return {
    id: `extracted-${Date.now().toString(36)}`,
    name: oledBlack
      ? "Extracted OLED Palette"
      : polarity === "light"
        ? "Extracted Light Palette"
        : "Extracted Dark Palette",
    group: "custom",
    tagline: `Sampled via OKLab k-means (${polarity} polarity${oledBlack ? ", true #000 OLED" : ""})`,
    mood: `Screenshot-matched ${polarity}-mode palette centered around ${hueWord} with ${palette.length} perceptual anchors`,
    polarity,
    oledBlack,
    minDarkRatio: oledBlack ? 0.32 : polarity === "dark" ? 0.15 : 0.0,
    lumaRange: oledBlack
      ? [0.02, 0.38]
      : polarity === "light"
        ? [Math.max(0.48, roundRange(meanL - 0.22)), Math.min(0.96, roundRange(meanL + 0.2))]
        : [Math.max(0.05, roundRange(meanL - 0.18)), Math.min(0.58, roundRange(meanL + 0.22))],
    chromaRange: [
      Math.max(0.0, roundRange(meanChroma - 0.05)),
      Math.min(0.32, Math.max(0.08, roundRange(meanChroma + 0.1))),
    ],
    palette,
    gradeStrength: oledBlack ? 0.4 : polarity === "light" ? 0.26 : 0.35,
    protectHighlights: polarity === "light" ? 0.8 : 0.68,
    preserveLuminance: polarity === "light" ? 0.88 : 0.84,
    wallhavenQueries: oledBlack
      ? [
          [`minimalist dark ${hueWord}`, "000000"],
          [`abstract dark ${hueWord}`, "000000"],
        ]
      : [
          [`${polarity} minimalist ${hueWord} landscape`, ""],
          [`atmospheric ${hueWord} art`, ""],
        ],
    wikimediaCategories:
      polarity === "light"
        ? ["Featured_pictures_of_architecture", "Featured_pictures_of_clouds"]
        : ["Featured_pictures_of_landscapes", "Featured_pictures_of_night_scenes"],
    optionalQuery: `${polarity} ${hueWord} atmospheric wallpaper`,
  };
}

function roundRange(v: number): number {
  return Math.round(v * 100) / 100;
}
