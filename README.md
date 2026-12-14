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

### Underlag att bokföra (kö med konteringsförslag)

Fliken **Att bokföra** är en kö med kvitton och fakturor som väntar. Ladda upp filer eller fota ett kvitto med mobilen.
Varje underlag tolkas av Claude (datum, leverantör, belopp, moms) som också föreslår kontering utifrån hur
liknande underlag har bokförts tidigare. Sedan bokförs kön ett underlag i taget, i datumordning:

1. **Kontrollera underlaget**: dokumentet visas bredvid de tolkade uppgifterna. Rätta det som är fel.
   Ändras belopp eller moms räknas förslaget om. Finns redan en verifikation med samma belopp och närliggande datum
   visas den, och underlaget kan kopplas till den i stället (till exempel en faktura som bokfördes utan underlag).
2. **Kontering**: förslaget kan ändras som en vanlig verifikation och bokförs med underlaget kopplat.

Underlag som inte ska bokföras kan avvisas (dubblett, privat utgift med mera). Filen sparas ändå och kan läggas tillbaka i kön.

Tolkningen använder din egen API-nyckel från Anthropic. Lägg den aldrig i koden:

```sh
# Lokalt: skapa apps/api/.dev.vars (ignoreras av git) med raden
ANTHROPIC_API_KEY=sk-ant-...
# På Cloudflare:
npx wrangler secret put ANTHROPIC_API_KEY
```

Utan nyckel fungerar kön ändå, men uppgifterna fylls i för hand. Modell: Claude Opus 5.5. En tolkning kostar ungefär
5 amerikanska cent (omkring 0,50 kr), mest för historiken som skickas med.

Saknas liknande underlag i historiken föreslås konteringen från en händelsemall (`packages/core/src/templates.ts`),
och beloppen räknas av regelmotorn (`packages/core/src/rules.ts`). Leverantörens bransch (SNI-kod) hämtas från
SCB:s företagsregister om du har en personlig API-nyckel från [SCB](https://registreraafr.scb.se/):

```sh
# apps/api/.dev.vars
SCB_API_KEY=...
# På Cloudflare:
npx wrangler secret put SCB_API_KEY
```

Bara organisationsnummer för juridiska personer slås upp; personnummer skickas aldrig. Svaren sparas i 90 dagar.

### Ångra senaste verifikationen

Knappen **Ångra** i verifikationslistan backar den senaste verifikationen som registrerats i appen, en i taget bakåt.
Verifikationen raderas inte (bokförda poster ska vara varaktiga, BFNAR 2013:2 punkt 2.1). I stället bokförs en annullering,
och innehållet öppnas igen i formuläret så att den kan göras om. Kom verifikationen från underlagskön läggs underlaget
tillbaka i kön. Importerade verifikationer (SIE) ångras inte på det här sättet, men kan annulleras var för sig.

### Moms

Fliken **Moms** tar fram momsdeklarationens rutor för helår, kvartal eller månad, ur saldona på BAS-kontona
(försäljning 30xx–37xx, omvänd skattskyldighet 44xx/45xx, moms 26xx). Ören stryks i varje ruta och ruta 49 räknas
från de strukna beloppen, på samma sätt som de momsredovisningar som importerats för 2016–2024.

- **Bokför momsredovisning** nollställer momskontona mot 2650 (moms att betala) eller 1650/2650 (moms att få tillbaka,
  samma konto som senast) och lägger öresskillnaden på 3740. Har moms bokförts efter redovisningen visas en varning.
- **Ladda ner fil till Skatteverket** ger en fil i formatet eSKDUpload 6.0 för e-tjänsten Momsdeklaration (lämna via fil).

Kontona kopplas till rutor i `packages/core/src/vat.ts`. Med `SIE_DIR` jämför testerna den beräknade momsredovisningen
med den bokförda för varje år.

## Driftsätta på Cloudflare

Produktion beskrivs av `env.production` i `apps/api/wrangler.jsonc`. Kör från repots rot:

```sh
npx wrangler login
npx wrangler d1 create agile-accounting               # klistra in database_id under env.production i apps/api/wrangler.jsonc
npx wrangler r2 bucket create agile-accounting-files
npm run db:migrate:prod -w @aa/api
npm run deploy:prod -w @aa/api
```

Nycklar läggs in som secrets. Du skriver nyckeln i terminalen när du blir tillfrågad, aldrig i en fil eller chatt:

```sh
cd apps/api
npx wrangler secret put ANTHROPIC_API_KEY --env production
npx wrangler secret put SCB_API_KEY --env production
```

### Skydd med Cloudflare Access

Så länge inloggningen är låtsas-BankID (`BANKID_MODE` = `mock`) svarar appen bara bakom Cloudflare Access.
Utan inställningarna nedan svarar den med 503 överallt utom på den egna datorn.

1. Cloudflare-panelen: **Workers & Pages** > `agile-accounting` > **Access** > **Protect this Worker behind Access**,
   välj **All traffic** och en policy som bara släpper in din e-postadress.
2. **Zero Trust** > **Access** > **Applications**: öppna applikationen och kopiera **Application Audience (AUD) Tag**.
   Teamets adress (`https://<team>.cloudflareaccess.com`) står under **Settings** > **Team name and domain**.
3. Fyll i `ACCESS_TEAM_DOMAIN` och `ACCESS_AUD` under `env.production.vars` och kör `npm run deploy:prod -w @aa/api` igen.

Workern kontrollerar då Access-token (`Cf-Access-Jwt-Assertion`) på varje anrop, så appen kan inte nås förbi Access.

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

## Årsbokslut, NE-bilaga och SRU

Fliken **Bokslut** visar årets bokslutssteg i ordning, utifrån hur förra året stängdes:
nollställning av eget kapital (2011–2099 → 2010), återföring av förra årets periodiseringar,
momsredovisning, årets periodiseringar (förra årets belopp som förslag) och årets resultat (8999 → 2099).
Gjorda steg känns igen, även när de har rättats med annulleringar.

NE-bilagan räknas fram ur saldona (BAS kopplingstabell för NE, förenklat årsbokslut), i hela kronor.
Skattemässiga justeringar på sida 2 sparas per år (tabell `tax_returns`); underskott (R48) och
schablonavdrag (R43) förs över som förval till nästa år (R24 och R40). Filerna INFO.SRU och
BLANKETTER.SRU (ISO 8859-1) laddas upp i Skatteverkets e-tjänst Filöverföring. Fältkoderna följer
Skatteverkets fältförteckning för NE 2025P4/2026P4.
