"use client";

import React, { useMemo } from "react";
import {
  Battery,
  Folder,
  Globe,
  Image as ImageIcon,
  Terminal,
  Wifi,
} from "lucide-react";

export type MockupOsId = "macos" | "windows" | "hyprland" | "phone";

interface DesktopMockupOverlayProps {
  os: MockupOsId;
}

export const MOCKUP_OS_OPTIONS: Array<{ id: MockupOsId; label: string }> = [
  { id: "macos", label: "macOS" },
  { id: "windows", label: "Win 11" },
  { id: "hyprland", label: "Hyprland" },
  { id: "phone", label: "Phone" },
];

export function DesktopMockupOverlay({ os }: DesktopMockupOverlayProps) {
  const dateLabels = useMemo(() => {
    const now = new Date();
    const longDate = now.toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    const shortDate = now.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
    const dd = String(now.getDate()).padStart(2, "0");
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const yyyy = now.getFullYear();
    return {
      longDate,
      shortDate,
      numericDate: `${dd}-${mm}-${yyyy}`,
    };
  }, []);

  if (os === "phone") {
    return (
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-4 select-none sm:p-5">
        {/* Status Bar */}
        <div className="flex items-center justify-between text-[11px] font-medium text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
          <span className="font-mono-tabular">9:41</span>
          <div className="flex items-center gap-1.5">
            <Wifi className="h-3.5 w-3.5" />
            <Battery className="h-3.5 w-3.5" />
          </div>
        </div>

        {/* Center Lockscreen Clock */}
        <div className="mb-auto mt-4 flex flex-col items-center text-center text-white drop-shadow-[0_4px_18px_rgba(0,0,0,0.75)] sm:mt-6">
          <div className="text-[11px] font-medium tracking-wide opacity-90 sm:text-xs">
            {dateLabels.longDate}
          </div>
          <div className="font-display text-4xl leading-none font-semibold tracking-tight sm:text-5xl lg:text-6xl">
            09:41
          </div>
        </div>

        {/* Bottom Home Indicator & Lock Pill */}
        <div className="flex flex-col items-center gap-2.5 sm:gap-3">
          <div className="flex w-full max-w-[180px] items-center justify-between sm:max-w-[220px]">
            <div className="h-7 w-7 rounded-full border border-white/20 bg-black/45 backdrop-blur-md sm:h-9 sm:w-9" />
            <div className="h-7 w-7 rounded-full border border-white/20 bg-black/45 backdrop-blur-md sm:h-9 sm:w-9" />
          </div>
          <div className="h-1 w-24 rounded-full bg-white/80 shadow sm:w-28" />
        </div>
      </div>
    );
  }

  if (os === "hyprland") {
    return (
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-2.5 select-none">
        {/* Waybar Floating Top Pill */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 rounded-full border border-white/15 bg-black/60 px-3 py-1 font-mono-tabular text-[10px] text-white/90 backdrop-blur-md">
            <span className="text-[var(--accent)]">●</span>
            <span>1</span>
            <span className="opacity-45">2</span>
            <span className="opacity-45">3</span>
            <span className="opacity-45">4</span>
          </div>
          <div className="rounded-full border border-white/15 bg-black/60 px-3 py-1 font-mono-tabular text-[10px] font-medium text-white backdrop-blur-md">
            {dateLabels.shortDate} · 21:30
          </div>
          <div className="flex items-center gap-2 rounded-full border border-white/15 bg-black/60 px-3 py-1 font-mono-tabular text-[10px] text-white/90 backdrop-blur-md">
            <span>CPU 8%</span>
            <Wifi className="h-3 w-3" />
            <span>94%</span>
          </div>
        </div>

        {/* Subtle Minimal Corner Clock Widget */}
        <div className="mb-auto mt-8 ml-5 text-white/90 drop-shadow-[0_2px_12px_rgba(0,0,0,0.85)]">
          <div className="font-display text-4xl leading-none font-light tracking-tight">
            21:30
          </div>
          <div className="mt-1 font-mono-tabular text-[11px] tracking-wider uppercase opacity-80">
            Hyprland · Workspace 1
          </div>
        </div>
      </div>
    );
  }

  if (os === "windows") {
    return (
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between select-none">
        {/* Classic Top-Left Desktop Icons (hidden on compact mobile landscape frames) */}
        <div className="hidden flex-col gap-3 p-4 md:flex">
          {[
            { label: "Projects", icon: Folder },
            { label: "Browser", icon: Globe },
            { label: "Terminal", icon: Terminal },
          ].map(({ label, icon: Icon }) => (
            <div key={label} className="flex w-14 flex-col items-center gap-1 text-center">
              <div className="flex h-9 w-9 items-center justify-center rounded-[6px] border border-white/20 bg-black/35 text-white shadow-md backdrop-blur-sm">
                <Icon className="h-4 w-4" />
              </div>
              <span className="text-[10px] font-medium text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">
                {label}
              </span>
            </div>
          ))}
        </div>

        {/* Windows 11 Frosted Bottom Taskbar */}
        <div className="flex h-10 items-center justify-between border-t border-white/15 bg-black/55 px-4 text-white/90 backdrop-blur-xl">
          <div className="text-[10px] opacity-80">18°C Clear</div>
          <div className="flex items-center gap-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className={`h-6 w-6 rounded-[5px] border ${
                  i === 0
                    ? "border-sky-400/50 bg-sky-400/30"
                    : "border-white/15 bg-white/12"
                }`}
              />
            ))}
          </div>
          <div className="flex items-center gap-2 font-mono-tabular text-[10px]">
            <Wifi className="h-3 w-3" />
            <div className="text-right leading-tight">
              <div>21:30</div>
              <div className="text-[9px] opacity-75">{dateLabels.numericDate}</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Default: macOS Desktop
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between select-none">
      {/* Translucent macOS Menu Bar */}
      <div className="flex h-6 items-center justify-between bg-black/45 px-3 text-[11px] font-medium text-white backdrop-blur-md">
        <div className="flex items-center gap-3">
          <svg
            viewBox="0 0 14 14"
            aria-hidden="true"
            className="h-3 w-3 shrink-0 fill-current opacity-95"
          >
            <circle cx="7" cy="7" r="4.5" />
          </svg>
          <span>Finder</span>
          <span className="hidden opacity-80 sm:inline">File</span>
          <span className="hidden opacity-80 sm:inline">Edit</span>
          <span className="hidden opacity-80 sm:inline">View</span>
        </div>
        <div className="flex items-center gap-2.5 font-mono-tabular text-[10px]">
          <Wifi className="h-3 w-3" />
          <Battery className="h-3.5 w-3.5" />
          <span>{dateLabels.shortDate} 9:30 PM</span>
        </div>
      </div>

      {/* Right-aligned macOS Desktop Icons (hidden on compact mobile landscape frames) */}
      <div className="ml-auto hidden flex-col gap-3 p-4 md:flex">
        {[
          { label: "Macintosh HD", icon: Folder },
          { label: "Wallpapers", icon: ImageIcon },
        ].map(({ label, icon: Icon }) => (
          <div key={label} className="flex w-16 flex-col items-center gap-1 text-center">
            <div className="flex h-9 w-9 items-center justify-center rounded-[7px] border border-white/25 bg-white/15 text-white shadow-md backdrop-blur-sm">
              <Icon className="h-4 w-4" />
            </div>
            <span className="text-[10px] font-medium text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">
              {label}
            </span>
          </div>
        ))}
      </div>

      {/* Frosted macOS Dock */}
      <div className="mx-auto mb-2.5 flex items-center gap-2 rounded-2xl border border-white/20 bg-white/12 px-3 py-1.5 shadow-[0_8px_32px_rgba(0,0,0,0.5)] backdrop-blur-xl">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <div
            key={i}
            className="h-8 w-8 rounded-[9px] border border-white/20 bg-gradient-to-b from-white/25 to-white/10 shadow-sm"
          />
        ))}
      </div>
    </div>
  );
}
