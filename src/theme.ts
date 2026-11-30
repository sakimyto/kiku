import type { ThemeSwitchStrategy } from "./types.ts";

export type ThemeMode = "light" | "dark" | "system" | (string & {});

export interface ThemeTargetElement {
  readonly classList: { readonly length?: number; add(...tokens: string[]): void; remove(...tokens: string[]): void; [index: number]: string | undefined };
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

const safeStorage = (key: string, val?: string): string | null => {
  if (typeof localStorage === "undefined") return null;
  try {
    if (val !== undefined) { localStorage.setItem(key, val); return val; }
    return localStorage.getItem(key);
  } catch { return null; }
};

const resolveMode = (theme: ThemeMode): string => {
  if (theme !== "system") return theme;
  try { return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; }
  catch { return "light"; }
};

function applyTheme(el: ThemeTargetElement | null, resolved: string, strategy: ThemeSwitchStrategy, baseTheme: "light" | "dark", custom: ReadonlySet<string>): void {
  if (!el) return;
  el.classList.remove("dark");
  if (baseTheme === "dark") el.classList.remove("light");
  for (const c of custom) el.classList.remove(`theme-${c}`);
  for (let i = (el.classList.length ?? 0) - 1; i >= 0; i--) {
    const cls = el.classList[i];
    if (cls?.startsWith("theme-")) el.classList.remove(cls);
  }
  if (strategy === "data-theme") {
    el.setAttribute("data-theme", resolved);
  } else {
    if (strategy === "class") {
      if (baseTheme === "dark" && resolved === "light") el.classList.add("light");
      else if (baseTheme === "light" && resolved === "dark") el.classList.add("dark");
    }
    if (resolved !== "light" && resolved !== "dark") {
      el.classList.add(`theme-${resolved}`);
      el.setAttribute("data-theme", resolved);
    } else el.removeAttribute("data-theme");
  }
  if (el.style) el.style.colorScheme = resolved === "dark" ? "dark" : "light";
}

/** Create an SSR-safe zero-dependency theme controller synced with localStorage and prefers-color-scheme. */
export function createThemeController(options: ThemeControllerOptions = {}): ThemeController {
  const strategy: ThemeSwitchStrategy = options.strategy ?? "class";
  const baseTheme: "light" | "dark" = options.baseTheme ?? "light";
  const storageKey = options.storageKey ?? "kiku-theme";
  const defaultTheme: ThemeMode = options.defaultTheme ?? "system";
  const themes = Array.from(new Set(options.themes?.length ? options.themes : ["light", "dark"]));
  const custom = new Set(themes.filter((t) => t !== "light" && t !== "dark" && t !== "system"));
  const getTarget = (): ThemeTargetElement | null => options.target !== undefined ? options.target : typeof document !== "undefined" ? document.documentElement : null;

  let current: ThemeMode = (safeStorage(storageKey) as ThemeMode | null) ?? defaultTheme;
  let resolved = resolveMode(current);
  let destroyed = false;
  const listeners = new Set<(state: ThemeState) => void>();
  const getState = (): ThemeState => ({ theme: current, resolvedTheme: resolved, strategy });
  const notify = () => { const s = getState(); for (const l of listeners) l(s); };
  const sync = () => {
    resolved = resolveMode(current);
    if (resolved !== "light" && resolved !== "dark") custom.add(resolved);
    applyTheme(getTarget(), resolved, strategy, baseTheme, custom);
  };
  sync();

  const mql = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const onMedia = () => { if (!destroyed && current === "system") { sync(); notify(); } };
  const onStorage = (ev: StorageEvent) => {
    if (destroyed || ev.key !== storageKey) return;
    const next = (ev.newValue as ThemeMode | null) ?? defaultTheme;
    if (next !== current) { current = next; sync(); notify(); }
  };
  mql?.addEventListener?.("change", onMedia);
  if (typeof window !== "undefined") window.addEventListener?.("storage", onStorage);

  return {
    getTheme: () => current,
    getResolvedTheme: () => resolved,
    getState,
    setTheme(next) { current = next; safeStorage(storageKey, next); sync(); notify(); return getState(); },
    cycleTheme() {
      const idx = themes.indexOf(current === "system" ? resolved : current);
      return this.setTheme(themes[(idx === -1 ? 0 : idx + 1) % themes.length] ?? "light");
    },
    subscribe(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      listeners.clear();
      mql?.removeEventListener?.("change", onMedia);
      if (typeof window !== "undefined") window.removeEventListener?.("storage", onStorage);
    },
  };
}

/** Generate a tiny (<600B) synchronous inline <head> init script to eliminate dark-mode FOUC before first paint. */
export function getThemeInitScript(options?: { strategy?: ThemeSwitchStrategy; baseTheme?: "light" | "dark"; storageKey?: string; defaultTheme?: ThemeMode }): string {
  const lit = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");
  const isDarkBase = (options?.baseTheme ?? "light") === "dark";
  const rm = isDarkBase ? '"dark","light"' : '"dark"';
  const toggleCls = isDarkBase ? "light" : "dark";
  return `(function(){try{var k=${lit(options?.storageKey ?? "kiku-theme")},d=${lit(options?.defaultTheme ?? "system")},s=${lit(options?.strategy ?? "class")},t=localStorage.getItem(k)||d,r=t==="system"?(matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light"):t,e=document.documentElement;e.classList.remove(${rm});if(s==="data-theme")e.setAttribute("data-theme",r);else{if(s==="class"&&r==="${toggleCls}")e.classList.add("${toggleCls}");if(r!=="light"&&r!=="dark"){e.classList.add("theme-"+r);e.setAttribute("data-theme",r)}else e.removeAttribute("data-theme")}e.style.colorScheme=r==="dark"?"dark":"light"}catch(_){}})();`;
}
