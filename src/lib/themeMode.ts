export type ThemeMode = "dark" | "light";

export const THEME_STORAGE_KEY = "wallroom:theme_mode_v1";

type ThemeListener = (mode: ThemeMode) => void;
const listeners = new Set<ThemeListener>();

export function loadThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    const domAttr = document.documentElement.getAttribute("data-theme");
    if (domAttr === "light" || domAttr === "dark") return domAttr;
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage errors
  }
  return "dark";
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof window === "undefined") return;
  try {
    document.documentElement.setAttribute("data-theme", mode);
    document.documentElement.style.colorScheme = mode;
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
  for (const fn of listeners) {
    try {
      fn(mode);
    } catch {
      // ignore listener errors
    }
  }
}

export function toggleThemeMode(): ThemeMode {
  const next: ThemeMode = loadThemeMode() === "dark" ? "light" : "dark";
  applyThemeMode(next);
  return next;
}

export function subscribeThemeMode(listener: ThemeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
