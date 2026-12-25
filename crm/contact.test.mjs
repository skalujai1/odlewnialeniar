/**
 * Testy formularza kontaktowego (POST /api/contact): captcha Turnstile, limit wysylek,
 * zapis w CRM niezalezny od wysylki maila przez Make. node:sqlite jako D1, node:test jako runner.
 * Uruchomienie: node --test crm/contact.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "./worker.js";

const MIGRATIONS = new URL("./migrations/", import.meta.url);
const SCHEMA = readdirSync(MIGRATIONS).sort().map((f) => readFileSync(new URL(f, MIGRATIONS), "utf8"));
const MAKE_URL = "https://hook.example/test";
const ORIGIN = "https://odlewnialeniar.pl";
const ctx = { waitUntil() {} };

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
      exec: () => exec(sql, params),
    };
  }

  return { raw: db, prepare: makeStmt, batch: async (stmts) => stmts.map((s) => s.exec()) };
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
    MAKE_WEBHOOK_URL: MAKE_URL,
    MAKE_WEBHOOK_KEY: "test-make-key",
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

/** Podmienia globalThis.fetch na czas wywolania fn (dla siteverify Turnstile i Make). */
async function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const MAKE_FAILED = () => new Response("Scenario failed to complete.", { status: 500 });

function fakeFetch({ turnstileOk = true, makeResponse = () => new Response('{"ok":true}') } = {}) {
  const calls = { turnstile: [], make: [] };
  const impl = async (url, init) => {
    const u = String(url);
    if (u.includes("challenges.cloudflare.com/turnstile")) {
      calls.turnstile.push(init);
      return new Response(JSON.stringify({ success: turnstileOk }), { status: 200 });
    }
    if (u === MAKE_URL) {
      calls.make.push(init);
      return makeResponse();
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

test("kontakt: brak TURNSTILE_SECRET_KEY -> 503", async () => {
  const env = makeEnv({ TURNSTILE_SECRET_KEY: undefined });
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
  const bigContent = "a".repeat(2_000_000);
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
  assert.equal(calls.make.length, 0, "Make nie powinien byc wywolany, gdy captcha zawodzi");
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

  assert.equal(calls.make.length, 1);
  assert.deepEqual(JSON.parse(calls.make[0].body), {
    key: "test-make-key",
    name: "Jan Kowalski",
    company: "Kowalski Sp. z o.o.",
    email: "jan.kowalski@example.com",
    phone: "123456789",
    message: "Prośba o wycenę odlewu Zamak 5.",
    marketing: false,
    attachments: [],
  });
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

/* ---------- odpornosc: Make albo CRM moga zawiesc osobno ---------- */

test("kontakt: Make zawodzi -> zgloszenie i tak zostaje w CRM, odpowiedz to sukces", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch({ makeResponse: MAKE_FAILED });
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
  assert.equal(calls.make.length, 1, "mail powinien mimo to pojsc");
});

test("kontakt: i CRM, i Make zawodza -> 502", async () => {
  const env = makeEnv();
  env.DB.raw.exec("DROP TABLE leads");
  const { impl } = fakeFetch({ makeResponse: MAKE_FAILED });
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

/* ---------- zalaczniki: nazwy w CRM, status maila, prosba o doslanie ---------- */

const basicAuth = (pass) => "Basic " + Buffer.from("admin:" + pass, "utf8").toString("base64");

async function getPanel(env) {
  return worker.fetch(
    new Request("https://crm.example/", { headers: { Authorization: basicAuth(env.ADMIN_PASSWORD) } }),
    env,
    ctx
  );
}

const WITH_ATTACHMENTS = {
  ...VALID_BODY,
  attachments: [
    { filename: "rysunek.step", content: "YQ==" },
    { filename: "specyfikacja.pdf", content: "Yg==" },
  ],
};

const lead = (env) => env.DB.raw.prepare("SELECT * FROM leads").get();

test("kontakt: mail wyslany -> nazwy zalacznikow i email_sent = 1", async () => {
  const env = makeEnv();
  const { impl, calls } = fakeFetch();
  const res = await withFetch(impl, () => postContact(env, WITH_ATTACHMENTS));
  assert.deepEqual(await res.json(), { success: true, missingFiles: false });
  assert.equal(lead(env).email_sent, 1);
  assert.deepEqual(JSON.parse(lead(env).attachment_names), ["rysunek.step", "specyfikacja.pdf"]);
  assert.deepEqual(JSON.parse(calls.make[0].body).attachments, WITH_ATTACHMENTS.attachments);
});

test("kontakt: zgloszenie jest w CRM jako niewyslane, zanim mail zacznie wychodzic", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch();
  let wTrakcie;
  await withFetch(
    (url, init) => {
      if (String(url) === MAKE_URL) wTrakcie = lead(env)?.email_sent;
      return impl(url, init);
    },
    () => postContact(env, WITH_ATTACHMENTS)
  );
  assert.equal(wTrakcie, 0);
});

test("kontakt: mail zawodzi, byly zalaczniki -> klient ma je doslac", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch({ makeResponse: MAKE_FAILED });
  const res = await withFetch(impl, () => postContact(env, WITH_ATTACHMENTS));
  assert.deepEqual(await res.json(), { success: true, missingFiles: true });
  assert.equal(lead(env).email_sent, 0);
});

test("kontakt: mail zawodzi bez zalacznikow -> bez prosby o pliki", async () => {
  const env = makeEnv();
  const { impl } = fakeFetch({ makeResponse: MAKE_FAILED });
  const res = await withFetch(impl, () => postContact(env, VALID_BODY));
  assert.deepEqual(await res.json(), { success: true, missingFiles: false });
});

test("kontakt: webhook Make jeszcze niedodany -> zgloszenie w CRM, mail niewyslany", async () => {
  const env = makeEnv({ MAKE_WEBHOOK_URL: undefined });
  const { impl, calls } = fakeFetch();
  const res = await withFetch(impl, () => postContact(env, WITH_ATTACHMENTS));
  assert.deepEqual(await res.json(), { success: true, missingFiles: true });
  assert.equal(calls.make.length, 0);
  assert.equal(lead(env).email_sent, 0);
});

test("panel: niewyslany mail widac na liscie, w szczegolach i w Wymaga uwagi", async () => {
  const env = makeEnv({ ADMIN_PASSWORD: "test-pass" });
  const { impl } = fakeFetch({ makeResponse: MAKE_FAILED });
  const body = { ...WITH_ATTACHMENTS, attachments: [{ filename: "<b>rys.pdf", content: "YQ==" }] };
  await withFetch(impl, () => postContact(env, body));
  let html = await (await getPanel(env)).text();
  assert.match(html, /<span class="wait bad">mail nie wysłany<\/span>/);
  assert.match(html, /załączniki nie dotarły/);
  assert.match(html, /bez maila z powiadomieniem/);
  assert.match(html, /&lt;b&gt;rys\.pdf/);

  env.DB.raw.exec("UPDATE leads SET status = 'kontakt'");
  html = await (await getPanel(env)).text();
  assert.doesNotMatch(html, /bez maila z powiadomieniem/, "po zmianie statusu uwaga znika");
});

test("panel: wyslany mail nie daje ostrzezenia", async () => {
  const env = makeEnv({ ADMIN_PASSWORD: "test-pass" });
  await withFetch(fakeFetch().impl, () => postContact(env, WITH_ATTACHMENTS));
  const html = await (await getPanel(env)).text();
  assert.match(html, /rysunek\.step, specyfikacja\.pdf/);
  assert.doesNotMatch(html, /mail nie wysłany/);
});

test("ingest (/api/lead): status maila nie dotyczy (NULL)", async () => {
  const env = makeEnv({ INGEST_TOKEN: "test-ingest-token" });
  await worker.fetch(
    new Request("https://crm.example/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-ingest-token" },
      body: JSON.stringify({ name: "Z Make", email: "zmake@example.com", message: "test" }),
    }),
    env,
    ctx
  );
  assert.equal(lead(env).email_sent, null);
  assert.equal(lead(env).attachment_names, null);
});

test("migracja: stara baza dostaje kolumny, a zgloszenia zostaja", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA[0]);
  db.exec("INSERT INTO leads (id, created_at, name, updated_at) VALUES ('stare', 'x', 'Jan', 'x')");
  for (const sql of SCHEMA.slice(1)) db.exec(sql);
  const row = db.prepare("SELECT * FROM leads").get();
  assert.equal(row.name, "Jan");
  assert.equal(row.email_sent, null);
  assert.equal(row.attachment_names, null);
});

test("kontakt: tylko 200 i {\"ok\":true} z Make znaczy wyslany", async () => {
  const odpowiedzi = [
    [200, '{"ok":true}', 1],
    [200, "Accepted", 0],
    [200, '{"ok":false}', 0],
    [200, '{"ok":"true"}', 0],
    [200, "null", 0],
    [201, '{"ok":true}', 0],
    [500, '{"ok":true}', 0],
  ];
  for (const [status, body, expected] of odpowiedzi) {
    const env = makeEnv();
    const { impl } = fakeFetch({ makeResponse: () => new Response(body, { status }) });
    const res = await withFetch(impl, () => postContact(env, VALID_BODY));
    assert.equal((await res.json()).success, true);
    assert.equal(lead(env).email_sent, expected, `${status} ${body}`);
  }
});

test("kontakt: Make nie odpowiada w 30 s -> mail niewyslany, zgloszenie zostaje", async (t) => {
  const env = makeEnv();
  let limit;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    limit = ms;
    return AbortSignal.abort(new DOMException("timeout", "TimeoutError"));
  });
  const { impl } = fakeFetch();
  const res = await withFetch(
    async (url, init) => {
      const r = await impl(url, init);
      init.signal?.throwIfAborted();
      return r;
    },
    () => postContact(env, WITH_ATTACHMENTS)
  );
  assert.equal(limit, 30_000);
  assert.deepEqual(await res.json(), { success: true, missingFiles: true });
  assert.equal(lead(env).email_sent, 0);
});

test("kontakt: najwieksze zgloszenie ze strony miesci sie w 5 MB webhooka Make", async () => {
  const env = makeEnv();
  const { impl, calls } = fakeFetch();
  const base64 = (bytes) => "A".repeat(4 * Math.ceil(bytes / 3));
  const attachments = Array.from({ length: 5 }, (_, i) => ({ filename: i + "ż".repeat(250), content: base64((3.5 * 1024 * 1024) / 5) }));
  const body = { ...VALID_BODY, message: "\u0001".repeat(5000), attachments };
  const res = await withFetch(impl, () => postContact(env, body));
  assert.equal(res.status, 200);
  assert.ok(Buffer.byteLength(calls.make[0].body) <= 5_242_880);
});
