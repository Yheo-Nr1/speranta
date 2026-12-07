const METRO_HEADER_OR_NOISE_PATTERNS = [
  /^metro\b/i,
  /^cash\s*&\s*carry/i,
  /^factur(?:a|ă)\b/i,
  /^seria\b/i,
  /^nr\.?\s*(?:intern|factur|client)?\b/i,
  /^data\b/i,
  /^cod\s*(?:fiscal|client|produs|art|ean|bara|bare)?\b/i,
  /^cui\b/i,
  /^cif\b/i,
  /^iban\b/i,
  /^banca\b/i,
  /^cont\b/i,
  /^adresa\b/i,
  /^telefon\b/i,
  /^str\.?\b/i,
  /^bd\.?\b/i,
  /^mun\.?\b/i,
  /^or\.?\b/i,
  /^jud\.?\b/i,
  /^sat\.?\b/i,
  /^com\.?\b/i,
  /^raion\b/i,
  /^total\b/i,
  /^subtotal\b/i,
  /^tva\b/i,
  /^plata\b/i,
  /^rest\b/i,
  /^numerar\b/i,
  /^card\b/i,
  /^bon\b/i,
  /^casa\b/i,
  /^operator\b/i,
  /^semnatura\b/i,
  /^stampila\b/i,
  /^delegat\b/i,
  /^pagina\b/i,
  /^pag\.?\b/i,
  /^denumire\b/i,
  /^produs\b/i,
  /^cantitate\b/i,
  /^cant\.?\b/i,
  /^pret\b/i,
  /^valoare\b/i,
  /^um\b/i,
  /^u\.m\.?\b/i,
  /^unitate\b/i
];

const NON_PRODUCT_TERMS = /\b(?:metro|cash\s*&?\s*carry|chisinau|bulboaca|speranta|victoriabank|banca|iban|fiscal|factur|iartia|furnizor|client|cumparator|vanz\.?|amb\.?|unitar|colet|fara\s+tva|tva|subtotal|total|valoare|pret|pagina|casier|semnatura|adresa|telefon|raion|num[eă]\s+banca|serie|intern|nr)\b/i;

function stripDiacriticsLocal(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function invoiceNameCore(rawName) {
  return String(rawName || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/^[\s•·*✓✔vV\-–—_=+|/\\:;,.#]+/, "")
    .replace(/^\d{8,14}\s*/, "")
    .replace(/^\d+(?:[.,]\d+)?\s*(?:kg|kgs|g|gr|ml|cl|l|lt)\s*/i, "")
    .replace(/^\d{1,3}\s+(?=[a-zăâîșț])/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function rawProductDescription(rawName) {
  return String(rawName || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/^[\s•·*✓✔vV\-–—_=+|/\\:;,.#]+/, "")
    .replace(/^\d{8,14}\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanInvoiceItemName(rawName) {
  let s = invoiceNameCore(rawName);
  s = s.replace(/\b(?:kg|kgs|kilo|kilograme|gr|g|gram|grame|ml|cl|dl|l|lt|litri|litru|buc|bucati|bucăți|pcs|pc|cutie|cutii|punga|pungă|pungi|set|bax|flacon|borcan|pa|im|bu)\b.*$/i, "").trim();
  s = s.replace(/\s+\d+\s*\+\s*\d+\s*$/, "").trim();
  s = s.replace(/\s+\d+(?:[.,]\d+)?\s*$/, "").trim();
  s = s.replace(/[,;:/\-–—]+$/, "").trim();
  if (s.length < 2) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function isLikelyInvoiceProductName(rawName) {
  const core = invoiceNameCore(rawName);
  const normalized = stripDiacriticsLocal(core).toLowerCase();
  if (core.length < 3 || core.length > 80) return false;
  if (METRO_HEADER_OR_NOISE_PATTERNS.some((rx) => rx.test(core) || rx.test(normalized))) return false;
  if (NON_PRODUCT_TERMS.test(normalized)) return false;
  const letters = (normalized.match(/[a-z]/g) || []).length;
  const digits = (normalized.match(/\d/g) || []).length;
  return letters >= 3 && letters >= digits;
}

function isNoiseInvoiceLine(line) {
  return !isLikelyInvoiceProductName(line);
}

function normalizeUnitFromText(rawUnit) {
  const u = stripDiacriticsLocal(String(rawUnit || "")).toLowerCase().trim().replace(/\.$/, "");
  if (!u) return null;
  if (["kg", "kgs", "kilo", "kilogram", "kilograme"].includes(u)) return "kg";
  if (["g", "gr", "gram", "grame"].includes(u)) return "g";
  if (["l", "lt", "litru", "litri"].includes(u)) return "L";
  if (["ml"].includes(u)) return "ml";
  if (["buc", "bu", "pa", "im", "bucati", "bucata", "pcs", "pc", "cutie", "cutii", "punga", "pungi", "bax", "set"].includes(u)) {
    return "buc";
  }
  return null;
}

function convertUnitToStandard(qty, unit) {
  let q = Number(qty);
  if (!Number.isFinite(q) || q <= 0) return null;
  if (unit === "g") {
    q = Number((q / 1000).toFixed(3));
    return { cantitate: q > 0 ? q : 0.001, unitate: "kg" };
  }
  if (unit === "ml") {
    q = Number((q / 1000).toFixed(3));
    return { cantitate: q > 0 ? q : 0.001, unitate: "L" };
  }
  return { cantitate: Number(q.toFixed(3)), unitate: unit || "kg" };
}

function packageSizeFromName(rawName) {
  const core = rawProductDescription(rawName);
  const match = core.match(/\b(\d+(?:[.,]\d+)?)\s*(kg|kgs|g|gr|ml|l|lt)\b/i);
  if (!match) return null;
  const amount = Number(String(match[1]).replace(",", "."));
  const unit = normalizeUnitFromText(match[2]);
  if (!Number.isFinite(amount) || amount <= 0 || !unit) return null;
  if (unit === "g") return { amount: amount / 1000, unit: "kg" };
  if (unit === "ml") return { amount: amount / 1000, unit: "L" };
  return { amount, unit };
}

function standardizeItem(raw) {
  const rawName = raw?.nume || raw?.name || "";
  if (!isLikelyInvoiceProductName(rawName)) return null;
  const cleanName = cleanInvoiceItemName(rawName);
  if (!cleanName || isNoiseInvoiceLine(cleanName)) return null;

  let rawQty = Number(String(raw?.cantitate ?? raw?.qty ?? 1).replace(",", "."));
  if (!Number.isFinite(rawQty) || rawQty <= 0 || rawQty > 10000) return null;

  let unitDetected = normalizeUnitFromText(raw?.unitate || raw?.unit) || "kg";
  const pack = packageSizeFromName(rawName);
  if (pack && unitDetected === "buc") {
    rawQty *= pack.amount;
    unitDetected = pack.unit;
  }

  const converted = convertUnitToStandard(rawQty, unitDetected);
  if (!converted || converted.cantitate <= 0) return null;
  return { nume: cleanName, cantitate: converted.cantitate, unitate: converted.unitate };
}

export function mergeDuplicateInvoiceItems(items) {
  const map = new Map();
  for (const raw of items || []) {
    const item = standardizeItem(raw);
    if (!item) continue;
    const key = `${stripDiacriticsLocal(item.nume).toLowerCase().replace(/\s+/g, " ")}|${item.unitate}`;
    if (!map.has(key)) map.set(key, item);
    else {
      const existing = map.get(key);
      existing.cantitate = Number((existing.cantitate + item.cantitate).toFixed(3));
    }
  }
  return Array.from(map.values());
}

export function mergeOcrPasses(primaryItems, secondaryItems) {
  const combined = [...(primaryItems || [])];
  const existingKeys = new Set(
    combined.map((it) => `${stripDiacriticsLocal(it.nume).toLowerCase()}|${it.unitate}`)
  );
  for (const item of secondaryItems || []) {
    const key = `${stripDiacriticsLocal(item.nume).toLowerCase()}|${item.unitate}`;
    if (!existingKeys.has(key)) {
      combined.push(item);
      existingKeys.add(key);
    }
  }
  return combined;
}

export function parseMetroInvoiceText(fullText) {
  const lines = String(fullText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const candidates = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Metro rows put the sold unit before the measured amount: e.g. "1 KG 2,828 4,53 ...".
    const rowText = line.replace(/^\d{8,14}\s*/, "");
    const rowMatch = rowText.match(/\b(KG|KGS|BU|PA|IM|BIC|BUC|L|ML)\s*(\d+(?:[.,]\d{1,3})?)(?=\s|$)/i);
    if (rowMatch) {
      const namePart = rowText.slice(0, rowMatch.index).trim();
      const qtyVal = Number(String(rowMatch[2]).replace(",", "."));
      const rawName = namePart || rowText;
      const unitVal = normalizeUnitFromText(rowMatch[1]) || "kg";
      if (isLikelyInvoiceProductName(rawName) && qtyVal > 0 && qtyVal < 10000) {
        const eggPack = rawProductDescription(rawName).match(/(?:^|\s)(\d{1,2})\s*(?:oua|eggs?)\b/i);
        candidates.push({
          nume: rawName,
          cantitate: unitVal === "buc" && eggPack ? qtyVal * Number(eggPack[1]) : qtyVal,
          unitate: unitVal
        });
        continue;
      }
    }

    const inlineMatch = line.match(
      /^(.{2,70}?)\s+(\d+(?:[.,]\d{1,3})?)\s*(kg|kgs|g|gr|grame|l|lt|litri|litru|ml|buc|bucati|bucăți|pcs|pc|cutie|cutii|punga|pungi)?(?:\s|$)/i
    );
    if (inlineMatch) {
      const namePart = inlineMatch[1];
      const qtyVal = Number(String(inlineMatch[2]).replace(",", "."));
      const unitVal = normalizeUnitFromText(inlineMatch[3]) || "kg";
      if (isLikelyInvoiceProductName(namePart) && qtyVal > 0 && qtyVal < 10000) {
        candidates.push({ nume: namePart, cantitate: qtyVal, unitate: unitVal });
        continue;
      }
    }

    const nextLine = lines[i + 1] || "";
    const nextMatch = nextLine.match(
      /^(\d+(?:[.,]\d{1,3})?)\s*(kg|kgs|g|gr|grame|l|lt|litri|litru|ml|buc|bucati|bucăți|pcs|pc|cutie|cutii|punga|pungi)?$/i
    );
    if (nextMatch && isLikelyInvoiceProductName(line)) {
      const qtyVal = Number(String(nextMatch[1]).replace(",", "."));
      const unitVal = normalizeUnitFromText(nextMatch[2]) || "kg";
      if (qtyVal > 0 && qtyVal < 10000) {
        candidates.push({ nume: line, cantitate: qtyVal, unitate: unitVal });
        i++;
      }
    }
  }

  return mergeDuplicateInvoiceItems(candidates);
}
