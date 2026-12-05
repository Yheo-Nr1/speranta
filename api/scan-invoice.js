const SCAN_INVOICE_FUNCTION_URL = "https://europe-west1-speranta-bulboaca.cloudfunctions.net/scanInvoice";

export const config = {
  api: { bodyParser: { sizeLimit: "8mb" } }
};

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authorization = String(req.headers.authorization || "");
  if (!/^Bearer\s+\S+/i.test(authorization)) {
    return res.status(401).json({ error: "Autentifică-te pentru a scana factura." });
  }

  try {
    const upstream = await fetch(SCAN_INVOICE_FUNCTION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization
      },
      body: JSON.stringify(req.body || {})
    });
    const data = await upstream.json().catch(() => ({ error: "Serviciul de scanare nu a răspuns corect." }));
    return res.status(upstream.status).json(data);
  } catch {
    return res.status(502).json({ error: "Serviciul de scanare nu este disponibil. Încearcă din nou." });
  }
}
