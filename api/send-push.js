const SEND_PUSH_FUNCTION_URL = "https://europe-west1-speranta-bulboaca.cloudfunctions.net/sendPush";
const ALLOWED_ORIGINS = new Set([
  "https://speranta-nine.vercel.app",
  "https://speranta-bulboaca.web.app",
  "https://speranta-bulboaca.firebaseapp.com",
  "https://localhost",
  "http://localhost",
  "capacitor://localhost"
]);

export default async function handler(req, res) {
  const origin = String(req.headers.origin || "");
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authorization = String(req.headers.authorization || "");
  if (!/^Bearer\s+\S+/i.test(authorization)) {
    return res.status(401).json({ error: "Autentifică-te pentru a trimite notificări." });
  }

  try {
    const upstream = await fetch(SEND_PUSH_FUNCTION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization
      },
      body: JSON.stringify(req.body || {})
    });
    const data = await upstream.json().catch(() => ({ error: "Serviciul de notificări nu a răspuns corect." }));
    return res.status(upstream.status).json(data);
  } catch {
    return res.status(502).json({ error: "Serviciul de notificări nu este disponibil. Încearcă din nou." });
  }
}
