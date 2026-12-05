import admin from "firebase-admin";

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID || "speranta-bulboaca",
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n")
    })
  });
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { targetId = "cumparator", title = "Depozit Speranța", body = "Lista de cumpărături este gata!", tab = "cumparaturi" } = req.body || {};
    const cleanId = String(targetId).trim().toLowerCase();

    const snap = await admin.firestore().collection("dispozitive_push").doc(cleanId).get();
    const fcmToken = snap.exists ? snap.data()?.fcmToken : null;

    if (!fcmToken) {
      return res.status(404).json({ error: `Nu există niciun telefon înregistrat pentru ID-ul "${cleanId}".` });
    }

    await admin.messaging().send({
      token: fcmToken,
      notification: { title, body },
      data: { title, body, tab },
      android: {
        priority: "high",
        notification: {
          channelId: "default",
          clickAction: "OPEN_APP"
        }
      },
      webpush: {
        fcmOptions: {
          link: `/index.html?tab=${tab}`
        }
      }
    });

    return res.status(200).json({ ok: true, sentTo: cleanId });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Eroare la trimiterea push-ului." });
  }
}
