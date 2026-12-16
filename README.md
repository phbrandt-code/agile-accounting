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

### Årsöppning

**Nytt räkenskapsår** skapar året med ingående balanser = förra årets utgående och öppnar fliken **Årsöppning**.
Där föreslås årets första verifikationer, utifrån förra årets bokslut och hur tidigare år har öppnats
(`packages/core/src/opening.ts`):

- **Nollställ eget kapital**: ingående saldon på 2011–2099 (uttag, insättningar, årets resultat) förs till 2010.
- **Återför periodiseringar**: ingående saldo på 17xx/29xx vänds mot samma konton som förra årets periodiseringar på
  bokslutsdagen. Annars används motkontot från den senaste periodiseringen på kontot, något tidigare år.

Förslagen kan ändras och bokförs tillsammans. Ändras förra året efteråt (sena periodiseringar, årets resultat) visar fliken
vilka konton som skiljer sig, och **Uppdatera ingående balanser** hämtar dem på nytt (sparas i behandlingshistoriken).
Därefter föreslås bara skillnaden, som ett tillägg. Mot de riktiga SIE-filerna ger förslagen för 2017–2024 samma
verifikationer som bokfördes i Bokio (eget kapital på öret när).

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

4. Ange vilka e-postadresser som får använda appen (kommaseparerade). Värdet hålls utanför repot som secret:
   ```
   npx wrangler secret put ACCESS_ALLOWED_EMAILS --env production
   ```
   Med låtsas-BankID svarar appen med 503 tills listan finns.

Workern kontrollerar då Access-token (`Cf-Access-Jwt-Assertion`) på varje anrop, och att e-postadressen i den
finns i `ACCESS_ALLOWED_EMAILS`. En för bred Access-policy räcker alltså inte för att nå bokföringen.
Lokalt (`wrangler dev`) släpps anrop till localhost igenom eftersom `LOCAL_DEV` är `"true"` i wranglers
översta `vars`. Under `env.production` är den `"false"`, och bara exakt `"true"` släpper igenom localhost.

### Säkerhet i Workern

- Anrop som ändrar data måste komma från appens egna sidor (kontroll av `Sec-Fetch-Site` och `Origin`).
- Alla svar får säkerhetsheaders (CSP, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS).
- Uppladdade underlag kontrolleras så att innehållet stämmer med filändelsen.
- Text i underlag och på bankposter behandlas som data i anropen till Claude, och ett förslag som hänvisar
  till en tidigare verifikation som inte finns, eller använder andra konton än den, får en varning.

## BankID

Appen använder BankID:s RP-API version 6.0. Tre lägen styrs av `BANKID_MODE`:

1. **Låtsasläge** (`mock`): ingen BankID-kontakt alls. Standard lokalt och i produktion tills vidare.
2. **Testmiljö** (`test`): BankID:s testserver `appapi2.test.bankid.com` med ett test-BankID.
3. **Produktion** (`prod`): kräver avtal med bank eller förmedlare och ett eget RP-certifikat.

Endast personnummer i `ALLOWED_PERSONAL_NUMBERS` får logga in.

### Så fungerar en inloggning

1. **auth**: servern anropar `POST /auth` med användarens IP-adress och en text som visas i appen.
   BankID svarar med `orderRef` (ordernumret), `autoStartToken`, `qrStartToken` och `qrStartSecret`.
2. **QR eller app**: på en dator visas en QR-kod som byts varje sekund. Den är
   `bankid.<qrStartToken>.<sekunder>.<HMAC-SHA256(qrStartSecret, sekunder)>` och räknas ut på servern,
   så att hemligheten aldrig når webbläsaren. På samma enhet öppnas appen med `autoStartToken` i stället.
3. **collect**: webbläsaren frågar servern varannan sekund och servern frågar BankID (`POST /collect`).
   Svaret är `pending` med en `hintCode` (till exempel `outstandingTransaction`, `userSign`), `failed`
   eller `complete` med personnummer och namn. Först då skapas en session.
4. **cancel**: om användaren avbryter talar servern om det för BankID.

### Certifikaten (mTLS)

RP-API:et kräver ömsesidig TLS. Två certifikat är inblandade:

- **Klientcertifikatet** (RP-certifikatet) visar vi upp, så att BankID vet vem som frågar.
  I testmiljön är det BankID:s publika *FP Testcert*. I produktion får man ett eget av banken.
- **BankID:s rot-CA** har utfärdat BankID-serverns certifikat. Det är BankID:s egen CA, inte en publik,
  så vi ska lita på just den och inget annat. Testmiljöns rot ligger i `tools/bankid/certs/test-root-ca.pem`
  (SHA-256 `F3:D0:74:0E:…:1D:5B:40:5C`; jämför gärna med *Environments* på developers.bankid.com).

En Cloudflare Worker kan visa upp ett klientcertifikat (mTLS-bindning), men litar bara på publika CA:er.
Därför finns ett litet **BankID-relä** (`tools/bankid/relay.mjs`, Node utan beroenden) som gör anropen
med båda certifikaten. Workern pratar med reläet när `BANKID_RELAY_URL` är satt, annars med mTLS-bindningen.

### Prova testmiljön lokalt

1. Skaffa ett test-BankID. Ställ först om BankID-appen till testmiljön (developers.bankid.com > Test >
   *Configure the client*; i Windows: skapa `%appdata%\BankID\Config\CavaServerSelector.txt` med texten
   `kundtest`, på telefonen enligt samma sida). Skapa sedan ett test-BankID på developers.bankid.com
   under *Issue a test BankID*. Ett test-BankID fungerar bara i testmiljön.
2. Hämta testcertifikatet (sparas i `apps/api/.bankid/`, som git ignorerar):
   ```sh
   npm run bankid:testcert -w @aa/api
   ```
3. Starta reläet i ett eget terminalfönster och låt det vara igång:
   ```sh
   npm run bankid:relay -w @aa/api
   ```
4. Lägg till i `apps/api/.dev.vars` (personnumret är det du gav ditt test-BankID, 12 siffror):
   ```
   BANKID_MODE=test
   BANKID_RELAY_URL=http://127.0.0.1:8788
   ALLOWED_PERSONAL_NUMBERS=<testpersonnummer>
   ```
5. Starta appen som vanligt (`npm run dev -w @aa/api`) och logga in. `/api/health` visar
   `"bankid":"test","bankidTransport":"relay"`. Reläets fönster visar varje anrop (metod och status).

Tar du bort `BANKID_MODE=test` ur `.dev.vars` är du tillbaka i låtsasläget.

### Prova direkt från Cloudflare (mTLS-bindning)

Detta visar om Cloudflare godtar BankID:s servercertifikat. Appen ligger kvar bakom Cloudflare Access.

```sh
cd apps/api
npx wrangler mtls-certificate upload --cert .bankid/test-client.crt.pem --key .bankid/test-client.key.pem --name bankid-test
```

Lägg in det id som skrivs ut under `env.production` i `wrangler.jsonc`:
`"mtls_certificates": [{ "binding": "BANKID_CERT", "certificate_id": "<id>" }]`, sätt `BANKID_MODE` till
`test` och ditt testpersonnummer i `ALLOWED_PERSONAL_NUMBERS`, och kör `npm run deploy:prod -w @aa/api`.
Misslyckas inloggningen med *"Cloudflare godtar inte BankID:s servercertifikat"* är det den kända
begränsningen; sätt då tillbaka `mock`. Nästa steg blir i så fall att köra reläet i en Cloudflare Container.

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
