/**
 * Leniar CRM — formularz kontaktowy strony (POST /api/contact), wprost z przegladarki.
 *
 * Zastepuje dawna edge function Supabase (send-contact-email): ten sam ksztalt danych z formularza
 * (zobacz src/components/ContactSection.tsx), captcha Cloudflare Turnstile zamiast hCaptcha, mail
 * nadal przez Resend. Zgloszenie trafia do bazy D1 (tabela leads) ZAWSZE, gdy walidacja i captcha
 * przejda - niezaleznie od tego, czy mail przez Resend sie uda. Jesli mail sie nie wysle, logujemy
 * blad, ale uzytkownik i tak widzi sukces: jego zapytanie jest bezpieczne w CRM.
 *
 * WAZNE o limitach darmowego planu Workers: CPU time to tylko 10 ms na zadanie (poczekanie na
 * siteverify/Resend/D1 sie NIE liczy, tylko czas faktycznego przetwarzania w V8). Parsowanie i
 * budowanie JSON-a z zalacznikami zakodowanymi w base64 (do ~28 MB) to dla V8 realna praca, ktora
 * samym rozmiarem najpewniej przekracza 10 ms. Limity ponizej (MAX_FILES, MAX_ATTACHMENT_B64) sa
 * swiadomie utrzymane takie same jak w starej edge function Supabase (ktora mial znacznie wiecej
 * czasu CPU) - formularz z duzymi zalacznikami wymaga wiec platnego planu Workers (5 USD/mies.,
 * CPU time 30 s). Patrz crm/README.md, sekcja "Plan Workers i zalaczniki".
 */
import { saveLead } from "./leads.js";

const RESEND_API_URL = "https://api.resend.com/emails";
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/siteverify";
const TO_EMAIL = "romanjuryk@gmail.com";
const FROM_EMAIL = "Formularz Odlewnia <kontakt@odlewnialeniar.pl>";

const ORIGINS = ["https://odlewnialeniar.pl", "https://www.odlewnialeniar.pl", "https://skalujai1.github.io"];

const MAX_FILES = 5;
const MAX_ATTACHMENT_B64 = 28_000_000; // ~21 MB po zdekodowaniu base64, jak w starej edge function
const MAX_BODY_BYTES = 30 * 1024 * 1024; // odrobina zapasu ponad limit zalacznikow na reszte pol JSON-a

const LIMITS = { name: 100, company: 100, email: 255, phone: 40, message: 5000, filename: 255, marketingText: 500, turnstileToken: 10000 };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const trim = (v, n) => String(v ?? "").trim().slice(0, n);

/* Best-effort limit nadsylania: 5 zgloszen / 10 minut na adres IP (jak w starej edge function).
 * Naturalny binding Rate Limiting (CONTACT_LIMITER) dziala wspolnie dla wszystkich instancji workera;
 * mapa w pamieci to tylko zapasowe zabezpieczenie na czas lokalny/dev, gdy binding nie jest skonfigurowany. */
const seen = new Map();
async function isRateLimited(env, ip) {
  if (env.CONTACT_LIMITER) return !(await env.CONTACT_LIMITER.limit({ key: "contact:" + ip })).success;
  const now = Date.now();
  const WINDOW_MS = 10 * 60 * 1000;
  if (seen.size > 5000) seen.clear();
  const recent = (seen.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  seen.set(ip, recent);
  return recent.length > 5;
}

function corsHeaders(origin, extra) {
  return {
    "Access-Control-Allow-Origin": origin || "null",
    Vary: "Origin",
    "Cache-Control": "no-store",
    ...extra,
  };
}

function validate(body) {
  if (!body || typeof body !== "object") return { error: "Invalid request." };

  const name = trim(body.name, LIMITS.name);
  if (!name) return { error: "Invalid request." };

  const email = trim(body.email, LIMITS.email).toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: "Invalid request." };

  const message = trim(body.message, LIMITS.message);
  if (!message) return { error: "Invalid request." };

  const turnstileToken = trim(body.turnstileToken, LIMITS.turnstileToken);
  if (!turnstileToken) return { error: "Invalid request." };

  const attachmentsIn = Array.isArray(body.attachments) ? body.attachments : [];
  if (attachmentsIn.length > MAX_FILES) return { error: "Invalid request." };
  const attachments = [];
  let totalSize = 0;
  for (const a of attachmentsIn) {
    const filename = trim(a?.filename, LIMITS.filename);
    const content = typeof a?.content === "string" ? a.content : "";
    if (!filename || !content) return { error: "Invalid request." };
    totalSize += content.length;
    attachments.push({ filename, content });
  }
  if (totalSize > MAX_ATTACHMENT_B64) return { error: "Total attachment size exceeds limit" };

  const marketing = body.marketing === true;

  return {
    data: {
      name,
      company: trim(body.company, LIMITS.company),
      email,
      phone: trim(body.phone, LIMITS.phone),
      message,
      attachments,
      turnstileToken,
      marketing,
      marketingText: marketing ? trim(body.marketingText, LIMITS.marketingText) : "",
    },
  };
}

async function verifyTurnstile(secret, token, ip) {
  const params = new URLSearchParams();
  params.append("secret", secret);
  params.append("response", token);
  if (ip && ip !== "unknown") params.append("remoteip", ip);
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    const data = await res.json().catch(() => ({}));
    return data?.success === true;
  } catch {
    return false;
  }
}

function buildEmailHtml({ name, company, email, phone, message, marketing, attachments }) {
  return `
    <h2>Nowe zapytanie z formularza odlewnialeniar.pl</h2>
    <p><strong>Imię i nazwisko:</strong> ${escapeHtml(name)}</p>
    ${company ? `<p><strong>Firma:</strong> ${escapeHtml(company)}</p>` : ""}
    <p><strong>Email:</strong> ${escapeHtml(email)}</p>
    ${phone ? `<p><strong>Telefon:</strong> ${escapeHtml(phone)}</p>` : ""}
    <p><strong>Wiadomość:</strong></p>
    <p style="white-space:pre-wrap">${escapeHtml(message)}</p>
    ${attachments.length ? `<p><strong>Załączniki:</strong> ${attachments.length}</p>` : ""}
    <p><strong>Zgoda marketingowa:</strong> ${marketing ? "TAK" : "nie"}</p>
  `;
}

async function sendEmail(env, fields) {
  const res = await fetch(RESEND_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: FROM_EMAIL,
      to: [TO_EMAIL],
      reply_to: fields.email,
      subject: `Nowe zapytanie: ${fields.name}${fields.company ? " (" + fields.company + ")" : ""}`,
      html: buildEmailHtml(fields),
      attachments: fields.attachments.map((a) => ({ filename: a.filename, content: a.content })),
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(`Resend ${res.status}: ${JSON.stringify(data)}`);
  }
}

export async function contact(request, env, ctx) {
  const origin = request.headers.get("Origin") || "";
  const allowed = ORIGINS.concat(String(env.CONTACT_EXTRA_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean));
  const ok = allowed.includes(origin);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: ok ? 204 : 403,
      headers: corsHeaders(ok ? origin : null, {
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      }),
    });
  }

  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: corsHeaders(ok ? origin : null, { "Content-Type": "application/json; charset=UTF-8" }) });

  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (!ok) return json({ error: "Origin not allowed." }, 403);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (await isRateLimited(env, ip)) {
    return json({ error: "Too many requests. Please try again later." }, 429);
  }

  if (!env.RESEND_API_KEY || !env.TURNSTILE_SECRET_KEY) {
    console.error("contact: brak RESEND_API_KEY lub TURNSTILE_SECRET_KEY");
    return json({ error: "Service temporarily unavailable." }, 503);
  }

  if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY_BYTES) {
    return json({ error: "Request too large." }, 413);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request." }, 400);
  }

  const { data: fields, error: validationError } = validate(body);
  if (validationError) return json({ error: validationError }, 400);

  const captchaOk = await verifyTurnstile(env.TURNSTILE_SECRET_KEY, fields.turnstileToken, ip);
  if (!captchaOk) return json({ error: "Captcha verification failed." }, 400);

  const [leadResult, emailResult] = await Promise.allSettled([
    saveLead(env, { ...fields, sentAt: null, service: "" }),
    sendEmail(env, fields),
  ]);

  const leadSaved = leadResult.status === "fulfilled";
  const emailSent = emailResult.status === "fulfilled";

  if (!leadSaved) console.error("contact: zapis w CRM nie powiodl sie:", leadResult.reason);
  if (!emailSent) console.error("contact: wysylka Resend nie powiodla sie:", emailResult.reason);

  if (!leadSaved && !emailSent) {
    return json({ error: "An unexpected error occurred. Please try again or contact us directly." }, 502);
  }

  // Zgloszenie jest bezpieczne (w CRM i/lub dotarlo mailem) - dla uzytkownika to sukces,
  // nawet jesli jedna z dwoch sciezek akurat zawiodla (patrz logi powyzej).
  return json({ success: true });
}
