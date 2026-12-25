/**
 * Lokalne testy funkcjonalne CRM (bez Cloudflare): node:sqlite jako D1, node:test jako runner.
 * Uruchomienie: node --test crm/worker.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { STATUSES } from "./worker.js";

const MIGRATIONS = new URL("./migrations/", import.meta.url);
const SCHEMA = readdirSync(MIGRATIONS).sort().map((f) => readFileSync(new URL(f, MIGRATIONS), "utf8"));
const RETENTION_CRON = "17 3 * * *"; // musi byc identyczny z worker.js i wrangler.toml
const REFRESH_CRON = "*/15 * * * *";

/** Minimalny adapter D1 (prepare/bind/run/all/first/batch) nad node:sqlite. */
function makeDb() {
  const db = new DatabaseSync(":memory:");
  for (const sql of SCHEMA) db.exec(sql);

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
      _sql: sql,
      _params: () => params,
    };
  }

  return {
    raw: db,
    prepare: makeStmt,
    async batch(stmts) {
      return stmts.map((s) => {
        const r = exec(s._sql, s._params());
        return r;
      });
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    DB: makeDb(),
    ADMIN_PASSWORD: "test-admin-pass",
    INGEST_TOKEN: "test-ingest-token",
    ...overrides,
  };
}

const ctx = { waitUntil() {} };

const basicAuth = (pass) => "Basic " + Buffer.from("admin:" + pass, "utf8").toString("base64");

async function post(path, { env, body, headers = {}, auth = true } = {}) {
  const h = { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", ...headers };
  if (auth) h.Authorization = basicAuth(env.ADMIN_PASSWORD);
  return worker.fetch(
    new Request("https://crm.example/" + path.replace(/^\//, ""), {
      method: "POST",
      headers: h,
      body: typeof body === "string" ? body : body == null ? undefined : JSON.stringify(body),
    }),
    env,
    ctx
  );
}

async function get(path, { env, headers = {} } = {}) {
  return worker.fetch(new Request("https://crm.example/" + path.replace(/^\//, ""), { headers }), env, ctx);
}

/* ---------- logowanie ---------- */

test("logowanie: brak hasla -> 401 z WWW-Authenticate", async () => {
  const env = makeEnv();
  const res = await get("/", { env });
  assert.equal(res.status, 401);
  assert.match(res.headers.get("WWW-Authenticate") || "", /Basic/);
});

test("logowanie: zle haslo -> 401", async () => {
  const env = makeEnv();
  const res = await get("/", { env, headers: { Authorization: basicAuth("zle-haslo") } });
  assert.equal(res.status, 401);
});

test("logowanie: dobre haslo -> 200, panel HTML", async () => {
  const env = makeEnv();
  const res = await get("/", { env, headers: { Authorization: basicAuth(env.ADMIN_PASSWORD) } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type") || "", /text\/html/);
  const body = await res.text();
  assert.match(body, /Leniar/);
});

/* ---------- /api/lead (ingest) ---------- */

test("ingest: bez tokenu -> 401", async () => {
  const env = makeEnv();
  const res = await post("/api/lead", { env, auth: false, body: { name: "Jan", email: "jan@example.com", message: "test" } });
  assert.equal(res.status, 401);
});

test("ingest: zly token -> 401", async () => {
  const env = makeEnv();
  const res = await worker.fetch(
    new Request("https://crm.example/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer zly-token" },
      body: JSON.stringify({ name: "Jan", email: "jan@example.com", message: "test" }),
    }),
    env,
    ctx
  );
  assert.equal(res.status, 401);
});

test("ingest: poprawne zgloszenie -> 201, trafia do bazy", async () => {
  const env = makeEnv();
  const res = await worker.fetch(
    new Request("https://crm.example/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.INGEST_TOKEN },
      body: JSON.stringify({
        name: "Jan Kowalski",
        company: "Kowalski Sp. z o.o.",
        email: "Jan.Kowalski@Example.com",
        phone: "123456789",
        message: "Prośba o wycenę odlewu Zamak 5.",
        marketing: true,
        marketing_text: "Wyrażam zgodę na informacje handlowe.",
      }),
    }),
    env,
    ctx
  );
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.duplicate, false);

  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE email = ?").get("jan.kowalski@example.com");
  assert.ok(row, "lead powinien byc zapisany w bazie");
  assert.equal(row.name, "Jan Kowalski");
  assert.equal(row.marketing, 1);
  assert.equal(row.status, "nowy");
});

test("ingest: niepoprawny e-mail -> 200 ok:false, nic nie zapisane", async () => {
  const env = makeEnv();
  const res = await worker.fetch(
    new Request("https://crm.example/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.INGEST_TOKEN },
      body: JSON.stringify({ name: "Bot", email: "nie-email", message: "spam" }),
    }),
    env,
    ctx
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, false);
  const { count } = env.DB.raw.prepare("SELECT COUNT(*) AS count FROM leads").get();
  assert.equal(count, 0);
});

/* ---------- zmiana statusu / wartosci / notatki ---------- */

async function insertLead(env, overrides = {}) {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  env.DB.raw
    .prepare(
      `INSERT INTO leads (id, created_at, name, email, phone, company, message, marketing, status, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      overrides.created_at ?? now,
      overrides.name ?? "Testowy Lead",
      overrides.email ?? "lead@example.com",
      overrides.phone ?? "",
      overrides.company ?? "",
      overrides.message ?? "wiadomosc",
      overrides.marketing ?? 0,
      overrides.status ?? "nowy",
      overrides.updated_at ?? now
    );
  return id;
}

test("zmiana statusu: bez Sec-Fetch-Site/Origin (CSRF) -> 403", async () => {
  const env = makeEnv();
  const id = await insertLead(env);
  const res = await post(`/leady/${id}`, {
    env,
    headers: { "Sec-Fetch-Site": "", "Content-Type": "application/x-www-form-urlencoded" },
    body: "status=kontakt&value=1500&note=test",
  });
  assert.equal(res.status, 403);
});

test("zmiana statusu, wartosci i notatki -> zapisane w bazie", async () => {
  const env = makeEnv();
  const id = await insertLead(env);
  const res = await post(`/leady/${id}`, {
    env,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "status=oferta&value=2500&note=Rozmowa+telefoniczna",
  });
  assert.equal(res.status, 303);
  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE id = ?").get(id);
  assert.equal(row.status, "oferta");
  assert.equal(row.value_pln, 2500);
  assert.equal(row.note, "Rozmowa telefoniczna");
  assert.ok(STATUSES.includes(row.status));
});

/* ---------- usuniecie zgloszenia ---------- */

test("usuniecie: bez confirm=tak -> nic nie usuwa", async () => {
  const env = makeEnv();
  const id = await insertLead(env);
  const res = await post(`/leady/${id}/usun`, {
    env,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "confirm=nie",
  });
  assert.equal(res.status, 303);
  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE id = ?").get(id);
  assert.ok(row, "lead nie powinien zostac usuniety bez potwierdzenia");
});

test("usuniecie: confirm=tak -> usuwa lead z bazy (art. 17 RODO)", async () => {
  const env = makeEnv();
  const id = await insertLead(env);
  const res = await post(`/leady/${id}/usun`, {
    env,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "confirm=tak",
  });
  assert.equal(res.status, 303);
  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE id = ?").get(id);
  assert.equal(row, undefined);
});

/* ---------- eksport CSV ---------- */

test("eksport CSV: naglowki, BOM i dane leadu", async () => {
  const env = makeEnv();
  await insertLead(env, { name: "Anna Nowak", email: "anna@example.com" });
  const res = await get("/leady.csv", { env, headers: { Authorization: basicAuth(env.ADMIN_PASSWORD) } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type") || "", /text\/csv/);
  assert.match(res.headers.get("Content-Disposition") || "", /leniar-leady-.*\.csv/);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "CSV powinien zaczynac sie od BOM (polski Excel)");
  const text = Buffer.from(bytes).toString("utf8");
  assert.match(text, /created_at;sent_at;status/);
  assert.match(text, /anna@example\.com/);
});

/* ---------- ukryte uwagi ("Wymaga uwagi") ---------- */

test("uwagi: ukrycie i przywrocenie", async () => {
  const env = makeEnv();
  await post("/uwagi/ukryj", {
    env,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "key=lead:abc123",
  });
  let rows = env.DB.raw.prepare("SELECT * FROM alert_dismissed").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, "lead:abc123");

  await post("/uwagi/przywroc", { env, headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "" });
  rows = env.DB.raw.prepare("SELECT * FROM alert_dismissed").all();
  assert.equal(rows.length, 0);
});

/* ---------- cron: retencja i odswiezanie statystyk ---------- */

test("cron: tick 15-minutowy nie czysci bazy (tylko odswieza statystyki)", async () => {
  const env = makeEnv();
  const id = await insertLead(env, { updated_at: new Date(0).toISOString() });
  await worker.scheduled({ cron: REFRESH_CRON }, env);
  const row = env.DB.raw.prepare("SELECT * FROM leads WHERE id = ?").get(id);
  assert.ok(row, "tick co 15 minut nie powinien usuwac zgloszen");
});

test("cron: retencja usuwa stare zgloszenia bez zgody marketingowej po 12 miesiacach", async () => {
  const env = makeEnv();
  const oldDate = new Date(Date.now() - 400 * 86400000).toISOString(); // > 365 dni
  const oldNoMarketing = await insertLead(env, { status: "przegrany", marketing: 0, updated_at: oldDate });
  const oldWithMarketing = await insertLead(env, { status: "przegrany", marketing: 1, updated_at: oldDate });
  const oldClient = await insertLead(env, { status: "klient", marketing: 0, updated_at: oldDate });
  const freshLead = await insertLead(env); // dzisiejsze

  await worker.scheduled({ cron: RETENTION_CRON }, env);

  const remaining = env.DB.raw.prepare("SELECT id FROM leads").all().map((r) => r.id);
  assert.ok(!remaining.includes(oldNoMarketing), "stare zgloszenie bez zgody powinno zniknac");
  assert.ok(remaining.includes(oldWithMarketing), "zgoda marketingowa chroni przed retencja");
  assert.ok(remaining.includes(oldClient), "status 'klient' chroni przed retencja");
  assert.ok(remaining.includes(freshLead), "swieze zgloszenie nie powinno zostac usuniete");
});

test("cron: retencja usuwa stare odrzucone uwagi (>60 dni)", async () => {
  const env = makeEnv();
  const oldAt = new Date(Date.now() - 90 * 86400000).toISOString();
  env.DB.raw.prepare("INSERT INTO alert_dismissed (key, at) VALUES (?,?)").run("lead:old", oldAt);
  env.DB.raw.prepare("INSERT INTO alert_dismissed (key, at) VALUES (?,?)").run("lead:fresh", new Date().toISOString());

  await worker.scheduled({ cron: RETENTION_CRON }, env);

  const rows = env.DB.raw.prepare("SELECT key FROM alert_dismissed").all().map((r) => r.key);
  assert.ok(!rows.includes("lead:old"));
  assert.ok(rows.includes("lead:fresh"));
});

/* ---------- licznik odwiedzin (/api/hit) ---------- */

test("hit: zapisuje tylko zbiorcze sumy dzienne, bez identyfikatorow", async () => {
  const env = makeEnv();
  const res = await worker.fetch(
    new Request("https://crm.example/api/hit", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://odlewnialeniar.pl", "User-Agent": "Mozilla/5.0 (Test)" },
      body: JSON.stringify({ p: "/uslugi", r: "", u: "" }),
    }),
    env,
    ctx
  );
  assert.equal(res.status, 204);
  const row = env.DB.raw.prepare("SELECT * FROM site_daily WHERE path = ?").get("/uslugi");
  assert.ok(row);
  assert.equal(row.entries, 1);
});

test("hit: bot user-agent jest ignorowany", async () => {
  const env = makeEnv();
  await worker.fetch(
    new Request("https://crm.example/api/hit", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://odlewnialeniar.pl", "User-Agent": "curl/8.0" },
      body: JSON.stringify({ p: "/uslugi", r: "", u: "" }),
    }),
    env,
    ctx
  );
  const { count } = env.DB.raw.prepare("SELECT COUNT(*) AS count FROM site_daily").get();
  assert.equal(count, 0);
});
