importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyA73dc8GmXaqCCNB80k0ZwBVsKcGOCU_Fg",
  authDomain: "speranta-bulboaca.firebaseapp.com",
  projectId: "speranta-bulboaca",
  storageBucket: "speranta-bulboaca.firebasestorage.app",
  messagingSenderId: "390792657659",
  appId: "1:390792657659:web:b65adcda9b096c9d5ece5e"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || payload.data?.title || "Depozit Speranța";
  const body = payload.notification?.body || payload.data?.body || "Lista de cumpărături este gata!";
  const tab = payload.data?.tab || "cumparaturi";

  self.registration.showNotification(title, {
    body,
    icon: "/images/speranta-logo.jpg",
    badge: "/images/speranta-logo.jpg",
    data: { url: `/index.html?tab=${tab}` }
  });
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || "/index.html?tab=cumparaturi";

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ("focus" in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
