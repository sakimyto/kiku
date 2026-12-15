// Only the published documentation loads the tag. Never use the Studio URL or editor state as event data.
(() => {
  const canonical = document.querySelector('link[rel="canonical"]')?.href;
  if (location.origin !== "https://kiku.sakimyto.com" || location.href !== canonical ||
      navigator.globalPrivacyControl || navigator.doNotTrack === "1" || window.kikuAnalytics) return;

  window.kikuAnalytics = true;
  const id = "G-S4896C0F2J";
  const queue = window.dataLayer ??= [];
  function gtag() { queue.push(arguments); }
  gtag("consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  gtag("js", new Date());
  gtag("config", id, {
    page_location: canonical,
    page_referrer: "",
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  const script = document.createElement("script");
  script.async = true;
  script.referrerPolicy = "no-referrer";
  script.src = "https://www.googletagmanager.com/gtag/js?id=" + id;
  document.head.append(script);
})();
