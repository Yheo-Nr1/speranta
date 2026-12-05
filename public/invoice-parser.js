const METRO_HEADER_OR_NOISE_PATTERNS = [
  /^metro\b/i,
  /^cash\s*&\s*carry/i,
  /^factura\b/i,
  /^factură\b/i,
  /^seria\b/i,
  /^nr\.?\s*(intern|factura|factură)?\b/i,
  /^data\b/i,
  /^cod\s*(fiscal|client|produs|art|ean|bara|bare)?\b/i,
  /^cui\b/i,
  /^cif\b/i,
  /^iban\b/i,
  /^banca\b/i,
  /^cont\b/i,
  /^adresa\b/i,
  /^adresă\b/i,
  /^telefon\b/i,
  /^tel\.?\b/i,
  /^str\.?\b/i,
  /^bd\.?\b/i,
  /^mun\.?\b/i,
  /^or\.?\b/i,
  /^jud\.?\b/i,
  /^sat\.?\b/i,
  /^com\.?\b/i,
  /^raion\b/i,
  /^moldova\b/i,
  /^romania\b/i,
  /^chisinau\b/i,
  /^chișinău\b/i,
  /^bulboaca\b/i,
  /^total\b/i,
  /^subtotal\b/i,
  /^TVA\b/i,
  /^tva\b/i,
  /^plata\b/i,
  /^plată\b/i,
  /^rest\b/i,
  /^numerar\b/i,
  /^card\b/i,
  /^bon\b/i,
  /^casa\b/i,
  /^operator\b/i,
  /^semnatura\b/i,
  /^semnătura\b/i,
  /^stampila\b/i,
  /^ștampila\b/i,
  /^delegat\b/i,
  /^auto\b/i,
  /^pagina\b/i,
  /^pag\.?\b/i,
  /^denumire\b/i,
  /^produs\b/i,
  /^cantitate\b/i,
  /^cant\.?\b/i,
  /^pret\b/i,
  /^preț\b/i,
  /^valoare\b/i,
  /^um\b/i,
  /^u\.m\.?\b/i,
  /^unitate\b/i
];

function stripDiacriticsLocal(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function cleanInvoiceItemName(rawName) {
  let s = String(rawName || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/^[\s•·*\-–—_=+|/\\:;,.#0-9]+/, "")
    .replace(/\s+/g, " ")
    .trim();

  s = s.replace(/\b(kg|kgs|kilo|kilograme|gr|g|gram|grame|ml|cl|dl|l|lt|litri|litru|buc|bucati|bucăți|pcs|pc|cutie|cutii|punga|pungă|pungi|set|bax|flacon|borcan)\b.*$/i, "").trim();
  s = s.replace(/\s+\d+(?:[.,]\d+)?\s*$/, "").trim();
  s = s.replace(/[,;:/\-–—]+$/, "").trim();

  if (s.length < 2) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isNoiseInvoiceLine(line) {
  const clean = String(line || "").trim();
  if (!clean || clean.length < 3) return true;
  const noDiacritics = stripDiacriticsLocal(clean).toLowerCase();
  return METRO_HEADER_OR_NOISE_PATTERNS.some((rx) => rx.test(clean) || rx.test(noDiacritics));
}

function normalizeUnitFromText(rawUnit) {
  const u = stripDiacriticsLocal(String(rawUnit || "")).toLowerCase().trim();
  if (!u) return null;
  if (["kg", "kgs", "kilo", "kilogram", "kilograme"].includes(u)) return "kg";
  if (["g", "gr", "gram", "grame"].includes(u)) return "g";
  if (["l", "lt", "litru", "litri"].includes(u)) return "L";
  if (["ml"].includes(u)) return "ml";
  if (["buc", "bucati", "bucata", "pcs", "pc", "cutie", "cutii", "punga", "pungi", "bax", "set"].includes(u)) {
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
  return {
    cantitate: Number(q.toFixed(3)),
    unitate: unit || "kg"
  };
}

export function mergeDuplicateInvoiceItems(items) {
  const map = new Map();
  for (const raw of items || []) {
    const cleanName = cleanInvoiceItemName(raw?.nume || raw?.name || "");
    if (!cleanName || isNoiseInvoiceLine(cleanName)) continue;

    const rawQty = Number(String(raw?.cantitate ?? raw?.qty ?? 1).replace(",", "."));
    if (!Number.isFinite(rawQty) || rawQty <= 0) continue;

    const unitDetected = normalizeUnitFromText(raw?.unitate || raw?.unit) || "kg";
    const converted = convertUnitToStandard(rawQty, unitDetected);
    if (!converted || converted.cantitate <= 0) continue;

    const key = `${stripDiacriticsLocal(cleanName).toLowerCase().replace(/\s+/g, " ")}|${converted.unitate}`;
    if (!map.has(key)) {
      map.set(key, {
        nume: cleanName,
        cantitate: converted.cantitate,
        unitate: converted.unitate
      });
    } else {
      const existing = map.get(key);
      existing.cantitate = Number((existing.cantitate + converted.cantitate).toFixed(3));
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
    .map((l) => l.trim())
    .filter(Boolean);

  const candidates = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isNoiseInvoiceLine(line)) continue;

    const inlineMatch = line.match(
      /^(.{2,70}?)\s+(\d+(?:[.,]\d{1,3})?)\s*(kg|kgs|g|gr|grame|l|lt|litri|litru|ml|buc|bucati|bucăți|pcs|pc|cutie|cutii|punga|pungi)?(?:\s|$)/i
    );

    if (inlineMatch) {
      const namePart = cleanInvoiceItemName(inlineMatch[1]);
      const qtyVal = Number(String(inlineMatch[2]).replace(",", "."));
      const unitVal = normalizeUnitFromText(inlineMatch[3]) || "kg";
      if (namePart && !isNoiseInvoiceLine(namePart) && Number.isFinite(qtyVal) && qtyVal > 0 && qtyVal < 10000) {
        candidates.push({ nume: namePart, cantitate: qtyVal, unitate: unitVal });
        continue;
      }
    }

    const nextLine = lines[i + 1] || "";
    const nextMatch = nextLine.match(
      /^(\d+(?:[.,]\d{1,3})?)\s*(kg|kgs|g|gr|grame|l|lt|litri|litru|ml|buc|bucati|bucăți|pcs|pc|cutie|cutii|punga|pungi)?$/i
    );
    if (nextMatch) {
      const namePart = cleanInvoiceItemName(line);
      const qtyVal = Number(String(nextMatch[1]).replace(",", "."));
      const unitVal = normalizeUnitFromText(nextMatch[2]) || "kg";
      if (namePart && !isNoiseInvoiceLine(namePart) && Number.isFinite(qtyVal) && qtyVal > 0 && qtyVal < 10000) {
        candidates.push({ nume: namePart, cantitate: qtyVal, unitate: unitVal });
        i++;
      }
    }
  }

  return mergeDuplicateInvoiceItems(candidates);
}