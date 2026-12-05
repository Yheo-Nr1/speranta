import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { GoogleGenAI, Type } from "@google/genai";
import admin from "firebase-admin";

if (!admin.apps.length) admin.initializeApp();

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

export const sendPush = onRequest(
  {
    region: "europe-west1",
    cors: [
      "https://speranta-bulboaca.web.app",
      "https://speranta-bulboaca.firebaseapp.com",
      "https://speranta-nine.vercel.app"
    ],
    timeoutSeconds: 30,
    maxInstances: 5
  },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Metoda nu este acceptată." });

    try {
      const authorization = String(req.headers.authorization || "");
      const match = authorization.match(/^Bearer\s+(.+)$/i);
      if (!match) return res.status(401).json({ error: "Autentifică-te pentru a trimite notificări." });

      const user = await admin.auth().verifyIdToken(match[1]);
      const profile = await admin.firestore().collection("utilizatori").doc(user.uid).get();
      const role = String(profile.data()?.rol || "").toLowerCase();
      const isManager = /^vero@/i.test(user.email || "") || role === "admin" || role === "manager";
      if (!isManager) return res.status(403).json({ error: "Doar un manager poate trimite notificări." });

      const { targetId = "cumparator", title = "Depozit Speranța", body = "Lista de cumpărături este gata.", tab = "cumparaturi" } = req.body || {};
      if (targetId !== "cumparator") return res.status(400).json({ error: "Destinatarul notificării nu este valid." });

      const safeTitle = String(title).trim().slice(0, 80) || "Depozit Speranța";
      const safeBody = String(body).trim().slice(0, 240) || "Lista de cumpărături este gata.";
      const safeTab = tab === "cumparaturi" ? tab : "cumparaturi";
      const deviceSnapshot = await admin.firestore().collection("dispozitive_push").where("role", "==", targetId).get();
      const tokens = [...new Set(deviceSnapshot.docs.map((entry) => entry.data().fcmToken).filter((token) => typeof token === "string" && token.length > 0))];

      if (!tokens.length) {
        return res.status(404).json({ error: "Niciun dispozitiv nu are notificările activate. Deschide aplicația pe telefon și apasă «Activează notificările»." });
      }

      let sentCount = 0;
      const staleTokens = new Set();
      for (let offset = 0; offset < tokens.length; offset += 500) {
        const batch = tokens.slice(offset, offset + 500);
        const result = await admin.messaging().sendEachForMulticast({
          tokens: batch,
          data: { title: safeTitle, body: safeBody, tab: safeTab },
          android: { priority: "high" },
          webpush: { headers: { TTL: "86400" } }
        });
        sentCount += result.successCount;
        result.responses.forEach((item, index) => {
          const code = item.error?.code;
          if (!item.success && (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token")) {
            staleTokens.add(batch[index]);
          }
        });
      }

      if (staleTokens.size) {
        await Promise.all(deviceSnapshot.docs
          .filter((entry) => staleTokens.has(entry.data().fcmToken))
          .map((entry) => entry.ref.delete().catch(() => undefined)));
      }
      if (!sentCount) return res.status(502).json({ error: "Firebase nu a putut trimite notificarea către niciun dispozitiv." });

      return res.status(200).json({ ok: true, sentCount });
    } catch (err) {
      console.error("sendPush error:", err?.code || err?.message || "Unknown error");
      if (err?.code === "auth/id-token-expired" || err?.code === "auth/argument-error" || err?.code === "auth/invalid-id-token") {
        return res.status(401).json({ error: "Sesiunea a expirat. Intră din nou în cont." });
      }
      return res.status(500).json({ error: "Notificarea nu a putut fi trimisă. Încearcă din nou." });
    }
  }
);
