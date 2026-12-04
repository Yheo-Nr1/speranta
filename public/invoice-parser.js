function normalizeKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function guessUnit(name) {
  const n = normalizeKey(name);
  if (/\b(?:lapte|ulei|apa|smantana|smant|suc|otet|chefir|iaurt)\b/.test(n)) return "L";
  if (/\b(?:ou|oua|ouă|paine|chifla|chifl|conserva|conserv|borcan)\b/.test(n)) return "buc";
  return "kg";
}

export function cleanMetroProductName(raw) {
  let name = String(raw || "")
    .replace(/^[\s✓✔√|]+/u, "")
    .replace(/^(?:VO?\s+|[vVyY](?=\s|\d|VARZA\b|ARDEI\b|PULPA\b|OUA\b|BRANZA\b|CASTRAVETI\b|LAMAIE\b))/iu, "")
    .replace(/^(?:RJ\s*\d{3,}|V5\s*0?G|5\s+0G)\s*/iu, "")
    .replace(/^(?:M\s*\d{1,2}|\d{1,4}(?:[.,]\d+)?\s*(?:G|GR|KG|ML|L))\s+/iu, "")
    .replace(/^10\s+(?=OUA\b|OUĂ\b)/iu, "")
    .replace(/[~|•·_=]+/g, " ")
    .replace(/[.,;:\s]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const wordForms = {
    SMANTANA: "smântână", OUA: "ouă", OUĂ: "ouă", GAINA: "găină", GĂINĂ: "găină", BRANZA: "brânză", VACA: "vacă",
    CASTRAVETI: "castraveți", MURATI: "murați", PULPA: "pulpă", PORC: "porc", LAMAIE: "lămâie",
    VARZA: "varză", ALBA: "albă", ARDEI: "ardei", ROSU: "roșu", PESMETI: "pesmeți",
    MACIN: "măcinați", ZAHAR: "zahăr", VANILAT: "vanilat", PRAF: "praf", COPT: "copt",
    DEGRESATA: "degresată", FINE: "Fine", LIFE: "Life", DE: "de", MC: "MC", GST: "GST"
  };

  name = name.replace(/[A-ZĂÂÎȘȚ]+/giu, (word) => {
    const upper = word.toLocaleUpperCase("ro-RO");
    return wordForms[upper] || word[0].toLocaleUpperCase("ro-RO") + word.slice(1).toLocaleLowerCase("ro-RO");
  });

  name = name.replace(/^ulpa\b/i, "Pulpă").replace(/\bf\/os\b/ig, "F/OS").trim();
  return name.replace(/^./u, (first) => first.toLocaleUpperCase("ro-RO"));
}

export function mergeDuplicateInvoiceItems(itemsList) {
  const merged = new Map();
  for (const rawItem of itemsList || []) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const sourceName = rawItem.nume || rawItem.name || rawItem.productName || "";
    const cleanedName = cleanMetroProductName(sourceName) || String(sourceName).trim();
    const qty = parseFloat(String(rawItem.cantitate ?? rawItem.qty ?? rawItem.quantity ?? "").replace(",", "."));
    const rawUnit = String(rawItem.unitate ?? rawItem.unit ?? "").trim().toLowerCase();

    const unit = ["kg", "kilogram", "kilograms"].includes(rawUnit)
      ? "kg"
      : ["l", "liter", "litre", "liters", "litres"].includes(rawUnit)
      ? "L"
      : ["buc", "pc", "pcs", "piece", "pieces", "unit"].includes(rawUnit)
      ? "buc"
      : guessUnit(cleanedName);

    if (!cleanedName || !Number.isFinite(qty) || qty <= 0) continue;

    const key = `${normalizeKey(cleanedName)}|${unit}`;
    if (merged.has(key)) {
      const existing = merged.get(key);
      existing.cantitate = Number((existing.cantitate + qty).toFixed(3));
    } else {
      merged.set(key, { nume: cleanedName, cantitate: Number(qty.toFixed(3)), unitate: unit });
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
  const merged = new Map();
  for (const item of [...(fullPageItems || []), ...(tableCropItems || [])]) {
    const key = `${normalizeKey(item.nume)}|${item.unitate}`;
    const existing = merged.get(key);
    if (!existing) merged.set(key, { ...item });
    else existing.cantitate = Math.max(Number(existing.cantitate) || 0, Number(item.cantitate) || 0);
  }
  return Array.from(merged.values());
}