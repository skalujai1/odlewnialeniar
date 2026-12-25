#!/usr/bin/env bash
# odlewnialeniar.pl CRM — jednorazowa konfiguracja i wdrozenie (macOS / Linux).
#
#   bash crm/setup.sh               # pierwsze uruchomienie albo aktualizacja kodu
#   bash crm/setup.sh --klucze      # zapytaj ponownie o Make, Turnstile i o wszystkie klucze do statystyk
#   bash crm/setup.sh --nowe-haslo  # wygeneruj nowe haslo do panelu
#   bash crm/setup.sh --nowy-token  # nowy token dla Make (/api/lead - formularz strony go nie uzywa)
#
# Mozna uruchamiac wielokrotnie: istniejaca baza, zgloszenia i hasla zostaja.
# Hasla i klucze trafiaja prosto do Cloudflare (wrangler secret put) — nie do repo i nie do plikow.
set -euo pipefail
cd "$(dirname "$0")"

W="npx --yes wrangler@4"
DB_NAME="odlewnialeniar-crm"
ASK_ALL=0; NEW_PASS=0; NEW_TOKEN=0
for a in "$@"; do
  case "$a" in
    --klucze) ASK_ALL=1 ;;
    --nowe-haslo) NEW_PASS=1 ;;
    --nowy-token) NEW_TOKEN=1 ;;
    *) echo "Nieznana opcja: $a"; exit 1 ;;
  esac
done

step() { printf '\n\033[1;34m▸ %s\033[0m\n' "$1"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
gen()  { openssl rand -base64 33 | tr -dc 'A-Za-z0-9' | cut -c1-32; }

command -v npx >/dev/null 2>&1 || { echo "Brak Node.js. Zainstaluj wersje LTS z https://nodejs.org i uruchom skrypt ponownie."; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "Brak openssl (potrzebny do wygenerowania hasla)."; exit 1; }

step "1/7 Logowanie do Cloudflare"
echo "  Pobieram narzedzie Cloudflare (wrangler) - za pierwszym razem trwa to 1-3 minuty..."
$W --version
WHO="$($W whoami 2>&1 || true)"
if printf '%s' "$WHO" | grep -q "not authenticated"; then
  echo "  Otworzy sie przegladarka — zaloguj sie na konto Cloudflare, na ktorym ma stac CRM, i kliknij Allow."
  $W login
fi
ok "zalogowano"

# Kilka kont pod jednym loginem: bez wskazania konta wrangler przerywa w trybie bez pytan.
WHO="$($W whoami 2>&1 || true)"
IDS="$(printf '%s' "$WHO" | grep -Eo '[0-9a-f]{32}' | awk '!seen[$0]++' || true)"
if [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ] && [ "$(printf '%s\n' "$IDS" | grep -c .)" -gt 1 ]; then
  echo "  Masz kilka kont Cloudflare:"
  i=0; for id in $IDS; do i=$((i+1)); name="$(printf '%s' "$WHO" | grep "$id" | head -1 | sed -e "s/$id//" -e 's/[^[:alnum:] ._@()-]/ /g' -e 's/  */ /g' -e 's/^ //' -e 's/ $//')"; echo "   [$i] $name  ($id)"; done
  read -r -p "  Numer konta, na ktorym ma stac CRM (to samo): " n
  sel="$(printf '%s\n' "$IDS" | sed -n "${n}p")"
  [ -n "$sel" ] || { echo "Nieprawidlowy numer konta."; exit 1; }
  export CLOUDFLARE_ACCOUNT_ID="$sel"; ok "konto $sel"
fi

step "2/7 Baza zgloszen (D1, dane tylko w UE)"
db_id() {
  $W d1 list --json 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try { const db = JSON.parse(s.slice(s.indexOf("["))).find((d) => d.name === process.argv[1]); process.stdout.write(db ? db.uuid : ""); } catch {}
    });' "$DB_NAME"
}
ID="$(db_id || true)"
if [ -z "$ID" ]; then
  # wynik przechwycony celowo: w trybie interaktywnym wrangler proponuje dopisanie drugiej bazy do wrangler.toml
  LOG="$($W d1 create "$DB_NAME" --jurisdiction eu 2>&1)" || { echo "$LOG"; echo "Nie udalo sie utworzyc bazy $DB_NAME."; exit 1; }
  ID="$(db_id || true)"
fi
[ -n "$ID" ] || { echo "Nie udalo sie ustalic ID bazy $DB_NAME."; exit 1; }
# zawsze ID bazy z AKTUALNEGO konta (np. po przelogowaniu na inne konto)
sed -i.bak -E "s/^database_id = \"[^\"]*\"/database_id = \"$ID\"/" wrangler.toml && rm -f wrangler.toml.bak
ok "baza $DB_NAME ($ID)"

step "3/7 Tabele (nowa baza albo brakujace zmiany)"
LOG="$($W d1 migrations apply "$DB_NAME" --remote 2>&1)" || { echo "$LOG"; echo "Nie udalo sie przygotowac tabel."; exit 1; }
ok "gotowa (istniejace zgloszenia nie sa ruszane)"

step "4/7 Wdrozenie panelu"
DEPLOY_LOG="$($W deploy 2>&1)" || { echo "$DEPLOY_LOG"; echo "Wdrozenie nie powiodlo sie."; exit 1; }
URL="$(printf '%s' "$DEPLOY_LOG" | grep -Eo 'https://[a-z0-9.-]+\.workers\.dev' | head -1 || true)"
ok "wdrozono ${URL:-(adres znajdziesz w Cloudflare: Workers -> odlewnialeniar-crm)}"

EXISTING="$($W secret list --format json 2>/dev/null || echo '[]')"
has() { printf '%s' "$EXISTING" | grep -q "\"name\": *\"$1\""; }
SAVED=""
put() { printf '%s' "$2" | $W secret put "$1" >/dev/null && SAVED="$SAVED $1 " && ok "$1 zapisany"; }

step "5/7 Haslo do panelu i token dla Make (opcjonalny, formularz strony go nie uzywa)"
PASS=""; TOKEN=""
if [ "$NEW_PASS" = 1 ] || ! has ADMIN_PASSWORD; then PASS="$(gen)"; put ADMIN_PASSWORD "$PASS"; else ok "haslo juz ustawione (nowe: --nowe-haslo)"; fi
if [ "$NEW_TOKEN" = 1 ] || ! has INGEST_TOKEN; then TOKEN="$(gen)"; put INGEST_TOKEN "$TOKEN"; else ok "token Make juz ustawiony (nowy: --nowy-token)"; fi
# (haslo jest juz zapisane - panel dziala, nawet jesli przerwiesz pytania o dalsze klucze)

ask() { # nazwa, opis, ukryj(1/0), wzorzec (grep -E)
  if [ "$ASK_ALL" = 0 ] && has "$1"; then ok "$1 juz ustawiony"; return; fi
  local v=""
  if [ "$3" = 1 ]; then read -r -s -p "  $2: " v; echo; else read -r -p "  $2: " v; fi
  v="$(printf '%s' "$v" | sed -e 's/^ *//' -e 's/ *$//')"
  [ -n "$v" ] || return 0
  if [ -n "${4:-}" ] && ! printf '%s' "$v" | grep -Eq "$4"; then warn "to nie wyglada na poprawna wartosc - pomijam $1 (dodasz pozniej: --klucze)"; return 0; fi
  put "$1" "$v"
}

step "6/7 Klucze formularza (Enter = pomin, dodasz pozniej tym samym skryptem)"
if [ ! -t 0 ]; then
  warn "brak terminala — pomijam (dodasz pozniej: bash crm/setup.sh --klucze)"
else
  ask MAKE_WEBHOOK_URL "Adres webhooka z Make (https://hook...)" 1 '^https://hook\.[^[:space:]]+/[^[:space:]]+$'
  ask MAKE_WEBHOOK_KEY "Klucz webhooka (ten sam, ktory sprawdza scenariusz w Make)" 1 '^[^[:space:]]{10,}$'
  ask TURNSTILE_SECRET_KEY "Secret Key widgetu Cloudflare Turnstile (dash.cloudflare.com -> Turnstile)" 1 '^[^[:space:]]{10,}$'
fi

step "7/7 Klucze do statystyk (Enter = pomin, mozesz dodac pozniej: bash crm/setup.sh --klucze)"
if [ ! -t 0 ]; then
  warn "brak terminala — pomijam pytania o klucze"
else
  ask MAKE_API_TOKEN "Token API Make (Profile -> API access, zakresy scenarios:read i organizations:read)" 1 '^[^[:space:]]{20,}$'
  ask MAKE_SCENARIO_IDS "ID scenariusza formularza w Make (liczba z adresu .../scenarios/1234567/...)" 0 '^[0-9]+( *, *[0-9]+)*$'
  ask MAKE_ORG_ID "ID organizacji w Make (liczba z adresu .../organization/123456/...)" 0 '^[0-9]+$'
  ask OPENROUTER_MANAGEMENT_KEY "Klucz Management z OpenRouter (Settings -> Management Keys)" 1 '^[^[:space:]]{20,}$'
  ask OPENROUTER_KEY_NAME "Nazwa klucza chatbota w OpenRouter (np. chatbot)" 0
  ask GA4_PROPERTY_ID "Numer uslugi GA4 odlewnialeniar.pl (sama liczba)" 0 '^[0-9]{6,}$'
  ask GSC_SITE_URL "Wlasciwosc Search Console (np. sc-domain:odlewnialeniar.pl)" 0 '^(sc-domain:[^[:space:]]+|https?://[^[:space:]]+)$'
  if [ "$ASK_ALL" = 1 ] || ! has GOOGLE_SERVICE_ACCOUNT_KEY; then
    read -r -p "  Plik JSON konta serwisowego Google (przeciagnij plik tutaj): " f
    f="$(printf '%s' "$f" | sed -e "s/^[\"']//" -e "s/[\"'] *$//" -e 's/\\ / /g' -e 's/ *$//')"
    if [ -n "$f" ] && [ -f "$f" ] && ! { grep -q '"private_key"' "$f" && grep -q '"client_email"' "$f"; }; then warn "to nie jest plik JSON konta serwisowego - pomijam"
    elif [ -n "$f" ] && [ -f "$f" ]; then $W secret put GOOGLE_SERVICE_ACCOUNT_KEY < "$f" >/dev/null && ok "GOOGLE_SERVICE_ACCOUNT_KEY zapisany"
    elif [ -n "$f" ]; then warn "nie ma takiego pliku: $f"; fi
  else ok "GOOGLE_SERVICE_ACCOUNT_KEY juz ustawiony"; fi
fi

printf '\n\033[1m================ GOTOWE ================\033[0m\n'
echo "Panel:  ${URL:-https://odlewnialeniar-crm.<twoja-subdomena>.workers.dev}"
echo "Login:  dowolna nazwa (np. admin) + haslo"
if [ -n "$PASS" ]; then
  echo "Haslo:  $PASS"
  command -v pbcopy >/dev/null 2>&1 && printf '%s' "$PASS" | pbcopy && echo "        (skopiowane do schowka)"
  echo "        Zapisz je w menedzerze hasel — skrypt nie pokaze go ponownie."
fi
echo
for k in TURNSTILE_SECRET_KEY MAKE_WEBHOOK_URL MAKE_WEBHOOK_KEY; do
  case "$SAVED" in *" $k "*) ;; *) has "$k" || warn "brak $k - uruchom skrypt ponownie, gdy bedziesz mial klucz" ;; esac
done
echo "Formularz strony: dalsze kroki (test i wlaczenie na stronie) sa w crm/README.md, 'Krok po kroku'."
echo "  Adres formularza: ${URL:-https://odlewnialeniar-crm.<twoja-subdomena>.workers.dev}/api/contact"
if [ -n "$TOKEN" ]; then
  echo
  echo "Make.com (opcjonalnie, /api/lead - formularz strony tego NIE uzywa):"
  echo "  URL formularza HTTP w Make: ${URL:-https://odlewnialeniar-crm.<twoja-subdomena>.workers.dev}/api/lead"
  echo "  INGEST_TOKEN:  $TOKEN"
  if [ -z "$PASS" ] && command -v pbcopy >/dev/null 2>&1; then printf '%s' "$TOKEN" | pbcopy && echo '           (token skopiowany do schowka)'; fi
fi
echo
