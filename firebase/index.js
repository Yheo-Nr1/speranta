import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { GoogleGenAI, Type } from "@google/genai";

const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");

const invoiceSchema = {
  type: Type.OBJECT,
  properties: {
    furnizor: { type: Type.STRING },
    nr_factura: { type: Type.STRING },
    data: { type: Type.STRING },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          nume: { type: Type.STRING },
          cantitate: { type: Type.NUMBER },
          unitate: { type: Type.STRING, enum: ["kg", "L", "buc"] }
        },
        required: ["nume", "cantitate", "unitate"]
      }
    }
  },
  required: ["items"]
};

const PROMPT_TEXT = `Analyze this supplier invoice image (such as Metro Cash & Carry).
Extract EVERY product row from top to bottom, including brand-new or unfamiliar products never seen before.
Rules:
1. Remove OCR noise, checkmarks (V, Vo, ✓), leading codes/weights, and trailing punctuation; format product names cleanly in Romanian with proper capitalization and diacritics.
2. If the same product appears multiple times with the same unit, SUM their quantities into a single item.
3. Return accurate quantities in "kg", "L", or "buc":
   - Weighed KG items -> exact weight in kg.
   - Egg packs like M10 -> multiply pack count by pack size in "buc" (e.g., 2 packs of M10 = 20 buc).
   - Unit/pack items (BU, PA, IM) -> actual unit/pack count in "buc" unless clearly bulk weight/volume in kg or L.
4. Never invent items missing from the invoice.`;

function isTransientBusyError(err) {
  const status = err?.status || err?.code || "";
  const msg = String(err?.message || "").toLowerCase();
  return (
    status === 503 ||
    status === 429 ||
    msg.includes("503") ||
    msg.includes("429") ||
    msg.includes("overloaded") ||
    msg.includes("busy") ||
    msg.includes("unavailable") ||
    msg.includes("resource_exhausted")
  );
}

async function callGeminiWithRetryAndFallback(apiKey, imageBase64, mimeType) {
  const ai = new GoogleGenAI({ apiKey });
  const models = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];
  const maxRetries = 3;

  for (const model of models) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              inlineData: {
                data: imageBase64,
                mimeType: mimeType || "image/jpeg"
              }
            },
            PROMPT_TEXT
          ],
          config: {
            responseMimeType: "application/json",
            responseSchema: invoiceSchema,
            temperature: 0.1
          }
        });

        return JSON.parse(response.text);
      } catch (err) {
        if (!isTransientBusyError(err)) throw err;
        if (attempt < maxRetries) {
          const delay = 1000 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 400);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }
  }

  throw new Error("Gemini servers are currently busy");
}

export const scanInvoice = onRequest(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    timeoutSeconds: 60,
    memory: "512MiB",
    cors: true
  },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const { imageBase64, mimeType } = req.body || {};
      if (!imageBase64) return res.status(400).json({ error: "Missing imageBase64" });
      const apiKey = GEMINI_API_KEY.value() || process.env.GEMINI_API_KEY;
      const result = await callGeminiWithRetryAndFallback(apiKey, imageBase64, mimeType);
      return res.status(200).json(result);
    } catch (err) {
      console.error("scanInvoice error:", err);
      const statusCode = isTransientBusyError(err) ? 503 : 500;
      return res.status(statusCode).json({ error: err?.message || "Scan failed" });
    }
  }
);