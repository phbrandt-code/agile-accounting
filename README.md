# AgileAccounting

Bokföringssystem för enskild firma (senare aktiebolag): löpande bokföring, SIE-import och export,
moms, årsbokslut och deklaration. Webbapp som fungerar i mobilen, driftad på Cloudflare.

Plan och arkitektur: se projektets plandokument.

## Delar

| Mapp | Innehåll |
| --- | --- |
| `packages/core` | Bokföringslogik utan beroenden: belopp i öre, SIE 4-parser, validering och export, CP437 |
| `apps/api` | Cloudflare Worker (Hono): API, BankID-inloggning, D1-databas, R2 för filer |
| `apps/web` | Webbapp (React, Vite, PWA). Byggs till `apps/web/dist` och serveras av samma Worker |

## Kom igång lokalt

```sh
npm install
npm test                                  # enhetstester
npm run build -w @aa/web                  # bygg webbappen
npm run db:migrate:local -w @aa/api       # skapa lokal D1-databas
npm run dev -w @aa/api                    # http://127.0.0.1:8787
```

Lokalt körs BankID i **låtsasläge** (`BANKID_MODE=mock`): inloggningen godkänns automatiskt efter några sekunder
som personnumret i `MOCK_PERSONAL_NUMBER`.

För snabb utveckling av webbappen: kör Workern enligt ovan och `npm run dev -w @aa/web` i ett annat fönster
(Vite skickar `/api` vidare till Workern).

### Testa mot riktiga SIE-filer

Riktig bokföring ligger aldrig i repot (`*.se` är ignorerade). Peka testerna på en mapp med filer:

```sh
SIE_DIR="D:/BokföringsApp/SE-filer" npm test -w @aa/core
```

Testet kontrollerar varje fil (balans, UB, RES), att export och ny import ger samma innehåll,
och att varje års IB stämmer med föregående års UB.

### Underlag

Under **Importera > Importera underlag** kan du välja zip-filer eller lösa filer där filnamnet är verifikationens
nummer (`V12.pdf`, `V12_2.jpg`). Ett årtal i zip-filens namn (`Kvitton_2017_….zip`) väljer räkenskapsåret.
Ett underlag kan också läggas till direkt på en verifikation, med fil eller mobilkamera.
Underlag sparas i R2 och kan inte tas bort eller ändras. Gemet i verifikationslistan öppnar underlaget.

## Driftsätta på Cloudflare

```sh
npx wrangler login
npx wrangler d1 create agile-accounting          # klistra in database_id i apps/api/wrangler.jsonc
npx wrangler r2 bucket create agile-accounting-files
npm run db:migrate:remote -w @aa/api
npm run deploy -w @aa/api
```

Skydda appen med **Cloudflare Access** (Zero Trust > Access > Applications) så länge den är under utveckling.

## BankID

Appen använder BankID:s RP-API version 6.0 direkt från Workern. API:et kräver ett klientcertifikat (mTLS).

1. **Låtsasläge** (`mock`): ingen BankID-kontakt alls. Standard lokalt.
2. **Testmiljö** (`test`): BankID:s publika testcertifikat för RP (finns på BankID:s utvecklarsidor).
   Gör om `.p12`-filen till PEM och ladda upp den till Cloudflare:
   ```sh
   openssl pkcs12 -in FPTestcert.p12 -legacy -nodes -clcerts -nokeys -out bankid-test.pem
   openssl pkcs12 -in FPTestcert.p12 -legacy -nodes -nocerts -out bankid-test.key
   npx wrangler mtls-certificate upload --cert bankid-test.pem --key bankid-test.key --name bankid-test
   ```
   Lägg in certifikatets id under `mtls_certificates` i `wrangler.jsonc`, sätt `BANKID_MODE` till `test`
   och lägg ditt testpersonnummer i `ALLOWED_PERSONAL_NUMBERS`. Ett test-BankID skaffas i BankID-appen
   enligt BankID:s instruktioner för testmiljön.
3. **Produktion** (`prod`): kräver avtal med bank eller förmedlare och ett eget RP-certifikat.

> **Att verifiera:** BankID:s servrar använder certifikat från BankID:s egen CA. Det är inte klart att en
> Worker godtar det vid utgående anrop. Om anropen misslyckas med TLS-fel behövs en annan väg, till exempel
> en förmedlare med vanligt certifikat.

Endast personnummer i `ALLOWED_PERSONAL_NUMBERS` får logga in.

## Principer

- Belopp lagras som heltal i öre.
- En bokförd verifikation kan aldrig ändras eller tas bort. Det upprätthålls av triggers i databasen.
  Fel rättas med en ny verifikation.
- All behandling loggas i `audit_log`, som bara kan läggas till i.
- Originalfiler (SIE, underlag) sparas i R2 med SHA-256.
- Varje rad med bokföringsdata bär `company_id`, och varje anrop kontrollerar medlemskap i företaget.
  Det gör att fler användare och företag kan läggas till senare.
