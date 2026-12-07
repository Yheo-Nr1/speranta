const ALLOWED_ORIGINS = new Set([
  "https://depozit-speranta.teo-speranta-push.workers.dev",
  "https://speranta-nine.vercel.app",
  "https://speranta-bulboaca.web.app",
  "https://speranta-bulboaca.firebaseapp.com",
  "https://localhost",
  "http://localhost",
  "capacitor://localhost"
]);

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const FCM_CHANNEL_ID = "depozit-updates";
const MAX_DEVICE_TOKENS = 45;
const MAX_MANAGER_TOKENS = 500;

let cachedAccessToken = "";
let cachedAccessTokenExpiry = 0;
let cachedServiceAccountEmail = "";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function responseHeaders(origin) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  if (ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    headers.set("Access-Control-Max-Age", "86400");
  }
  return headers;
}

function jsonResponse(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: responseHeaders(origin)
  });
}

function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToBytes(pem) {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function createServiceAccountAssertion(serviceAccount) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = encodeBase64Url(new TextEncoder().encode(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: FCM_SCOPE,
    aud: "https://oauth2.googleapis.com/token",
    iat: issuedAt,
    exp: issuedAt + 3600
  })));
  const signingInput = `${header}.${claims}`;
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToBytes(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`;
}

async function getGoogleAccessToken(env) {
  let serviceAccount;
  try {
    serviceAccount = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON || "");
  } catch {
    throw new Error("service_account_json_invalid");
  }
  if (!serviceAccount?.client_email || !serviceAccount?.private_key) {
    throw new Error("service_account_fields_missing");
  }

  const now = Date.now();
  if (
    cachedAccessToken &&
    cachedServiceAccountEmail === serviceAccount.client_email &&
    now < cachedAccessTokenExpiry - 60_000
  ) {
    return cachedAccessToken;
  }

  const assertion = await createServiceAccountAssertion(serviceAccount);
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const tokenData = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || typeof tokenData.access_token !== "string") {
    console.error("Google OAuth token request failed:", tokenResponse.status);
    throw new Error("google_oauth_failed");
  }

  cachedAccessToken = tokenData.access_token;
  cachedAccessTokenExpiry = now + Number(tokenData.expires_in || 3600) * 1000;
  cachedServiceAccountEmail = serviceAccount.client_email;
  return cachedAccessToken;
}

async function verifyManagerIdToken(idToken, env) {
  if (!env.FIREBASE_WEB_API_KEY || !env.FIREBASE_PROJECT_ID || !env.MANAGER_UID) {
    throw new Error("firebase_worker_config_missing");
  }
  const endpoint = new URL("https://identitytoolkit.googleapis.com/v1/accounts:lookup");
  endpoint.searchParams.set("key", env.FIREBASE_WEB_API_KEY);
  const result = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      // The app origin is allow-listed above. The Firebase API key is public;
      // the Firebase ID token is what authenticates the user.
      Referer: "https://speranta-bulboaca.web.app/"
    },
    body: JSON.stringify({ idToken })
  });
  const data = await result.json().catch(() => ({}));
  if (!result.ok || !Array.isArray(data.users) || !data.users[0]?.localId) {
    throw new HttpError(401, "Sesiunea a expirat. Intră din nou în cont.");
  }
  if (data.users[0].localId !== env.MANAGER_UID) {
    throw new HttpError(403, "Doar managerul poate trimite notificări.");
  }
}

async function queryDeviceTokens(projectId, idToken, role, uid, limit) {
  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery`;
  const result = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "dispozitive_push" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: "role" },
                  op: "EQUAL",
                  value: { stringValue: role }
                }
              },
              {
                fieldFilter: {
                  field: { fieldPath: "uid" },
                  op: "EQUAL",
                  value: { stringValue: uid }
                }
              }
            ]
          }
        },
        select: { fields: [{ fieldPath: "fcmToken" }] },
        limit
      }
    })
  });
  if (!result.ok) {
    console.error("Firestore token query failed:", result.status);
    throw new Error("firestore_query_failed");
  }
  const rows = await result.json().catch(() => []);
  return rows
    .map((row) => {
      const name = row?.document?.name || "";
      const documentId = name.split("/").pop();
      const token = row?.document?.fields?.fcmToken?.stringValue;
      return /^(?:manager|cumparator)_[A-Za-z0-9_-]{8,100}$/.test(documentId)
        ? { documentId, token }
        : null;
    })
    .filter(Boolean);
}

async function getBuyerTokens(projectId, idToken, env) {
  if (!env.BUYER_UID || !env.MANAGER_UID) throw new Error("push_target_uids_missing");
  const [buyerTokens, managerTokens] = await Promise.all([
    queryDeviceTokens(projectId, idToken, "cumparator", env.BUYER_UID, MAX_DEVICE_TOKENS),
    queryDeviceTokens(projectId, idToken, "manager", env.MANAGER_UID, MAX_MANAGER_TOKENS)
  ]);
  const managerTokenSet = new Set(managerTokens.map(({ token }) => token));
  const buyerTokenMap = new Map();
  for (const record of buyerTokens) {
    if (managerTokenSet.has(record.token)) continue;
    const existing = buyerTokenMap.get(record.token) || { token: record.token, documentIds: [] };
    existing.documentIds.push(record.documentId);
    buyerTokenMap.set(record.token, existing);
  }
  return [...buyerTokenMap.values()];
}

async function deleteBuyerDeviceToken(projectId, idToken, documentId) {
  if (!/^cumparator_[A-Za-z0-9_-]{8,100}$/.test(documentId)) return false;
  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/dispozitive_push/${encodeURIComponent(documentId)}`;
  const result = await fetch(endpoint, { method: "DELETE", headers: { Authorization: `Bearer ${idToken}` } });
  if (result.ok || result.status === 404) return true;
  console.error("Firestore stale buyer token cleanup failed:", result.status);
  return false;
}

async function sendFcmMessage(projectId, accessToken, token, title, body, tab) {
  const result = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=utf-8"
    },
    body: JSON.stringify({
      message: {
        token,
        notification: { title, body },
        data: { title, body, tab },
        android: {
          priority: "HIGH",
          notification: { channelId: FCM_CHANNEL_ID, sound: "default", color: "#f97316" }
        },
        apns: { payload: { aps: { sound: "default" } } },
        webpush: {
          headers: { TTL: "86400" },
          fcmOptions: { link: "https://speranta-nine.vercel.app/?tab=cumparaturi" }
        }
      }
    })
  });
  if (result.ok) return { ok: true };
  const data = await result.json().catch(() => ({}));
  const code = data?.error?.details?.find((detail) => detail?.errorCode)?.errorCode || data?.error?.status || result.status;
  console.error("FCM send failed:", code, result.status);
  return { ok: false, code, status: result.status };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: "Origin not allowed" }, 403, "");
    }

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: responseHeaders(origin) });

    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return jsonResponse({ ok: true, service: "push" }, 200, origin);
    }
    if (pathname !== "/send-push") return env.ASSETS.fetch(request);
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405, origin);
    }

    try {
      const authorization = request.headers.get("Authorization") || "";
      const bearer = authorization.match(/^Bearer\s+(\S+)$/i);
      if (!bearer) throw new HttpError(401, "Autentifică-te pentru a trimite notificări.");
      await verifyManagerIdToken(bearer[1], env);

      const input = await request.json().catch(() => null);
      if (!input || typeof input !== "object") throw new HttpError(400, "Cererea nu este validă.");
      const targetId = String(input.targetId || "cumparator").trim().toLowerCase();
      if (targetId !== "cumparator") throw new HttpError(400, "Destinatarul notificării nu este valid.");

      const title = String(input.title || "Depozit Speranța").trim().slice(0, 80) || "Depozit Speranța";
      const body = String(input.body || "Lista de cumpărături este gata.").trim().slice(0, 240) || "Lista de cumpărături este gata.";
      const tab = input.tab === "cumparaturi" ? "cumparaturi" : "cumparaturi";
      const tokens = await getBuyerTokens(env.FIREBASE_PROJECT_ID, bearer[1], env);
      if (!tokens.length) {
        throw new HttpError(404, "Niciun dispozitiv cumpărător nu are notificările activate.");
      }

      const accessToken = await getGoogleAccessToken(env);
      const results = await Promise.all(tokens.map((target) =>
        sendFcmMessage(env.FIREBASE_PROJECT_ID, accessToken, target.token, title, body, tab)
      ));
      const staleEntries = results
        .map((result, index) => ({ result, target: tokens[index] }))
        .filter(({ result }) => !result.ok && result.code === "UNREGISTERED");
      if (staleEntries.length) {
        await Promise.all(staleEntries.flatMap(({ target }) =>
          target.documentIds.map((documentId) =>
            deleteBuyerDeviceToken(env.FIREBASE_PROJECT_ID, bearer[1], documentId)
          )
        ));
      }
      const sentCount = results.filter((result) => result.ok).length;
      if (!sentCount) {
        if (staleEntries.length) {
          throw new HttpError(410, "Tokenul de notificări de pe telefonul cumpărătorului a expirat și a fost eliminat. Închide și redeschide aplicația pe telefonul lui Vlad, apoi încearcă din nou.");
        }
        throw new HttpError(502, "Firebase nu a putut trimite notificarea către niciun dispozitiv.");
      }

      return jsonResponse({ ok: true, sentCount }, 200, origin);
    } catch (error) {
      if (error instanceof HttpError) return jsonResponse({ error: error.message }, error.status, origin);
      console.error("Push worker error:", String(error?.message || "unknown"));
      return jsonResponse({ error: "Serviciul de notificări nu a putut trimite mesajul." }, 500, origin);
    }
  }
};
