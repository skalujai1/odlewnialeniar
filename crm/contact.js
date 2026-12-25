/**
 * Leniar CRM — formularz kontaktowy strony (POST /api/contact), wprost z przegladarki
 * (src/components/ContactSection.tsx).
 *
 * Kolejnosc ma znaczenie: najpierw zapis w CRM jako "mail niewyslany", potem mail przez Make, na koncu zmiana
 * na "wyslany". Dzieki temu zgloszenie zostaje w CRM, nawet gdy wysylka sie urwie w polowie.
 * Plikow nie przechowujemy, tylko ich nazwy: gdy mail nie wyjdzie, klient dostaje prosbe o doslanie.
 *
 * Darmowy plan Workers daje 10 ms CPU na zapytanie, a zalaczniki powyzej ok. 2 MB potrzebuja wiecej
 * (README.md, "Plan Workers i zalaczniki").
 */
import { saveLead, markEmailSent } from "./leads.js";

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/siteverify";

const ORIGINS = ["https://odlewnialeniar.pl", "https://www.odlewnialeniar.pl", "https://skalujai1.github.io"];

const MAX_FILES = 5;
/* Webhook Make przyjmuje najwyzej 5 MB (5 242 880 B) calego zapytania. 4,9 mln znakow base64 to 3,5 MB plikow
 * (tyle samo w src/components/ContactSection.tsx), reszta zostaje na tresc zgloszenia. */
const MAX_ATTACHMENT_B64 = 4_900_000;
const MAKE_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

const LIMITS = { name: 100, company: 100, email: 255, phone: 40, message: 5000, filename: 255, marketingText: 500, turnstileToken: 10000 };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const trim = (v, n) => String(v ?? "").trim().slice(0, n);

/* 5 zgloszen na minute z jednego adresu IP. Mapa w pamieci dziala tylko bez bindingu CONTACT_LIMITER. */
const seen = new Map();
async function isRateLimited(env, ip) {
  if (env.CONTACT_LIMITER) return !(await env.CONTACT_LIMITER.limit({ key: "contact:" + ip })).success;
  const now = Date.now();
  const WINDOW_MS = 60 * 1000;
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

/** Mail wysyla scenariusz w Make. Za wyslany uznajemy go tylko po odpowiedzi 200 {"ok":true}:
 *  Make sam z siebie odpowiada 200 "Accepted", takze gdy scenariusz nic nie wyslal. */
async function sendViaMake(env, { name, company, email, phone, message, marketing, attachments }) {
  if (!env.MAKE_WEBHOOK_URL || !env.MAKE_WEBHOOK_KEY) throw new Error("brak sekretu MAKE_WEBHOOK_URL lub MAKE_WEBHOOK_KEY");
  const res = await fetch(env.MAKE_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: env.MAKE_WEBHOOK_KEY, name, company, email, phone, message, marketing, attachments }),
    signal: AbortSignal.timeout(MAKE_TIMEOUT_MS),
  });
  const text = await res.text();
  let ok = false;
  try {
    ok = JSON.parse(text).ok === true;
  } catch {}
  if (res.status !== 200 || !ok) throw new Error(`Make ${res.status}: ${text.slice(0, 200)}`);
}

export async function contact(request, env) {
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

  if (!env.TURNSTILE_SECRET_KEY) {
    console.error("contact: brak sekretu TURNSTILE_SECRET_KEY");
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

  const attachmentNames = fields.attachments.map((a) => a.filename);
  let leadId = null;
  try {
    ({ id: leadId } = await saveLead(env, { ...fields, attachmentNames, emailSent: false }));
  } catch (e) {
    console.error("contact: zapis w CRM nie powiodl sie:", e);
  }

  let emailSent = false;
  try {
    await sendViaMake(env, fields);
    emailSent = true;
  } catch (e) {
    console.error("contact: mail nie wyszedl:", e);
  }

  if (!leadId && !emailSent) return json({ error: "Sending failed." }, 502);

  if (leadId && emailSent) {
    try {
      await markEmailSent(env, leadId);
    } catch (e) {
      console.error("contact: nie zapisano statusu maila:", e);
    }
  }
  return json({ success: true, missingFiles: !emailSent && attachmentNames.length > 0 });
}
