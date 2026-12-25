// Only the published documentation loads the tag. Never use the Studio URL or editor state as event data.
(() => {
  if (window.kikuAnalytics) return;

  const ALLOWLIST = Object.freeze({
    copy_install: Object.freeze({
      surface: Object.freeze(["home", "docs", "lab", "studio", "other"]),
      target: Object.freeze(["quickstart", "mcp", "harness", "cli", "setup"]),
    }),
    try_lab: Object.freeze({
      surface: Object.freeze(["lab", "studio"]),
      action: Object.freeze(["select_exhibit", "toggle_state", "filter_category", "step_exhibit", "run_studio"]),
    }),
  });

  const SURFACE_BY_PATH = Object.freeze({
    "/": "home",
    "/ja/": "home",
    "/docs/": "docs",
    "/ja/docs/": "docs",
    "/lab/": "lab",
    "/ja/lab/": "lab",
    "/studio/": "studio",
    "/ja/studio/": "studio",
  });

  const TRY_LAB_RULES = Object.freeze([
    Object.freeze({ selector: "#exhibits button[data-key]", surface: "lab", action: "select_exhibit" }),
    Object.freeze({ selector: "#broken, #fixed", surface: "lab", action: "toggle_state" }),
    Object.freeze({ selector: "[data-lab-category]", surface: "lab", action: "filter_category" }),
    Object.freeze({ selector: "#lab-prev, #lab-next", surface: "lab", action: "step_exhibit" }),
    Object.freeze({
      selector: "#fix, #undo-fix, #retry-live, #peek-before, #preview-mobile, #preview-dark, #preview-xray, #load-file, #audit-sample, #launch, #audit-url-run",
      surface: "studio",
      action: "run_studio",
    }),
  ]);

  const canonical = document.querySelector('link[rel="canonical"]')?.href;
  if (location.origin !== "https://kiku.sakimyto.com" || location.href !== canonical ||
      navigator.globalPrivacyControl || navigator.doNotTrack === "1") {
    window.kikuTrack = () => false;
    return;
  }

  window.kikuAnalytics = true;
  const id = "G-S4896C0F2J";
  const queue = window.dataLayer ??= [];
  function gtag() { queue.push(arguments); }

  function isPlainRecord(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    if (proto === null || proto === Object.prototype) return true;
    return Object.getPrototypeOf(proto) === null &&
      typeof proto.constructor === "function" &&
      proto.constructor.name === "Object" &&
      Object.prototype.toString.call(value) === "[object Object]";
  }

  function sanitize(eventName, params) {
    if (typeof eventName !== "string" || !Object.hasOwn(ALLOWLIST, eventName)) return null;
    if (!isPlainRecord(params)) return null;

    const spec = ALLOWLIST[eventName];
    const expectedKeys = Object.keys(spec);
    if (Reflect.ownKeys(params).length !== expectedKeys.length) return null;

    const clean = {};
    for (const key of expectedKeys) {
      if (!Object.hasOwn(params, key)) return null;
      const desc = Object.getOwnPropertyDescriptor(params, key);
      if (!desc || !desc.enumerable || !Object.hasOwn(desc, "value")) return null;
      if (typeof desc.value !== "string" || desc.value.length > 32) return null;
      const allowed = spec[key];
      const idx = allowed.indexOf(desc.value);
      if (idx === -1) return null;
      clean[key] = allowed[idx];
    }
    return clean;
  }

  function track(eventName, params) {
    const clean = sanitize(eventName, params);
    if (!clean) return false;
    gtag("event", eventName, clean);
    return true;
  }

  function classifySurface(pathname) {
    return Object.hasOwn(SURFACE_BY_PATH, pathname) ? SURFACE_BY_PATH[pathname] : "other";
  }

  function classifyCopyTarget(button, surface) {
    const status = button.getAttribute?.("data-copy-status") || "";
    if (status === "beta-request") return null;
    if (button.id === "copy-audit-command") return "cli";
    if (status === "quickstart-copy") return "quickstart";
    const text = (button.getAttribute?.("data-copy-text") || "").toLowerCase();
    if (text.includes("mcp")) return "mcp";
    if (text.includes("--harness")) return "harness";
    if (button.id === "setup-copy-cli" || surface === "lab") return "setup";
    return "cli";
  }

  function isDisabled(button) {
    return Boolean(button.disabled || button.getAttribute?.("aria-disabled") === "true");
  }

  function onClick(event) {
    const target = event?.target;
    const el = target && typeof target.closest === "function"
      ? target
      : target?.parentElement && typeof target.parentElement.closest === "function"
        ? target.parentElement
        : null;
    if (!el) return;

    const surface = classifySurface(location.pathname);
    const copyButton = el.closest("[data-copy-text], #copy-audit-command, #setup-copy-cli");
    if (copyButton) {
      if (isDisabled(copyButton)) return;
      const copyTarget = classifyCopyTarget(copyButton, surface);
      if (copyTarget) track("copy_install", { surface, target: copyTarget });
      return;
    }

    for (const rule of TRY_LAB_RULES) {
      if (surface !== rule.surface) continue;
      const control = el.closest(rule.selector);
      if (control) {
        if (isDisabled(control)) return;
        track("try_lab", { surface: rule.surface, action: rule.action });
        return;
      }
    }
  }

  window.kikuTrack = track;
  gtag("consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  gtag("js", new Date());
  gtag("config", id, {
    page_location: canonical,
    page_referrer: "",
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  document.addEventListener?.("click", onClick, { capture: true, passive: true });
  const script = document.createElement("script");
  script.async = true;
  script.referrerPolicy = "no-referrer";
  script.src = "https://www.googletagmanager.com/gtag/js?id=" + id;
  document.head.append(script);
})();
