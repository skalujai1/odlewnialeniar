# CRM i statystyki odlewnialeniar.pl

Prywatny panel w jednym miejscu:

| Sekcja | Skąd dane |
|---|---|
| **Zgłoszenia (CRM)** | formularz na stronie → wprost `POST /api/contact` na tym samym Workerze (captcha Turnstile, limit wysyłek, mail przez Make) → baza D1 (w UE); `POST /api/lead` zostaje jako alternatywne źródło (np. Make.com) |
| **Strona** | własny licznik odwiedzin bez cookies (`src/lib/hits.ts` w repo głównym → `POST /api/hit` → baza D1); opcjonalnie Search Console i GA4 |
| **Automatyzacje** | opcjonalnie, jeśli kiedyś dojdzie Make.com: uruchomienia, błędy, operacje, limit planu |
| **Chatbot** | opcjonalnie, jeśli kiedyś powstanie chatbot: rozmowy, awarie; koszty z OpenRouter |

W CRM każde zgłoszenie ma status (Nowy → W kontakcie → Oferta wysłana → Klient / Przegrany), wartość w zł i notatkę. Jest też eksport CSV i przycisk usuwania (gdy ktoś poprosi o usunięcie danych).

Osobny Cloudflare Worker (`odlewnialeniar-crm`), bez wpływu na stronę. Panel i statystyki działają na darmowych limitach Workers i D1 - większe załączniki z formularza wymagają planu płatnego, patrz **„Plan Workers i załączniki”** niżej.

**Bezpieczeństwo w skrócie**
- Hasło (HTTP Basic) jest sekretem w Cloudflare. Po 10 błędnych próbach na minutę z jednego IP panel blokuje dalsze logowanie.
- Zmiany przyjmowane są tylko z samego panelu (ochrona CSRF).
- Panel nie ma JavaScriptu, a CSP blokuje skrypty, więc treść ze zgłoszenia nie może niczego uruchomić.
- Ma ustawione `noindex` i `no-store`.
- Eksport CSV neutralizuje formuły Excela.
- Formularz strony (`/api/contact`) jest chroniony captchą Cloudflare Turnstile i limitem 5 wysyłek / minutę na adres IP; przyjmuje zgłoszenia tylko z odlewnialeniar.pl i skalujai1.github.io. Alternatywne źródło (`/api/lead`, np. Make.com) używa osobnego tokenu, a zgłoszenia z wypełnionym `_gotcha` (boty) są odrzucane.
- **Jeśli mail się nie wyśle** (np. scenariusz w Make jest wyłączony), zgłoszenie zostaje w CRM z czerwoną etykietą „mail nie wysłany” i wpisem w „Wymaga uwagi”. Załączników CRM nie przechowuje, tylko ich nazwy, więc klient widzi wtedy prośbę o dosłanie plików mailem.
- **Retencja**: codziennie o 3:17 UTC panel usuwa zgłoszenia bez współpracy i bez zgody marketingowej, nieruszane od 12 miesięcy. Tak obiecuje polityka prywatności. Klientów i osób ze zgodą marketingową nie usuwa automatycznie.

## Najszybciej: jeden skrypt (ok. 5 minut)

**Windows** — otwórz **PowerShell** i wklej po kolei (każdą linię osobno):

```powershell
git clone https://github.com/skalujai1/odlewnialeniar.git "$HOME\odlewnialeniar"
cd "$HOME\odlewnialeniar"
powershell -ExecutionPolicy Bypass -File crm\setup.ps1
```

**Mac / Linux** — otwórz **Terminal** i wklej:

```bash
git clone https://github.com/skalujai1/odlewnialeniar.git ~/odlewnialeniar   # pomiń, jeśli masz już repo
cd ~/odlewnialeniar && git pull && bash crm/setup.sh
```

Skrypt sam:
- zaloguje Cię do Cloudflare (przeglądarka → Allow);
- założy bazę w UE i tabelę;
- wdroży panel;
- wygeneruje hasło do panelu;
- zapyta o klucze formularza (webhook Make, Turnstile) i do statystyk. Każdy możesz pominąć Enterem. Żeby dodać go później, uruchom ten sam skrypt jeszcze raz: zapyta tylko o brakujące.

Na końcu wypisze **adres panelu i hasło** (skopiowane do schowka). Hasło zapisz w menedżerze haseł. Na Windows panel sam otworzy się w przeglądarce. Formularz strony uruchomisz według „Krok po kroku” na końcu tego pliku.

Skrypt możesz uruchamiać wielokrotnie, np. po aktualizacji kodu. Baza i zgłoszenia zostają, a hasło zmienisz flagą `--nowe-haslo`. Potrzebny jest Node.js (wersja LTS z nodejs.org).

Poniżej te same kroki ręcznie, gdybyś wolał bez skryptu. Komendy uruchamiaj w folderze `crm/`, zalogowany na konto Cloudflare (`npx wrangler login`).
**Sekrety wpisujesz tylko w terminalu po `secret put`.** Nigdy nie wklejaj ich do plików ani do czatu.

---

## 1. Baza danych (dane tylko w UE)

```bash
npx wrangler d1 create odlewnialeniar-crm --jurisdiction eu
```

Skopiuj `database_id` z wyniku do `wrangler.toml`, w miejsce `WKLEJ_ID_BAZY_PO_UTWORZENIU`. Bez tego `npx wrangler deploy` się nie uda (skrypt i GitHub Actions robią to same). Potem utwórz tabele:

```bash
npx wrangler d1 migrations apply odlewnialeniar-crm --remote
```

Ta sama komenda aktualizuje istniejącą bazę: wrangler pamięta, które pliki z `migrations/` już wykonał, a zgłoszenia zostają. Zmiana tabel to zawsze nowy plik z kolejnym numerem.

## 2. Hasło do panelu

```bash
openssl rand -base64 24   # wygeneruj losowy ciag i zapisz go w menedzerze hasel
npx wrangler secret put ADMIN_PASSWORD
```

## 3. Wdrożenie

```bash
npx wrangler deploy
```

Adres panelu to `https://odlewnialeniar-crm.<twoja-subdomena>.workers.dev`. Przy logowaniu nazwa użytkownika może być dowolna, liczy się tylko hasło.

## 4. Formularz strony → CRM (zgłoszenia)

Formularz wysyła dane prosto do Workera (`POST /api/contact`, plik `contact.js`). Worker po kolei: limit wysyłek, captcha Turnstile, zapis w CRM, mail przez webhook Make.

| Ustawienie | Gdzie | Gdy go brak |
|---|---|---|
| `TURNSTILE_SECRET_KEY` | sekret Workera | formularz nie przyjmuje zgłoszeń |
| `MAKE_WEBHOOK_URL`, `MAKE_WEBHOOK_KEY` | sekrety Workera | zgłoszenia trafiają tylko do CRM, z etykietą „mail nie wysłany” |
| `CONTACT_EXTRA_ORIGINS` | zmienna w panelu Cloudflare, opcjonalna | dodatkowe adresy stron, po przecinku (np. do testów) |
| `VITE_TURNSTILE_SITE_KEY` | sekret repo w GitHubie | captcha na stronie się nie wyświetli |

### Plan Workers i załączniki

Darmowy plan Workers daje **10 ms czasu procesora** na zapytanie. Czekanie na Make się nie liczy, przetwarzanie plików tak. Pomiar w Node (na serwerach Cloudflare może wyjść inaczej):

| Załączniki razem | Czas procesora |
|---|---|
| 1 MB | ok. 5 ms |
| 2 MB | ok. 7 ms |
| 3,5 MB (limit formularza) | ok. 12 ms |

Bezpiecznie mieszczą się więc pliki do ok. 2 MB. Przy większych Cloudflare może przerwać zapytanie, zanim zgłoszenie trafi do CRM. Klient zobaczy wtedy błąd i adres e-mail do kontaktu. Jeśli to się zdarza, włącz **Workers Paid** (od 5 USD/mies.).

Limit 3,5 MB na wszystkie pliki razem wynika z Make: webhook przyjmuje najwyżej 5 MB w każdym planie, a base64 powiększa pliki o jedną trzecią. Większe pliki klient wysyła mailem, strona o tym informuje.

### Alternatywne źródło: Make.com (opcjonalnie, `/api/lead`)

`/api/lead` to osobna trasa na zgłoszenia z innych źródeł niż formularz strony. Nie ma związku z webhookiem, który wysyła maile. Wymaga własnego tokenu:

```bash
npx wrangler secret put INGEST_TOKEN
```

W scenariuszu Make dodaj moduł **HTTP → Make a request** na `https://odlewnialeniar-crm.<twoja-subdomena>.workers.dev/api/lead`, nagłówek `Authorization: Bearer <INGEST_TOKEN>`, pola `name`, `email`, `company`, `phone`, `message`, `svc`, `termin`, `marketing`, `marketing_tresc`, `wyslano`, `_gotcha`. Formularz na stronie tego nie używa i nie potrzebuje.

## 5. Statystyki Make (opcjonalnie)

Tylko jeśli faktycznie używasz Make.com do czegoś innego i chcesz widzieć jego statystyki w zakładce „Automatyzacje”:

1. W Make: avatar → **Profile → API access → Add token**. Zaznacz zakresy `scenarios:read` i `organizations:read`.
   ```bash
   npx wrangler secret put MAKE_API_TOKEN
   ```
2. W Cloudflare (Worker → Settings → Variables) dodaj zmienne:
   - `MAKE_SCENARIO_IDS` — ID scenariusza z adresu w Make (`…/scenarios/1234567/edit`). Kilka ID oddziel przecinkami.
   - `MAKE_ORG_ID` — ID organizacji z adresu (`…/organization/123456/…`).
   - `MAKE_ZONE` — domyślnie `eu1.make.com`, zgodnie z adresem webhooka.

## 6. Statystyki chatbota (opcjonalnie, OpenRouter)

Tylko jeśli na stronie pojawi się kiedyś chatbot AI oparty o OpenRouter:

1. Na openrouter.ai: **Settings → Management Keys** → utwórz klucz tylko do odczytu statystyk.
   ```bash
   npx wrangler secret put OPENROUTER_MANAGEMENT_KEY
   ```
2. W **Keys** nadaj kluczowi chatbota nazwę, np. `chatbot`. W zmiennych workera ustaw `OPENROUTER_KEY_NAME = chatbot`.

## 7. Statystyki strony (GA4 + Search Console, opcjonalnie)

1. **Konto serwisowe Google:**
   - Google Cloud → IAM → Konta serwisowe → utwórz konto (np. `leniar-crm-reader`) → Klucze → Dodaj klucz → JSON.
   ```bash
   npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY
   ```
   Wklej cały plik JSON. Plik usuń z dysku po wgraniu.
2. **GA4:**
   - na analytics.google.com utwórz usługę dla odlewnialeniar.pl i strumień danych „Sieć”;
   - w **Zarządzaniu dostępem do usługi** dodaj e-mail konta serwisowego z rolą „Wyświetlający”;
   - numer usługi (Ustawienia usługi, sama liczba) wpisz w zmienną `GA4_PROPERTY_ID`.
3. **Search Console:**
   - w Ustawieniach → Użytkownicy i uprawnienia dodaj ten sam e-mail z uprawnieniem „Ograniczone”;
   - w zmiennej `GSC_SITE_URL` wpisz właściwość dokładnie tak, jak w Search Console: `sc-domain:odlewnialeniar.pl` albo `https://odlewnialeniar.pl/`.

---

## Klucze bez terminala

Formularz kontaktowy potrzebuje `TURNSTILE_SECRET_KEY`, `MAKE_WEBHOOK_URL` i `MAKE_WEBHOOK_KEY` (punkt 4 wyżej). Własne statystyki strony działają od razu, bez kluczy; klucze poniżej są potrzebne tylko do dodatków: Make, OpenRouter, Search Console i GA4.

Najprościej dodać je jako **sekrety repo w GitHubie** (Settings → Secrets and variables → Actions → New repository secret). Automat wdrożenia sam przeniesie każdy z nich do CRM przy najbliższym wdrożeniu, czyli po pushu na `master` w ścieżce `crm/` albo po ręcznym **Actions → Wdrozenie CRM (Cloudflare) → Run workflow**:

| Sekret | Skąd |
|---|---|
| `MAKE_WEBHOOK_URL`, `MAKE_WEBHOOK_KEY` | adres webhooka i klucz ze scenariusza Make, który wysyła mail z formularza |
| `TURNSTILE_SECRET_KEY` | Cloudflare → Turnstile → Twój widget → Secret Key (dla CRM Workera, nie dla strony) |
| `MAKE_API_TOKEN` | Make → Profile → API access → Add token (zakresy `scenarios:read`, `organizations:read`) |
| `MAKE_SCENARIO_IDS` | liczba z adresu scenariusza w Make (`…/scenarios/1234567/…`), kilka po przecinku |
| `MAKE_ORG_ID` | liczba z adresu organizacji w Make (`…/organization/123456/…`) |
| `OPENROUTER_MANAGEMENT_KEY` | OpenRouter → Settings → Management Keys |
| `OPENROUTER_KEY_NAME` | nazwa klucza chatbota w OpenRouter (np. `chatbot`) |
| `GSC_SITE_URL` | `sc-domain:odlewnialeniar.pl` |
| `GA4_PROPERTY_ID` | numer usługi GA4 (sama liczba) |
| `GOOGLE_SERVICE_ACCOUNT_KEY` | cały plik JSON konta serwisowego (potrzebny do GSC i GA4) |

Możesz je też wpisać ręcznie w Cloudflare (Workers & Pages → odlewnialeniar-crm → Settings → Variables and Secrets). Automat nie rusza kluczy, których nie ma w GitHubie.

**Licznik odwiedzin** (`src/lib/hits.ts`) nie używa cookies ani identyfikatorów. Wysyła podstronę, domenę strony odsyłającej, `utm_source` i czas na podstronie. Zapisywane są wyłącznie sumy dzienne, bez IP i bez User-Agenta. Przeglądarki z GPC/DNT, boty i przeglądarki automatyczne nie są liczone. Szczegóły w `hits.js` i w polityce prywatności.

## Aplikacja na telefonie

Panel instaluje się jak aplikacja: logo Leniar na ekranie głównym, otwiera się bez paska przeglądarki.

- **Android (Chrome):** wejdź na adres panelu, zaloguj się, menu ⋮ → **Dodaj do ekranu głównego** → **Zainstaluj**.
- **iPhone (Safari):** wejdź na adres panelu, zaloguj się, przycisk **Udostępnij** → **Do ekranu początkowego** → **Dodaj**.

Hasło wpisujesz przy pierwszym otwarciu aplikacji. Na iPhonie system może pytać o nie po każdym zamknięciu aplikacji.

## Codzienna praca

- **Okres** przełączasz u góry (7 / 30 / 90 dni). Dane pobierane są na żywo przy każdym wejściu.
- **Zgłoszenie** kliknij, żeby zobaczyć szczegóły. Możesz tam zmienić status, wpisać wartość i notatkę, potem „Zapisz”.
- **Prośba o usunięcie danych:** otwórz zgłoszenie, zaznacz potwierdzenie i kliknij „Usuń”. Pamiętaj, żeby usunąć też maile w skrzynce.
- **Prośba o kopię danych:** „Eksport CSV” i wyślij tej osobie tylko jej wiersz.
- **Kopia zapasowa:** raz w miesiącu „Eksport CSV” do bezpiecznego folderu. Możesz też zrobić pełny zrzut bazy:
  ```bash
  npx wrangler d1 export odlewnialeniar-crm --remote --output=kopia.sql
  ```
  Taki plik ma dane osobowe, więc nie wrzucaj go do repo.
- **Marketing** wysyłaj tylko do osób z „zgoda: …” w polu Marketing.

## Aktualizacje przez inne osoby (automatyczne wdrażanie)

Po jednorazowej konfiguracji każdy, kto ma prawo pushowania do repo, aktualizuje panel zwykłym pushem na `master`. GitHub Actions (`.github/workflows/deploy-crm.yml`) sam wdraża zmiany z `crm/` na Cloudflare. Nikt nie musi odpalać skryptu u siebie ani logować się do Cloudflare.

Jednorazowo, robi to **właściciel repo**:
1. Cloudflare → My Profile → API Tokens → Create Token → szablon **Edit Cloudflare Workers**. Dodaj uprawnienie **Account → D1 → Edit** i w „Account Resources” zostaw tylko konto, na którym stoi CRM.
2. GitHub → repo → Settings → Secrets and variables → Actions → New repository secret:
   - `CLOUDFLARE_API_TOKEN`: token z punktu 1,
   - `CLOUDFLARE_ACCOUNT_ID`: ID konta (Cloudflare → Workers & Pages, prawa kolumna).

Bez tych sekretów workflow kończy się bez błędu i niczego nie wdraża. Hasło do panelu i klucze API zostają w Cloudflare, więc wdrożenie ich nie rusza. Baza i zgłoszenia też zostają.

Druga osoba może też wdrażać sama ze swojego komputera. Wtedy zaproś ją do konta Cloudflare (Manage Account → Members), a ona uruchamia `crm/setup.ps1` albo `crm/setup.sh`. Skrypt znajdzie istniejącą bazę i nie zmieni hasła.

**RODO:** kto ma dostęp do konta Cloudflare albo do tokenu, może odczytać zgłoszenia z bazy. Dawaj go tylko zaufanym osobom. Współpracownikowi daj pisemne upoważnienie do przetwarzania danych (art. 29 RODO), a z firmą zewnętrzną podpisz umowę powierzenia.

## Zmiana hasła lub tokenu

Uruchom skrypt z `-NoweHaslo` / `-NowyToken` (Windows) albo `--nowe-haslo` / `--nowy-token` (Mac/Linux). `--nowy-token` dotyczy tylko `INGEST_TOKEN` (Make, `/api/lead`) — po zmianie zaktualizuj nagłówek w module HTTP w Make, jeśli go używasz. Formularz strony (`/api/contact`) żadnego tokenu nie używa.

## Pliki

| Plik | Rola |
|---|---|
| `worker.js` | trasy, logowanie, CSRF, przyjmowanie zgloszeń (`/api/lead`), edycja, CSV, retencja (cron) |
| `contact.js` | formularz strony `POST /api/contact`: CORS, captcha Turnstile, limit wysyłek, mail przez Make |
| `leads.js` | wspólny zapis zgłoszenia do D1, używany przez `worker.js` (`ingest`) i `contact.js` |
| `sources.js` | statystyki: D1, GA4/GSC (`google.js`), Make API, OpenRouter API |
| `render.js` | HTML i CSS panelu, bez JavaScriptu |
| `migrations/` | tabele bazy i ich kolejne zmiany |
| `hits.js` | licznik odwiedzin `POST /api/hit`: normalizacja ścieżek, źródła, urządzenia, ochrona przed spamem |
| `google.js` | JWT konta serwisowego Google + zapytania GA4/Search Console |
| `app.js` | manifest i ikony aplikacji na telefon (logo Leniar na białym tle, zakodowane base64) |
| `setup.sh` / `setup.ps1` | konfiguracja i wdrożenie jednym poleceniem (Mac/Linux / Windows) |
| `*.test.mjs` | testy: `node --test crm/*.test.mjs` |

## Krok po kroku: Cloudflare i Make

Do testu na stronie nic się nie zmienia: obecny formularz działa dalej. Kluczy nie wklejaj na czat ani do plików.

### A. Turnstile (captcha)

1. [dash.cloudflare.com](https://dash.cloudflare.com) → **Turnstile** → **Add widget**.
2. Nazwa: `odlewnialeniar.pl - formularz`.
3. Domeny (hostnames): `odlewnialeniar.pl`, `skalujai1.github.io` i `localhost` (tylko do testu).
4. Tryb **Managed** → **Create**.
5. Zachowaj **Site Key** (jawny) i **Secret Key** (sekret).

### B. Make (mail)

Worker wysyła na webhook taki JSON:

```json
{
  "key": "…", "name": "…", "company": "…", "email": "…", "phone": "…", "message": "…", "marketing": true,
  "attachments": [{ "filename": "rysunek.pdf", "content": "<base64>" }]
}
```

Nowy, osobny scenariusz:

1. **Webhooks → Custom webhook**. Skopiuj adres, to `MAKE_WEBHOOK_URL`.
2. Filtr zaraz za webhookiem: `key` równe Twojemu kluczowi (`MAKE_WEBHOOK_KEY`, długi losowy ciąg). Nie używaj opcji „API Key authentication” w webhooku, bo Worker wysyła klucz w treści, nie w nagłówku.
3. **Iterator** po `attachments`, potem **Array aggregator** z polami załączników Gmaila: nazwa = `filename`, dane = `toBinary(content; base64)`. Nie zaznaczaj „Stop processing after an empty aggregation”, inaczej zgłoszenia bez plików nie dadzą maila.
4. **Gmail → Send an email**: w polu odbiorcy Twój adres, w Reply-To pole `email` z webhooka (adres klienta). Treść to HTML, więc dane z formularza wstawiaj przez `escapeHTML()`.
5. Na końcu, **za Gmailem**: **Webhooks → Webhook response**, status `200`, treść `{"ok":true}`.
6. W ustawieniach scenariusza włącz **Data is confidential** (Make nie zapisze danych klientów w historii), harmonogram **Immediately as data arrives** i włącz scenariusz.

Mail liczy się jako wysłany tylko, gdy ta odpowiedź przyjdzie w 30 sekund. Każda inna, także domyślne `Accepted`, oznacza w CRM „mail nie wysłany”.

Prywatne konto @gmail.com trzeba w Make autoryzować ponownie co 6 miesięcy (**Connections → Reauthorize**). Po tym terminie maile przestaną wychodzić, a zgłoszenia zostaną w CRM z etykietą.

### C. Postawienie CRM

W PowerShellu (do czasu merge potrzebny jest ten branch):

```powershell
git clone -b contact-form-cloudflare-worker https://github.com/skalujai1/odlewnialeniar.git "$HOME\odlewnialeniar"
cd "$HOME\odlewnialeniar"
powershell -ExecutionPolicy Bypass -File crm\setup.ps1
```

Skrypt zakłada bazę i Workera `odlewnialeniar-crm`, innych projektów na koncie nie rusza. Wklej klucze, gdy o nie zapyta, albo pomiń Enterem i uruchom skrypt później jeszcze raz. Nie wdrażaj samym `npx wrangler deploy`: w repo jest tylko placeholder `database_id`.

### D. Test na swoim komputerze

1. Cloudflare → **Workers & Pages** → `odlewnialeniar-crm` → **Settings** → **Variables and Secrets** → **Add**: typ **Text**, nazwa `CONTACT_EXTRA_ORIGINS`, wartość `http://localhost:8080` → **Deploy**.
2. W folderze repo:
   ```powershell
   npm install
   $env:VITE_TURNSTILE_SITE_KEY="tu wklej Site Key"
   npx vite
   ```
   Jeśli skrypt wypisał adres Workera inny niż `https://odlewnialeniar-crm.sergiuszserafin26.workers.dev`, przed `npx vite` ustaw też `$env:VITE_CONTACT_API_URL="<adres>/api/contact"` i popraw adres w `src/components/ContactSection.tsx` oraz `src/lib/hits.ts`.
3. Otwórz `http://localhost:8080/kontakt` i wyślij zgłoszenie z małym plikiem. Sprawdź panel i skrzynkę odbiorcy.
4. Po teście usuń `CONTACT_EXTRA_ORIGINS` oraz `localhost` z widgetu.

Nie uruchamiaj na tym branchu workflow **Deploy to GitHub Pages**: podmieniłby działającą stronę.

### E. Włączenie na stronie

1. GitHub → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**: `VITE_TURNSTILE_SITE_KEY` = Site Key.
2. Merge do `master` przebuduje `skalujai1.github.io`. Domena `odlewnialeniar.pl` jest dziś serwowana przez Lovable, więc nowy formularz pojawi się tam dopiero po przepięciu domeny albo publikacji tego kodu w Lovable.
3. Żeby kolejne zmiany w `crm/` wdrażały się same, dodaj sekrety `CLOUDFLARE_API_TOKEN` i `CLOUDFLARE_ACCOUNT_ID` (opis wyżej, „Aktualizacje przez inne osoby”).
