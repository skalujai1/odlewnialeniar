# CRM i statystyki odlewnialeniar.pl

Prywatny panel w jednym miejscu:

| Sekcja | Skąd dane |
|---|---|
| **Zgłoszenia (CRM)** | formularz na stronie → wprost `POST /api/contact` na tym samym Workerze (captcha Turnstile, limit wysyłek, mail przez Resend) → baza D1 (w UE); `POST /api/lead` zostaje jako alternatywne źródło (np. Make.com) |
| **Strona** | własny licznik odwiedzin bez cookies (`src/lib/hits.ts` w repo głównym → `POST /api/hit` → baza D1); opcjonalnie Search Console i GA4 |
| **Automatyzacje** | opcjonalnie, jeśli kiedyś dojdzie Make.com: uruchomienia, błędy, operacje, limit planu |
| **Chatbot** | opcjonalnie, jeśli kiedyś powstanie chatbot: rozmowy, awarie; koszty z OpenRouter |

W CRM każde zgłoszenie ma status (Nowy → W kontakcie → Oferta wysłana → Klient / Przegrany), wartość w zł i notatkę. Jest też eksport CSV i przycisk usuwania (gdy ktoś poprosi o usunięcie danych).

Osobny Cloudflare Worker (`odlewnialeniar-crm`), bez wpływu na stronę. Panel i statystyki działają na darmowych limitach Workers i D1 - formularz z załącznikami może ich wymagać przekroczyć, patrz **„Plan Workers i załączniki”** niżej.

**Bezpieczeństwo w skrócie**
- Hasło (HTTP Basic) jest sekretem w Cloudflare. Po 10 błędnych próbach na minutę z jednego IP panel blokuje dalsze logowanie.
- Zmiany przyjmowane są tylko z samego panelu (ochrona CSRF).
- Panel nie ma JavaScriptu, a CSP blokuje skrypty, więc treść ze zgłoszenia nie może niczego uruchomić.
- Ma ustawione `noindex` i `no-store`.
- Eksport CSV neutralizuje formuły Excela.
- Formularz strony (`/api/contact`) jest chroniony captchą Cloudflare Turnstile i limitem 5 wysyłek / 10 minut na adres IP; przyjmuje zgłoszenia tylko z odlewnialeniar.pl i skalujai1.github.io. Alternatywne źródło (`/api/lead`, np. Make.com) używa osobnego tokenu, a zgłoszenia z wypełnionym `_gotcha` (boty) są odrzucane.
- **Jeśli mail przez Resend się nie wyśle** (np. awaria Resend), zgłoszenie i tak zostaje zapisane w CRM - nic nie ginie, tylko nie przyjdzie powiadomienie na maila.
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
- zapyta o klucz Resend i sekret Turnstile (wymagane, żeby formularz strony działał) oraz o klucze do statystyk. Na każde pytanie możesz nacisnąć Enter i dodać klucz później przez `bash crm/setup.sh --klucze`.

Na końcu wypisze **adres panelu i hasło** (skopiowane do schowka). Hasło zapisz w menedżerze haseł. Na Windows panel sam otworzy się w przeglądarce. Dalsze kroki (widget Turnstile, domena w Resend, zmienne budowania strony `VITE_CONTACT_API_URL` / `VITE_TURNSTILE_SITE_KEY`) opisuje punkt 4 niżej.

Skrypt możesz uruchamiać wielokrotnie, np. po aktualizacji kodu. Baza i zgłoszenia zostają, a hasło zmienisz flagą `--nowe-haslo`. Potrzebny jest Node.js (wersja LTS z nodejs.org).

Poniżej te same kroki ręcznie, gdybyś wolał bez skryptu. Komendy uruchamiaj w folderze `crm/`, zalogowany na konto Cloudflare (`npx wrangler login`).
**Sekrety wpisujesz tylko w terminalu po `secret put`.** Nigdy nie wklejaj ich do plików ani do czatu.

---

## 1. Baza danych (dane tylko w UE)

```bash
npx wrangler d1 create odlewnialeniar-crm --jurisdiction eu
```

Skopiuj `database_id` z wyniku do `wrangler.toml`, w miejsce `WKLEJ_ID_BAZY_PO_UTWORZENIU`. Potem utwórz tabelę:

```bash
npx wrangler d1 execute odlewnialeniar-crm --remote --file=schema.sql
```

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

Formularz kontaktowy na odlewnialeniar.pl wysyła dane **wprost do tego Workera** (`POST /api/contact`, patrz `contact.js`): bez pośredników, bez Supabase. Worker po kolei: sprawdza captchę Turnstile i limit wysyłek, zapisuje zgłoszenie w CRM, wysyła e-mail przez Resend. Zapis w CRM i wysyłka maila są niezależne — **jeśli Resend akurat nie odpowie, zgłoszenie i tak zostaje w CRM**, a klient i tak widzi potwierdzenie wysłania.

Potrzebujesz dwóch sekretów workera:

```bash
npx wrangler secret put RESEND_API_KEY        # Resend -> API Keys -> Create API Key
npx wrangler secret put TURNSTILE_SECRET_KEY  # Cloudflare -> Turnstile -> Twój widget -> Secret Key
```

oraz dwóch zmiennych budowania strony (ustawiane przy buildzie, nie w Cloudflare) — jako **sekrety repo w GitHubie** (Settings → Secrets and variables → Actions), bo strona buduje się w GitHub Actions (`.github/workflows/deploy-pages.yml`):

| Sekret repo | Wartość |
|---|---|
| `VITE_CONTACT_API_URL` | `https://odlewnialeniar-crm.<twoja-subdomena>.workers.dev/api/contact` (adres z kroku 3 + `/api/contact`) |
| `VITE_TURNSTILE_SITE_KEY` | Site Key tego samego widgetu Turnstile (jawny, nie jest sekretem, ale wygodniej trzymać go tak samo jak resztę) |

Skąd wziąć widget Turnstile i klucz Resend — patrz **„Krok po kroku: Cloudflare i Resend”** na końcu tego pliku.

Po ustawieniu obu sekretów workera i obu sekretów repo: wypchnij zmiany (uruchomi to oba workflowy — `Wdrozenie CRM` i `Deploy to GitHub Pages`) i wyślij testowe zgłoszenie z formularza. W panelu powinno pojawić się w sekcji „Zgłoszenia”, a na `romanjuryk@gmail.com` powinien przyjść e-mail.

### Plan Workers i załączniki

Formularz pozwala dołączyć do 5 plików, łącznie do ok. 21 MB (zakodowane w base64 to ok. 28 MB tekstu w zapytaniu) — tyle samo, co wcześniej w edge function Supabase. **Darmowy plan Cloudflare Workers ma limit 10 ms czasu CPU na zapytanie** (samo czekanie na Resend/Turnstile/D1 się nie liczy, ale przetworzenie kilkudziesięciu megabajtów tekstu w JSON-ie — już tak), co przy większych załącznikach może zostać przekroczone i zwrócić błąd 500 (`Error 1102: Worker exceeded resource limits`) zamiast wysłać zgłoszenie.

Jeśli zdarzają się zapytania z dużymi załącznikami (rysunki techniczne, modele STEP), włącz **plan Workers Paid (5 USD/mies.)** — Cloudflare → Workers & Pages → Plans. Podnosi limit CPU do 30 sekund, co z zapasem starcza na te załączniki. Bez tego planu formularz z małymi wiadomościami (bez załączników albo z pojedynczym niewielkim plikiem) będzie działać bez problemu — ryzyko dotyczy tylko większych/wielu załączników naraz.

### Alternatywne źródło: Make.com (opcjonalnie, `/api/lead`)

`/api/lead` to starsza, osobna trasa na wypadek, gdyby kiedyś zgłoszenia miały iść przez Make.com zamiast wprost z formularza. Wymaga własnego tokenu:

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

Formularz kontaktowy potrzebuje `RESEND_API_KEY` i `TURNSTILE_SECRET_KEY` (krok 4 wyżej) — bez nich `/api/contact` odpowiada 503. Własne statystyki strony działają od razu, bez kluczy; klucze poniżej są potrzebne tylko do dodatków: Make, OpenRouter, Search Console i GA4.

Najprościej dodać je jako **sekrety repo w GitHubie** (Settings → Secrets and variables → Actions → New repository secret). Automat wdrożenia sam przeniesie każdy z nich do CRM przy najbliższym wdrożeniu, czyli po pushu na `main` w ścieżce `crm/` albo po ręcznym **Actions → Wdrozenie CRM (Cloudflare) → Run workflow**:

| Sekret | Skąd |
|---|---|
| `RESEND_API_KEY` | Resend → API Keys → Create API Key (dla CRM Workera, nie dla strony) |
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

Po jednorazowej konfiguracji każdy, kto ma prawo pushowania do repo, aktualizuje panel zwykłym pushem na `main`. GitHub Actions (`.github/workflows/deploy-crm.yml`) sam wdraża zmiany z `crm/` na Cloudflare. Nikt nie musi odpalać skryptu u siebie ani logować się do Cloudflare.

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
| `contact.js` | formularz strony `POST /api/contact`: CORS, captcha Turnstile, limit wysyłek, mail przez Resend |
| `leads.js` | wspólny zapis zgłoszenia do D1, używany przez `worker.js` (`ingest`) i `contact.js` |
| `sources.js` | statystyki: D1, GA4/GSC (`google.js`), Make API, OpenRouter API |
| `render.js` | HTML i CSS panelu, bez JavaScriptu |
| `schema.sql` | tabele `leads`, `site_daily` (odwiedziny), `chat_daily` (liczniki czatu) |
| `hits.js` | licznik odwiedzin `POST /api/hit`: normalizacja ścieżek, źródła, urządzenia, ochrona przed spamem |
| `google.js` | JWT konta serwisowego Google + zapytania GA4/Search Console |
| `app.js` | manifest i ikony aplikacji na telefon (logo Leniar na białym tle, zakodowane base64) |
| `setup.sh` / `setup.ps1` | konfiguracja i wdrożenie jednym poleceniem (Mac/Linux / Windows) |
| `worker.test.mjs` | testy (`node --test crm/worker.test.mjs`): panel, `/api/lead`, `/api/contact`, cron, CSV |

## Krok po kroku: Cloudflare i Resend

Dwie rzeczy do zrobienia zanim formularz zadziała na nowym Workerze: widget Turnstile (captcha) i klucz API Resend (wysyłka maila). Oba panele są po angielsku — nazwy przycisków poniżej też.

### A. Cloudflare Turnstile (captcha)

1. Zaloguj się na [dash.cloudflare.com](https://dash.cloudflare.com).
2. W menu po lewej: **Turnstile**.
3. **Add widget** (albo **Add site**).
4. **Widget name**: np. `odlewnialeniar.pl - formularz`.
5. **Domains**: dodaj `odlewnialeniar.pl` i `skalujai1.github.io` (obie domeny, z których formularz jest wywoływany).
6. **Widget mode**: zostaw domyślne (**Managed**).
7. **Create**.
8. Skopiuj **Site Key** (jawny) i **Secret Key** (sekret, nie wklejaj go nigdzie poza terminalem/Cloudflare).

### B. Resend (wysyłka maila)

1. Zaloguj się na [resend.com](https://resend.com) (albo załóż konto).
2. **Domains** → **Add Domain** → wpisz `odlewnialeniar.pl` (żeby maile szły z `kontakt@odlewnialeniar.pl`, tak jak teraz).
3. Resend pokaże rekordy DNS (zwykle SPF/DKIM, kilka wpisów **TXT**/**CNAME**) — dodaj je u dostawcy, u którego zarządzasz DNS domeny odlewnialeniar.pl (tam, gdzie kupiono domenę albo gdzie wskazano serwery DNS). Jeśli nie wiesz, gdzie to jest, sprawdź w panelu rejestratora domeny.
4. Poczekaj, aż status domeny w Resend zmieni się na **Verified** (zwykle kilka minut do kilku godzin, czasem do 48h).
5. **API Keys** → **Create API Key**. **Permission**: **Sending access** wystarczy (nie potrzeba pełnego dostępu). Nazwa dowolna, np. `odlewnialeniar-crm`.
6. Skopiuj klucz (pokazuje się tylko raz).

### C. Wpisanie kluczy (tylko w terminalu / Cloudflare, nigdy na czacie)

W folderze `crm/`, zalogowany na Cloudflare (`npx wrangler login`):

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY   # Secret Key z kroku A.8
npx wrangler secret put RESEND_API_KEY         # klucz z kroku B.6
npx wrangler deploy
```

Albo bez terminala: Cloudflare → **Workers & Pages** → `odlewnialeniar-crm` → **Settings** → **Variables and Secrets** → **Add** → typ **Secret** → wklej nazwę i wartość → **Save and deploy** (dla każdego z dwóch osobno).

### D. Zmienne budowania strony (GitHub)

GitHub → repo `skalujai1/odlewnialeniar` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**, dwa razy:

| Name | Secret |
|---|---|
| `VITE_CONTACT_API_URL` | `https://odlewnialeniar-crm.<twoja-subdomena>.workers.dev/api/contact` (dokładny adres z `npx wrangler deploy` w kroku C, z dopisanym `/api/contact`) |
| `VITE_TURNSTILE_SITE_KEY` | Site Key z kroku A.8 |

### E. Test

1. Wypchnij ten branch albo uruchom workflowy ręcznie (GitHub → **Actions** → **Wdrozenie CRM (Cloudflare)** i **Deploy to GitHub Pages** → **Run workflow**) na tym branchu, żeby zbudować stronę z nowymi zmiennymi.
2. Otwórz zbudowaną stronę, wypełnij formularz kontaktowy, zaznacz captchę i wyślij.
3. Sprawdź: (a) panel CRM pokazuje nowe zgłoszenie w sekcji „Zgłoszenia”, (b) na `romanjuryk@gmail.com` przyszedł e-mail.
4. Jeśli coś nie zadziała: Cloudflare → **Workers & Pages** → `odlewnialeniar-crm` → **Logs** pokaże błąd (np. zły klucz Resend, zła domena w Turnstile).

Dopiero po udanym teście warto scalić ten branch do `master` — do tego czasu obecny formularz (Supabase) na produkcji działa bez zmian.
