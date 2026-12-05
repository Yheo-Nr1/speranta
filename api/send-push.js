const SEND_PUSH_FUNCTION_URL = "https://europe-west1-speranta-bulboaca.cloudfunctions.net/sendPush";

export default async function handler(req, res) {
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
