-- Leniar CRM: tabele poczatkowe. Pliki z tego folderu wgrywa "wrangler d1 migrations apply"
-- (robia to crm/setup.ps1, crm/setup.sh i GitHub Actions). Wykonanych juz plikow nie zmieniamy:
-- kazda zmiana tabel to nowy plik z kolejnym numerem.

CREATE TABLE IF NOT EXISTS leads (
  id             TEXT PRIMARY KEY,
  created_at     TEXT NOT NULL,                 -- kiedy zgloszenie trafilo do CRM (ISO, UTC)
  sent_at        TEXT,                          -- pole "wyslano" z formularza
  name           TEXT,
  email          TEXT,
  phone          TEXT,
  company        TEXT,
  service        TEXT,                          -- opcjonalne pole "svc" (jesli formularz je kiedys doda)
  message        TEXT,
  termin         TEXT,
  marketing      INTEGER NOT NULL DEFAULT 0,    -- 1 = zgoda na informacje handlowe
  marketing_text TEXT,                          -- tresc i wersja zgody (dowod)
  status         TEXT NOT NULL DEFAULT 'nowy',  -- nowy | kontakt | oferta | klient | przegrany
  value_pln      INTEGER,                       -- wartosc oferty / zamowienia
  note           TEXT,
  updated_at     TEXT NOT NULL                  -- ostatnia zmiana; od niej liczymy retencje
);

-- Duplikaty (np. ponowienie wysylki): ten sam e-mail + ten sam znacznik "wyslano" = duplikat.
CREATE UNIQUE INDEX IF NOT EXISTS leads_dedupe ON leads (email, sent_at);
CREATE INDEX IF NOT EXISTS leads_created ON leads (created_at);
CREATE INDEX IF NOT EXISTS leads_status ON leads (status);

-- Strona: zbiorcze dzienne sumy odwiedzin (POST /api/hit z licznika na stronie). Bez cookies, bez IP i bez identyfikatorow.
-- entries = wejscia z zewnatrz albo bezposrednio (przyblizenie liczby wizyt); time_* = czas na podstronie.
CREATE TABLE IF NOT EXISTS site_daily (
  day      TEXT NOT NULL,
  path     TEXT NOT NULL,
  source   TEXT NOT NULL,
  device   TEXT NOT NULL,
  country  TEXT NOT NULL,
  views    INTEGER NOT NULL DEFAULT 0,
  entries  INTEGER NOT NULL DEFAULT 0,
  time_sum INTEGER NOT NULL DEFAULT 0,
  time_n   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, source, device, country)
);

-- Chatbot (jesli kiedys powstanie): zbiorcze dzienne liczniki. Bez tresci rozmow i bez IP.
CREATE TABLE IF NOT EXISTS chat_daily (
  day           TEXT PRIMARY KEY,
  conversations INTEGER NOT NULL DEFAULT 0,   -- pierwsza wiadomosc w rozmowie
  messages      INTEGER NOT NULL DEFAULT 0,
  booking       INTEGER NOT NULL DEFAULT 0,   -- odpowiedzi z propozycja kontaktu/wyceny
  errors        INTEGER NOT NULL DEFAULT 0,   -- bot nie odpowiedzial (np. brak kredytow, awaria modeli)
  limited       INTEGER NOT NULL DEFAULT 0    -- odrzucone przez limit wiadomosci
);

-- Pamiec statystyk z zewnetrznych API (strona, Make, chatbot): same sumy, bez danych osobowych.
-- Dzieki niej panel otwiera sie od razu, a liczby odswiezaja sie w tle (worker.js, cachedExternal).
CREATE TABLE IF NOT EXISTS stats_cache (
  key        TEXT PRIMARY KEY,   -- ext:<dni>
  data       TEXT NOT NULL,      -- JSON
  updated_at INTEGER NOT NULL    -- ms od 1970
);

-- Uwagi z "Wymaga uwagi" ukryte krzyzykiem. Klucz zalezy od tresci, wiec gdy cos sie zmieni, uwaga wraca.
CREATE TABLE IF NOT EXISTS alert_dismissed (
  key TEXT PRIMARY KEY,
  at  TEXT NOT NULL   -- kiedy ukryto (ISO); po 60 dniach wpis znika
);
