/**
 * Testy formularza kontaktowego (POST /api/contact): captcha Turnstile, limit wysylek,
 * zapis w CRM niezalezny od wysylki maila przez Resend. node:sqlite jako D1, node:test jako runner.
 * Uruchomienie: node --test crm/contact.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "./worker.js";

const SCHEMA = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
const ORIGIN = "https://odlewnialeniar.pl";
const ctx = { waitUntil() {} };

function makeDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);

  function exec(sql, params) {
    const isSelect = /^\s*(SELECT|WITH)\b/i.test(sql);
    const stmt = db.prepare(sql);
    if (isSelect) return { results: stmt.all(...params), success: true, meta: {} };
    const info = stmt.run(...params);
    return { results: [], success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
  }

  function makeStmt(sql) {
    let params = [];
    return {
      bind(...args) {
        params = args;
        return this;
      },
      async run() {
        return exec(sql, params);
      },
      async all() {
        return exec(sql, params);
      },
      async first() {
        return db.prepare(sql).get(...params) ?? null;
      },
    };
  }

  return { raw: db, prepare: makeStmt };
}

/** Stub bindingu Rate Limiting: izolowany per-env (inaczej testy dzieliłyby limit przez wspólną
 *  mapę zapasową w pamięci w contact.js, bo wiele testów uzywa tego samego domyslnego IP). */
function makeContactLimiter(limit = 5) {
  const counts = new Map();
  return {
    async limit({ key }) {
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    DB: makeDb(),
    RESEND_API_KEY: "test-resend-key",
    TURNSTILE_SECRET_KEY: "test-turnstile-secret",
    CONTACT_LIMITER: makeContactLimiter(),
    ...overrides,
  };
}

const VALID_BODY = {
  name: "Jan Kowalski",
  company: "Kowalski Sp. z o.o.",
  email: "Jan.Kowalski@Example.com",
  phone: "123456789",
  message: "Prośba o wycenę odlewu Zamak 5.",
  attachments: [],
  turnstileToken: "test-token",
  marketing: false,
};

async function postContact(env, body, headers = {}) {
  return worker.fetch(
    new Request("https://crm.example/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": "1.2.3.4", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env,
    ctx
  );
}

/** Podmienia globalThis.fetch na czas wywolania fn (dla siteverify Turnstile i Resend). */
async function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function fakeFetch({ turnstileOk = true, resendOk = true } = {}) {
  const calls = { turnstile: [], resend: [] };
  const impl = async (url, init) => {
    const u = String(url);
    if (u.includes("challenges.cloudflare.com/turnstile")) {
      calls.turnstile.push(init);
      return new Response(JSON.stringify({ success: turnstileOk }), { status: 200 });
    }
    if (u.includes("api.resend.com")) {
      calls.resend.push(init);
      return resendOk
        ? new Response(JSON.stringify({ id: "email_123" }), { status: 200 })
        : new Response(JSON.stringify({ message: "simulated failure" }), { status: 500 });
    }
    throw new Error("unexpected fetch: " + u);
  };
  return { impl, calls };
}

/* ---------- CORS / metoda ---------- */

test("kontakt: OPTIONS z dozwolonego Origin -> 204 z CORS", async () => {
  const env = makeEnv();
  const res = await worker.fetch(
    new Request("https://crm.example/api/contact", { method: "OPTIONS", headers: { Origin: ORIGIN } }),
    env,
    ctx
  );
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
});

test("kontakt: Origin spoza listy -> 403, nic w bazie", async () => {
  const env = makeEnv();
  const res = await postContact(env, VALID_BODY, { Origin: "https://zly-origin.example" });
  assert.equal(res.status, 403);
  const { count } = env.DB.raw.prepare("SELECT COUNT(*) AS count FROM leads").get();
  assert.equal(count, 0);
});

test("kontakt: skalujai1.github.io jest dozwolonym Origin", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch();
  const res = await withFetch(impl, () => postContact(env, VALID_BODY, { Origin: "https://skalujai1.github.io" }));
  assert.equal(res.status, 200);
});

test("kontakt: GET -> 405", async () => {
  const env = makeEnv();
  const res = await worker.fetch(new Request("https://crm.example/api/contact", { headers: { Origin: ORIGIN } }), env, ctx);
  assert.equal(res.status, 405);
});

/* ---------- sekrety / walidacja ---------- */

test("kontakt: brak RESEND_API_KEY lub TURNSTILE_SECRET_KEY -> 503", async () => {
  const env = makeEnv({ RESEND_API_KEY: undefined });
  const res = await postContact(env, VALID_BODY);
  assert.equal(res.status, 503);
});

test("kontakt: brak wiadomosci -> 400, nic nie zapisane", async () => {
  const env = makeEnv();
  const res = await postContact(env, { ...VALID_BODY, message: "   " });
  assert.equal(res.status, 400);
  const { count } = env.DB.raw.prepare("SELECT COUNT(*) AS count FROM leads").get();
  assert.equal(count, 0);
});

test("kontakt: zly e-mail -> 400", async () => {
  const env = makeEnv();
  const res = await postContact(env, { ...VALID_BODY, email: "nie-email" });
  assert.equal(res.status, 400);
});

test("kontakt: wiecej niz 5 zalacznikow -> 400", async () => {
  const env = makeEnv();
  const attachments = Array.from({ length: 6 }, (_, i) => ({ filename: `plik${i}.pdf`, content: "YQ==" }));
  const res = await postContact(env, { ...VALID_BODY, attachments });
  assert.equal(res.status, 400);
});

test("kontakt: zbyt duzy laczny rozmiar zalacznikow -> 400", async () => {
  const env = makeEnv();
  const bigContent = "a".repeat(15_000_000);
  const attachments = [
    { filename: "a.pdf", content: bigContent },
    { filename: "b.pdf", content: bigContent },
    { filename: "c.pdf", content: bigContent },
  ];
  const res = await postContact(env, { ...VALID_BODY, attachments });
  assert.equal(res.status, 400);
});

test("kontakt: zbyt duzy Content-Length -> 413, zanim cokolwiek sie sparsuje", async () => {
  const env = makeEnv();
  const res = await postContact(env, VALID_BODY, { "Content-Length": String(40 * 1024 * 1024) });
  assert.equal(res.status, 413);
});

/* ---------- captcha ---------- */

test("kontakt: captcha nie przechodzi -> 400, nic w CRM, mail nie wyslany", async () => {
  const env = makeEnv();
  const { impl, calls } = fakeFetch({ turnstileOk: false });
  const res = await withFetch(impl, () => postContact(env, VALID_BODY));
  assert.equal(res.status, 400);
  assert.equal(calls.resend.length, 0, "Resend nie powinien byc wywolany, gdy captcha zawodzi");
  const { count } = env.DB.raw.prepare("SELECT COUNT(*) AS count FROM leads").get();
  assert.equal(count, 0);
});

/* ---------- sciezka szczesliwa ---------- */

test("kontakt: poprawne zgloszenie -> 200 success, zapisane w CRM i wyslany mail", async () => {
  const env = makeEnv();
  const { impl, calls } = fakeFetch();
  const res = await withFetch(impl, () => postContact(env, VALID_BODY));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);

  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE email = ?").get("jan.kowalski@example.com");
  assert.ok(row, "zgloszenie powinno trafic do CRM");
  assert.equal(row.name, "Jan Kowalski");
  assert.equal(row.status, "nowy");

  assert.equal(calls.resend.length, 1);
  const resendBody = JSON.parse(calls.resend[0].body);
  assert.equal(resendBody.reply_to, "jan.kowalski@example.com");
  assert.match(resendBody.subject, /Jan Kowalski/);
});

test("kontakt: zgoda marketingowa zapisywana w CRM", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch();
  const body = { ...VALID_BODY, marketing: true, marketingText: "Wyrażam zgodę na informacje handlowe." };
  const res = await withFetch(impl, () => postContact(env, body));
  assert.equal(res.status, 200);
  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE email = ?").get("jan.kowalski@example.com");
  assert.equal(row.marketing, 1);
  assert.equal(row.marketing_text, "Wyrażam zgodę na informacje handlowe.");
});

/* ---------- odpornosc: Resend albo CRM moga zawiesc osobno ---------- */

test("kontakt: Resend zawodzi -> zgloszenie i tak zostaje w CRM, odpowiedz to sukces", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch({ resendOk: false });
  const res = await withFetch(impl, () => postContact(env, VALID_BODY));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE email = ?").get("jan.kowalski@example.com");
  assert.ok(row, "zgloszenie musi zostac zapisane, nawet gdy mail sie nie wysle");
});

test("kontakt: zapis w CRM zawodzi, ale mail wychodzi -> odpowiedz to sukces", async () => {
  const env = makeEnv();
  // DB psuje sie dopiero przy insercie: schemat juz zaladowany, wiec DROP TABLE wystarczy do symulacji awarii.
  env.DB.raw.exec("DROP TABLE leads");
  const { impl, calls } = fakeFetch();
  const res = await withFetch(impl, () => postContact(env, VALID_BODY));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(calls.resend.length, 1, "mail powinien mimo to pojsc");
});

test("kontakt: i CRM, i Resend zawodza -> 502", async () => {
  const env = makeEnv();
  env.DB.raw.exec("DROP TABLE leads");
  const { impl } = fakeFetch({ resendOk: false });
  const res = await withFetch(impl, () => postContact(env, VALID_BODY));
  assert.equal(res.status, 502);
});

/* ---------- limit wysylek ---------- */

test("kontakt: limit wysylek - szosta proba z tego samego IP w krotkim czasie -> 429", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch();
  await withFetch(impl, async () => {
    for (let i = 0; i < 5; i++) {
      const res = await postContact(env, VALID_BODY, { "CF-Connecting-IP": "9.9.9.9" });
      assert.equal(res.status, 200, `proba ${i + 1} powinna przejsc`);
    }
    const sixth = await postContact(env, VALID_BODY, { "CF-Connecting-IP": "9.9.9.9" });
    assert.equal(sixth.status, 429);
  });
});
