/**
 * Własny licznik odwiedzin odlewnialeniar.pl (bez cookies, bez identyfikatorów) -> CRM.
 *
 * Wysyłamy tylko podstronę, domenę strony odsyłającej (albo własny hostname dla nawigacji
 * wewnątrz SPA), utm_source i czas na podstronie. Worker (crm/hits.js) zapisuje z tego
 * wyłącznie zbiorcze sumy dzienne - bez IP i bez User-Agenta.
 *
 * UWAGA: adres workera zakłada subdomenę workers.dev taką samą jak w innych projektach na tym
 * koncie Cloudflare. Jeśli faktyczna subdomena jest inna, popraw STATS_URL poniżej po wdrożeniu
 * (adres dostaniesz z `npx wrangler deploy` albo z crm/setup.sh).
 */
const STATS_URL = "https://odlewnialeniar-crm.sergiuszserafin26.workers.dev/api/hit";

let currentPath: string | null = null;
let start = 0;
let capturedInitial = false;

function send(path: string, t?: number) {
  if (typeof navigator === "undefined" || !navigator.sendBeacon) return;
  const body: Record<string, string | number> = { p: path, r: "", u: "" };
  if (!capturedInitial) {
    try {
      body.r = document.referrer ? new URL(document.referrer).hostname : "";
    } catch {
      body.r = "";
    }
    try {
      body.u = (new URLSearchParams(location.search).get("utm_source") || "").slice(0, 40);
    } catch {
      body.u = "";
    }
    capturedInitial = true;
  } else {
    /* nawigacja wewnątrz SPA: brak prawdziwego referrera przeglądarki, więc oznaczamy jako
       wejście z własnej domeny - worker rozpozna to jako "(wewnętrzne)", nie "Bezpośrednio" */
    body.r = location.hostname;
    body.u = "";
  }
  if (t != null) body.t = t;
  try {
    navigator.sendBeacon(STATS_URL, JSON.stringify(body));
  } catch {
    /* ignorowane - licznik nie może przerywać nawigacji */
  }
}

function leave() {
  if (!currentPath) return;
  const t = Math.round((Date.now() - start) / 1000);
  if (t >= 1) send(currentPath, Math.min(t, 1800));
  currentPath = null;
}

function shouldSkip(): boolean {
  if (typeof navigator === "undefined" || !navigator.sendBeacon || navigator.webdriver) return true;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; doNotTrack?: string };
  if (nav.globalPrivacyControl || nav.doNotTrack === "1" || (window as unknown as { doNotTrack?: string }).doNotTrack === "1") return true;
  if (!/(^|\.)odlewnialeniar\.pl$/.test(location.hostname)) return true; // bez podglądów lokalnych i kopii strony
  return false;
}

/** Wołaj przy każdej zmianie ścieżki (w tym pierwszym renderze). */
export function trackPageview(path: string) {
  if (shouldSkip()) return;
  if (currentPath) leave();
  currentPath = path;
  start = Date.now();
  send(path);
}

let listenersAttached = false;
function attachListeners() {
  if (listenersAttached || typeof document === "undefined") return;
  listenersAttached = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leave();
  });
  window.addEventListener("pagehide", leave);
}
attachListeners();
