import type { ThemeSwitchStrategy } from "./types.ts";

export type ThemeMode = "light" | "dark" | "system" | (string & {});

export interface ThemeTargetElement {
  readonly classList: {
    readonly length?: number;
    add(...tokens: string[]): void;
    remove(...tokens: string[]): void;
    [index: number]: string | undefined;
  };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  style?: { colorScheme?: string };
}

export interface ThemeControllerOptions {
  readonly strategy?: ThemeSwitchStrategy;
  readonly baseTheme?: "light" | "dark";
  readonly storageKey?: string;
  readonly themes?: readonly string[];
  readonly defaultTheme?: ThemeMode;
  readonly target?: ThemeTargetElement | null;
}

export interface ThemeState {
  readonly theme: ThemeMode;
  readonly resolvedTheme: string;
  readonly strategy: ThemeSwitchStrategy;
}

export interface ThemeController {
  getTheme(): ThemeMode;
  getResolvedTheme(): string;
  getState(): ThemeState;
  setTheme(next: ThemeMode): ThemeState;
  cycleTheme(): ThemeState;
  subscribe(listener: (state: ThemeState) => void): () => void;
  destroy(): void;
}

function readStoredTheme(storageKey: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(storageKey);
    return raw ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredTheme(storageKey: string, value: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(storageKey, value);
  } catch {
    // ignore storage quota or privacy-mode errors
  }
}

function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

function resolveThemeMode(theme: ThemeMode): string {
  if (theme === "system") return getSystemPrefersDark() ? "dark" : "light";
  return theme;
}

function applyThemeToElement(
  el: ThemeTargetElement | null,
  resolved: string,
  strategy: ThemeSwitchStrategy,
  baseTheme: "light" | "dark",
  knownCustomThemes: ReadonlySet<string>
): void {
  if (!el) return;
  el.classList.remove("dark");
  if (baseTheme === "dark") el.classList.remove("light");
  for (const custom of knownCustomThemes) {
    el.classList.remove(`theme-${custom}`);
  }
  const len = el.classList.length ?? 0;
  for (let i = len - 1; i >= 0; i--) {
    const cls = el.classList[i];
    if (cls && cls.startsWith("theme-")) {
      el.classList.remove(cls);
    }
  }

  if (strategy === "data-theme") {
    el.setAttribute("data-theme", resolved);
  } else {
    if (strategy === "class") {
      if (baseTheme === "dark" && resolved === "light") {
        el.classList.add("light");
      } else if (baseTheme === "light" && resolved === "dark") {
        el.classList.add("dark");
      }
    }
    if (resolved !== "light" && resolved !== "dark") {
      el.classList.add(`theme-${resolved}`);
      el.setAttribute("data-theme", resolved);
    } else {
      el.removeAttribute("data-theme");
    }
  }

  if (el.style) {
    el.style.colorScheme = resolved === "dark" ? "dark" : "light";
  }
}

/** Create an SSR-safe zero-dependency theme controller synced with localStorage and prefers-color-scheme. */
export function createThemeController(options: ThemeControllerOptions = {}): ThemeController {
  const strategy: ThemeSwitchStrategy = options.strategy ?? "class";
  const baseTheme: "light" | "dark" = options.baseTheme ?? "light";
  const storageKey = options.storageKey ?? "kiku-theme";
  const defaultTheme: ThemeMode = options.defaultTheme ?? "system";
  const themes = Array.from(
    new Set(options.themes && options.themes.length > 0 ? options.themes : ["light", "dark"])
  );
  const knownCustomThemes = new Set(themes.filter((t) => t !== "light" && t !== "dark" && t !== "system"));

  const getTarget = (): ThemeTargetElement | null => {
    if (options.target !== undefined) return options.target;
    if (typeof document !== "undefined") return document.documentElement;
    return null;
  };

  let currentTheme: ThemeMode = (readStoredTheme(storageKey) as ThemeMode | null) ?? defaultTheme;
  let resolvedTheme = resolveThemeMode(currentTheme);
  let destroyed = false;
  const listeners = new Set<(state: ThemeState) => void>();

  const getState = (): ThemeState => ({
    theme: currentTheme,
    resolvedTheme,
    strategy,
  });

  const notify = () => {
    const snap = getState();
    for (const listener of listeners) listener(snap);
  };

  const syncDom = () => {
    resolvedTheme = resolveThemeMode(currentTheme);
    if (resolvedTheme !== "light" && resolvedTheme !== "dark") {
      knownCustomThemes.add(resolvedTheme);
    }
    applyThemeToElement(getTarget(), resolvedTheme, strategy, baseTheme, knownCustomThemes);
  };

  syncDom();

  const mql =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;

  const onMediaChange = () => {
    if (destroyed || currentTheme !== "system") return;
    syncDom();
    notify();
  };

  const onStorage = (ev: StorageEvent) => {
    if (destroyed || (ev.key !== null && ev.key !== storageKey)) return;
    const raw = ev.key === null ? readStoredTheme(storageKey) : (ev.newValue ? ev.newValue : null);
    const next = (raw as ThemeMode | null) ?? defaultTheme;
    if (next === currentTheme) return;
    currentTheme = next;
    syncDom();
    notify();
  };

  if (mql && typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onMediaChange);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", onStorage);
  }

  return {
    getTheme: () => currentTheme,
    getResolvedTheme: () => resolvedTheme,
    getState,
    setTheme(next: ThemeMode): ThemeState {
      currentTheme = next;
      writeStoredTheme(storageKey, next);
      syncDom();
      notify();
      return getState();
    },
    cycleTheme(): ThemeState {
      const active = currentTheme === "system" ? resolvedTheme : currentTheme;
      const idx = themes.indexOf(active);
      const next = themes[(idx === -1 ? 0 : idx + 1) % themes.length] ?? "light";
      return this.setTheme(next);
    },
    subscribe(listener: (state: ThemeState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      listeners.clear();
      if (mql && typeof mql.removeEventListener === "function") {
        mql.removeEventListener("change", onMediaChange);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("storage", onStorage);
      }
    },
  };
}

/** Generate a tiny (<600B) synchronous inline <head> init script to eliminate dark-mode FOUC before first paint. */
export function getThemeInitScript(options?: {
  strategy?: ThemeSwitchStrategy;
  baseTheme?: "light" | "dark";
  storageKey?: string;
  defaultTheme?: ThemeMode;
}): string {
  const strategy = options?.strategy ?? "class";
  const baseTheme = options?.baseTheme ?? "light";
  const storageKey = options?.storageKey ?? "kiku-theme";
  const defaultTheme = options?.defaultTheme ?? "system";
  const lit = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");
  if (baseTheme === "dark") {
    return `(function(){try{var k=${lit(storageKey)},d=${lit(defaultTheme)},s=${lit(strategy)},v=null;try{v=localStorage.getItem(k)}catch(_){}var t=v||d,r=t==="system"?(matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light"):t,e=document.documentElement;e.classList.remove("dark","light");if(s==="data-theme")e.setAttribute("data-theme",r);else{if(s==="class"&&r==="light")e.classList.add("light");if(r!=="light"&&r!=="dark"){e.classList.add("theme-"+r);e.setAttribute("data-theme",r)}else e.removeAttribute("data-theme")}e.style.colorScheme=r==="dark"?"dark":"light"}catch(_){}})();`;
  }
  return `(function(){try{var k=${lit(storageKey)},d=${lit(defaultTheme)},s=${lit(strategy)},v=null;try{v=localStorage.getItem(k)}catch(_){}var t=v||d,r=t==="system"?(matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light"):t,e=document.documentElement;e.classList.remove("dark");if(s==="data-theme")e.setAttribute("data-theme",r);else{if(s==="class"&&r==="dark")e.classList.add("dark");if(r!=="light"&&r!=="dark"){e.classList.add("theme-"+r);e.setAttribute("data-theme",r)}else e.removeAttribute("data-theme")}e.style.colorScheme=r==="dark"?"dark":"light"}catch(_){}})();`;
}
