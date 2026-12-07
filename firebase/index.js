import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { GoogleGenAI, Type } from "@google/genai";
import admin from "firebase-admin";

if (!admin.apps.length) admin.initializeApp();

const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");
const ALLOWED_APP_ORIGINS = [
  "https://speranta-bulboaca.web.app",
  "https://speranta-bulboaca.firebaseapp.com",
  "https://speranta-nine.vercel.app",
  "https://localhost",
  "http://localhost",
  "capacitor://localhost"
];
const MANAGER_ACCOUNT_UID = "utcmfzN2aWhshffi3J6rBAWc33s1";
const BUYER_ACCOUNT_UID = "mkY9lWb4iXThE0IVkU1V9JfxU3Z2";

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

const PROMPT_TEXT = `Read the item table on this supplier invoice image (often Metro Cash & Carry).
Return only edible products that appear as actual purchased rows in the item table. The table has columns for product name, sold unit, quantity, and prices.
Never return text from the seller or buyer address, bank/account details, invoice headings, barcode-only rows, column headings, unit/price labels, discounts, tax, totals, payment details, signatures, or stamps as products. In particular, phrases such as "Cash & Carry", "Chisinau", "Victoriabank", "Vanz. amb", "Pret unitar", "colet fara TVA", "TVA", and "Total" are not products.
Rules:
1. Find the product table header first. Return rows only from the first product row below that header through the last product row above "Total cantitate" or the totals section.
2. A returned product must have a food name and a sold-unit/quantity pair on the same printed row. If the row alignment is uncertain, omit it. Never turn address, bank, invoice-number, column-header, or total lines into products.
3. Read the purchased amount immediately after its sold unit in that same row. For example, in "VARZA ALBA ... KG 2,828 4,53 ...", quantity is 2.828 kg; later numbers are prices and must be ignored. Never use a barcode, row number, package count before the unit, price, VAT, or total as quantity.
4. Ignore handwritten checkmarks and leading barcodes. Preserve unfamiliar food names when they clearly belong to a valid product row; omit anything uncertain instead of guessing.
5. Return quantities in "kg", "L", or "buc": weighed KG rows use the exact weight; readable gram or milliliter package sizes may be converted to kg or L; eggs sold in packs use the pack count multiplied by the egg count only when that count is printed in the product name; BU, PA, and IM rows use the number of packages in "buc" unless the printed pack size gives a clear weight or volume.
6. Keep repeated product rows separate in the response; the app will combine matching names and units. Never invent an item or quantity.`;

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

async function hasManagerAccess(user) {
  if (user.uid === "utcmfzN2aWhshffi3J6rBAWc33s1") return true;
  if (user.uid === "mkY9lWb4iXThE0IVkU1V9JfxU3Z2") return false;

  const db = admin.firestore();
  const email = String(user.email || "").trim().toLowerCase();
  if (email) {
    const emailProfile = await db.collection("utilizatori").doc(email.replace(/[^a-z0-9]/g, "_")).get();
    const emailProfileData = emailProfile.data();
    if (String(emailProfileData?.email || "").trim().toLowerCase() === email) {
      return ["admin", "manager"].includes(String(emailProfileData?.rol || "").trim().toLowerCase());
    }
  }

  if (user.admin === true) return true;
  const uidProfile = await db.collection("utilizatori").doc(user.uid).get();
  const uidRole = String(uidProfile.data()?.rol || "").trim().toLowerCase();
  return ["admin", "manager"].includes(uidRole);
}

async function verifyManagerRequest(req) {
  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return { status: 401, error: "Autentifică-te pentru a continua." };
  try {
    const user = await admin.auth().verifyIdToken(match[1]);
    return await hasManagerAccess(user) ? { user } : { status: 403, error: "Doar un manager poate folosi această funcție." };
  } catch (err) {
    if (String(err?.code || "").startsWith("auth/")) return { status: 401, error: "Sesiunea a expirat. Intră din nou în cont." };
    throw err;
  }
}

async function enforceInvoiceScanLimit(uid) {
  const db = admin.firestore();
  const ref = db.collection("invoice_scan_limits").doc(uid);
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const maximumPerHour = 30;
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const windowStart = Number(snapshot.data()?.windowStartMs || 0);
    const count = Number(snapshot.data()?.count || 0);
    if (!snapshot.exists || now - windowStart >= windowMs) {
      transaction.set(ref, { windowStartMs: now, count: 1 });
      return;
    }
    if (count >= maximumPerHour) {
      const error = new Error("Ai atins limita temporară de scanări. Încearcă din nou peste puțin timp.");
      error.code = "resource-exhausted";
      throw error;
    }
    transaction.update(ref, { count: count + 1 });
  });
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
    maxInstances: 5,
    cors: ALLOWED_APP_ORIGINS
  },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const access = await verifyManagerRequest(req);
      if (!access.user) return res.status(access.status).json({ error: access.error });
      const { imageBase64, mimeType } = req.body || {};
      if (typeof imageBase64 !== "string" || !imageBase64) return res.status(400).json({ error: "Missing imageBase64" });
      if (imageBase64.length > 7 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(imageBase64)) {
        return res.status(413).json({ error: "Imaginea este prea mare sau nu are un format valid." });
      }
      const safeMimeType = String(mimeType || "image/jpeg").toLowerCase();
      if (!["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"].includes(safeMimeType)) {
        return res.status(415).json({ error: "Formatul imaginii nu este acceptat." });
      }
      await enforceInvoiceScanLimit(access.user.uid);
      const apiKey = GEMINI_API_KEY.value() || process.env.GEMINI_API_KEY;
      const result = await callGeminiWithRetryAndFallback(apiKey, imageBase64, safeMimeType);
      return res.status(200).json(result);
    } catch (err) {
      console.error("scanInvoice error:", err);
      const statusCode = err?.code === "resource-exhausted" ? 429 : isTransientBusyError(err) ? 503 : 500;
      return res.status(statusCode).json({ error: err?.message || "Scan failed" });
    }
  }
);

export const sendPush = onRequest(
  {
    region: "europe-west1",
    cors: ALLOWED_APP_ORIGINS,
    timeoutSeconds: 30,
    maxInstances: 5
  },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Metoda nu este acceptată." });

    try {
      const access = await verifyManagerRequest(req);
      if (!access.user) return res.status(access.status).json({ error: access.error });

      const { targetId = "cumparator", title = "Depozit Speranța", body = "Lista de cumpărături este gata.", tab = "cumparaturi" } = req.body || {};
      if (targetId !== "cumparator") return res.status(400).json({ error: "Destinatarul notificării nu este valid." });

      const safeTitle = String(title).trim().slice(0, 80) || "Depozit Speranța";
      const safeBody = String(body).trim().slice(0, 240) || "Lista de cumpărături este gata.";
      const safeTab = tab === "cumparaturi" ? tab : "cumparaturi";
      const deviceCollection = admin.firestore().collection("dispozitive_push");
      const [deviceSnapshot, managerDeviceSnapshot] = await Promise.all([
        deviceCollection.where("role", "==", "cumparator").where("uid", "==", BUYER_ACCOUNT_UID).get(),
        deviceCollection.where("role", "==", "manager").where("uid", "==", MANAGER_ACCOUNT_UID).get()
      ]);
      const managerTokens = new Set(managerDeviceSnapshot.docs
        .map((entry) => entry.data().fcmToken)
        .filter((token) => typeof token === "string" && token.length > 0));
      const tokens = [...new Set(deviceSnapshot.docs
        .map((entry) => entry.data().fcmToken)
        .filter((token) => typeof token === "string" && token.length > 0 && !managerTokens.has(token)))];

      if (!tokens.length) {
        return res.status(404).json({ error: "Niciun dispozitiv nu are notificările activate. Deschide aplicația pe telefon și apasă «Activează notificările»." });
      }

      let sentCount = 0;
      const staleTokens = new Set();
      for (let offset = 0; offset < tokens.length; offset += 500) {
        const batch = tokens.slice(offset, offset + 500);
        const result = await admin.messaging().sendEachForMulticast({
          tokens: batch,
          notification: { title: safeTitle, body: safeBody },
          data: { title: safeTitle, body: safeBody, tab: safeTab },
          android: {
            priority: "high",
            notification: { channelId: "depozit-updates", sound: "default", color: "#f97316" }
          },
          apns: { payload: { aps: { sound: "default" } } },
          webpush: {
            headers: { TTL: "86400" },
            fcmOptions: { link: "https://speranta-nine.vercel.app/?tab=cumparaturi" }
          }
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
