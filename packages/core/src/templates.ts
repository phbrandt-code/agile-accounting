/**
 * Händelsemallar: färdiga konteringar för vanliga affärshändelser i enskild firma.
 * Används när den egna historiken inte har något liknande underlag. Claude väljer mall,
 * regelmotorn (rules.ts) räknar fram raderna. Varje mall har länkar till källorna bakom konteringen,
 * så att användaren kan kontrollera regeln när förslaget granskas.
 */

export interface Source {
  title: string;
  url: string;
}

/**
 * Hur momsen hanteras.
 * - domestic: svensk moms enligt underlaget dras av (ingen moms på underlaget = ingen momsrad)
 * - none: ingen avdragsgill moms, hela beloppet är kostnad (försäkring, bankavgift, utländsk moms)
 * - eu_service / non_eu_service / eu_goods / domestic_reverse: köparen redovisar momsen (omvänd skattskyldighet)
 * - representation_meal: måltid, avdragsrätt för moms begränsad per person
 * - private: privat utgift, bokförs som eget uttag
 */
export type VatTreatment = "domestic" | "none" | "eu_service" | "non_eu_service" | "eu_goods" | "domestic_reverse" | "representation_meal" | "private";

export interface EventTemplate {
  id: string;
  name: string;
  /** Konto som debiteras (kostnad eller tillgång). */
  account: string;
  vat: VatTreatment;
  /** Ord som brukar stå på underlaget eller i säljarens namn. */
  keywords: string[];
  /** Inventarie: kostnadskonto under gränsen, tillgångskonto över (mer än ett halvt prisbasbelopp). */
  equipment?: { expense: string; asset: string };
  /** Andra mallar som ofta passar samma slags underlag (visas som snabbval). */
  alternatives?: string[];
  /** Kort förklaring som visas med förslaget. */
  note?: string;
  sources: Source[];
}

export const SOURCES = {
  bas: { title: "BAS kontoplan 2026", url: "https://www.bas.se/wp-content/uploads/2026/04/BAS_kontoplan_2026_v2.pdf" },
  momsdeklaration: { title: "Skatteverket: Fylla i momsdeklarationen", url: "https://www.skatteverket.se/foretag/moms/deklareramoms/fyllaimomsdeklarationen.4.3a2a542410ab40a421c80004214.html" },
  euTjanst: { title: "Skatteverket: Köpa tjänster från andra EU-länder", url: "https://www.skatteverket.se/foretag/moms/kopavarorochtjanster/inkopfranandraeulander/kopatjansterfranandraeulander" },
  utanforEu: { title: "Skatteverket: Köpa tjänster från länder utanför EU", url: "https://www.skatteverket.se/foretag/moms/kopavarorochtjanster/inkopfranlanderutanforeu/kopatjansterfranlanderutanforeu.4.361dc8c15312eff6fd33a46.html" },
  omvand: { title: "Skatteverket: Omvänd betalningsskyldighet", url: "https://skatteverket.se/foretag/moms/sarskildamomsregler/omvandskattskyldighet.4.47eb30f51122b1aaad28000258292.html" },
  representation: { title: "Skatteverket: Avdrag för moms vid representation", url: "https://www.skatteverket.se/4.15532c7b1442f256baec84b.html" },
  inventarier: { title: "Skatteverket: Kostnader i enskild näringsverksamhet", url: "https://skatteverket.se/foretag/drivaforetag/foretagsformer/enskildnaringsverksamhet/kostnader.4.361dc8c15312eff6fd31b34.html" },
  avdragslexikon: { title: "Skatteverket: Avdragslexikon för enskild näringsverksamhet", url: "https://www.skatteverket.se/foretag/skatterochavdrag/avdragforforetag/avdragslexikonforetag" },
} satisfies Record<string, Source>;

const S = SOURCES;
const pc = { expense: "5410", asset: "1250" };
const equip = { expense: "5410", asset: "1220" };

export const TEMPLATES: EventTemplate[] = [
  // IT och programvara
  { id: "programvara", name: "Programvara och licenser, svensk säljare", account: "5420", vat: "domestic", keywords: ["licens", "programvara", "software", "app"], sources: [S.bas] },
  { id: "it_tjanster", name: "IT-tjänster, webbhotell, domän, molntjänst, svensk säljare", account: "6540", vat: "domestic", keywords: ["webbhotell", "domän", "hosting", "molntjänst", "abonnemang"], sources: [S.bas] },
  { id: "it_tjanster_eu", name: "IT-tjänst eller programvara från säljare i annat EU-land", account: "6540", vat: "eu_service", keywords: ["ireland", "ltd", "b.v.", "gmbh", "subscription", "VAT reverse charge"], note: "Säljaren tar inte ut svensk moms. Du redovisar momsen själv (ruta 21, 30 och 48).", sources: [S.euTjanst, S.momsdeklaration, S.bas] },
  { id: "it_tjanster_utanfor_eu", name: "IT-tjänst eller programvara från säljare utanför EU", account: "6540", vat: "non_eu_service", keywords: ["inc", "llc", "usa", "subscription"], note: "Du redovisar momsen själv (ruta 22, 30 och 48).", sources: [S.utanforEu, S.momsdeklaration, S.bas] },
  { id: "dator", name: "Dator, surfplatta eller mobiltelefon (hårdvara)", account: "5410", vat: "domestic", equipment: pc, keywords: ["dator", "laptop", "macbook", "iphone", "skärm"], note: "Över ett halvt prisbasbelopp exkl. moms blir det en inventarie som skrivs av.", sources: [S.inventarier, S.bas] },

  // Kontor och material
  { id: "kontorsmaterial", name: "Kontorsmaterial", account: "6110", vat: "domestic", keywords: ["papper", "pennor", "kontorsmaterial", "toner", "bläck"], sources: [S.bas] },
  { id: "forbrukningsmaterial", name: "Förbrukningsmaterial", account: "5460", vat: "domestic", keywords: ["material", "förbrukning", "batterier", "kablar"], sources: [S.bas] },
  { id: "forbrukningsinventarier", name: "Möbler, verktyg och andra inventarier", account: "5410", vat: "domestic", equipment: equip, keywords: ["stol", "skrivbord", "verktyg", "lampa", "hylla"], note: "Över ett halvt prisbasbelopp exkl. moms blir det en inventarie som skrivs av.", sources: [S.inventarier, S.bas] },
  { id: "facklitteratur", name: "Facklitteratur, tidningar och tidskrifter", account: "6970", vat: "domestic", keywords: ["bok", "tidskrift", "prenumeration", "e-bok"], sources: [S.bas] },

  // Telefon, porto, frakt
  { id: "mobiltelefoni", name: "Mobilabonnemang", account: "6212", vat: "domestic", keywords: ["telia", "tele2", "telenor", "tre", "mobil"], sources: [S.bas] },
  { id: "bredband", name: "Bredband och datakommunikation", account: "6230", vat: "domestic", keywords: ["bredband", "fiber", "internet"], sources: [S.bas] },
  { id: "porto", name: "Porto och postbefordran", account: "6250", vat: "domestic", keywords: ["postnord", "frimärke", "porto"], sources: [S.bas] },
  { id: "frakt", name: "Frakt och transporter av varor", account: "5710", vat: "domestic", keywords: ["frakt", "dhl", "ups", "schenker", "budbee"], sources: [S.bas] },

  // Resor
  { id: "resa_biljett", name: "Tåg-, flyg- eller bussbiljett", account: "5810", vat: "domestic", keywords: ["sj", "biljett", "flyg", "sas", "norwegian", "tåg"], sources: [S.bas] },
  { id: "taxi", name: "Taxi", account: "5800", vat: "domestic", keywords: ["taxi", "uber", "bolt"], sources: [S.bas] },
  { id: "hotell_sverige", name: "Hotell i Sverige", account: "5831", vat: "domestic", keywords: ["hotell", "scandic", "elite", "logi"], sources: [S.bas] },
  { id: "resa_utland", name: "Hotell och resekostnader utomlands (utländsk moms)", account: "5832", vat: "none", keywords: ["hotel", "abroad"], note: "Utländsk moms kan inte dras av i den svenska momsdeklarationen.", sources: [S.bas] },
  { id: "parkering", name: "Parkering", account: "5619", vat: "domestic", keywords: ["parkering", "easypark", "parking"], sources: [S.bas] },
  { id: "drivmedel", name: "Drivmedel", account: "5611", vat: "domestic", keywords: ["bensin", "diesel", "circle k", "preem", "okq8", "laddning"], sources: [S.bas] },

  // Tjänster
  { id: "redovisning", name: "Redovisnings- och bokföringstjänster", account: "6530", vat: "domestic", keywords: ["redovisning", "bokföring", "byrå"], sources: [S.bas] },
  { id: "konsult", name: "Konsult- och juristtjänster", account: "6550", vat: "domestic", keywords: ["konsult", "advokat", "jurist", "rådgivning"], sources: [S.bas] },
  { id: "utbildning", name: "Kurs, konferens och utbildning", account: "7610", vat: "domestic", keywords: ["kurs", "utbildning", "konferens", "seminarium"], sources: [S.bas] },
  { id: "reklam", name: "Annonsering och reklam, svensk säljare", account: "5910", vat: "domestic", keywords: ["annons", "reklam", "marknadsföring"], sources: [S.bas] },
  { id: "reklam_eu", name: "Annonsering från säljare i annat EU-land (Google, Meta m.fl.)", account: "5910", vat: "eu_service", keywords: ["google ireland", "meta platforms ireland", "linkedin ireland", "ads"], note: "Du redovisar momsen själv (ruta 21, 30 och 48).", sources: [S.euTjanst, S.momsdeklaration, S.bas] },
  { id: "ovriga_tjanster", name: "Övriga tjänster, svensk säljare", account: "6590", vat: "domestic", keywords: ["tjänst", "service"], sources: [S.bas] },
  { id: "byggtjanst", name: "Bygg- eller reparationstjänst med omvänd betalningsskyldighet", account: "5170", vat: "domestic_reverse", keywords: ["omvänd betalningsskyldighet", "byggtjänst", "hantverkare"], note: "Fakturan saknar moms. Du redovisar momsen själv (ruta 24, 30 och 48).", sources: [S.omvand, S.momsdeklaration, S.bas] },

  // Lokal
  { id: "lokalhyra", name: "Lokalhyra", account: "5010", vat: "domestic", keywords: ["hyra", "kontorsplats", "coworking"], sources: [S.bas] },
  { id: "el", name: "El", account: "5020", vat: "domestic", keywords: ["el", "vattenfall", "ellevio", "eon"], sources: [S.bas] },

  // Momsfritt
  { id: "bankavgift", name: "Bankavgifter och kortavgifter", account: "6570", vat: "none", keywords: ["bank", "avgift", "årsavgift", "kort"], note: "Bankavgifter är momsfria.", sources: [S.bas] },
  { id: "forsakring", name: "Företagsförsäkring", account: "6310", vat: "none", keywords: ["försäkring", "if", "trygg-hansa", "folksam"], note: "Försäkringar är momsfria.", sources: [S.bas] },
  { id: "medlemsavgift", name: "Medlemsavgift i branschorganisation", account: "6981", vat: "none", keywords: ["medlemsavgift", "förening", "företagarna"], sources: [S.avdragslexikon, S.bas] },

  // Varor från EU
  { id: "varor_eu", name: "Varor från säljare i annat EU-land", account: "5460", vat: "eu_goods", keywords: ["eu", "goods", "intra-community"], note: "Du redovisar momsen själv (ruta 20, 30 och 48).", sources: [S.momsdeklaration, S.bas] },

  // Representation
  { id: "representation_maltid", name: "Representation, måltid med kunder eller affärskontakter", account: "6072", vat: "representation_meal", alternatives: ["livsmedel_privat"], keywords: ["restaurang", "lunch", "middag", "representation"], note: "Måltiden är inte avdragsgill i inkomstdeklarationen. Momsen får dras av på högst 300 kr exkl. moms per person.", sources: [S.representation, S.bas] },
  { id: "representation_enkel", name: "Representation, enklare förtäring (fika)", account: "6071", vat: "domestic", keywords: ["fika", "kaffe", "bulle", "förtäring"], note: "Enklare förtäring är avdragsgill med högst 60 kr per person.", alternatives: ["livsmedel_privat"], sources: [S.representation, S.bas] },
  { id: "livsmedel_representation", name: "Livsmedel från butik till fika eller möte med kunder", account: "6071", vat: "domestic", keywords: ["ica", "coop", "hemköp", "willys", "lidl", "city gross", "livsmedel", "matbutik"], alternatives: ["livsmedel_privat", "representation_maltid"], note: "Enklare förtäring vid möten är avdragsgill med högst 60 kr per person. Mat till dig själv i vardagen är privat.", sources: [S.representation, S.bas] },
  { id: "livsmedel_privat", name: "Livsmedel för eget bruk (privat)", account: "2013", vat: "private", keywords: ["ica", "coop", "hemköp", "willys", "lidl", "matkasse"], alternatives: ["livsmedel_representation"], note: "Egna måltider är levnadskostnader och inte avdragsgilla i enskild firma (utom traktamente på tjänsteresa). Bokförs som eget uttag om företaget betalade.", sources: [S.avdragslexikon, S.bas] },

  // Privat
  { id: "privat", name: "Privat utgift betald av företaget", account: "2013", vat: "private", alternatives: ["livsmedel_privat"], keywords: ["privat"], note: "Bokförs som eget uttag, inte som kostnad.", sources: [S.bas] },
];

export const templateById = (id: string | null | undefined) => (id ? TEMPLATES.find((t) => t.id === id) : undefined);

/** BAS-namn på de konton som mallar och regler använder (läggs till i kontoplanen vid behov). */
export const TEMPLATE_ACCOUNT_NAMES: Record<string, string> = {
  "1220": "Inventarier och verktyg",
  "1250": "Datorer",
  "1630": "Avräkning för skatter och avgifter (skattekonto)",
  "1930": "Företagskonto/checkkonto/affärskonto",
  "2013": "Övriga egna uttag",
  "2440": "Leverantörsskulder",
  "2614": "Utgående moms omvänd skattskyldighet, 25 %",
  "2617": "Utgående moms omvänd skattskyldighet varor och tjänster i Sverige, 25 %",
  "2640": "Ingående moms",
  "2645": "Beräknad ingående moms på förvärv från utlandet",
  "2647": "Ingående moms omvänd skattskyldighet varor och tjänster i Sverige",
  "4425": "Inköpta tjänster i Sverige, omvänd skattskyldighet, 25 %",
  "4515": "Inköp av varor från EU-land, 25 %",
  "4531": "Import tjänster land utanför EU, 25 % moms",
  "4535": "Inköp av tjänster från annat EU-land, 25 %",
  "4598": "Justering, omvänd moms",
  "5010": "Lokalhyra",
  "5020": "El för belysning",
  "5170": "Reparation och underhåll av fastighet",
  "5410": "Förbrukningsinventarier",
  "5420": "Programvaror",
  "5460": "Förbrukningsmaterial",
  "5611": "Drivmedel för personbilar",
  "5619": "Övriga personbilskostnader",
  "5710": "Frakter, transporter och försäkringar vid varudistribution",
  "5800": "Resekostnader",
  "5810": "Biljetter",
  "5831": "Kost och logi i Sverige",
  "5832": "Kost och logi i utlandet",
  "5910": "Annonsering",
  "6071": "Representation, avdragsgill",
  "6072": "Representation, ej avdragsgill",
  "6110": "Kontorsmateriel",
  "6212": "Mobiltelefon",
  "6230": "Datakommunikation",
  "6250": "Postbefordran",
  "6310": "Företagsförsäkringar",
  "6530": "Redovisningstjänster",
  "6540": "IT-tjänster",
  "6550": "Konsultarvoden",
  "6570": "Bankkostnader",
  "6590": "Övriga externa tjänster",
  "6970": "Tidningar, tidskrifter och facklitteratur",
  "6981": "Föreningsavgifter, avdragsgilla",
  "7610": "Utbildning",
  "8311": "Ränteintäkter från bank",
  "8420": "Räntekostnader för kortfristiga skulder",
};

/** Mallarna som text för Claude: en rad per mall. */
export function templateCatalog(): string {
  return TEMPLATES.map((t) => `${t.id}: ${t.name} [${t.account}, ${t.vat}] (${t.keywords.join(", ")})`).join("\n");
}
