const PRODUCT_CATALOG = [
  { key: "malai", canonical: "Mălai / crupe porumb", unit: "kg", patterns: ["crupe de porumb", "malai", "mălai"] },
  { key: "bulgur", canonical: "Bulgur / crupe grâu", unit: "kg", patterns: ["bulgur", "crupe de grau", "crupe de grâu"] },
  { key: "orez", canonical: "Orez", unit: "kg", patterns: ["orez"] },
  { key: "hrisca", canonical: "Hrișcă", unit: "kg", patterns: ["hrisca", "hrișcă"] },
  { key: "paste", canonical: "Paste făinoase / fidea", unit: "kg", patterns: ["paste fainoase", "paste făinoase", "fidea", "macaroane"] },
  { key: "faina", canonical: "Făină de grâu", unit: "kg", patterns: ["faina de grau", "făină de grâu", "faina", "făină"] },
  { key: "pesmeti", canonical: "Pesmeți măcinați", unit: "kg", patterns: ["pesmeti", "pesmeți"] },
  { key: "fasole", canonical: "Fasole / năut / mazăre uscată", unit: "kg", patterns: ["fasole", "naut", "năut", "mazare uscata", "mazăre uscată"] },
  { key: "pui", canonical: "Carne de pui (fileu / pulpă)", unit: "kg", patterns: ["fileu de pui", "piept de pui", "gamba sold de pui", "pulpe", "pui"] },
  { key: "porc", canonical: "Carne de porc", unit: "kg", patterns: ["carne de porcina", "carne de porcină", "carne de porc", "porc"] },
  { key: "oua", canonical: "Ouă de găină", unit: "buc", patterns: ["oua de gaina", "ouă de găină", "oua", "ouă", "ou"] },
  { key: "unt", canonical: "Unt", unit: "kg", patterns: ["unt fara grasimi vegetale", "unt fără grăsimi vegetale", "unt"] },
  { key: "lapte", canonical: "Lapte pasteurizat", unit: "L", patterns: ["lapte pasteurizat", "lapte"] },
  { key: "smantana", canonical: "Smântână", unit: "L", patterns: ["smantana", "smântână"] },
  { key: "branza", canonical: "Brânză / cașcaval", unit: "kg", patterns: ["branza de vaci", "brânză de vaci", "branza", "brânză", "cascaval", "cașcaval"] },
  { key: "ulei", canonical: "Ulei de floarea-soarelui", unit: "L", patterns: ["ulei de floarea soarelui", "ulei floarea soarelui", "ulei"] },
  { key: "cartofi", canonical: "Cartofi", unit: "kg", patterns: ["cartofi", "cartof"] },
  { key: "ceapa", canonical: "Ceapă", unit: "kg", patterns: ["ceapa", "ceapă"] },
  { key: "morcov", canonical: "Morcov", unit: "kg", patterns: ["morcov", "morcovi"] },
  { key: "varza", canonical: "Varză", unit: "kg", patterns: ["varza", "varză"] },
  { key: "ardei", canonical: "Ardei dulci", unit: "kg", patterns: ["ardei dulci", "ardei"] },
  { key: "rosii_pasta", canonical: "Roșii / pastă tomate", unit: "kg", patterns: ["tomate in suc propriu", "tomate în suc propriu", "pasta de tomate", "pastă de tomate", "rosii", "roșii"] },
  { key: "castraveti", canonical: "Castraveți (proaspeți / murați)", unit: "kg", patterns: ["castraveti murati", "castraveţi muraţi", "castraveti", "castraveți"] },
  { key: "sfecla", canonical: "Sfeclă roșie", unit: "kg", patterns: ["sfecla rosie", "sfeclă roșie", "sfecla", "sfeclă"] },
  { key: "conopida_dovlecei", canonical: "Conopidă / dovlecei / fasole verde", unit: "kg", patterns: ["conopida", "conopidă", "dovlecei", "fasole verde"] },
  { key: "mazare_porumb", canonical: "Mazăre / porumb conservat", unit: "kg", patterns: ["mazare verde conservata", "mazăre verde conservată", "porumb conservat", "mazare", "mazăre", "porumb"] },
  { key: "lamaie", canonical: "Lămâie", unit: "kg", patterns: ["lamaie", "lămâie"] },
  { key: "fructe", canonical: "Fructe / fructe uscate", unit: "kg", patterns: ["mix de fructe uscate", "fructe uscate", "fructe proaspete", "mere", "banane", "portocale", "mandarine", "stafide"] },
  { key: "zahar", canonical: "Zahăr", unit: "kg", patterns: ["zahar", "zahăr"] },
  { key: "ceai_cacao", canonical: "Ceai / cacao / praf de copt", unit: "buc", patterns: ["ceai plicuri", "ceai negru", "cacao", "praf de copt", "zahar vanilat", "zahăr vanilat"] },
  { key: "sare", canonical: "Sare", unit: "kg", patterns: ["sare"] }
];

function stripDiacriticsLower(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchCatalogProduct(rawName) {
  const clean = stripDiacriticsLower(rawName);
  if (!clean) return null;
  for (const entry of PRODUCT_CATALOG) {
    for (const pat of entry.patterns) {
      const pClean = stripDiacriticsLower(pat);
      if (clean === pClean || clean.includes(pClean) || pClean.includes(clean)) {
        return entry;
      }
    }
  }
  return null;
}

function normalizeKey(name) {
  const catalogMatch = matchCatalogProduct(name);
  if (catalogMatch) return catalogMatch.key;

  let n = stripDiacriticsLower(name)
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|g|gr|ml|l|buc|pcs|pack|set)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  n = n
    .split(" ")
    .map((word) => {
      if (word.length > 4 && word.endsWith("i")) return word.slice(0, -1);
      if (word.length > 3 && word.endsWith("e")) return word.slice(0, -1);
      if (word.endsWith("a") && word.length > 2) return word.slice(0, -1);
      return word;
    })
    .join(" ");

  return n.trim();
}

function guessUnit(name) {
  const catalogMatch = matchCatalogProduct(name);
  if (catalogMatch) return catalogMatch.unit;
  const n = normalizeKey(name);
  if (/\b(?:lapt|ule|ap|smantan|smant|suc|otet|chefir|iaurt)\b/.test(n)) return "L";
  if (/\b(?:ou|pain|chifl|conserv|borcan|ceai|cacao)\b/.test(n)) return "buc";
  return "kg";
}

export function cleanMetroProductName(raw) {
  const catalogMatch = matchCatalogProduct(raw);
  if (catalogMatch) return catalogMatch.canonical;

  let name = String(raw || "")
    .replace(/^[\s✓✔√|•·*-]+/u, "")
    .replace(/^(?:VO?\s+|[vVyY](?=\s|\d|VARZA\b|ARDEI\b|PULPA\b|OUA\b|BRANZA\b|CASTRAVETI\b|LAMAIE\b))/iu, "")
    .replace(/^(?:RJ\s*\d{3,}|V5\s*0?G|5\s+0G)\s*/iu, "")
    .replace(/^(?:M\s*\d{1,2}|\d{1,4}(?:[.,]\d+)?\s*(?:G|GR|KG|ML|L))\s+/iu, "")
    .replace(/^10\s+(?=OUA\b|OUĂ\b)/iu, "")
    .replace(/\s+(?:kg|g|gr|ml|l|buc)\s*$/i, "")
    .replace(/[~|•·_=]+/g, " ")
    .replace(/[.,;:\s]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!name) return "";
  return name.replace(/^./u, (first) => first.toLocaleUpperCase("ro-RO"));
}

export function mergeDuplicateInvoiceItems(itemsList) {
  const merged = new Map();
  for (const rawItem of itemsList || []) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const sourceName = rawItem.nume || rawItem.name || rawItem.productName || "";
    const cleanedName = cleanMetroProductName(sourceName) || String(sourceName).trim();
    let qty = parseFloat(String(rawItem.cantitate ?? rawItem.qty ?? rawItem.quantity ?? "").replace(",", "."));
    let rawUnit = String(rawItem.unitate ?? rawItem.unit ?? "").trim().toLowerCase();

    if (["g", "gr", "gram", "grams"].includes(rawUnit)) {
      qty = qty / 1000;
      rawUnit = "kg";
    } else if (["ml", "milliliter", "milliliters"].includes(rawUnit)) {
      qty = qty / 1000;
      rawUnit = "l";
    }

    const catalogMatch = matchCatalogProduct(cleanedName);
    const unit = catalogMatch
      ? catalogMatch.unit
      : ["kg", "kilogram", "kilograms"].includes(rawUnit)
      ? "kg"
      : ["l", "liter", "litre", "liters", "litres"].includes(rawUnit)
      ? "L"
      : ["buc", "pc", "pcs", "piece", "pieces", "unit"].includes(rawUnit)
      ? "buc"
      : guessUnit(cleanedName);

    if (!cleanedName || !Number.isFinite(qty) || qty <= 0) continue;

    const baseKey = normalizeKey(cleanedName);
    const mapKey = `${baseKey}|${unit}`;

    if (merged.has(mapKey)) {
      const existing = merged.get(mapKey);
      existing.cantitate = Number((existing.cantitate + qty).toFixed(3));
    } else {
      merged.set(mapKey, {
        nume: cleanedName,
        cantitate: Number(qty.toFixed(3)),
        unitate: unit
      });
    }
  }
  return Array.from(merged.values());
}

function extractPackSizeFromRawName(rawName, productName = "") {
  let s = String(rawName || "").replace(/^[\s✓✔√|]+/u, "").replace(/^[vVyY]\s*/u, "");
  s = s.replace(/^RJ\s*\d{3,}\s*/iu, "");
  const isEggProduct = /\b(?:oua|ouă|ou)\b/i.test(productName || s);
  const mEggs = s.match(/^\s*(?:M\s*)?(\d{1,2})\b/i);
  if (mEggs && (s.match(/^\s*M/i) || (isEggProduct && Number(mEggs[1]) >= 6))) {
    return { type: "eggs", packMultiplier: parseInt(mEggs[1], 10) };
  }
  if (/^\s*5\s+0\s*G\b/i.test(s)) return { type: "grams", grams: 500 };

  const mWeight = s.match(/^\s*(\d+(?:[.,]\d+)?)\s*(G|GR|KG|ML|L)\b/i);
  if (!mWeight) return null;
  let val = parseFloat(mWeight[1].replace(",", "."));
  const unit = mWeight[2].toUpperCase();
  if ((unit === "G" || unit === "GR") && val === 0 && mWeight[1].replace(/\D/g, "").length === 3) val = 1000;
  if (unit === "G" || unit === "GR") return { type: "grams", grams: val };
  if (unit === "KG") return { type: "grams", grams: val * 1000 };
  if (unit === "ML") return { type: "ml", ml: val };
  if (unit === "L") return { type: "ml", ml: val * 1000 };
  return null;
}

export function parseMetroInvoiceText(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 4);

  const rawExtracted = [];
  for (const line of lines) {
    if (/^(total\s+cantitate|total\s+greutate|val\.\s*tot|total\s+fara\s+tva|total\s+de\s+plata)/i.test(line)) break;
    const unitMatch = line.match(/\s(\d{1,3})\s+(KG|PA|BU|IM|CT|BX|8U|80)\s+(\d+(?:[.,]\d{1,3})?)(?:\s|$)/i);
    if (!unitMatch) continue;
    const unitIndex = line.indexOf(unitMatch[0]);
    let rawName = line.slice(0, unitIndex).trim().replace(/^\d{8,14}\s+/, "");
    if (!rawName || rawName.length < 2) continue;

    const unitVanz = parseInt(unitMatch[1], 10) || 1;
    const rawUnit = unitMatch[2].toUpperCase();
    const unit = rawUnit === "8U" || rawUnit === "80" ? "BU" : rawUnit;
    const quantity = parseFloat(unitMatch[3].replace(",", "."));
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    const name = cleanMetroProductName(rawName);
    const pack = extractPackSizeFromRawName(rawName, name);

    if (unit === "KG") {
      rawExtracted.push({ nume: name, cantitate: quantity, unitate: "kg" });
      continue;
    }
    const promotion = rawName.match(/(\d{1,2})\s*\+\s*(\d{1,2})/);
    const countPerSale = promotion && Number(promotion[1]) === unitVanz
      ? Number(promotion[1]) + Number(promotion[2])
      : (unitVanz > 1 ? unitVanz : 1);
    const packCount = quantity * countPerSale;
    if (pack?.type === "eggs") {
      rawExtracted.push({ nume: name, cantitate: quantity * pack.packMultiplier, unitate: "buc" });
    } else if (pack?.type === "grams") {
      rawExtracted.push({ nume: name, cantitate: Number((packCount * pack.grams / 1000).toFixed(3)), unitate: "kg" });
    } else if (pack?.type === "ml") {
      rawExtracted.push({ nume: name, cantitate: Number((packCount * pack.ml / 1000).toFixed(3)), unitate: "L" });
    } else {
      rawExtracted.push({ nume: name, cantitate: packCount, unitate: "buc" });
    }
  }
  return mergeDuplicateInvoiceItems(rawExtracted);
}

export function mergeOcrPasses(fullPageItems, tableCropItems) {
  return mergeDuplicateInvoiceItems([...(fullPageItems || []), ...(tableCropItems || [])]);
}