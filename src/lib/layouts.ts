import type { GradePresetId, LayoutPreset } from "./types";

export const GRADE_PRESETS: Record<
  Exclude<GradePresetId, "custom">,
  {
    label: string;
    strength: number;
    preserveLuminance: number;
    protectHighlights: number;
    description: string;
  }
> = {
  off: {
    label: "Original",
    strength: 0.0,
    preserveLuminance: 1.0,
    protectHighlights: 1.0,
    description: "Unmodified source artwork with zero OKLab color grading",
  },
  whisper: {
    label: "Whisper",
    strength: 0.18,
    preserveLuminance: 0.94,
    protectHighlights: 0.85,
    description: "Subtle temperature nudge keeping highlights & photo soul intact",
  },
  balanced: {
    label: "Balanced",
    strength: 0.36,
    preserveLuminance: 0.85,
    protectHighlights: 0.65,
    description: "Natural palette harmony with protected bright whites",
  },
  full: {
    label: "Full Palette",
    strength: 0.62,
    preserveLuminance: 0.72,
    protectHighlights: 0.25,
    description: "Strong stylized color-shift toward the active theme palette",
  },
};

export const LAYOUT_PRESETS: LayoutPreset[] = [
  {
    id: "hyprland-top",
    name: "Hyprland Top Bar",
    shortName: "Hypr Top",
    os: "linux",
    aspectRatio: "16:9",
    bar: {
      position: "top",
      rect: [0.015, 0.012, 0.97, 0.036],
      label: "Top Bar",
    },
    dock: null,
    widgets: [
      {
        id: "clock",
        label: "Clock",
        kind: "clock",
        rect: [0.04, 0.08, 0.22, 0.16],
      },
      {
        id: "calendar",
        label: "Calendar",
        kind: "calendar",
        rect: [0.76, 0.08, 0.2, 0.24],
      },
      {
        id: "lyrics",
        label: "Lyrics",
        kind: "lyrics",
        rect: [0.04, 0.78, 0.28, 0.14],
      },
    ],
  },
  {
    id: "hyprland-left",
    name: "Hyprland Left Rail",
    shortName: "Left Rail",
    os: "linux",
    aspectRatio: "16:9",
    bar: {
      position: "left",
      rect: [0.008, 0.018, 0.034, 0.964],
      label: "Left Rail",
    },
    dock: null,
    widgets: [
      {
        id: "clock",
        label: "Clock",
        kind: "clock",
        rect: [0.075, 0.07, 0.22, 0.16],
      },
      {
        id: "sysmon",
        label: "Sysmon",
        kind: "sysmon",
        rect: [0.76, 0.7, 0.2, 0.22],
      },
    ],
  },
  {
    id: "macos",
    name: "macOS Desktop",
    shortName: "macOS",
    os: "macos",
    aspectRatio: "16:10",
    bar: {
      position: "top",
      rect: [0.0, 0.0, 1.0, 0.028],
      label: "Menu Bar",
    },
    dock: {
      position: "bottom",
      rect: [0.28, 0.915, 0.44, 0.07],
      label: "Dock",
    },
    widgets: [
      {
        id: "clock",
        label: "Clock",
        kind: "clock",
        rect: [0.78, 0.06, 0.18, 0.15],
      },
      {
        id: "weather",
        label: "Weather",
        kind: "custom",
        rect: [0.78, 0.23, 0.18, 0.14],
      },
    ],
  },
  {
    id: "windows-11",
    name: "Windows 11",
    shortName: "Win 11",
    os: "windows",
    aspectRatio: "16:9",
    bar: {
      position: "bottom",
      rect: [0.0, 0.945, 1.0, 0.055],
      label: "Taskbar",
    },
    dock: null,
    widgets: [
      {
        id: "clock",
        label: "Clock",
        kind: "clock",
        rect: [0.03, 0.06, 0.2, 0.16],
      },
      {
        id: "calendar",
        label: "Calendar",
        kind: "calendar",
        rect: [0.03, 0.25, 0.2, 0.24],
      },
      {
        id: "media",
        label: "Media",
        kind: "media",
        rect: [0.03, 0.52, 0.2, 0.15],
      },
    ],
  },
  {
    id: "ultrawide",
    name: "21:9 Ultrawide",
    shortName: "21:9 Wide",
    os: "linux",
    aspectRatio: "21:9",
    bar: {
      position: "top",
      rect: [0.25, 0.016, 0.5, 0.038],
      label: "Top Pill",
    },
    dock: null,
    widgets: [
      {
        id: "clock",
        label: "Clock",
        kind: "clock",
        rect: [0.03, 0.07, 0.16, 0.17],
      },
      {
        id: "sysmon",
        label: "Sysmon",
        kind: "sysmon",
        rect: [0.81, 0.07, 0.16, 0.19],
      },
      {
        id: "media",
        label: "Media",
        kind: "media",
        rect: [0.81, 0.76, 0.16, 0.16],
      },
    ],
  },
  {
    id: "phone-lockscreen",
    name: "Phone Lockscreen",
    shortName: "Mobile",
    os: "mobile",
    aspectRatio: "9:19.5",
    bar: {
      position: "top",
      rect: [0.0, 0.0, 1.0, 0.04],
      label: "Status Bar",
    },
    dock: {
      position: "bottom",
      rect: [0.12, 0.87, 0.76, 0.09],
      label: "Lock Controls",
    },
    widgets: [
      {
        id: "clock",
        label: "Clock",
        kind: "clock",
        rect: [0.16, 0.1, 0.68, 0.18],
      },
      {
        id: "calendar",
        label: "Date & Next",
        kind: "calendar",
        rect: [0.2, 0.29, 0.6, 0.08],
      },
    ],
  },
  {
    id: "minimal",
    name: "Minimal (No Chrome)",
    shortName: "Minimal",
    os: "minimal",
    aspectRatio: "16:9",
    bar: null,
    dock: null,
    widgets: [],
  },
];

export function getLayoutById(id: string): LayoutPreset {
  return LAYOUT_PRESETS.find((preset) => preset.id === id) ?? LAYOUT_PRESETS[0];
}
