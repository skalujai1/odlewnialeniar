/* Lokalny podglad CRM na zmyslonych danych (katalog crm/podglad/ jest w .gitignore):
     node crm/podglad.mjs
   -> crm.html         pelny panel: zgloszenia, strona, Make, chatbot
   -> crm-filtr.html   lista przefiltrowana do statusu "Nowy"
   -> crm-puste.html   brak zgloszen, zrodla niepodlaczone albo z bledem
   -> logowanie.html   ekran 401
   Ksztalt danych 1:1 z tym, co skladaja worker.js (lista leadow) i sources.js (collectStats).
   Osoby i firmy sa fikcyjne, adresy w domenie example.com. Nic stad nie trafia do Workera. */
import { writeFileSync, mkdirSync } from "node:fs";
import { renderDashboard, renderMessage } from "./render.js";

const DAY = 86400000, H = 3600000;
const teraz = new Date();
const iso = (msAgo) => new Date(teraz.getTime() - msAgo).toISOString();
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
const dayList = (days) => Array.from({ length: days }, (_, i) => ymd(teraz.getTime() - (days - 1 - i) * DAY));
const STATUSES = ["nowy", "kontakt", "oferta", "klient", "przegrany"];

let nr = 0;
const lead = (wiek, o) => ({
  id: "demo-" + String(++nr).padStart(4, "0") + "-lead",
  created_at: iso(wiek), sent_at: iso(wiek + 40000), updated_at: iso(Math.max(0, wiek - 3 * H)),
  phone: "", company: "", service: "", termin: "", marketing: 0, marketing_text: null, attachment_names: null, email_sent: 1, status: "nowy", value_pln: null, note: null, ...o,
});
const ZGODA = "Zgoda na informacje handlowe e-mailem, wersja z 01.10.2026";
const LEADY = [
  lead(40 * 60000, { name: "Adam Piotrowski", email: "adam.piotrowski@example.com", company: "AutoCzesci Piotrowski", phone: "+48 600 210 334", email_sent: 0, attachment_names: JSON.stringify(["obudowa-rys.pdf", "obudowa.step"]), message: "Prosimy o wycenę odlewu obudowy Zamak 5, seria próbna ok. 500 szt. Rysunek 2D w załączniku.", termin: "jak najszybciej" }),
  lead(2 * H, { name: "Katarzyna Wiśniewska", email: "k.wisniewska@example.com", company: "ElektroMontaż Wiśniewska", phone: "+48 512 340 118", marketing: 1, marketing_text: ZGODA, message: "Dzień dobry, szukamy dostawcy odlewów ciśnieniowych do obudów rozdzielnic. Wolumen docelowy ok. 20 000 szt./rok.", termin: "do końca listopada" }),
  lead(26 * H, { name: "Ola Nowicka", email: "ola.nowicka@example.com", message: "Czy robicie też galwanizację (chrom) na własnych odlewach? Interesuje nas wykończenie premium." }),
  lead(3 * DAY + 5 * H, { name: "Tomasz Zieliński", email: "t.zielinski@example.com", company: "ArmaTech Zieliński", phone: "+48 698 112 905", message: "Potrzebujemy komponentów do armatury łazienkowej, model 3D STEP w załączniku. Prosimy o analizę DFM." }),
  lead(1 * DAY + 2 * H, { name: "Natalia Krawczyk", email: "natalia@example.com", company: "MebloSystem Krawczyk", status: "kontakt", message: "Szukamy producenta zawiasów i okuć meblowych z odlewu ciśnieniowego.", note: "Oddzwonić w czwartek po 15." }),
  lead(5 * DAY, { name: "Marta Dąbrowska", email: "m.dabrowska@example.com", company: "AGD-Komp Dąbrowska", phone: "+48 501 778 230", status: "kontakt", value_pln: 68000, marketing: 1, marketing_text: ZGODA, message: "Pokrętła i uchwyty do AGD, docelowo seria 50 000 szt. rocznie. Prosimy o kalkulację kosztu narzędzia.", note: "Rozmowa we wtorek, ustalamy szczegóły formy wielogniazdowej." }),
  lead(9 * DAY, { name: "Paweł Kamiński", email: "pawel.kaminski@example.com", company: "TerminalTech Kamiński", phone: "+48 605 400 912", status: "oferta", value_pln: 124000, message: "Korpusy L do obudów terminali płatniczych, wymagana wysoka precyzja i powtarzalność.", note: "Oferta wysłana 19.10, przypomnieć w piątek." }),
  lead(12 * DAY, { name: "Agnieszka Lewandowska", email: "a.lewandowska@example.com", company: "MedParts Lewandowska", status: "oferta", value_pln: 45000, message: "Elementy obudów do urządzeń medycznych, potrzebna pełna dokumentacja jakościowa." }),
  lead(15 * DAY, { name: "Zofia Michalska", email: "zofia.m@example.com", company: "LightDesign Michalska", status: "kontakt", message: "Chromowane detale do opraw oświetleniowych, wykończenie premium." }),
  lead(20 * DAY, { name: "Jakub Wójcik", email: "j.wojcik@example.com", company: "OknoSystem Wójcik", phone: "+48 733 019 554", status: "klient", value_pln: 145000, marketing: 1, marketing_text: ZGODA, message: "Okucia do okien i drzwi, seria produkcyjna.", note: "Umowa podpisana, start produkcji 4.11." }),
  lead(26 * DAY, { name: "Ewa Kowalczyk", email: "ewa.kowalczyk@example.com", company: "FurniHinge Kowalczyk", status: "klient", value_pln: 32000, message: "Zawiasy surowe Zamak do mebli tapicerowanych." }),
  lead(33 * DAY, { name: "Piotr Mazur", email: "piotr.mazur@example.com", status: "przegrany", message: "Zapytanie o odlewy do branży transportowej.", note: "Wybrali tańszą ofertę." }),
  lead(41 * DAY, { name: "Krzysztof Pawłowski", email: "k.pawlowski@example.com", company: "Elektro-Max Pawłowski", status: "klient", value_pln: 98000, message: "Komponenty do złączy elektrycznych, seria ciągła." }),
  lead(45 * DAY, { name: "Joanna Grabowska", email: "j.grabowska@example.com", company: "Fundacja Zielony Park", status: "przegrany", message: "Pytanie o współpracę barterową." }),
  lead(52 * DAY, { name: "Łukasz Jankowski", email: "lukasz.j@example.com", company: "SiłowniaSprzęt Jankowski", status: "przegrany", message: "Odlewy do siłowego sprzętu treningowego." }),
];

/* statystyki leadow liczone z tej samej listy — jak zapytania w sources.js */
function leadStats(leads, days) {
  const t = teraz.getTime(), status = {};
  for (const l of leads) { const s = (status[l.status] ||= { n: 0, value: null }); s.n++; if (l.value_pln != null) s.value = (s.value || 0) + l.value_pln; }
  const age = (l) => t - Date.parse(l.created_at);
  const cur = leads.filter((l) => age(l) < days * DAY), prev = leads.filter((l) => age(l) >= days * DAY && age(l) < 2 * days * DAY);
  const perDay = {}, svc = {};
  for (const l of cur) { const d = l.created_at.slice(0, 10); perDay[d] = (perDay[d] || 0) + 1; svc[l.service || "inne"] = (svc[l.service || "inne"] || 0) + 1; }
  return {
    state: "ok", total: leads.length, status, current: cur.length, previous: prev.length,
    marketing: cur.filter((l) => l.marketing).length,
    emailFailed: leads.filter((l) => l.email_sent === 0 && l.status === "nowy").length,
    services: Object.entries(svc).map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n).slice(0, 6),
    daily: dayList(days).map((d) => ({ d, n: perDay[d] || 0 })),
  };
}

const runs = (days, base, seed) => dayList(days).map((d, i) => ({ d, n: Math.max(0, Math.round(base + Math.sin(i * 0.9 + seed) * base * 0.6)) }));
function stats(days) {
  return {
    leads: leadStats(LEADY, days),
    site: {
      state: "ok", ownError: null,
      own: {
        views: 4870, prevViews: 4210, entries: 1690, prevEntries: 1488, avgTime: 74, prevAvgTime: 69,
        daily: runs(days, 160, 1),
        pages: [
          { label: "/", value: 1820 }, { label: "/uslugi", value: 610 }, { label: "/technologia", value: 488 },
          { label: "/branze", value: 431 }, { label: "/kontakt", value: 395 }, { label: "/produkcja-biezaca", value: 288 },
        ],
        sources: [
          { label: "Google", value: 812 }, { label: "Bezpośrednio", value: 431 }, { label: "LinkedIn", value: 168 },
          { label: "ChatGPT", value: 84 }, { label: "Facebook", value: 41 },
        ],
        devices: [{ label: "komputer", value: 2780 }, { label: "telefon", value: 1960 }, { label: "tablet", value: 130 }],
        countries: [{ label: "PL", value: 4510 }, { label: "DE", value: 260 }, { label: "AT", value: 62 }, { label: "CZ", value: 44 }],
      },
      ga4Configured: true, gscConfigured: true, ga4Error: null, gscError: null,
      ga4: {
        current: { sessions: 1174, totalUsers: 902, newUsers: 664, bounceRate: 0.412, averageSessionDuration: 118, screenPageViews: 3391 },
        previous: { sessions: 1031, totalUsers: 823, newUsers: 618, bounceRate: 0.436, averageSessionDuration: 121, screenPageViews: 2944 },
      },
      channels: [
        { label: "Organic Search", sessions: 612, pct: 52 }, { label: "Direct", sessions: 247, pct: 21 },
        { label: "Referral", sessions: 152, pct: 13 }, { label: "Organic Social", sessions: 105, pct: 9 }, { label: "Paid Search", sessions: 58, pct: 5 },
      ],
      gsc: { clicks: 538, impressions: 18240, ctr: 0.0295, position: 11.8 },
      queries: [
        { query: "odlewy ciśnieniowe zamak", clicks: 96, impressions: 2410, position: 3.2 },
        { query: "odlewnia cynku małopolska", clicks: 71, impressions: 1880, position: 5.6 },
        { query: "odlewy ciśnieniowe cena", clicks: 52, impressions: 2950, position: 8.9 },
        { query: "zamak 5 producent", clicks: 44, impressions: 1210, position: 2.7 },
        { query: "galwanizacja odlewów cynkowych", clicks: 31, impressions: 1640, position: 12.3 },
        { query: "forma wielogniazdowa zamak", clicks: 18, impressions: 820, position: 16.4 },
      ],
    },
    make: {
      state: "ok", orgError: null,
      org: { plan: "Core", used: 1240, limit: 10000, nextReset: new Date(teraz.getTime() + 9 * DAY).toISOString() },
      scenarios: [
        { id: "4410021", name: "Formularz → CRM", active: true, invalid: false, paused: false, incomplete: 0, runs: 64, truncated: false, ok: 64, warn: 0, failed: 0, lastError: null, operations: 128, credits: null, daily: runs(days, 2, 0) },
      ],
    },
    chat: {
      state: "ok", orConfigured: false, orError: null, ownError: null,
      own: {
        conversations: 0, prevConversations: 0, messages: 0, prevMessages: 0, booking: 0, errors: 0, limited: 0,
        daily: dayList(days).map((d) => ({ d, n: 0 })),
      },
    },
  };
}

const out = (plik, html) => writeFileSync(new URL("./podglad/" + plik, import.meta.url), html);
mkdirSync(new URL("./podglad/", import.meta.url), { recursive: true });
const wspolne = { periods: [7, 30, 90], statuses: STATUSES, generatedAt: teraz };

out("crm.html", renderDashboard({ leads: LEADY, stats: stats(30), days: 30, status: "", ...wspolne }));
out("crm-filtr.html", renderDashboard({ leads: LEADY.filter((l) => l.status === "nowy"), stats: stats(30), days: 30, status: "nowy", ...wspolne }));
out("crm-puste.html", renderDashboard({
  leads: [], days: 30, status: "", ...wspolne,
  stats: {
    leads: { state: "ok", total: 0, status: {}, current: 0, previous: 0, marketing: 0, services: [], daily: dayList(30).map((d) => ({ d, n: 0 })) },
    site: { state: "ok", ownError: null, ga4Configured: false, gscConfigured: false, channels: [], queries: [],
      own: { views: 0, prevViews: 0, entries: 0, prevEntries: 0, avgTime: null, prevAvgTime: null, daily: dayList(30).map((d) => ({ d, n: 0 })), pages: [], sources: [], devices: [], countries: [] } },
    make: { state: "off", missing: ["MAKE_API_TOKEN", "MAKE_SCENARIO_IDS"] },
    chat: { state: "ok", orConfigured: false, ownError: null, own: { conversations: 0, prevConversations: 0, messages: 0, prevMessages: 0, booking: 0, errors: 0, limited: 0, daily: dayList(30).map((d) => ({ d, n: 0 })) } },
  },
}));
out("logowanie.html", renderMessage("Wymagane logowanie", "Przeglądarka pokaże okienko logowania: wpisz dowolną nazwę użytkownika i hasło do panelu. Nie widzisz okienka? Odśwież stronę."));
console.log("zapisano crm/podglad/: crm.html, crm-filtr.html, crm-puste.html, logowanie.html");
