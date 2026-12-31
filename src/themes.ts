export type ThemeBase = "dark" | "light";

export interface DeveloperTheme {
  id: string;
  name: string;
  family: string;
  base: ThemeBase;
  colors: {
    canvas: string;      // slate-950
    sidebar: string;     // slate-900
    surface: string;     // slate-800
    borderStrong: string; // slate-700
    mutedBorder: string; // slate-600
    textMuted: string;   // slate-500
    textSecondary: string; // slate-400
    textBody: string;    // slate-300
    textStrong: string;  // slate-200
    textPrimary: string; // slate-100
    textBright: string;  // slate-50
    accent: string;          // indigo-600 (primary button fill)
    accentHover: string;     // indigo-500 (hover fill)
    accentLight: string;     // indigo-400 (icons / links)
    accentText: string;      // indigo-300 & indigo-200 (active badge text)
    accentBright: string;    // indigo-100 & indigo-50 (high-contrast active item text)
    accentSoft: string;      // indigo-950 (tinted pill / button bg)
    accentSoftHover: string; // indigo-900 (hover bg over tinted pill / button)
    accentFg: string;        // readable text on accent button
    swatches: [string, string, string, string]; // red, green, yellow, blue/purple preview dots
  };
}

export const DEVELOPER_THEMES: DeveloperTheme[] = [
  // ======================== DARK THEMES ========================
  {
    id: "helena-dark",
    name: "Helena Dark",
    family: "Built-in",
    base: "dark",
    colors: {
      canvas: "#0b0d12",
      sidebar: "#12151e",
      surface: "#1c2130",
      borderStrong: "#2a3145",
      mutedBorder: "#3b445e",
      textMuted: "#7984a3",
      textSecondary: "#9aa5c4",
      textBody: "#c7d0e6",
      textStrong: "#e2e8f5",
      textPrimary: "#f1f4fb",
      textBright: "#ffffff",
      accent: "#525be8",
      accentHover: "#464fd9",
      accentLight: "#818cf8",
      accentText: "#a5b4fc",
      accentBright: "#eef2ff",
      accentSoft: "#1d2147",
      accentSoftHover: "#282e61",
      accentFg: "#ffffff",
      swatches: ["#f87171", "#34d399", "#fbbf24", "#818cf8"],
    },
  },
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    family: "Catppuccin",
    base: "dark",
    colors: {
      canvas: "#1e1e2e",
      sidebar: "#181825",
      surface: "#313244",
      borderStrong: "#45475a",
      mutedBorder: "#585b70",
      textMuted: "#8c92ac",
      textSecondary: "#a6adc8",
      textBody: "#bac2de",
      textStrong: "#cdd6f4",
      textPrimary: "#dce0f5",
      textBright: "#f5e0dc",
      accent: "#7c32df",
      accentHover: "#6c24cc",
      accentLight: "#cba6f7",
      accentText: "#d5b6fa",
      accentBright: "#f3e8ff",
      accentSoft: "#2d2246",
      accentSoftHover: "#3b2c5c",
      accentFg: "#ffffff",
      swatches: ["#f38ba8", "#a6e3a1", "#f9e2af", "#cba6f7"],
    },
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    family: "Tokyo Night",
    base: "dark",
    colors: {
      canvas: "#1a1b26",
      sidebar: "#16161e",
      surface: "#24283b",
      borderStrong: "#343b58",
      mutedBorder: "#414868",
      textMuted: "#7882ad",
      textSecondary: "#95a0cc",
      textBody: "#b2bae0",
      textStrong: "#c8d0f6",
      textPrimary: "#dce3fa",
      textBright: "#eef2ff",
      accent: "#3d59a1",
      accentHover: "#324b8c",
      accentLight: "#7aa2f7",
      accentText: "#93b4fa",
      accentBright: "#e8f0ff",
      accentSoft: "#1f2745",
      accentSoftHover: "#2a355c",
      accentFg: "#ffffff",
      swatches: ["#f7768e", "#9ece6a", "#e0af68", "#7aa2f7"],
    },
  },
  {
    id: "dracula",
    name: "Dracula",
    family: "Dracula",
    base: "dark",
    colors: {
      canvas: "#282a36",
      sidebar: "#21222c",
      surface: "#343746",
      borderStrong: "#44475a",
      mutedBorder: "#565a72",
      textMuted: "#8695c7",
      textSecondary: "#a7b2da",
      textBody: "#d6d8e5",
      textStrong: "#eceef5",
      textPrimary: "#f8f8f2",
      textBright: "#ffffff",
      accent: "#7247c9",
      accentHover: "#6239b5",
      accentLight: "#bd93f9",
      accentText: "#c9a6fb",
      accentBright: "#f3ebff",
      accentSoft: "#35284f",
      accentSoftHover: "#453466",
      accentFg: "#ffffff",
      swatches: ["#ff5555", "#50fa7b", "#f1fa8c", "#bd93f9"],
    },
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    family: "Rosé Pine",
    base: "dark",
    colors: {
      canvas: "#191724",
      sidebar: "#1f1d2e",
      surface: "#26233a",
      borderStrong: "#393552",
      mutedBorder: "#524f67",
      textMuted: "#85809e",
      textSecondary: "#a09cbb",
      textBody: "#c5c1d8",
      textStrong: "#e0def4",
      textPrimary: "#eceaf8",
      textBright: "#faf4ed",
      accent: "#7d57a8",
      accentHover: "#6c4896",
      accentLight: "#c4a7e7",
      accentText: "#cfb6ee",
      accentBright: "#f5eeff",
      accentSoft: "#2e2442",
      accentSoftHover: "#3d3057",
      accentFg: "#ffffff",
      swatches: ["#eb6f92", "#9ccfd8", "#f6c177", "#c4a7e7"],
    },
  },
  {
    id: "gruvbox-dark",
    name: "Gruvbox Dark",
    family: "Gruvbox",
    base: "dark",
    colors: {
      canvas: "#282828",
      sidebar: "#1d2021",
      surface: "#3c3836",
      borderStrong: "#504945",
      mutedBorder: "#665c54",
      textMuted: "#9c8d7d",
      textSecondary: "#b8aa95",
      textBody: "#d5c4a1",
      textStrong: "#ebdbb2",
      textPrimary: "#f2e5bc",
      textBright: "#fbf1c7",
      accent: "#9e630c",
      accentHover: "#875308",
      accentLight: "#fabd2f",
      accentText: "#fcd056",
      accentBright: "#fef3c7",
      accentSoft: "#3d2f18",
      accentSoftHover: "#4f3d20",
      accentFg: "#ffffff",
      swatches: ["#fb4934", "#b8bb26", "#fabd2f", "#83a598"],
    },
  },
  {
    id: "one-dark",
    name: "One Dark",
    family: "Atom One",
    base: "dark",
    colors: {
      canvas: "#282c34",
      sidebar: "#21252b",
      surface: "#2f343f",
      borderStrong: "#3e4451",
      mutedBorder: "#4b5263",
      textMuted: "#828b9c",
      textSecondary: "#9ba5b8",
      textBody: "#b8c0ce",
      textStrong: "#d5dbe6",
      textPrimary: "#e8ecf2",
      textBright: "#ffffff",
      accent: "#2d6fb0",
      accentHover: "#245d96",
      accentLight: "#61afef",
      accentText: "#7ec0f5",
      accentBright: "#e8f4ff",
      accentSoft: "#1d3147",
      accentSoftHover: "#27415e",
      accentFg: "#ffffff",
      swatches: ["#e06c75", "#98c379", "#e5c07b", "#61afef"],
    },
  },
  {
    id: "nord",
    name: "Nord",
    family: "Nord",
    base: "dark",
    colors: {
      canvas: "#2e3440",
      sidebar: "#272c36",
      surface: "#3b4252",
      borderStrong: "#434c5e",
      mutedBorder: "#4c566a",
      textMuted: "#8b98b0",
      textSecondary: "#a7b4ca",
      textBody: "#d8dee9",
      textStrong: "#e5e9f0",
      textPrimary: "#eceff4",
      textBright: "#ffffff",
      accent: "#4c6f99",
      accentHover: "#3f5e85",
      accentLight: "#88c0d0",
      accentText: "#9ad0df",
      accentBright: "#eef8fb",
      accentSoft: "#25384a",
      accentSoftHover: "#30485e",
      accentFg: "#ffffff",
      swatches: ["#bf616a", "#a3be8c", "#ebcb8b", "#88c0d0"],
    },
  },
  {
    id: "everforest-dark",
    name: "Everforest Dark",
    family: "Everforest",
    base: "dark",
    colors: {
      canvas: "#2d353b",
      sidebar: "#232a2e",
      surface: "#343f44",
      borderStrong: "#475258",
      mutedBorder: "#56635f",
      textMuted: "#8f9d93",
      textSecondary: "#a8b5ab",
      textBody: "#c7bfa8",
      textStrong: "#d3c6aa",
      textPrimary: "#e2d9c3",
      textBright: "#f3ead3",
      accent: "#597544",
      accentHover: "#4a6337",
      accentLight: "#a7c080",
      accentText: "#b7cf94",
      accentBright: "#eff5e6",
      accentSoft: "#2e3d2b",
      accentSoftHover: "#3b4f37",
      accentFg: "#ffffff",
      swatches: ["#e67e80", "#a7c080", "#dbbc7f", "#7fbbb3"],
    },
  },
  {
    id: "solarized-dark",
    name: "Solarized Dark",
    family: "Solarized",
    base: "dark",
    colors: {
      canvas: "#002b36",
      sidebar: "#073642",
      surface: "#0d414f",
      borderStrong: "#1a5261",
      mutedBorder: "#2d6574",
      textMuted: "#7d969c",
      textSecondary: "#9bb1b4",
      textBody: "#b0c2c3",
      textStrong: "#d5dedd",
      textPrimary: "#eee8d5",
      textBright: "#fdf6e3",
      accent: "#197a73",
      accentHover: "#146660",
      accentLight: "#2aa198",
      accentText: "#56cbc2",
      accentBright: "#e8faf8",
      accentSoft: "#083e42",
      accentSoftHover: "#0e5156",
      accentFg: "#ffffff",
      swatches: ["#dc322f", "#859900", "#b58900", "#268bd2"],
    },
  },

  // ======================== LIGHT THEMES ========================
  {
    id: "helena-light",
    name: "Helena Light",
    family: "Built-in",
    base: "light",
    colors: {
      canvas: "#ffffff",
      sidebar: "#f6f7fa",
      surface: "#eef0f6",
      borderStrong: "#d7dce6",
      mutedBorder: "#c4cbd8",
      textMuted: "#5c6473",
      textSecondary: "#434c5c",
      textBody: "#333c4d",
      textStrong: "#1f2937",
      textPrimary: "#111827",
      textBright: "#030712",
      accent: "#4f46e5",
      accentHover: "#4338ca",
      accentLight: "#4338ca",
      accentText: "#3730a3",
      accentBright: "#1e1b4b",
      accentSoft: "#e0e7ff",
      accentSoftHover: "#c7d2fe",
      accentFg: "#ffffff",
      swatches: ["#dc2626", "#059669", "#d97706", "#4f46e5"],
    },
  },
  {
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    family: "Catppuccin",
    base: "light",
    colors: {
      canvas: "#eff1f5",
      sidebar: "#e6e9ef",
      surface: "#dce0e8",
      borderStrong: "#c4c9d6",
      mutedBorder: "#b0b6c6",
      textMuted: "#61657a",
      textSecondary: "#4f5368",
      textBody: "#3f4358",
      textStrong: "#2f3347",
      textPrimary: "#232638",
      textBright: "#141624",
      accent: "#7c32df",
      accentHover: "#6b23cc",
      accentLight: "#7c32df",
      accentText: "#5b1fb3",
      accentBright: "#2e1065",
      accentSoft: "#e4d8fa",
      accentSoftHover: "#d4c1f7",
      accentFg: "#ffffff",
      swatches: ["#d20f39", "#40a02b", "#df8e1d", "#8839ef"],
    },
  },
  {
    id: "tokyo-night-light",
    name: "Tokyo Night Light",
    family: "Tokyo Night",
    base: "light",
    colors: {
      canvas: "#e6e7ed",
      sidebar: "#d9dbe3",
      surface: "#cfd2dc",
      borderStrong: "#b6bac9",
      mutedBorder: "#9fa5b8",
      textMuted: "#565a6e",
      textSecondary: "#43475c",
      textBody: "#34394d",
      textStrong: "#242940",
      textPrimary: "#181d30",
      textBright: "#0e111f",
      accent: "#2e4d82",
      accentHover: "#243e6b",
      accentLight: "#2e4d82",
      accentText: "#1f3761",
      accentBright: "#10203b",
      accentSoft: "#cfd9ec",
      accentSoftHover: "#bacae6",
      accentFg: "#ffffff",
      swatches: ["#8c4351", "#485e30", "#8f5e15", "#34548a"],
    },
  },
  {
    id: "rose-pine-dawn",
    name: "Rosé Pine Dawn",
    family: "Rosé Pine",
    base: "light",
    colors: {
      canvas: "#faf4ed",
      sidebar: "#f2e9e1",
      surface: "#e9dfd6",
      borderStrong: "#d4c8be",
      mutedBorder: "#bfb2a8",
      textMuted: "#6c6680",
      textSecondary: "#57526d",
      textBody: "#45405c",
      textStrong: "#35304d",
      textPrimary: "#28233d",
      textBright: "#191529",
      accent: "#725592",
      accentHover: "#5f447d",
      accentLight: "#725592",
      accentText: "#523870",
      accentBright: "#2b1a40",
      accentSoft: "#ebe2f2",
      accentSoftHover: "#dcd0e8",
      accentFg: "#ffffff",
      swatches: ["#b4637a", "#56949f", "#ea9d34", "#907aa9"],
    },
  },
  {
    id: "gruvbox-light",
    name: "Gruvbox Light",
    family: "Gruvbox",
    base: "light",
    colors: {
      canvas: "#fbf1c7",
      sidebar: "#f2e5bc",
      surface: "#ebdbb2",
      borderStrong: "#d5c4a1",
      mutedBorder: "#bdae93",
      textMuted: "#665c54",
      textSecondary: "#504945",
      textBody: "#3c3836",
      textStrong: "#282828",
      textPrimary: "#1d2021",
      textBright: "#121415",
      accent: "#995f0a",
      accentHover: "#804e06",
      accentLight: "#995f0a",
      accentText: "#734404",
      accentBright: "#3d2302",
      accentSoft: "#f0dfb6",
      accentSoftHover: "#e6cf98",
      accentFg: "#ffffff",
      swatches: ["#cc241d", "#79740e", "#b57614", "#076678"],
    },
  },
  {
    id: "one-light",
    name: "One Light",
    family: "Atom One",
    base: "light",
    colors: {
      canvas: "#fafafa",
      sidebar: "#f0f0f1",
      surface: "#e5e5e6",
      borderStrong: "#cfcfd3",
      mutedBorder: "#b9b9bf",
      textMuted: "#5e616b",
      textSecondary: "#494d57",
      textBody: "#383a42",
      textStrong: "#272930",
      textPrimary: "#1b1d24",
      textBright: "#0d0e12",
      accent: "#2d62d6",
      accentHover: "#2250b8",
      accentLight: "#2d62d6",
      accentText: "#1d46a3",
      accentBright: "#10285e",
      accentSoft: "#dce7fd",
      accentSoftHover: "#c4d8fc",
      accentFg: "#ffffff",
      swatches: ["#e45649", "#50a14f", "#c18401", "#4078f2"],
    },
  },
  {
    id: "solarized-light",
    name: "Solarized Light",
    family: "Solarized",
    base: "light",
    colors: {
      canvas: "#fdf6e3",
      sidebar: "#eee8d5",
      surface: "#e4ddc8",
      borderStrong: "#cfc6ae",
      mutedBorder: "#b8ae95",
      textMuted: "#576c73",
      textSecondary: "#455b63",
      textBody: "#2f4750",
      textStrong: "#073642",
      textPrimary: "#002b36",
      textBright: "#001b22",
      accent: "#17756e",
      accentHover: "#125f59",
      accentLight: "#17756e",
      accentText: "#0d5751",
      accentBright: "#002b36",
      accentSoft: "#d6edea",
      accentSoftHover: "#bfe3de",
      accentFg: "#ffffff",
      swatches: ["#dc322f", "#859900", "#b58900", "#268bd2"],
    },
  },
];

export function getThemeById(themeId?: string | null): DeveloperTheme {
  return (
    DEVELOPER_THEMES.find((t) => t.id === themeId) ?? DEVELOPER_THEMES[0]
  );
}

export function applyThemeToDocument(themeId?: string | null): DeveloperTheme {
  const theme = getThemeById(themeId);
  const root = document.documentElement;
  const c = theme.colors;

  root.dataset.theme = theme.id;
  root.dataset.themeBase = theme.base;
  root.style.colorScheme = theme.base;

  // Remap Tailwind v4 slate + indigo tokens so every surface, border, text & accent adapts automatically.
  root.style.setProperty("--color-slate-950", c.canvas);
  root.style.setProperty("--color-slate-900", c.sidebar);
  root.style.setProperty("--color-slate-800", c.surface);
  root.style.setProperty("--color-slate-700", c.borderStrong);
  root.style.setProperty("--color-slate-600", c.mutedBorder);
  root.style.setProperty("--color-slate-500", c.textMuted);
  root.style.setProperty("--color-slate-400", c.textSecondary);
  root.style.setProperty("--color-slate-300", c.textBody);
  root.style.setProperty("--color-slate-200", c.textStrong);
  root.style.setProperty("--color-slate-100", c.textPrimary);
  root.style.setProperty("--color-slate-50", c.textBright);

  root.style.setProperty("--color-indigo-950", c.accentSoft);
  root.style.setProperty("--color-indigo-900", c.accentSoftHover);
  root.style.setProperty("--color-indigo-600", c.accent);
  root.style.setProperty("--color-indigo-500", c.accentHover);
  root.style.setProperty("--color-indigo-400", c.accentLight);
  root.style.setProperty("--color-indigo-300", c.accentText);
  root.style.setProperty("--color-indigo-200", c.accentText);
  root.style.setProperty("--color-indigo-100", c.accentBright);
  root.style.setProperty("--color-indigo-50", c.accentBright);

  // Semantic helper variables for custom elements (markdown preview, scrollbar, swatches).
  root.style.setProperty("--helena-canvas", c.canvas);
  root.style.setProperty("--helena-sidebar", c.sidebar);
  root.style.setProperty("--helena-surface", c.surface);
  root.style.setProperty("--helena-border", c.borderStrong);
  root.style.setProperty("--helena-text", c.textPrimary);
  root.style.setProperty("--helena-text-muted", c.textSecondary);
  root.style.setProperty("--helena-accent", c.accent);
  root.style.setProperty("--helena-accent-fg", c.accentFg);
  root.style.backgroundColor = c.canvas;

  return theme;
}

export const STARTUP_PREFS_KEY = "helena.startupPrefs";

export interface StartupPrefsCache {
  themeId: string;
  canvas: string;
  base: "dark" | "light";
  language: "auto" | "en" | "zh";
}

export function readCachedStartupPrefs(): StartupPrefsCache | null {
  try {
    const raw = localStorage.getItem(STARTUP_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StartupPrefsCache>;
    if (!parsed || typeof parsed.themeId !== "string") return null;
    const theme = getThemeById(parsed.themeId);
    const language =
      parsed.language === "en" || parsed.language === "zh" || parsed.language === "auto"
        ? parsed.language
        : "auto";
    return {
      themeId: theme.id,
      canvas: theme.colors.canvas,
      base: theme.base,
      language,
    };
  } catch {
    return null;
  }
}

export function cacheStartupPrefs(
  themeId?: string | null,
  language?: "auto" | "en" | "zh" | null,
): void {
  try {
    const theme = getThemeById(themeId);
    const payload: StartupPrefsCache = {
      themeId: theme.id,
      canvas: theme.colors.canvas,
      base: theme.base,
      language:
        language === "en" || language === "zh" || language === "auto"
          ? language
          : "auto",
    };
    localStorage.setItem(STARTUP_PREFS_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage failures
  }
}

// Re-apply tokens immediately if theme definitions hot-reload during dev.
if (
  typeof document !== "undefined" &&
  document.documentElement.dataset.theme
) {
  applyThemeToDocument(document.documentElement.dataset.theme);
}
