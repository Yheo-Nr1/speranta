import { auth, db, messaging, getToken } from "./firebase-config.js";
import {
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  Timestamp,
  writeBatch,
  runTransaction
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import {
  parseMetroInvoiceText,
  mergeDuplicateInvoiceItems,
  mergeOcrPasses
} from "./invoice-parser.js";

const IS_NATIVE_APP = Boolean(window.Capacitor?.isNativePlatform?.());
const FIREBASE_FUNCTIONS_ORIGIN = "https://europe-west1-speranta-bulboaca.cloudfunctions.net";
const VISION_INVOICE_ENDPOINT = IS_NATIVE_APP
  ? `${FIREBASE_FUNCTIONS_ORIGIN}/scanInvoice`
  : "/api/scan-invoice";
const PUSH_API_ENDPOINT = "https://depozit-speranta.teo-speranta-push.workers.dev/send-push";
const FCM_VAPID_KEY = "BP2Sb7O6rUsfaH70q7bgcNy5xhvZfW4wKFCKoDvbEAYdeAu7cW-HclobZjrSO0j5HNniZSvPfL_0WSA88cv6Rg8";
const NATIVE_PUSH = window.capacitorPushNotifications?.PushNotifications;

// --- STARE GLOBALĂ ---
const FIXED_ACCOUNT_ROLES = Object.freeze({
  manager: Object.freeze({ uid: "utcmfzN2aWhshffi3J6rBAWc33s1", email: "vero@speranta", profileId: "vero_speranta" }),
  buyer: Object.freeze({ uid: "mkY9lWb4iXThE0IVkU1V9JfxU3Z2", email: "vlad@speranta", profileId: "vlad_speranta" })
});

function fixedRoleForProfile(profile = {}) {
  const id = String(profile.id || "");
  const uid = String(profile.uid || "");
  const email = String(profile.email || "").trim().toLowerCase();
  if (id === FIXED_ACCOUNT_ROLES.manager.uid || uid === FIXED_ACCOUNT_ROLES.manager.uid ||
      id === FIXED_ACCOUNT_ROLES.manager.profileId || email === FIXED_ACCOUNT_ROLES.manager.email) return "manager";
  if (id === FIXED_ACCOUNT_ROLES.buyer.uid || uid === FIXED_ACCOUNT_ROLES.buyer.uid ||
      id === FIXED_ACCOUNT_ROLES.buyer.profileId || email === FIXED_ACCOUNT_ROLES.buyer.email) return "cumparaturi";
  return null;
}

let isAdmin = false;
let currentUserName = "Utilizator";
let allProvizii = [];
let shoppingItems = [];
let pantryCategory = "Toate produsele";
let selectedMenuWeek = 0;
let selectedMenuDayOffset = 0;
let isEditingMenuDay = false;
let unsubProvizii = null;
let unsubShopping = null;
let unsubUsageHistory = null;
let unsubMenuSettings = null;
let unsubUsersList = null;
let invoicePreviewUrl = null;
let sharedOcrWorker = null;
let realtimeListenerState = { pantry: false, shopping: false, usage: false };

window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];

// --- MENIU IMPLICIT PE 10 ZILE (40 PORȚII) ---
const DEFAULT_MENU_10_DAYS = [
  {
    dayNum: 1,
    meal: "Supă de pui cu fidea și crupe de orez, Ceai negru, Biscuiți",
    items: [
      { name: "Carne de pui / pulpe de pui", qty40: 3.6, unit: "kg" },
      { name: "Fidea / paste", qty40: 1.6, unit: "kg" },
      { name: "Orez", qty40: 0.4, unit: "kg" },
      { name: "Cartofi", qty40: 4.4, unit: "kg" },
      { name: "Ceapă", qty40: 0.4, unit: "kg" },
      { name: "Morcov", qty40: 0.4, unit: "kg" },
      { name: "Ardei dulci", qty40: 0.4, unit: "kg" },
      { name: "Roșii / pastă tomate", qty40: 0.4, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.24, unit: "L" },
      { name: "Verdețuri / leuștean", qty40: 0.2, unit: "kg" },
      { name: "Ceai negru", qty40: 10, unit: "buc" },
      { name: "Zahăr", qty40: 0.2, unit: "kg" },
      { name: "Biscuiți", qty40: 2, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 2,
    meal: "Pilaf cu carne de vită sau porc, Salată de varză, Ceai, Fructe",
    items: [
      { name: "Carne de porc / vită", qty40: 3, unit: "kg" },
      { name: "Orez", qty40: 3.6, unit: "kg" },
      { name: "Ceapă", qty40: 0.6, unit: "kg" },
      { name: "Morcov", qty40: 0.6, unit: "kg" },
      { name: "Varză albă", qty40: 4, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.3, unit: "L" },
      { name: "Ceai / cacao", qty40: 10, unit: "buc" },
      { name: "Fructe / mere", qty40: 4, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 3,
    meal: "Borș de legume cu cartofi și orez, Chiftele la cuptor, Compot",
    items: [
      { name: "Cartofi", qty40: 6, unit: "kg" },
      { name: "Orez", qty40: 0.5, unit: "kg" },
      { name: "Carne tocată (pui/porc)", qty40: 3.2, unit: "kg" },
      { name: "Ceapă", qty40: 0.8, unit: "kg" },
      { name: "Morcov", qty40: 0.8, unit: "kg" },
      { name: "Sfeclă / roșii / borș acru", qty40: 2.5, unit: "L" },
      { name: "Ouă", qty40: 12, unit: "buc" },
      { name: "Ulei de floarea-soarelui", qty40: 0.35, unit: "L" },
      { name: "Fructe uscate / compot", qty40: 3, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 4,
    meal: "Mămăliguță cu tocăniță de pui și smântână, Ceai, Covrigei",
    items: [
      { name: "Mălai", qty40: 3.5, unit: "kg" },
      { name: "Carne de pui", qty40: 3.6, unit: "kg" },
      { name: "Smântână", qty40: 1.5, unit: "kg" },
      { name: "Ceapă", qty40: 0.6, unit: "kg" },
      { name: "Ardei / roșii", qty40: 1, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.25, unit: "L" },
      { name: "Ceai", qty40: 10, unit: "buc" },
      { name: "Covrigei / biscuiți", qty40: 2, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 5,
    meal: "Supă cremă de legume cu crutoane, Paste cu sos de roșii și cașcaval, Fructe",
    items: [
      { name: "Paste", qty40: 3.6, unit: "kg" },
      { name: "Cartofi / dovlecei / morcov", qty40: 5, unit: "kg" },
      { name: "Roșii / pastă tomate", qty40: 1.5, unit: "kg" },
      { name: "Cașcaval / brânză", qty40: 1.2, unit: "kg" },
      { name: "Pâine / crutoane", qty40: 2.5, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.3, unit: "L" },
      { name: "Fructe / banane", qty40: 4.5, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 6,
    meal: "Ciorbă de perișoare, Piure de cartofi, Salată de castraveți, Ceai",
    items: [
      { name: "Cartofi", qty40: 8, unit: "kg" },
      { name: "Carne tocată perișoare", qty40: 3.2, unit: "kg" },
      { name: "Lapte / unt", qty40: 1.2, unit: "L" },
      { name: "Castraveți", qty40: 3, unit: "kg" },
      { name: "Ceapă & morcov", qty40: 1.2, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.3, unit: "L" },
      { name: "Ceai", qty40: 10, unit: "buc" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 7,
    meal: "Tocăniță de cartofi cu carne, Murături de casă, Fructe, Biscuiți",
    items: [
      { name: "Cartofi", qty40: 7.5, unit: "kg" },
      { name: "Carne de porc / pui", qty40: 3.2, unit: "kg" },
      { name: "Ceapă & morcov", qty40: 1.2, unit: "kg" },
      { name: "Pastă tomate", qty40: 0.6, unit: "kg" },
      { name: "Murături / gogonele", qty40: 2.5, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.3, unit: "L" },
      { name: "Fructe", qty40: 4, unit: "kg" },
      { name: "Biscuiți", qty40: 2, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 8,
    meal: "Supă de legume cu găluște de griș, Orez cu legume și pui, Ceai",
    items: [
      { name: "Orez", qty40: 3.2, unit: "kg" },
      { name: "Carne de pui", qty40: 3.2, unit: "kg" },
      { name: "Griș", qty40: 0.6, unit: "kg" },
      { name: "Ouă", qty40: 8, unit: "buc" },
      { name: "Legume mix (mazăre, morcov, ardei)", qty40: 3.5, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.3, unit: "L" },
      { name: "Ceai", qty40: 10, unit: "buc" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 9,
    meal: "Borș cu fasole / cartofi, Budincă de paste cu brânză, Fructe",
    items: [
      { name: "Paste", qty40: 3.4, unit: "kg" },
      { name: "Brânză de vaci", qty40: 2.2, unit: "kg" },
      { name: "Ouă", qty40: 12, unit: "buc" },
      { name: "Smântână / zahăr", qty40: 1.2, unit: "kg" },
      { name: "Cartofi & legume ciorbă", qty40: 4.5, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.25, unit: "L" },
      { name: "Fructe", qty40: 4, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  },
  {
    dayNum: 10,
    meal: "Preparat cald cu carne și legume, Ceai negru, Fructe proaspete",
    items: [
      { name: "Carne de porc", qty40: 3, unit: "kg" },
      { name: "Cartofi", qty40: 15, unit: "kg" },
      { name: "Ceapă", qty40: 1, unit: "kg" },
      { name: "Morcov", qty40: 1, unit: "kg" },
      { name: "Ardei dulci", qty40: 0.4, unit: "kg" },
      { name: "Conopidă / dovlecei / fasole verde", qty40: 2.5, unit: "kg" },
      { name: "Roșii / pastă tomate", qty40: 0.72, unit: "kg" },
      { name: "Ulei de floarea-soarelui", qty40: 0.6, unit: "L" },
      { name: "Castraveți (proaspeți / murați)", qty40: 3, unit: "kg" },
      { name: "Ceai / cacao / praf de copt", qty40: 10, unit: "buc" },
      { name: "Zahăr", qty40: 0.5, unit: "kg" },
      { name: "Fructe / fructe uscate", qty40: 6, unit: "kg" },
      { name: "Sare", qty40: 0.1, unit: "kg" }
    ]
  }
];

let menu10DaysConfig = {
  refDate: "2026-11-23",
  refDay: 5,
  days: DEFAULT_MENU_10_DAYS.map((d) => ({ ...d, items: d.items.map((i) => ({ ...i })) }))
};

const FOOD_PHOTOS = {
  rosii: "https://images.unsplash.com/photo-1546094096-0df4bcaaa337?auto=format&fit=crop&w=180&q=80",
  lapte: "https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&w=180&q=80",
  cartofi: "https://images.unsplash.com/photo-1518977676601-b53f82aba655?auto=format&fit=crop&w=180&q=80",
  orez: "https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=180&q=80",
  morcovi: "https://images.unsplash.com/photo-1447175008436-054170c2e979?auto=format&fit=crop&w=180&q=80",
  oua: "https://images.unsplash.com/photo-1518569656558-1f25e69d93d7?auto=format&fit=crop&w=180&q=80"
};

const FALLBACK_FOOD_SVG =
  "data:image/svg+xml;charset=UTF-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" rx="16" fill="#253228"/><circle cx="40" cy="44" r="22" fill="#d2a45c"/><path d="m40 24-8-9 10 3 8-6-3 13" fill="#76a36c"/></svg>'
  );

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeFoodKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function getFriendlyFirebaseError(err, fallback = "A apărut o eroare neașteptată.") {
  const code = err?.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return "Emailul sau parola sunt incorecte.";
  }
  if (code === "auth/too-many-requests") {
    return "Prea multe încercări. Așteaptă câteva minute înainte să reîncerci.";
  }
  if (code === "auth/network-request-failed") {
    return "Conexiune slabă la internet. Verifică rețeaua și încearcă din nou.";
  }
  if (code === "permission-denied") {
    return "Nu ai permisiuni suficiente pentru această operațiune.";
  }
  if (code === "unavailable") {
    return "Serviciul este temporar indisponibil. Datele vor fi sincronizate automat.";
  }
  return err?.message || fallback;
}

function parseQuantity(value) {
  const normalized = String(value ?? "").trim().replace(/\s/g, "").replace(",", ".");
  return normalized ? Number(normalized) : NaN;
}

function getFoodPhoto(name) {
  const n = normalizeFoodKey(name);
  if (n.includes("rosi")) return FOOD_PHOTOS.rosii;
  if (n.includes("lapte")) return FOOD_PHOTOS.lapte;
  if (n.includes("cartof")) return FOOD_PHOTOS.cartofi;
  if (n.includes("orez")) return FOOD_PHOTOS.orez;
  if (n.includes("morcov")) return FOOD_PHOTOS.morcovi;
  if (n.includes("ou")) return FOOD_PHOTOS.oua;
  return FALLBACK_FOOD_SVG;
}

function guessCategory(name) {
  const n = normalizeFoodKey(name);
  if (
    n.includes("lapte") ||
    n.includes("ou") ||
    n.includes("smant") ||
    n.includes("branz") ||
    n.includes("cascaval") ||
    n.includes("unt") ||
    n.includes("iaurt") ||
    n.includes("chefir")
  ) {
    return "Lactate & ouă";
  }
  if (
    n.includes("orez") ||
    n.includes("paste") ||
    n.includes("fidea") ||
    n.includes("malai") ||
    n.includes("crupe") ||
    n.includes("bulgur") ||
    n.includes("faina") ||
    n.includes("gris") ||
    n.includes("fasole") ||
    n.includes("naut") ||
    n.includes("hrisca") ||
    n.includes("pesmet") ||
    n.includes("zahar") ||
    n.includes("praf de copt") ||
    n.includes("ceai") ||
    n.includes("cacao")
  ) {
    return "Cereale & paste";
  }
  if (
    n.includes("carne") ||
    n.includes("pui") ||
    n.includes("porc") ||
    n.includes("pulpa") ||
    n.includes("vita") ||
    n.includes("peste") ||
    n.includes("conserv") ||
    n.includes("murat")
  ) {
    return "Carne & conserve";
  }
  return "Legume & fructe";
}

function getEntryDate(item) {
  if (!item?.data_intrare) return new Date();
  if (typeof item.data_intrare.toDate === "function") return item.data_intrare.toDate();
  if (item.data_intrare instanceof Date) return item.data_intrare;
  const parsed = new Date(item.data_intrare);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function updateKnownProductsDatalist() {
  const dl = document.getElementById("known-products-datalist");
  if (!dl) return;
  const uniqueNames = new Set();
  allProvizii.forEach((p) => {
    if (p.nume) uniqueNames.add(String(p.nume).trim());
  });
  menu10DaysConfig.days.forEach((d) => {
    (d.items || []).forEach((it) => {
      if (it.name) uniqueNames.add(String(it.name).trim());
    });
  });
  dl.innerHTML = Array.from(uniqueNames)
    .sort((a, b) => a.localeCompare(b, "ro"))
    .map((name) => `<option value="${escapeHtml(name)}"></option>`)
    .join("");
}

// --- NOTIFICĂRI PUSH PE BAZĂ DE ID (MANAGER -> CUMPARATOR) ---
let nativePushListenersReady = false;
let nativeRegistrationPending = null;
let pushTokenReadyForKey = null;
let pushRegistrationForCurrentUser = null;

async function persistPushTokenForRole(role, token, expectedUid = auth.currentUser?.uid) {
  const user = auth.currentUser;
  if (!user || user.uid !== expectedUid || !token || !["manager", "cumparator"].includes(role)) return false;
  const fixedRole = user.uid === FIXED_ACCOUNT_ROLES.manager.uid
    ? "manager"
    : user.uid === FIXED_ACCOUNT_ROLES.buyer.uid
      ? "cumparator"
      : null;
  if (fixedRole && role !== fixedRole) return false;

  let installationId;
  const installationKey = `depozit_speranta_push_installation_${user.uid}_${role}`;
  try {
    installationId = localStorage.getItem(installationKey);
    if (!installationId) {
      installationId = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(installationKey, installationId);
    }
  } catch {
    installationId = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  if (auth.currentUser?.uid !== expectedUid) return false;
  await setDoc(
    doc(db, "dispozitive_push", `${role}_${installationId}`),
    { role, uid: expectedUid, fcmToken: token, actualizat_la: Timestamp.now() },
    { merge: true }
  );
  if (auth.currentUser?.uid !== expectedUid) return false;
  pushTokenReadyForKey = `${expectedUid}:${role}`;
  return true;
}

function finishNativeRegistration(request, registered) {
  if (!request || nativeRegistrationPending !== request) return;
  nativeRegistrationPending = null;
  clearTimeout(request.timeoutId);
  request.resolve(Boolean(registered));
}

function cancelPendingNativeRegistration() {
  if (nativeRegistrationPending) finishNativeRegistration(nativeRegistrationPending, false);
}

async function ensureNativePushListeners() {
  if (!NATIVE_PUSH) return false;
  if (nativePushListenersReady) return true;

  await NATIVE_PUSH.addListener("registration", async ({ value }) => {
    const request = nativeRegistrationPending;
    if (!request) return;
    let registered = false;
    try {
      if (auth.currentUser?.uid === request.uid) {
        registered = await persistPushTokenForRole(request.role, value, request.uid);
      }
    } catch (err) {
      console.warn("Tokenul push nu a putut fi salvat:", err);
    }
    finishNativeRegistration(request, registered);
  });
  await NATIVE_PUSH.addListener("registrationError", (error) => {
    console.warn("Înregistrarea push native a eșuat:", error);
    finishNativeRegistration(nativeRegistrationPending, false);
  });
  await NATIVE_PUSH.addListener("pushNotificationReceived", (notification) => {
    const title = notification?.title || "Depozit Speranța";
    const body = notification?.body || "Ai o actualizare în lista de cumpărături.";
    if (typeof window.showNotice === "function") window.showNotice(`${title}: ${body}`, "success");
  });
  await NATIVE_PUSH.addListener("pushNotificationActionPerformed", ({ notification }) => {
    const tab = notification?.data?.tab === "cumparaturi" ? "cumparaturi" : "cumparaturi";
    if (auth.currentUser && typeof window.switchTab === "function") window.switchTab(tab);
  });

  try {
    await NATIVE_PUSH.createChannel({
      id: "depozit-updates",
      name: "Actualizări Depozit",
      description: "Actualizări despre lista de cumpărături",
      importance: 4,
      visibility: 0,
      sound: "default",
      vibration: true
    });
  } catch (err) {
    // iOS does not use Android notification channels.
    console.debug("Canalul Android de notificări nu a fost creat:", err);
  }

  nativePushListenersReady = true;
  return true;
}

async function registerDeviceTokenForId(role, { askPermission = false } = {}) {
  try {
    const user = auth.currentUser;
    if (!user) return false;

    if (IS_NATIVE_APP) {
      if (!NATIVE_PUSH) return false;
      let permission = await NATIVE_PUSH.checkPermissions();
      if (permission.receive !== "granted" && askPermission) {
        permission = await NATIVE_PUSH.requestPermissions();
      }
      if (permission.receive !== "granted") return false;
      if (!await ensureNativePushListeners()) return false;
      if (auth.currentUser?.uid !== user.uid) return false;

      if (nativeRegistrationPending?.uid === user.uid && nativeRegistrationPending?.role === role) {
        return await nativeRegistrationPending.promise;
      }
      cancelPendingNativeRegistration();

      let resolveTokenSaved;
      const tokenSaved = new Promise((resolve) => { resolveTokenSaved = resolve; });
      const request = { uid: user.uid, role, resolve: resolveTokenSaved, promise: tokenSaved, timeoutId: null };
      request.timeoutId = setTimeout(() => finishNativeRegistration(request, false), 15000);
      nativeRegistrationPending = request;
      try {
        await NATIVE_PUSH.register();
      } catch (err) {
        cancelPendingNativeRegistration();
        throw err;
      }
      return await tokenSaved;
    }

    if (!("Notification" in window) || !("serviceWorker" in navigator) || !messaging) return false;
    if (!FCM_VAPID_KEY || Notification.permission !== "granted") return false;
    const swReg = await navigator.serviceWorker.register("/sw.js");
    const token = await getToken(messaging, { vapidKey: FCM_VAPID_KEY, serviceWorkerRegistration: swReg });
    return await persistPushTokenForRole(role, token, user.uid);
  } catch (err) {
    console.warn("Nu s-a putut înregistra token-ul FCM:", err);
    cancelPendingNativeRegistration();
    return false;
  }
}

function registerCurrentDeviceForRole(role, options = {}) {
  const user = auth.currentUser;
  if (!user) return Promise.resolve(false);
  const registration = { uid: user.uid, role, promise: null };
  registration.promise = registerDeviceTokenForId(role, options).finally(() => {
    if (pushRegistrationForCurrentUser === registration) pushRegistrationForCurrentUser = null;
  });
  pushRegistrationForCurrentUser = registration;
  return registration.promise;
}

async function updatePushOptInCard() {
  const card = document.getElementById("push-opt-in-card");
  if (!card) return;
  if (!auth.currentUser) {
    card.classList.add("hidden");
    return;
  }

  let permission = "unsupported";
  try {
    if (IS_NATIVE_APP && NATIVE_PUSH) {
      const result = await NATIVE_PUSH.checkPermissions();
      permission = result?.receive || "prompt";
    } else if ("Notification" in window) {
      permission = Notification.permission;
    }
  } catch {
    permission = "prompt";
  }

  const currentRole = isAdmin ? "manager" : "cumparator";
  const tokenRegistered = pushTokenReadyForKey === `${auth.currentUser.uid}:${currentRole}`;
  card.classList.toggle("hidden", permission === "granted" && tokenRegistered);
  const copy = document.getElementById("push-opt-in-copy");
  if (!copy) return;
  if (permission === "granted" && !tokenRegistered) {
    copy.textContent = "Permisiunea este activă, dar telefonul nu s-a conectat încă la server. Apasă butonul pentru a încerca din nou.";
  } else if (permission === "denied") {
    copy.textContent = "Permisiunea este blocată. Activează notificările pentru Depozit Speranța din setările telefonului sau ale browserului.";
  } else if (permission === "unsupported") {
    copy.textContent = "Acest dispozitiv sau browser nu acceptă notificări push.";
  } else {
    copy.textContent = "Activează notificările ca să vezi când lista de cumpărături este actualizată.";
  }
}

window.enablePushNotifications = async () => {
  if (!auth.currentUser) {
    return window.showNotice("Intră în cont cu utilizatorul tău pentru a activa notificările.", "error");
  }

  if (IS_NATIVE_APP) {
    if (!NATIVE_PUSH) {
      console.error("Native push plugin is not available in this app build.");
      return window.showNotice("Componenta de notificări lipsește din această versiune. Instalează ultima actualizare a aplicației și încearcă din nou.", "error");
    }
    const registered = await registerCurrentDeviceForRole(isAdmin ? "manager" : "cumparator", { askPermission: true });
    if (registered) {
      window.showNotice("Notificările sunt activate pe acest dispozitiv.", "success");
    } else {
      let permission = "unknown";
      try { permission = (await NATIVE_PUSH.checkPermissions())?.receive || permission; } catch (err) { console.warn("Starea permisiunii push nu poate fi citită:", err); }
      const message = permission === "denied"
        ? "Permisiunea este blocată. Activează notificările pentru Depozit Speranța din setările telefonului."
        : permission === "prompt"
          ? "Android nu a acordat permisiunea. Apasă din nou butonul; dacă nu apare fereastra, repornește aplicația și încearcă iar."
          : "Nu s-a putut înregistra telefonul pentru notificări. Verifică conexiunea și încearcă din nou.";
      window.showNotice(message, "error");
    }
    await updatePushOptInCard();
    return;
  }

  if (!("Notification" in window) || !("serviceWorker" in navigator)) {
    return window.showNotice("Acest browser nu acceptă notificări push.", "error");
  }
  if (!messaging) {
    return window.showNotice("Notificările nu sunt disponibile în acest browser. Actualizează-l sau încearcă din nou mai târziu.", "error");
  }
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isInstalled = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isIos && !isInstalled) {
    return window.showNotice("Pe iPhone, adaugă aplicația pe ecranul principal, apoi activează notificările de acolo.", "error");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    await updatePushOptInCard();
    return window.showNotice("Notificările sunt dezactivate. Le poți permite din setările browserului.", "error");
  }

  const registered = await registerCurrentDeviceForRole(isAdmin ? "manager" : "cumparator");
  if (registered) window.showNotice("Notificările sunt activate pe acest dispozitiv.", "success");
  else window.showNotice("Nu s-a putut înregistra dispozitivul. Verifică conexiunea și încearcă din nou.", "error");
  await updatePushOptInCard();
};

document.querySelectorAll(".enable-push-btn").forEach((button) => {
  button.addEventListener("click", window.enablePushNotifications);
});

window.trimiteNotificareListaGata = async (targetId = "cumparator") => {
  const remaining = shoppingItems.filter((s) => !s.cumparat && !s.taiat);
  if (!remaining.length) {
    return window.showNotice("Nu ai produse active pe lista de cumpărături.", "error");
  }

  const btn = document.getElementById("send-shopping-alert-btn");
  if (btn) btn.disabled = true;

  try {
    if (!auth.currentUser) throw new Error("Autentifică-te din nou pentru a trimite notificarea.");
    const senderUid = auth.currentUser.uid;
    if (senderUid === FIXED_ACCOUNT_ROLES.manager.uid) {
      const registration = pushRegistrationForCurrentUser;
      if (registration?.uid === senderUid && registration.role === "manager") {
        await registration.promise;
      }
      if (auth.currentUser?.uid !== senderUid) throw new Error("Sesiunea s-a schimbat. Intră din nou în cont.");
    }
    const idToken = await auth.currentUser.getIdToken();
    const resp = await fetch(PUSH_API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({
        targetId: String(targetId).toLowerCase(),
        title: "Depozit Speranța",
        body: `Lista este gata: ${remaining.length} produse au rămas de cumpărat.`,
        tab: "cumparaturi"
      })
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || "Serverul de notificări nu a răspuns.");
    }
    window.showNotice("Notificarea a fost trimisă pe dispozitivele cumpărătorilor cu notificările activate.", "success");
  } catch (err) {
    const isNetworkFailure = err instanceof TypeError && /fetch/i.test(String(err.message || ""));
    console.error("Nu s-a putut contacta serverul de notificări:", err);
    window.showNotice(
      isNetworkFailure
        ? "Aplicația nu a putut deschide conexiunea către serverul de notificări. Verifică dacă ai ultima versiune a aplicației și încearcă din nou."
        : getFriendlyFirebaseError(err, "Eroare la trimiterea notificării."),
      "error"
    );
  } finally {
    if (btn) btn.disabled = false;
  }
};

// --- INDICATOR CONEXIUNE ONLINE / OFFLINE ---
function updateConnectionStatus() {
  const dot = document.getElementById("connection-dot");
  const text = document.getElementById("connection-text");
  if (!dot || !text) return;
  const needed = isAdmin ? ["pantry", "shopping", "usage"] : ["shopping"];
  const synced = navigator.onLine && needed.every((source) => realtimeListenerState[source]);
  if (!navigator.onLine) {
    dot.className = "h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400";
    text.textContent = "Mod offline · se sincronizează la reconectare";
  } else if (synced) {
    dot.className = "h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400";
    text.textContent = "Sincronizat în timp real";
  } else {
    dot.className = "h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400";
    text.textContent = "Se conectează la baza de date…";
  }
}

function markRealtimeListener(source, connected) {
  realtimeListenerState[source] = Boolean(connected);
  updateConnectionStatus();
}

window.addEventListener("online", updateConnectionStatus);
window.addEventListener("offline", updateConnectionStatus);
updateConnectionStatus();

// --- TOAST ---
window.showNotice = (msg, type = "info") => {
  const el = document.getElementById("app-toast");
  if (!el) return;
  el.textContent = String(msg || "");
  el.classList.remove("hidden");
  el.style.borderColor = type === "error" ? "rgba(248,113,113,0.5)" : "rgba(16,185,129,0.4)";
  el.style.backgroundColor = type === "error" ? "#3a151b" : "#15352d";
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add("hidden"), 4000);
};

// --- DATE IMPLICITE ---
function localDateInputValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const todayIsoDefault = localDateInputValue();
const invDateEl = document.getElementById("inv-date");
if (invDateEl) invDateEl.value = todayIsoDefault;
const ansaStartEl = document.getElementById("ansa-start-date");
if (ansaStartEl) ansaStartEl.value = "2025-06-01";
const ansaEndEl = document.getElementById("ansa-end-date");
if (ansaEndEl) ansaEndEl.value = todayIsoDefault;

// --- ECRANE WELCOME & LOGIN ---
const welcomeScreen = document.getElementById("welcome-screen");
const loginScreen = document.getElementById("login-screen");
const authStartupScreen = document.getElementById("auth-startup-screen");
const appScreen = document.getElementById("app-screen");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");

document.getElementById("go-login-btn")?.addEventListener("click", () => {
  welcomeScreen?.classList.add("hidden");
  appScreen?.classList.add("hidden");
  loginScreen?.classList.remove("hidden");
  loginError?.classList.add("hidden");
  document.getElementById("login-email")?.focus();
});

document.getElementById("back-welcome-btn")?.addEventListener("click", () => {
  loginScreen?.classList.add("hidden");
  appScreen?.classList.add("hidden");
  welcomeScreen?.classList.remove("hidden");
});

document.getElementById("reset-password-btn")?.addEventListener("click", async () => {
  const email = document.getElementById("login-email")?.value.trim() || "";
  if (!email) {
    return window.showNotice("Introdu mai întâi adresa de email pentru resetarea parolei.", "error");
  }
  try {
    await sendPasswordResetEmail(auth, email);
    window.showNotice(`Am trimis linkul de resetare a parolei către ${email}.`, "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }
});

async function activateAuthenticatedUi({ adminFlag, displayName }) {
  isAdmin = Boolean(adminFlag);
  currentUserName = displayName || (isAdmin ? "Admin Speranța" : "Utilizator");

  welcomeScreen?.classList.add("hidden");
  loginScreen?.classList.add("hidden");
  appScreen?.classList.remove("hidden");
  authStartupScreen?.classList.add("hidden");

  const respInput = document.getElementById("use-responsible-input");
  if (respInput) respInput.value = currentUserName;

  const bottomGrid = document.getElementById("bottom-nav-grid");
  if (bottomGrid) {
    bottomGrid.classList.remove("grid-cols-1", "grid-cols-2", "grid-cols-6", "grid-cols-7");
    bottomGrid.classList.add(isAdmin ? "grid-cols-6" : "grid-cols-2");
  }

  const urlParams = new URLSearchParams(window.location.search);
  const requestedTab = urlParams.get("tab");

  if (isAdmin) {
    document.querySelectorAll(".admin-only").forEach((el) => {
      el.classList.remove("hidden");
      delete el.dataset.roleHidden;
    });
    window.switchTab(requestedTab || "camara");
  } else {
    document.querySelectorAll(".admin-only").forEach((el) => {
      el.classList.add("hidden");
      el.dataset.roleHidden = "1";
    });
    window.switchTab("cumparaturi");
  }
  updateConnectionStatus();

  registerCurrentDeviceForRole(isAdmin ? "manager" : "cumparator").then(updatePushOptInCard);
  updatePushOptInCard();

  const rolePill = document.getElementById("role-pill");
  const greetingText = document.getElementById("greeting-text");
  const initialsEl = document.getElementById("user-initials");
  const firstName = currentUserName.split(" ")[0] || "Salut";
  const initials = currentUserName
    .split(" ")
    .filter(Boolean)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  if (rolePill) rolePill.textContent = isAdmin ? "Manager" : "Cumpărături";
  if (greetingText) greetingText.textContent = `Bună, ${firstName}.`;
  if (initialsEl) initialsEl.textContent = initials || "AD";
  const sidebarName = document.getElementById("sidebar-user-name");
  const sidebarRole = document.getElementById("sidebar-user-role");
  const sidebarInitials = document.getElementById("sidebar-user-initials");
  const currentDate = document.getElementById("current-date-text");
  if (sidebarName) sidebarName.textContent = currentUserName;
  if (sidebarRole) sidebarRole.textContent = isAdmin ? "Manager · gestiune completă" : "Cumpărături";
  if (sidebarInitials) sidebarInitials.textContent = initials || "AD";
  if (currentDate) {
    currentDate.textContent = new Intl.DateTimeFormat("ro-RO", { weekday: "long", day: "numeric", month: "long" }).format(new Date());
  }

  await loadSavedMenu10Days();
  renderDashboardMenu();
  startRealtimeListeners();
  if (isAdmin) {
    startUsersManagementListener();
  }
}

loginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError?.classList.add("hidden");

  const emailOrUser = document.getElementById("login-email")?.value.trim() || "";
  const password = document.getElementById("login-password")?.value || "";
  const submitBtn = document.getElementById("login-submit-btn");

  if (!emailOrUser || !password) return;
  if (submitBtn) submitBtn.disabled = true;

  try {
    await signInWithEmailAndPassword(auth, emailOrUser, password);
    window.showNotice("Ai intrat în Depozit Speranța.", "success");
  } catch (err) {
    const msg = getFriendlyFirebaseError(err);
    if (loginError) {
      loginError.textContent = msg;
      loginError.classList.remove("hidden");
    }
    window.showNotice(msg, "error");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

document.getElementById("logout-btn")?.addEventListener("click", async () => {
  try {
    [unsubProvizii, unsubShopping, unsubUsageHistory, unsubMenuSettings, unsubUsersList].forEach((fn) => fn?.());
    unsubProvizii = unsubShopping = unsubUsageHistory = unsubMenuSettings = unsubUsersList = null;
    if (auth.currentUser) {
      await signOut(auth);
    }
  } finally {
    cancelPendingNativeRegistration();
    pushRegistrationForCurrentUser = null;
    isAdmin = false;
    pushTokenReadyForKey = null;
    appScreen?.classList.add("hidden");
    loginScreen?.classList.add("hidden");
    authStartupScreen?.classList.add("hidden");
    welcomeScreen?.classList.remove("hidden");
    document.getElementById("push-opt-in-card")?.classList.add("hidden");
    window.showNotice("Te-ai deconectat.");
  }
});

async function resolveUserRole(user) {
  const userEmail = String(user.email || "").trim().toLowerCase();
  const emailDocId = userEmail.replace(/[^a-z0-9]/g, "_");
  const fixedAccountRole = user.uid === FIXED_ACCOUNT_ROLES.manager.uid
    ? "manager"
    : user.uid === FIXED_ACCOUNT_ROLES.buyer.uid
      ? "cumparaturi"
      : null;
  let uidProfileData = null;
  let emailProfileData = null;
  let hasAdminClaim = false;
  let profileReadFailed = false;
  try {
    const tokenResult = await user.getIdTokenResult();
    hasAdminClaim = tokenResult.claims?.admin === true;
    const profileSnap = await getDoc(doc(db, "utilizatori", user.uid));
    if (profileSnap.exists()) uidProfileData = profileSnap.data();
    if (emailDocId) {
      const managedProfileSnap = await getDoc(doc(db, "utilizatori", emailDocId));
      if (managedProfileSnap.exists()) {
        const managedProfile = managedProfileSnap.data();
        if (String(managedProfile.email || "").trim().toLowerCase() === userEmail) {
          emailProfileData = managedProfile;
        }
      }
    }
  } catch (err) {
    profileReadFailed = true;
    console.error("Nu s-a putut citi rolul utilizatorului:", err);
  }

  const uidRole = String(uidProfileData?.rol || uidProfileData?.role || "").trim().toLowerCase();
  const emailRole = String(emailProfileData?.rol || emailProfileData?.role || "").trim().toLowerCase();
  const uidIsManager = ["admin", "manager"].includes(uidRole);
  const emailIsManager = ["admin", "manager"].includes(emailRole);
  const profileData = fixedAccountRole
    ? uidProfileData || emailProfileData
    : emailProfileData || uidProfileData;

  // A temporary rules or network error must never create a buyer profile over an existing manager profile.
  if (!uidProfileData && !emailProfileData && !hasAdminClaim && !profileReadFailed && !fixedAccountRole) {
    try {
      await setDoc(doc(db, "utilizatori", user.uid), {
        email: user.email || "",
        nume: user.displayName || (user.email ? user.email.split("@")[0] : "Utilizator"),
        rol: "cumparaturi",
        actualizat_la: Timestamp.now()
      }, { merge: true });
    } catch (err) {
      console.warn("Profilul de cumpărături nu a putut fi inițializat:", err);
    }
  }

  // The exact email profile is authoritative: an old UID role or token claim must not
  // keep a buyer elevated or demote an account with an explicit manager profile.
  const isManager = fixedAccountRole
    ? fixedAccountRole === "manager"
    : profileReadFailed
      ? false
      : emailProfileData
        ? emailIsManager
        : hasAdminClaim || uidIsManager;
  return {
    isAdmin: isManager,
    roleReadFailed: profileReadFailed && !fixedAccountRole,
    displayName: profileData?.nume || user.displayName || (isManager ? "Manager Speranța" : user.email || "Utilizator")
  };
}

onAuthStateChanged(auth, async (user) => {
  if (nativeRegistrationPending && nativeRegistrationPending.uid !== user?.uid) {
    cancelPendingNativeRegistration();
  }
  if (!user) {
    pushRegistrationForCurrentUser = null;
    pushTokenReadyForKey = null;
    [unsubProvizii, unsubShopping, unsubUsageHistory, unsubMenuSettings, unsubUsersList].forEach((unsubscribe) => unsubscribe?.());
    unsubProvizii = unsubShopping = unsubUsageHistory = unsubMenuSettings = unsubUsersList = null;
    realtimeListenerState = { pantry: false, shopping: false, usage: false };
    updateConnectionStatus();
    appScreen?.classList.add("hidden");
    loginScreen?.classList.add("hidden");
    authStartupScreen?.classList.add("hidden");
    welcomeScreen?.classList.remove("hidden");
    document.getElementById("push-opt-in-card")?.classList.add("hidden");
    return;
  }

  welcomeScreen?.classList.add("hidden");
  loginScreen?.classList.add("hidden");
  authStartupScreen?.classList.remove("hidden");
  const roleInfo = await resolveUserRole(user);
  authStartupScreen?.classList.add("hidden");
  await activateAuthenticatedUi({
    adminFlag: roleInfo.isAdmin,
    displayName: roleInfo.displayName
  });
  if (roleInfo.roleReadFailed) {
    window.showNotice("Nu am putut verifica rolul contului din Firebase. Verifică conexiunea și regulile Firestore.", "error");
  }
});

function startUsersManagementListener() {
  if (unsubUsersList) {
    unsubUsersList();
    unsubUsersList = null;
  }
  try {
    unsubUsersList = onSnapshot(
      collection(db, "utilizatori"),
      (snap) => {
        const users = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderUsersRoleTable(users);
      },
      (err) => {
        console.warn("Nu s-a putut încărca lista de utilizatori:", err);
      }
    );
  } catch {}
}

function renderUsersRoleTable(users) {
  const tbody = document.getElementById("admin-users-tbody");
  if (!tbody) return;
  if (!users.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="py-8 text-center text-xs text-slate-400">Niciun utilizator înregistrat încă în Firestore.</td></tr>';
    return;
  }

  tbody.innerHTML = users
    .map((u) => {
      const fixedRole = fixedRoleForProfile(u);
      const roleVal = fixedRole || String(u.rol || "cumparaturi").toLowerCase();
      const isUserAdmin = roleVal === "admin" || roleVal === "manager";
      const safeId = escapeHtml(u.id);
      return `
        <tr class="border-b border-slate-800">
          <td class="p-3.5 text-sm font-medium text-white">${escapeHtml(u.nume || "Utilizator")}</td>
          <td class="p-3.5 text-xs text-slate-300">${escapeHtml(u.email || u.id)}</td>
          <td class="p-3.5 text-xs">
            <span class="rounded-md px-2 py-1 font-semibold ${
              isUserAdmin ? "bg-orange-500/15 text-orange-300" : "bg-sky-500/15 text-sky-300"
            }">
              ${isUserAdmin ? "Admin (Putere deplină)" : "Cumpărături (Limitat)"}
            </span>
          </td>
          <td class="p-3.5 text-right">
            ${fixedRole
              ? '<span class="text-xs font-semibold text-slate-400">Rol fixat</span>'
              : `<select
                  aria-label="Schimbă rolul pentru ${escapeHtml(u.email || u.nume || u.id)}"
                  onchange="changeUserRole('${safeId}', this.value)"
                  class="figma-input min-h-10 py-1.5 text-xs"
                >
                  <option value="admin" ${isUserAdmin ? "selected" : ""}>Admin (Toate drepturile)</option>
                  <option value="cumparaturi" ${!isUserAdmin ? "selected" : ""}>Cumpărături (Doar listă)</option>
                </select>`}
          </td>
        </tr>
      `;
    })
    .join("");
}

window.changeUserRole = async (userId, nextRole) => {
  if (!isAdmin) return window.showNotice("Doar Adminul poate schimba drepturile altor persoane.", "error");
  if (fixedRoleForProfile({ id: userId })) {
    return window.showNotice("Rolul contului Vero sau Vlad este fixat și nu poate fi schimbat aici.", "error");
  }
  const ownEmailDocId = String(auth.currentUser?.email || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "_");
  if (userId === auth.currentUser?.uid || userId === ownEmailDocId) {
    return window.showNotice("Nu poți schimba propriul rol de manager din această listă.", "error");
  }
  try {
    await setDoc(
      doc(db, "utilizatori", userId),
      {
        rol: nextRole === "admin" ? "admin" : "cumparaturi",
        actualizat_de: currentUserName,
        actualizat_la: Timestamp.now()
      },
      { merge: true }
    );
    window.showNotice("Drepturile utilizatorului au fost actualizate!", "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Nu s-au putut actualiza drepturile."), "error");
  }
};

window.addOrUpdateManagedUser = async (e) => {
  e.preventDefault();
  if (!isAdmin) return;
  const emailEl = document.getElementById("new-managed-email");
  const nameEl = document.getElementById("new-managed-name");
  const roleEl = document.getElementById("new-managed-role");
  const emailVal = emailEl?.value.trim().toLowerCase() || "";
  const nameVal = nameEl?.value.trim() || "";
  const roleVal = fixedRoleForProfile({ email: emailVal }) || (roleEl?.value === "admin" ? "admin" : "cumparaturi");
  if (!emailVal) return;

  try {
    const docKey = emailVal.replace(/[^a-z0-9]/gi, "_");
    await setDoc(
      doc(db, "utilizatori", docKey),
      {
        email: emailVal,
        nume: nameVal || emailVal.split("@")[0],
        rol: roleVal,
        actualizat_de: currentUserName,
        actualizat_la: Timestamp.now()
      },
      { merge: true }
    );
    if (emailEl) emailEl.value = "";
    if (nameEl) nameEl.value = "";
    window.showNotice(`Utilizatorul ${emailVal} a fost salvat cu rolul ${roleVal}.`, "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Eroare la salvarea utilizatorului."), "error");
  }
};

window.updateModuleHeader = (tabName) => {
  const titleEl = document.getElementById("module-title");
  const subEl = document.getElementById("module-subtitle");
  const quickBtn = document.getElementById("quick-add-invoice-btn");
  if (!titleEl || !subEl) return;

  const map = {
    camara: ["Stocul tău,<br /><span class='text-orange-300'>mereu la zi.</span>", "Vezi ce ai, ce trebuie folosit și ce lipsește.", true],
    utilizat: ["Înregistrează consumul", "Cantitatea se scade automat din cel mai vechi lot.", false],
    cumparaturi: ["Lista de cumpărături", "Bifează produsele pe măsură ce le adaugi în coș.", false],
    factura: ["Scanează o factură", "Verifică produsele înainte să le adaugi în stoc.", false],
    meniu: ["Meniul pe 10 zile", "Planifică mesele și verifică necesarul de ingrediente.", false],
    ansa: ["Rapoarte de trasabilitate", "Urmărește fiecare intrare și consum.", false],
    admin: ["Utilizatori și roluri", "Administrează accesul echipei.", false]
  };

  const entry = map[tabName] || map.camara;
  titleEl.innerHTML = entry[0];
  subEl.textContent = entry[1];

  if (quickBtn) {
    if (entry[2] && isAdmin && quickBtn.dataset.roleHidden !== "1") {
      quickBtn.classList.remove("hidden");
    } else {
      quickBtn.classList.add("hidden");
    }
  }
};

window.switchTab = (tabName) => {
  let targetTab = tabName;
  if (!isAdmin && ["camara", "utilizat", "factura", "meniu", "ansa", "admin"].includes(targetTab)) {
    targetTab = "cumparaturi";
  }

  document.querySelectorAll(".tab-content").forEach((sec) => sec.classList.add("hidden"));
  const targetSec = document.getElementById(`tab-${targetTab}`);
  if (targetSec && targetSec.dataset.roleHidden !== "1") {
    targetSec.classList.remove("hidden");
  }

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === targetTab;
    btn.classList.toggle("bg-orange-500/15", active);
    btn.classList.toggle("text-orange-300", active);
    btn.classList.toggle("text-slate-300", !active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });

  window.updateModuleHeader(targetTab);
  if (targetTab === "camara") window.renderProvizii();
  if (targetTab === "utilizat") window.setUsageStep("history");
  if (targetTab === "meniu") window.renderMenu10Days();
  if (targetTab === "ansa") window.loadAnseReport();
  window.scrollTo({ top: 0, behavior: "instant" });
};

function startRealtimeListeners() {
  realtimeListenerState = { pantry: false, shopping: false, usage: !isAdmin };
  updateConnectionStatus();
  [unsubProvizii, unsubShopping, unsubUsageHistory, unsubMenuSettings].forEach((fn) => fn?.());
  unsubProvizii = unsubShopping = unsubUsageHistory = unsubMenuSettings = null;

  try {
    const qProv = query(
      collection(db, "provizii"),
      where("cantitate_ramasa", ">", 0),
      orderBy("cantitate_ramasa", "asc")
    );

    unsubProvizii = onSnapshot(
      qProv,
      { includeMetadataChanges: true },
      (snap) => {
        markRealtimeListener("pantry", !snap.metadata.fromCache);
        allProvizii = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        allProvizii.sort((a, b) => getEntryDate(a).getTime() - getEntryDate(b).getTime());
        updateKnownProductsDatalist();
        window.renderProvizii();
      },
      (err) => {
        markRealtimeListener("pantry", false);
        window.showNotice(getFriendlyFirebaseError(err, "Eroare la citirea cămării."), "error");
      }
    );
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }

  try {
    unsubShopping = onSnapshot(
      collection(db, "lista_cumparaturi"),
      { includeMetadataChanges: true },
      (snap) => {
        markRealtimeListener("shopping", !snap.metadata.fromCache);
        shoppingItems = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderShoppingList();
      },
      (err) => {
        markRealtimeListener("shopping", false);
        window.showNotice(getFriendlyFirebaseError(err, "Eroare la citirea listei de cumpărături."), "error");
      }
    );
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }

  if (isAdmin) {
    try {
      const usageQuery = query(
        collection(db, "jurnal_trasabilitate"),
        where("tip_operatie", "==", "IESIRE"),
        orderBy("data_ora", "desc"),
        limit(50)
      );
      unsubUsageHistory = onSnapshot(
        usageQuery,
        { includeMetadataChanges: true },
        (snap) => {
          markRealtimeListener("usage", !snap.metadata.fromCache);
          renderUsageHistory(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        },
        (err) => {
          markRealtimeListener("usage", false);
          window.showNotice(getFriendlyFirebaseError(err, "Eroare la citirea istoricului de consum."), "error");
        }
      );
    } catch (err) {
      window.showNotice(getFriendlyFirebaseError(err), "error");
    }
  }

  try {
    unsubMenuSettings = onSnapshot(
      doc(db, "setari_aplicatie", "meniu_10_zile"),
      (snap) => {
        if (!snap.exists() || isEditingMenuDay) return;
        const data = snap.data();
        if (Array.isArray(data.days) && data.days.length === 10) {
          menu10DaysConfig = {
            ...menu10DaysConfig,
            refDate: data.refDate || menu10DaysConfig.refDate,
            refDay: data.refDay || menu10DaysConfig.refDay,
            days: data.days
          };
          const refDateEl = document.getElementById("menu-ref-date");
          const refDayEl = document.getElementById("menu-ref-day");
          if (refDateEl) refDateEl.value = menu10DaysConfig.refDate;
          if (refDayEl) refDayEl.value = String(menu10DaysConfig.refDay);
          updateKnownProductsDatalist();
          window.renderMenu10Days();
          renderDashboardMenu();
        }
      },
      (err) => {
        console.error("Sincronizarea meniului a eșuat:", err);
      }
    );
  } catch {}
}

function renderUsageHistory(rows) {
  const list = document.getElementById("usage-history-list");
  const count = document.getElementById("usage-history-count");
  if (!list || !count) return;
  count.textContent = `${rows.length} înregistrări`;
  if (!rows.length) {
    list.innerHTML = '<p class="figma-panel p-6 text-sm leading-6 text-slate-300">Niciun consum înregistrat încă.</p>';
    return;
  }
  list.innerHTML = rows.map((row) => {
    const date = row.data_ora?.toDate ? row.data_ora.toDate() : new Date(row.data_ora || Date.now());
    return `<div class="figma-panel p-4">
      <div class="text-sm">
        <span class="font-semibold text-white">${escapeHtml(row.produs_nume || "Produs")}</span>
        <span class="ml-2 font-medium text-red-300">−${Number(row.cantitate || 0)} ${escapeHtml(row.unitate || "")}</span>
        <span class="mt-2 block text-xs text-slate-300">${escapeHtml(date.toLocaleString("ro-RO"))} · ${escapeHtml(row.responsabil || "")}${row.furnizor_sau_motiv ? ` · ${escapeHtml(row.furnizor_sau_motiv)}` : ""}</span>
      </div>
    </div>`;
  }).join("");
}

window.clearAllTraceabilityHistory = async () => {
  if (!isAdmin) {
    return window.showNotice("Doar Adminul poate șterge istoricul.", "error");
  }

  const firstConfirm = window.confirm(
    "PERIOADA DE PROBĂ: Sigur vrei să ștergi TOATE înregistrările din jurnalul de trasabilitate (intrări și ieșiri)?"
  );
  if (!firstConfirm) return;

  const secondConfirm = window.confirm(
    "Confirmare finală: Acțiunea va șterge definitiv tot istoricul din baza de date. Continui?"
  );
  if (!secondConfirm) return;

  try {
    const snap = await getDocs(collection(db, "jurnal_trasabilitate"));
    if (snap.empty) {
      return window.showNotice("Istoricul este deja gol.", "info");
    }

    const docsList = snap.docs;
    for (let i = 0; i < docsList.length; i += 400) {
      const batch = writeBatch(db);
      docsList.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    currentReportRows = [];
    renderUsageHistory([]);
    const tbody = document.getElementById("ansa-table-body");
    const summaryEl = document.getElementById("ansa-summary-text");
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="py-12 text-center text-sm text-slate-300">Istoricul a fost șters.</td></tr>';
    if (summaryEl) summaryEl.textContent = "0 operațiuni înregistrate";

    window.showNotice(`Au fost șterse ${docsList.length} înregistrări din istoric.`, "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Nu s-a putut șterge istoricul."), "error");
  }
};

function getGroupedPantryProducts(itemsList) {
  const grouped = new Map();
  for (const item of itemsList) {
    const rem = Number(item.cantitate_ramasa || 0);
    if (rem <= 0) continue;

    const unit = item.unitate || "kg";
    const key = `${normalizeFoodKey(item.nume)}|${unit}`;
    const entryDate = getEntryDate(item);
    const zile = Math.max(0, Math.floor((Date.now() - entryDate.getTime()) / 86400000));
    const init = Number(item.cantitate_initiala ?? rem);

    if (!grouped.has(key)) {
      grouped.set(key, {
        key,
        name: String(item.nume || "Produs").trim(),
        category: item.categorie || guessCategory(item.nume),
        unit,
        amount: Number(rem.toFixed(3)),
        initial: Number(init.toFixed(3)),
        oldestDate: entryDate,
        maxDays: zile,
        lots: [item]
      });
    } else {
      const g = grouped.get(key);
      g.amount = Number((g.amount + rem).toFixed(3));
      g.initial = Number((g.initial + init).toFixed(3));
      g.lots.push(item);
      if (entryDate.getTime() < g.oldestDate.getTime()) {
        g.oldestDate = entryDate;
        g.maxDays = zile;
      }
    }
  }
  grouped.forEach((g) => {
    g.lots.sort((a, b) => getEntryDate(a).getTime() - getEntryDate(b).getTime());
  });
  return grouped;
}

window.setPantryCategory = (cat) => {
  pantryCategory = cat;
  document.querySelectorAll(".cat-pill").forEach((btn) => {
    const active = btn.dataset.cat === cat;
    btn.className = active
      ? "cat-pill min-h-10 shrink-0 rounded-xl border border-orange-500/30 bg-orange-500/10 px-3 text-xs font-medium text-orange-300"
      : "cat-pill min-h-10 shrink-0 rounded-xl border border-[#263247] px-3 text-xs font-medium text-slate-300 hover:bg-slate-800";
  });
  window.renderProvizii();
};

window.resetPantryFilters = () => {
  const searchEl = document.getElementById("search-pantry-input");
  if (searchEl) searchEl.value = "";
  window.setPantryCategory("Toate produsele");
};

window.renderProvizii = () => {
  const container = document.getElementById("lista-provizii");
  const searchTerm = (document.getElementById("search-pantry-input")?.value || "").trim().toLowerCase();
  const sortMode = document.getElementById("sort-pantry-select")?.value || "FIFO";
  const clearFilterBtn = document.getElementById("clear-pantry-filter-btn");

  if (clearFilterBtn) {
    clearFilterBtn.classList.toggle("hidden", !searchTerm && pantryCategory === "Toate produsele");
  }

  const urgentLots = allProvizii.filter((item) => {
    const entryDate = getEntryDate(item);
    const zile = Math.max(0, Math.floor((Date.now() - entryDate.getTime()) / 86400000));
    return zile >= 5 && Number(item.cantitate_ramasa || 0) > 0;
  });

  const statLots = document.getElementById("stat-lots-count");
  const statFifo = document.getElementById("stat-fifo-count");
  const statProducts = document.getElementById("stat-products-count");
  const statShopping = document.getElementById("stat-shopping-count");
  const totalBadge = document.getElementById("pantry-total-badge");
  const urgentBanner = document.getElementById("urgent-fifo-banner");
  const urgentText = document.getElementById("urgent-fifo-text");

  if (statLots) statLots.textContent = String(allProvizii.length);
  if (statFifo) statFifo.textContent = String(urgentLots.length).padStart(2, "0");
  if (statProducts) statProducts.textContent = String(getGroupedPantryProducts(allProvizii).size);
  if (statShopping) statShopping.textContent = String(shoppingItems.filter((item) => !item.cumparat && !item.taiat).length);
  if (totalBadge) totalBadge.textContent = `${allProvizii.length} loturi`;

  if (urgentBanner && urgentText) {
    if (urgentLots.length > 0) {
      urgentBanner.classList.remove("hidden");
      urgentBanner.classList.add("flex");
      urgentText.textContent = `${urgentLots.length} loturi mai vechi de 5 zile · folosește-le în ordinea FIFO`;
    } else {
      urgentBanner.classList.add("hidden");
      urgentBanner.classList.remove("flex");
    }
  }

  const categorySummary = document.getElementById("category-stock-summary");
  if (categorySummary) {
    const categoryOrder = ["Legume & fructe", "Lactate & ouă", "Cereale & paste", "Carne & conserve"];
    const categoryCounts = new Map(categoryOrder.map((category) => [category, 0]));
    getGroupedPantryProducts(allProvizii).forEach((product) => {
      const category = categoryCounts.has(product.category) ? product.category : "Legume & fructe";
      categoryCounts.set(category, categoryCounts.get(category) + 1);
    });
    const maxCount = Math.max(1, ...categoryCounts.values());
    categorySummary.innerHTML = categoryOrder.map((category) => {
      const count = categoryCounts.get(category) || 0;
      const width = count ? Math.max(7, Math.round((count / maxCount) * 100)) : 0;
      return `<div>
        <div class="mb-2 flex items-center justify-between gap-3 text-xs"><span class="text-slate-300">${escapeHtml(category)}</span><span class="font-semibold text-white">${count}</span></div>
        <div class="h-1.5 overflow-hidden rounded-full bg-slate-800"><div class="h-full rounded-full ${count ? "bg-gradient-to-r from-emerald-500 to-teal-300" : "bg-transparent"}" style="width:${width}%" role="progressbar" aria-label="${escapeHtml(category)}" aria-valuemin="0" aria-valuemax="${maxCount}" aria-valuenow="${count}"></div></div>
      </div>`;
    }).join("");
  }

  const filtered = allProvizii.filter((item) => {
    if (Number(item.cantitate_ramasa || 0) <= 0) return false;
    const cat = item.categorie || guessCategory(item.nume);
    const matchCat = pantryCategory === "Toate produsele" || cat === pantryCategory;
    const matchSearch =
      !searchTerm ||
      String(item.nume || "").toLowerCase().includes(searchTerm) ||
      String(item.nr_factura || "").toLowerCase().includes(searchTerm) ||
      String(item.furnizor || "").toLowerCase().includes(searchTerm);
    return matchCat && matchSearch;
  });

  const groupedList = Array.from(getGroupedPantryProducts(filtered).values());

  groupedList.sort((a, b) => {
    if (sortMode === "AZ") return a.name.localeCompare(b.name, "ro");
    if (sortMode === "QTY_ASC") return a.amount - b.amount;
    return a.oldestDate.getTime() - b.oldestDate.getTime();
  });

  if (!container) return;
  container.innerHTML = "";

  if (!groupedList.length) {
    container.innerHTML =
      '<div class="figma-panel col-span-full p-10 text-center text-sm text-slate-300">Niciun aliment găsit. Încearcă altă căutare sau adaugă din Factură.</div>';
    return;
  }

  groupedList.forEach((g) => {
    const urgent = g.maxDays >= 5;
    const pct = g.initial > 0 ? Math.min(100, Math.max(5, (g.amount / g.initial) * 100)) : 100;
    const dateStr = g.oldestDate.toLocaleDateString("ro-RO", { day: "numeric", month: "long", year: "numeric" });
    const imgUrl = getFoodPhoto(g.name);
    const safeName = escapeHtml(g.name);
    const safeCat = escapeHtml(g.category);
    const safeUnit = escapeHtml(g.unit);

    container.innerHTML += `
      <div class="figma-panel pantry-card flex flex-col justify-between p-5 transition hover:border-orange-500/60">
        <button type="button" onclick="openLotDetailsModal('${encodeURIComponent(g.key)}')" class="w-full text-left">
          <div class="flex items-start gap-4">
            <img src="${imgUrl}" alt="${safeName}" data-fallback="${FALLBACK_FOOD_SVG}"
              onerror="if(this.src!==this.dataset.fallback)this.src=this.dataset.fallback"
              class="h-[72px] w-[72px] shrink-0 rounded-2xl object-cover bg-[#253228]" />
            <div class="min-w-0 flex-1">
              <span class="text-xs text-slate-300">${safeCat}</span>
              <h3 class="pantry-product-name mt-1 text-[17px] font-semibold tracking-tight text-white truncate">${safeName}</h3>
              <div class="mt-2 flex flex-wrap items-baseline gap-1.5">
                <strong class="text-xl font-semibold text-white">${g.amount} <span class="text-sm font-medium">${safeUnit}</span></strong>
                <span class="text-sm text-slate-300">/ ${g.initial} ${safeUnit} inițial</span>
              </div>
            </div>
          </div>
          <div class="mt-4 h-1.5 overflow-hidden rounded-full bg-[#253044]">
            <div class="h-full rounded-full ${urgent ? "bg-orange-500" : "bg-emerald-500"}" style="width: ${pct}%"></div>
          </div>
          <div class="mt-3.5 flex items-center justify-between gap-2 text-xs">
            <span class="text-slate-300">◷ ${escapeHtml(dateStr)}</span>
            <span class="rounded-md px-2 py-1 ${urgent ? "bg-orange-500/10 text-orange-300" : "bg-slate-700/40 text-slate-300"}">${g.maxDays} zile în cămară</span>
          </div>
        </button>
        <div class="mt-4 flex items-center justify-between gap-2 border-t border-[#253044] pt-3.5">
          <button type="button" onclick="openLotDetailsModal('${encodeURIComponent(g.key)}')" class="text-xs text-slate-300 hover:text-white">
            ${g.lots.length} ${g.lots.length === 1 ? "lot înregistrat" : "loturi înregistrate"}
          </button>
          <button type="button" onclick="quickConsumeProduct('${encodeURIComponent(g.key)}')" class="text-sm font-medium text-orange-300 hover:text-orange-200">
            Consumă FIFO →
          </button>
        </div>
      </div>
    `;
  });
};

window.quickConsumeProduct = (encodedKey) => {
  window.switchTab("utilizat");
  window.selectUsageProductByKey(decodeURIComponent(encodedKey));
};

window.focusFirstUrgentLot = () => {
  const urgentLots = allProvizii.filter((item) => {
    const entryDate = getEntryDate(item);
    const zile = Math.max(0, Math.floor((Date.now() - entryDate.getTime()) / 86400000));
    return zile >= 5 && Number(item.cantitate_ramasa || 0) > 0;
  });
  if (!urgentLots.length) return;
  pantryCategory = "Toate produsele";
  const searchEl = document.getElementById("search-pantry-input");
  if (searchEl) searchEl.value = urgentLots[0].nume || "";
  window.renderProvizii();
};

window.openLotDetailsModal = (encodedKey) => {
  const key = decodeURIComponent(encodedKey);
  const grouped = getGroupedPantryProducts(allProvizii).get(key);
  if (!grouped || !grouped.lots.length) return;

  const titleEl = document.getElementById("lot-modal-title");
  const bodyEl = document.getElementById("lot-modal-body");
  if (titleEl) titleEl.textContent = grouped.name;

  if (bodyEl) {
    bodyEl.innerHTML = `
      <div class="flex items-center gap-4">
        <img src="${getFoodPhoto(grouped.name)}" alt="${escapeHtml(grouped.name)}" data-fallback="${FALLBACK_FOOD_SVG}"
          onerror="if(this.src!==this.dataset.fallback)this.src=this.dataset.fallback"
          class="h-[72px] w-[72px] rounded-2xl object-cover" />
        <div>
          <p class="text-xs text-slate-300">Total disponibil · ${grouped.lots.length} ${grouped.lots.length === 1 ? "lot" : "loturi"}</p>
          <p class="mt-2 text-3xl font-semibold">${grouped.amount} <span class="text-lg text-emerald-300">${escapeHtml(grouped.unit)}</span></p>
        </div>
      </div>
      <div>
        <h3 class="font-semibold">Ordinea de consum FIFO</h3>
        <p class="mt-2 text-sm leading-6 text-slate-300">Lotul #1 este cel mai vechi și va fi consumat primul.</p>
      </div>
      <ol class="space-y-3">
        ${grouped.lots
          .map((lot, idx) => {
            const dt = getEntryDate(lot);
            const zile = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 86400000));
            const rem = Number(lot.cantitate_ramasa || 0);
            const init = Number(lot.cantitate_initiala ?? rem);
            return `
              <li class="rounded-2xl border border-slate-700 bg-[#0c1524] p-4">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p class="text-xs text-slate-300">Data introducerii</p>
                    <p class="mt-1 text-sm font-semibold">${escapeHtml(dt.toLocaleDateString("ro-RO", { day: "numeric", month: "long", year: "numeric" }))}</p>
                  </div>
                  <span class="rounded-lg bg-emerald-500/10 px-3 py-2 text-base font-semibold text-emerald-200">${rem} ${escapeHtml(grouped.unit)}</span>
                </div>
                <div class="mt-3 flex flex-wrap justify-between gap-2 text-xs text-slate-300">
                  <span>Inițial: ${init} ${escapeHtml(grouped.unit)}</span>
                  <span>${idx === 0 ? "★ Următorul la consum (FIFO)" : `${zile} zile în cămară`}</span>
                </div>
                <div class="mt-3 border-t border-slate-700 pt-3 text-xs leading-5 text-slate-300">
                  ${escapeHtml(lot.furnizor || "Furnizor")}<span class="block">Factură #${escapeHtml(lot.nr_factura || "-")}</span>
                </div>
              </li>
            `;
          })
          .join("")}
      </ol>
    `;
  }

  const modal = document.getElementById("lot-details-modal");
  modal?.classList.remove("hidden");
  modal?.classList.add("flex");
};

window.closeLotDetailsModal = () => {
  const modal = document.getElementById("lot-details-modal");
  modal?.classList.add("hidden");
  modal?.classList.remove("flex");
};

window.setUsageStep = (step) => {
  document.getElementById("usage-step-history")?.classList.toggle("hidden", step !== "history");
  document.getElementById("usage-step-products")?.classList.toggle("hidden", step !== "products");
  document.getElementById("usage-step-quantity")?.classList.toggle("hidden", step !== "quantity");
  if (step === "products") window.renderUsageQuickLots();
};

window.renderUsageQuickLots = () => {
  const qBox = document.getElementById("usage-quick-lots");
  if (!qBox) return;
  const qTerm = (document.getElementById("usage-search-input")?.value || "").trim().toLowerCase();
  const grouped = Array.from(getGroupedPantryProducts(allProvizii).values()).filter(
    (g) => !qTerm || g.name.toLowerCase().includes(qTerm)
  );
  qBox.innerHTML = "";
  if (!grouped.length) {
    qBox.innerHTML = '<p class="py-6 text-center text-sm text-slate-300">Niciun produs găsit în cămară.</p>';
    return;
  }
  grouped.forEach((g) => {
    const safeName = escapeHtml(g.name);
    const safeUnit = escapeHtml(g.unit);
    qBox.innerHTML += `
      <button type="button" onclick="selectUsageProductByKey('${encodeURIComponent(g.key)}')"
        class="flex min-h-24 w-full items-center gap-3 rounded-2xl border border-slate-700 bg-[#0d1625] p-3 text-left transition hover:border-orange-500">
        <img src="${getFoodPhoto(g.name)}" alt="${safeName}" data-fallback="${FALLBACK_FOOD_SVG}"
          onerror="if(this.src!==this.dataset.fallback)this.src=this.dataset.fallback"
          class="h-[72px] w-[72px] shrink-0 rounded-2xl object-cover" />
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-semibold text-white">${safeName}</span>
          <span class="mt-1 block text-sm text-emerald-300">${g.amount} ${safeUnit} disponibile</span>
          <span class="mt-1 block text-xs text-slate-300">${g.lots.length} ${g.lots.length === 1 ? "lot" : "loturi"} · cel mai vechi: ${g.maxDays} zile</span>
        </span>
        <span class="text-orange-300">→</span>
      </button>
    `;
  });
};

window.selectUsageProductByKey = (encodedOrRawKey) => {
  const key = encodedOrRawKey.includes("%") ? decodeURIComponent(encodedOrRawKey) : encodedOrRawKey;
  const grouped = getGroupedPantryProducts(allProvizii).get(key);
  if (!grouped || !grouped.lots.length) return;

  const oldest = grouped.lots[0];
  const dt = getEntryDate(oldest);

  const keyEl = document.getElementById("use-product-key");
  const imgEl = document.getElementById("use-selected-img");
  const nameEl = document.getElementById("use-selected-name");
  const catEl = document.getElementById("use-selected-cat");
  const stockEl = document.getElementById("use-selected-stock");
  const metaEl = document.getElementById("use-selected-meta");
  const labelEl = document.getElementById("use-qty-label");
  const qtyInput = document.getElementById("use-qty-input");

  if (keyEl) keyEl.value = key;
  if (imgEl) {
    imgEl.src = getFoodPhoto(grouped.name);
    imgEl.alt = grouped.name;
  }
  if (nameEl) nameEl.textContent = grouped.name;
  if (catEl) catEl.textContent = grouped.category;
  if (stockEl) stockEl.textContent = `${grouped.amount} ${grouped.unit}`;
  if (metaEl) {
    metaEl.innerHTML = `Primul lot FIFO: ${escapeHtml(oldest.furnizor || "Furnizor")} (#${escapeHtml(oldest.nr_factura || "-")})<br />Intrat pe ${escapeHtml(dt.toLocaleDateString("ro-RO", { day: "numeric", month: "long", year: "numeric" }))} · ${grouped.lots.length} ${grouped.lots.length === 1 ? "lot disponibil" : "loturi disponibile"}`;
  }
  if (labelEl) labelEl.textContent = `Cantitate (${grouped.unit}) *`;
  if (qtyInput) {
    qtyInput.value = "";
    qtyInput.max = String(grouped.amount);
    qtyInput.step = grouped.unit === "buc" ? "1" : "0.001";
  }

  window.setUsageStep("quantity");
  qtyInput?.focus();
};

document.getElementById("usage-step-quantity")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!isAdmin) return;

  const saveBtn = document.getElementById("save-usage-btn");
  const key = document.getElementById("use-product-key")?.value || "";
  const usedQty = parseQuantity(document.getElementById("use-qty-input")?.value);
  const reason = document.getElementById("use-reason-input")?.value.trim() || "Consum bucătărie";
  const responsible = document.getElementById("use-responsible-input")?.value.trim() || currentUserName;
  const notes = document.getElementById("use-notes-input")?.value.trim() || "";

  const grouped = getGroupedPantryProducts(allProvizii).get(key);
  if (
    !grouped ||
    !Number.isFinite(usedQty) ||
    usedQty <= 0 ||
    (grouped.unit === "buc" && !Number.isInteger(usedQty)) ||
    usedQty > grouped.amount + 0.0001
  ) {
    return window.showNotice("Introdu o cantitate validă în limita stocului disponibil.", "error");
  }

  if (saveBtn) saveBtn.disabled = true;

  try {
    const lotRefs = grouped.lots.map((lot) => doc(db, "provizii", lot.id));
    const journalRef = doc(collection(db, "jurnal_trasabilitate"));
    const reasonFinal = notes ? `${reason} (${notes})` : reason;
    await runTransaction(db, async (transaction) => {
      const snapshots = await Promise.all(lotRefs.map((ref) => transaction.get(ref)));
      const currentAvailable = snapshots.reduce(
        (total, snapshot) => total + (snapshot.exists() ? Number(snapshot.data().cantitate_ramasa || 0) : 0),
        0
      );
      if (currentAvailable + 0.0001 < usedQty) {
        throw new Error("Stocul s-a schimbat în altă sesiune. Actualizează și înregistrează din nou cantitatea disponibilă.");
      }

      let remainingToDeduct = Number(usedQty.toFixed(3));
      const affectedInvoices = [];
      snapshots.forEach((snapshot, index) => {
        if (remainingToDeduct <= 0 || !snapshot.exists()) return;
        const lotData = snapshot.data();
        const lotAvailable = Number(lotData.cantitate_ramasa || 0);
        if (lotAvailable <= 0) return;
        const deducted = Math.min(lotAvailable, remainingToDeduct);
        const remaining = Number(Math.max(0, lotAvailable - deducted).toFixed(3));
        remainingToDeduct = Number((remainingToDeduct - deducted).toFixed(3));
        transaction.update(lotRefs[index], { cantitate_ramasa: remaining });
        if (lotData.nr_factura && !affectedInvoices.includes(lotData.nr_factura)) affectedInvoices.push(lotData.nr_factura);
      });

      transaction.set(journalRef, {
        data_ora: Timestamp.now(),
        tip_operatie: "IESIRE",
        produs_nume: grouped.name,
        cantitate: Number(usedQty.toFixed(3)),
        unitate: grouped.unit,
        furnizor_sau_motiv: reasonFinal,
        nr_factura: affectedInvoices.join(", "),
        responsabil: responsible
      });
    });

    window.setUsageStep("history");
    window.showNotice(`Consum salvat FIFO (−${usedQty} ${grouped.unit} ${grouped.name}).`, "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Eroare la salvarea consumului."), "error");
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const base64 = res.includes(",") ? res.split(",")[1] : res;
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function detectMetroHeader(fullText) {
  const txt = String(fullText || "");

  const supEl = document.getElementById("inv-supplier");
  if (supEl && /metro/i.test(txt)) {
    supEl.value = "Metro Cash & Carry";
  }

  const seriaMatch = txt.match(/SERIA\s+([A-Z]{2,4})\s+NR\.?\s*(\d{5,10})/i);
  const internMatch = txt.match(/NR\.?\s*INTERN\s+[0-9/()]+\/(\d{5,8})/i);
  const invEl = document.getElementById("inv-number");
  if (invEl) {
    if (seriaMatch) {
      invEl.value = `${seriaMatch[1].toUpperCase()}-${seriaMatch[2]}`;
    } else if (internMatch) {
      invEl.value = `MET-${internMatch[1]}`;
    }
  }

  const dateMatch = txt.match(/DATA\s*[:.]?\s*(\d{2})[-./](\d{2})[-./](20\d{2})/i);
  const dateEl = document.getElementById("inv-date");
  if (dateEl && dateMatch) {
    dateEl.value = `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}`;
  }
}

function parseInvoiceText(text) {
  detectMetroHeader(text);
  return mergeDuplicateInvoiceItems(parseMetroInvoiceText(text));
}

function normalizeInvoiceDate(value) {
  const raw = String(value || "").trim();
  const isoMatch = raw.match(/^(20\d{2})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2].padStart(2, "0")}-${isoMatch[3].padStart(2, "0")}`;
  const match = raw.match(/^(\d{1,2})[-./](\d{1,2})[-./](20\d{2})$/);
  return match ? `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}` : "";
}

async function scanInvoiceWithMultimodalApi(file, setProgress) {
  setProgress("Analiză multimodală factură...", 30);
  if (!auth.currentUser) throw new Error("Intră în cont înainte să scanezi o factură.");
  const base64Data = await fileToBase64(file);
  const idToken = await auth.currentUser.getIdToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);

  try {
    const resp = await fetch(VISION_INVOICE_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        imageBase64: base64Data,
        mimeType: file.type || "image/jpeg"
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!Array.isArray(data?.items)) return null;

    const supplier = data.furnizor || data.supplier;
    if (supplier) {
      const supEl = document.getElementById("inv-supplier");
      if (supEl) supEl.value = String(supplier).trim();
    }
    const invoiceNumber = data.nr_factura || data.invoiceNumber || data.invoice_number;
    if (invoiceNumber) {
      const invEl = document.getElementById("inv-number");
      if (invEl) invEl.value = String(invoiceNumber).trim();
    }
    const invoiceDate = data.data || data.date || data.invoiceDate;
    if (invoiceDate) {
      const dateEl = document.getElementById("inv-date");
      const isoDate = normalizeInvoiceDate(invoiceDate);
      if (dateEl && isoDate) dateEl.value = isoDate;
    }

    const merged = mergeDuplicateInvoiceItems(data.items);
    setProgress(`Analiză completă (${merged.length} produse unice)`, 100);
    return merged;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function getSharedOcrWorker(onProgress) {
  if (!window.Tesseract || typeof window.Tesseract.createWorker !== "function") {
    return null;
  }
  try {
    if (!sharedOcrWorker) {
      sharedOcrWorker = await window.Tesseract.createWorker("ron+eng", 1, {
        logger: (m) => {
          if (typeof onProgress === "function" && m?.status === "recognizing text" && typeof m.progress === "number") {
            onProgress(m.progress);
          }
        }
      });
    }
    return sharedOcrWorker;
  } catch {
    sharedOcrWorker = null;
    return null;
  }
}

function createMetroEnhancedImageDataUrl(file, cropTableOnly = false) {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    const cleanup = () => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {}
    };

    img.onload = () => {
      try {
        const natW = img.naturalWidth || img.width || 1200;
        const natH = img.naturalHeight || img.height || 1600;

        const sx = 0;
        const sy = cropTableOnly ? Math.round(natH * 0.16) : 0;
        const sw = cropTableOnly ? Math.round(natW * 0.72) : natW;
        const sh = cropTableOnly ? Math.round(natH * 0.46) : natH;

        const targetW = Math.min(2600, Math.max(1600, Math.round(sw * 1.7)));
        const targetH = Math.round((sh / sw) * targetW);

        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          cleanup();
          return resolve(file);
        }

        ctx.filter = "grayscale(100%) contrast(160%) brightness(103%)";
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);

        const dataUrl = canvas.toDataURL("image/jpeg", 0.94);
        canvas.width = 0;
        canvas.height = 0;
        cleanup();
        resolve(dataUrl);
      } catch {
        cleanup();
        resolve(file);
      }
    };

    img.onerror = () => {
      cleanup();
      resolve(file);
    };

    img.src = objectUrl;
  });
}

window.scanInvoiceImage = async (inputEl) => {
  const file = inputEl?.files?.[0];
  if (!file) return;

  if (invoicePreviewUrl) URL.revokeObjectURL(invoicePreviewUrl);
  invoicePreviewUrl = URL.createObjectURL(file);
  const previewImg = document.getElementById("invoice-image-preview");
  const previewWrap = document.getElementById("invoice-preview-wrap");
  const previewCaption = document.getElementById("invoice-preview-caption");
  if (previewImg) previewImg.src = invoicePreviewUrl;
  if (previewCaption) previewCaption.textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KB · verifică produsele înainte de salvare`;
  previewWrap?.classList.remove("hidden");

  window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];
  window.renderExtractedInvoiceItems();

  const progressBox = document.getElementById("ocr-progress-box");
  const statusText = document.getElementById("ocr-status-text");
  const percentText = document.getElementById("ocr-percent-text");
  const progressBar = document.getElementById("ocr-progress-bar");
  const uploadTitle = document.getElementById("inv-upload-title");

  if (uploadTitle) uploadTitle.textContent = `Factură: ${file.name}`;
  progressBox?.classList.remove("hidden");

  const setProgress = (label, pct) => {
    const safePct = Math.max(0, Math.min(100, Math.round(pct)));
    if (statusText && label) statusText.textContent = label;
    if (percentText) percentText.textContent = `${safePct}%`;
    if (progressBar) progressBar.style.width = `${safePct}%`;
  };

  try {
    setProgress("Analiză factură...", 10);

    const multimodalItems = await scanInvoiceWithMultimodalApi(file, setProgress);
    if (Array.isArray(multimodalItems) && multimodalItems.length > 0) {
      window.extractedInvoiceItems = mergeDuplicateInvoiceItems(multimodalItems);
      window.renderExtractedInvoiceItems();
      window.showNotice(`Detectate ${window.extractedInvoiceItems.length} produse unice!`, "success");
      return;
    }

    setProgress("OCR · Citire completă factură...", 25);
    const fullEnhancedImg = await createMetroEnhancedImageDataUrl(file, false);
    let textFull = "";
    let textCrop = "";

    const worker = await getSharedOcrWorker((p) => {
      setProgress("OCR · Citire antet și rânduri...", 25 + p * 35);
    });

    if (worker) {
      const res = await worker.recognize(fullEnhancedImg);
      textFull = res?.data?.text || "";

      setProgress("OCR · Verificare detaliată tabel produse...", 65);
      const tableCropImg = await createMetroEnhancedImageDataUrl(file, true);
      const resCrop = await worker.recognize(tableCropImg);
      textCrop = resCrop?.data?.text || "";
    } else if (window.Tesseract && typeof window.Tesseract.recognize === "function") {
      const res = await window.Tesseract.recognize(fullEnhancedImg, "ron+eng");
      textFull = res?.data?.text || "";
    }

    const parsedFull = parseInvoiceText(textFull);
    const parsedCrop = textCrop ? parseInvoiceText(textCrop) : [];
    const combined = mergeDuplicateInvoiceItems(mergeOcrPasses(parsedFull, parsedCrop));

    if (combined.length > 0) {
      window.extractedInvoiceItems = combined;
      window.renderExtractedInvoiceItems();
      setProgress(`Detectate ${combined.length} produse unice · verifică și confirmă`, 100);
      window.showNotice(`S-au extras ${combined.length} produse unice din factură!`, "success");
    } else {
      if (!Array.isArray(window.extractedInvoiceItems) || !window.extractedInvoiceItems.length) {
        window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];
      }
      window.renderExtractedInvoiceItems();
      setProgress("Completează sau ajustează produsele direct în listă", 100);
      window.showNotice("Nu s-au putut citi clar rândurile. Poți introduce produsele mai jos.", "info");
    }
  } catch {
    if (!Array.isArray(window.extractedInvoiceItems) || !window.extractedInvoiceItems.length) {
      window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];
    }
    window.renderExtractedInvoiceItems();
    setProgress("Poți introduce produsele manual mai jos", 100);
    window.showNotice("Eroare la citirea imaginii. Completează produsele manual.", "info");
  }
};

const invoiceDropzone = document.getElementById("invoice-dropzone");
invoiceDropzone?.addEventListener("dragover", (event) => {
  event.preventDefault();
  invoiceDropzone.classList.add("border-orange-400", "bg-orange-500/[.06]");
});
invoiceDropzone?.addEventListener("dragleave", () => invoiceDropzone.classList.remove("border-orange-400", "bg-orange-500/[.06]"));
invoiceDropzone?.addEventListener("drop", (event) => {
  event.preventDefault();
  invoiceDropzone.classList.remove("border-orange-400", "bg-orange-500/[.06]");
  const file = event.dataTransfer?.files?.[0];
  const input = document.getElementById("invoice-file-input");
  if (!file || !input) return;
  try {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    window.scanInvoiceImage(input);
  } catch {
    window.showNotice("Nu am putut prelua fișierul tras aici. Apasă zona de încărcare și alege imaginea.", "error");
  }
});

window.addManualInvoiceRow = () => {
  window.extractedInvoiceItems.push({ nume: "", cantitate: 1, unitate: "kg" });
  window.renderExtractedInvoiceItems();
};

window.renderExtractedInvoiceItems = () => {
  const listEl = document.getElementById("invoice-items-list");
  const countEl = document.getElementById("invoice-items-count");
  if (!listEl) return;
  const items = window.extractedInvoiceItems || [];
  if (countEl) countEl.textContent = `(${items.length})`;
  listEl.innerHTML = "";

  items.forEach((item, idx) => {
    listEl.innerHTML += `
      <div class="flex flex-wrap gap-2">
        <input type="text" list="known-products-datalist" value="${escapeHtml(item.nume)}" placeholder="Nume produs (ex.: Carne de pui)" oninput="updateInvItem(${idx}, 'nume', this.value)"
          class="figma-input min-w-40 flex-1" />
        <input type="number" step="0.001" min="0.001" value="${escapeHtml(item.cantitate)}" oninput="updateInvItem(${idx}, 'cantitate', this.value)"
          class="figma-input w-24" />
        <select onchange="updateInvItem(${idx}, 'unitate', this.value)" class="figma-input w-24">
          <option value="kg" ${item.unitate === "kg" ? "selected" : ""}>kg</option>
          <option value="L" ${item.unitate === "L" ? "selected" : ""}>L</option>
          <option value="buc" ${item.unitate === "buc" ? "selected" : ""}>buc</option>
        </select>
        <button type="button" onclick="removeInvItem(${idx})" class="figma-btn-secondary text-red-300">✕</button>
      </div>
    `;
  });
};

window.updateInvItem = (idx, field, val) => {
  if (!window.extractedInvoiceItems[idx]) return;
  if (field === "cantitate") {
    const num = parseQuantity(val);
    window.extractedInvoiceItems[idx][field] = Number.isNaN(num) ? 0 : num;
  } else {
    window.extractedInvoiceItems[idx][field] = val;
  }
};

window.removeInvItem = (idx) => {
  window.extractedInvoiceItems.splice(idx, 1);
  if (!window.extractedInvoiceItems.length) {
    window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];
  }
  window.renderExtractedInvoiceItems();
};

window.saveInvoiceToPantry = async () => {
  if (!isAdmin) {
    return window.showNotice("Doar contul de Admin poate salva produse în cămară.", "error");
  }

  const confirmBtn = document.getElementById("confirm-invoice-btn");
  const supplier = document.getElementById("inv-supplier")?.value.trim() || "Metro Cash & Carry";
  const invNumber = document.getElementById("inv-number")?.value.trim() || "FARA-NR";
  const invDateStr = document.getElementById("inv-date")?.value || "";

  let entryDateObj = new Date();
  if (invDateStr) {
    const parsed = new Date(`${invDateStr}T12:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      entryDateObj = parsed;
    }
  }
  const entryTs = Timestamp.fromDate(entryDateObj);

  const valid = mergeDuplicateInvoiceItems(window.extractedInvoiceItems || []);
  window.extractedInvoiceItems = valid.length ? valid : [{ nume: "", cantitate: 1, unitate: "kg" }];
  window.renderExtractedInvoiceItems();

  if (!valid.length) {
    return window.showNotice("Adaugă cel puțin un produs valid cu cantitate mai mare ca 0.", "error");
  }

  if (confirmBtn) confirmBtn.disabled = true;
  const originalButtonText = confirmBtn?.textContent || "";
  if (confirmBtn) confirmBtn.textContent = "Se salvează în cămară…";
  let savedCount = 0;

  try {
    const batch = writeBatch(db);
    for (const item of valid) {
      const qtyRounded = Number(item.cantitate.toFixed(3));
      const catStr = guessCategory(item.nume);
      const nowTs = Timestamp.now();

      batch.set(doc(collection(db, "provizii")), {
        nume: item.nume,
        categorie: catStr,
        cantitate_initiala: qtyRounded,
        cantitate_ramasa: qtyRounded,
        unitate: item.unitate,
        furnizor: supplier,
        nr_factura: invNumber,
        data_intrare: entryTs
      });

      batch.set(doc(collection(db, "jurnal_trasabilitate")), {
        data_ora: nowTs,
        tip_operatie: "INTRARE",
        produs_nume: item.nume,
        cantitate: qtyRounded,
        unitate: item.unitate,
        furnizor_sau_motiv: supplier,
        nr_factura: invNumber,
        responsabil: currentUserName
      });
    }
    await batch.commit();
    savedCount = valid.length;

    window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];
    window.renderExtractedInvoiceItems();

    const fileInput = document.getElementById("invoice-file-input");
    if (fileInput) fileInput.value = "";
    document.getElementById("ocr-progress-box")?.classList.add("hidden");
    document.getElementById("invoice-preview-wrap")?.classList.add("hidden");
    if (invoicePreviewUrl) {
      URL.revokeObjectURL(invoicePreviewUrl);
      invoicePreviewUrl = null;
    }

    const uploadTitle = document.getElementById("inv-upload-title");
    if (uploadTitle) {
      uploadTitle.textContent = "Încarcă poza facturii pentru detectare automată PRO";
    }

    window.switchTab("camara");
    window.showNotice(
      `Toate cele ${savedCount} produse unice au intrat în cămară și în ANSA!`,
      "success"
    );
  } catch (err) {
    console.error("Eroare salvare produse în cloud:", err);
    window.showNotice(
      getFriendlyFirebaseError(err, "Eroare la salvarea produselor în cămară."),
      "error"
    );
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = originalButtonText;
    }
  }
};

window.renderExtractedInvoiceItems();

document.getElementById("add-shopping-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const nameInput = document.getElementById("shop-item-name");
  const qtyInput = document.getElementById("shop-item-qty");
  const unitInput = document.getElementById("shop-item-unit");

  const name = nameInput?.value.trim() || "";
  const qty = parseQuantity(qtyInput?.value);
  const unit = unitInput?.value || "kg";
  if (!name || Number.isNaN(qty) || qty <= 0) return;

  try {
    const existingPending = shoppingItems.find(
      (s) => !s.cumparat && !s.taiat && normalizeFoodKey(s.nume) === normalizeFoodKey(name) && s.unitate === unit
    );

    if (existingPending) {
      await updateDoc(doc(db, "lista_cumparaturi", existingPending.id), {
        cantitate: Number((Number(existingPending.cantitate || 0) + qty).toFixed(2))
      });
      window.showNotice(`Cantitatea pentru „${name}” a fost actualizată pe listă.`, "success");
    } else {
      await addDoc(collection(db, "lista_cumparaturi"), {
        nume: name,
        cantitate: Number(qty.toFixed(2)),
        unitate: unit,
        cumparat: false,
        taiat: false,
        creat_de: currentUserName
      });
      window.showNotice(`„${name}” a fost adăugat pe listă.`, "success");
    }

    e.target.reset();
    if (qtyInput) qtyInput.value = "1";
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }
});

function renderShoppingList() {
  const box = document.getElementById("shopping-list-container");
  const summaryEl = document.getElementById("shopping-summary-text");
  const clearBoughtBtn = document.getElementById("clear-bought-btn");
  if (!box) return;

  const doneCount = shoppingItems.filter((s) => Boolean(s.cumparat || s.taiat)).length;
  const remainingCount = shoppingItems.filter((s) => !Boolean(s.cumparat || s.taiat)).length;
  const pantryShoppingStat = document.getElementById("stat-shopping-count");
  if (pantryShoppingStat) pantryShoppingStat.textContent = String(remainingCount);
  if (summaryEl) {
    summaryEl.textContent = `${doneCount} din ${shoppingItems.length} produse bifate / tăiate`;
  }
  if (clearBoughtBtn) {
    clearBoughtBtn.classList.toggle("hidden", !isAdmin || doneCount === 0);
  }

  box.innerHTML = "";
  if (!shoppingItems.length) {
    box.innerHTML = '<div class="py-10 text-center text-sm text-slate-400">Lista de cumpărături este goală. Adaugă un produs mai jos.</div>';
    return;
  }

  const sorted = [...shoppingItems].sort((a, b) => Number(Boolean(a.taiat)) - Number(Boolean(b.taiat)));

  sorted.forEach((item) => {
    const isChecked = Boolean(item.cumparat);
    const isStruck = Boolean(item.taiat);
    const safeId = escapeHtml(item.id);
    box.innerHTML += `
      <div class="my-2 flex min-h-16 items-center justify-between gap-3 rounded-2xl border ${
        isStruck ? "border-slate-800 bg-[#0b1320]/70" : "border-white/[.07] bg-[#0e1828]"
      } px-4 py-3 transition hover:border-orange-500/30">
        <div class="flex min-w-0 flex-1 items-center gap-3">
          <input
            type="checkbox"
            aria-label="Bifează ${escapeHtml(item.nume)}"
            ${isChecked ? "checked" : ""}
            onchange="toggleBought('${safeId}', this.checked)"
            class="h-6 w-6 shrink-0 cursor-pointer accent-orange-500"
          />
          <button
            type="button"
            onclick="toggleStrikeItem('${safeId}', ${!isStruck})"
            class="min-w-0 flex-1 cursor-pointer text-left"
          >
            <span class="block truncate text-sm font-medium ${
              isStruck ? "text-slate-400 line-through" : "text-white"
            }">${escapeHtml(item.nume)}</span>
            <span class="mt-0.5 block text-[11px] text-slate-400">
              ${isStruck ? "Apasă pe produs pentru a scoate tăierea" : "Apasă pe produs pentru a-l tăia"}
            </span>
          </button>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <span class="rounded-xl border border-white/[.07] bg-slate-800/90 px-3 py-1.5 text-xs font-semibold text-orange-200">
            ${Number(item.cantitate)} ${escapeHtml(item.unitate)}
          </span>
          ${
            isAdmin
              ? `<button type="button" onclick="deleteShopItem('${safeId}')" aria-label="Șterge" class="rounded-lg px-2 py-1 text-slate-400 hover:bg-red-500/10 hover:text-red-300">✕</button>`
              : ""
          }
        </div>
      </div>
    `;
  });
}

window.toggleBought = async (id, checked) => {
  try {
    await updateDoc(doc(db, "lista_cumparaturi", id), { cumparat: Boolean(checked) });
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }
};

window.toggleStrikeItem = async (id, nextStruck) => {
  try {
    await updateDoc(doc(db, "lista_cumparaturi", id), { taiat: Boolean(nextStruck) });
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }
};

window.deleteShopItem = async (id) => {
  if (!isAdmin) return;
  try {
    await deleteDoc(doc(db, "lista_cumparaturi", id));
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }
};

window.clearBoughtItems = async () => {
  if (!isAdmin) return;
  const bought = shoppingItems.filter((s) => Boolean(s.cumparat || s.taiat));
  if (!bought.length) return;
  try {
    const batch = writeBatch(db);
    bought.forEach((item) => batch.delete(doc(db, "lista_cumparaturi", item.id)));
    await batch.commit();
    window.showNotice(`Au fost eliminate ${bought.length} produse bifate / tăiate.`, "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err), "error");
  }
};

window.exportShoppingListAsImage = () => {
  if (!shoppingItems.length) {
    return window.showNotice("Lista de cumpărături este goală.", "info");
  }

  const rows = [...shoppingItems].sort((a, b) => Number(Boolean(a.taiat)) - Number(Boolean(b.taiat)));
  const width = 760;
  const rowHeight = 54;
  const headerHeight = 135;
  const footerHeight = 65;
  const height = headerHeight + rows.length * rowHeight + footerHeight;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return window.showNotice("Nu s-a putut genera imaginea.", "error");

  ctx.fillStyle = "#0b111d";
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#f97316";
  ctx.fillRect(0, 0, width, 6);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 28px Inter, Arial, sans-serif";
  ctx.fillText("Depozit Speranța — Listă de cumpărături", 36, 56);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "15px Inter, Arial, sans-serif";
  ctx.fillText(
    `Generat la ${new Date().toLocaleDateString("ro-RO")} · ${rows.length} produse`,
    36,
    88
  );

  rows.forEach((item, idx) => {
    const y = headerHeight + idx * rowHeight;
    const struck = Boolean(item.taiat);

    ctx.fillStyle = idx % 2 === 0 ? "#131d2e" : "#0f1726";
    ctx.fillRect(32, y, width - 64, rowHeight - 8);

    ctx.fillStyle = struck ? "#64748b" : "#f8fafc";
    ctx.font = "600 18px Inter, Arial, sans-serif";
    const title = `${idx + 1}. ${String(item.nume || "")}`;
    const textX = 52;
    const textY = y + 29;
    ctx.fillText(title, textX, textY);

    if (struck) {
      const textWidth = ctx.measureText(title).width;
      ctx.strokeStyle = "#fb923c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(textX, textY - 6);
      ctx.lineTo(textX + textWidth, textY - 6);
      ctx.stroke();
    }

    ctx.fillStyle = struck ? "#94a3b8" : "#fdba74";
    ctx.font = "bold 17px Inter, Arial, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`${Number(item.cantitate)} ${String(item.unitate || "")}`, width - 52, textY);
    ctx.textAlign = "left";
  });

  ctx.fillStyle = "#64748b";
  ctx.font = "13px Inter, Arial, sans-serif";
  ctx.fillText("Gestiune & Trasabilitate · Depozit Speranța", 36, height - 24);

  const link = document.createElement("a");
  link.download = `Lista_Cumparaturi_Speranta_${localDateInputValue()}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();

  window.showNotice("Lista de cumpărături a fost exportată ca imagine PNG!", "success");
};

window.handleMenuExcelUpload = async (inputEl) => {
  const file = inputEl?.files?.[0];
  if (!file) return;
  if (!isAdmin) {
    inputEl.value = "";
    return window.showNotice("Doar Adminul poate importa meniul.", "error");
  }
  if (!window.XLSX) {
    inputEl.value = "";
    return window.showNotice("Biblioteca Excel nu s-a încărcat încă.", "error");
  }

  try {
    const buffer = await file.arrayBuffer();
    const workbook = window.XLSX.read(buffer, { type: "array" });
    const firstSheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[firstSheetName];
    const rows = window.XLSX.utils.sheet_to_json(sheet, { defval: "" });

    if (!Array.isArray(rows) || !rows.length) {
      throw new Error("Fișierul Excel este gol sau nu are rânduri valide.");
    }

    const updatedDays = DEFAULT_MENU_10_DAYS.map((d) => ({
      dayNum: d.dayNum,
      meal: d.meal,
      items: []
    }));

    let importedRowsCount = 0;

    for (const row of rows) {
      const entries = Object.entries(row);
      const getVal = (...keys) => {
        for (const k of keys) {
          const found = entries.find(([col]) => col.trim().toLowerCase() === k.toLowerCase());
          if (found && String(found[1]).trim() !== "") return String(found[1]).trim();
        }
        return "";
      };

      const rawDay = getVal("ziua", "zi", "day", "daynum", "ziua din meniu");
      const dayMatch = rawDay.match(/(\d{1,2})/);
      const dayNum = dayMatch ? Math.min(10, Math.max(1, parseInt(dayMatch[1], 10))) : null;
      if (!dayNum) continue;

      const idx = dayNum - 1;
      const mealName = getVal("preparat", "masa", "meniu", "meal", "felul");
      if (mealName) {
        updatedDays[idx].meal = mealName;
      }

      const ingName = getVal("ingredient", "produs", "aliment", "item", "name");
      const rawQty = getVal("cantitate", "qty", "cant", "gramaj");
      const rawUnit = getVal("unitate", "unit", "um").toLowerCase();

      if (ingName) {
        const qtyNum = parseQuantity(rawQty);
        const unitNorm =
          rawUnit === "l" || rawUnit === "litru" || rawUnit === "litri"
            ? "L"
            : rawUnit === "buc" || rawUnit === "bucati" || rawUnit === "bucăți"
            ? "buc"
            : "kg";

        updatedDays[idx].items.push({
          name: ingName,
          qty40: Number.isFinite(qtyNum) && qtyNum > 0 ? Number(qtyNum.toFixed(3)) : 1,
          unit: unitNorm
        });
        importedRowsCount++;
      }
    }

    if (importedRowsCount === 0) {
      throw new Error("Nu am găsit coloanele Ziua / Ingredient / Cantitate. Verifică antetul din Excel.");
    }

    updatedDays.forEach((d, i) => {
      if (!d.items.length) {
        d.items = DEFAULT_MENU_10_DAYS[i].items.map((it) => ({ ...it }));
      }
    });

    const nextConfig = {
      refDate: menu10DaysConfig.refDate,
      refDay: menu10DaysConfig.refDay,
      days: updatedDays,
      updatedAt: Timestamp.now()
    };

    menu10DaysConfig = {
      refDate: nextConfig.refDate,
      refDay: nextConfig.refDay,
      days: nextConfig.days
    };

    await setDoc(doc(db, "setari_aplicatie", "meniu_10_zile"), nextConfig, { merge: true });
    updateKnownProductsDatalist();
    window.renderMenu10Days();
    renderDashboardMenu();
    window.showNotice(`Meniul din Excel (${importedRowsCount} ingrediente) a fost sincronizat în timp real!`, "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Eroare la importul meniului din Excel."), "error");
  } finally {
    inputEl.value = "";
  }
};

function getMondayOfDate(dateStr) {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    now.setHours(12, 0, 0, 0);
    const diffNow = (now.getDay() + 6) % 7;
    now.setDate(now.getDate() - diffNow);
    return now;
  }
  const day = d.getDay();
  const diff = (day + 6) % 7;
  d.setDate(d.getDate() - diff);
  return d;
}

function getWorkdayCycleIndex(targetDate, refDateStr, refDay1to10) {
  const refMonday = getMondayOfDate(refDateStr);
  const targetMonday = getMondayOfDate(targetDate.toISOString().slice(0, 10));
  const weeksDiff = Math.round((targetMonday.getTime() - refMonday.getTime()) / (7 * 86400000));
  const dayOfWeekIdx = (targetDate.getDay() + 6) % 7;
  const refDateObj = new Date(`${refDateStr}T12:00:00`);
  const refDayOfWeekIdx = Number.isNaN(refDateObj.getTime()) ? 0 : (refDateObj.getDay() + 6) % 7;
  const workdaysDiff = weeksDiff * 5 + (dayOfWeekIdx - refDayOfWeekIdx);
  const startIdx = ((Number(refDay1to10) || 1) - 1 + 10) % 10;
  return (((startIdx + workdaysDiff) % 10) + 10) % 10;
}

function getWeekDates(weekOffset) {
  const todayMonday = getMondayOfDate(localDateInputValue());
  todayMonday.setDate(todayMonday.getDate() + weekOffset * 7);
  return Array.from({ length: 5 }, (_, i) => {
    const d = new Date(todayMonday.getTime() + i * 86400000);
    const cycleIdx = getWorkdayCycleIndex(d, menu10DaysConfig.refDate, menu10DaysConfig.refDay);
    return {
      date: d,
      shortDate: d.toLocaleDateString("ro-RO", { day: "2-digit", month: "2-digit" }),
      dayShort: ["Luni", "Marți", "Miercuri", "Joi", "Vineri"][i],
      fullDate: d.toLocaleDateString("ro-RO", { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
      cycleIdx,
      plan: menu10DaysConfig.days[cycleIdx]
    };
  });
}

function renderDashboardMenu() {
  const mealEl = document.getElementById("dashboard-meal-name");
  const dateEl = document.getElementById("dashboard-meal-date");
  if (!mealEl || !dateEl) return;
  const today = new Date();
  const weekday = today.getDay();
  const dayOffset = weekday >= 1 && weekday <= 5 ? weekday - 1 : 0;
  const nextMeal = getWeekDates(0)[dayOffset];
  if (!nextMeal?.plan) return;
  mealEl.textContent = nextMeal.plan.meal;
  dateEl.textContent = nextMeal.fullDate;
}

async function loadSavedMenu10Days() {
  try {
    const snap = await getDoc(doc(db, "setari_aplicatie", "meniu_10_zile"));
    if (snap.exists()) {
      const data = snap.data();
      menu10DaysConfig = {
        refDate: data.refDate || "2026-11-23",
        refDay: data.refDay || 5,
        days: Array.isArray(data.days) && data.days.length === 10 ? data.days : DEFAULT_MENU_10_DAYS
      };
    }
  } catch {}

  const refDateEl = document.getElementById("menu-ref-date");
  const refDayEl = document.getElementById("menu-ref-day");
  if (refDateEl) refDateEl.value = menu10DaysConfig.refDate;
  if (refDayEl) refDayEl.value = String(menu10DaysConfig.refDay);

  updateKnownProductsDatalist();
  window.renderMenu10Days();
}

window.saveMenuReferenceSettings = async () => {
  window.renderMenu10Days();
  if (!isAdmin) return;
  try {
    await setDoc(
      doc(db, "setari_aplicatie", "meniu_10_zile"),
      { refDate: menu10DaysConfig.refDate, refDay: menu10DaysConfig.refDay },
      { merge: true }
    );
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Setările meniului nu au putut fi sincronizate."), "error");
  }
};

window.selectMenuWeek = (weekIdx) => {
  selectedMenuWeek = weekIdx;
  isEditingMenuDay = false;
  window.renderMenu10Days();
};

window.selectMenuDayOffset = (offset) => {
  selectedMenuDayOffset = offset;
  isEditingMenuDay = false;
  window.renderMenu10Days();
};

window.renderMenu10Days = () => {
  const refDateEl = document.getElementById("menu-ref-date");
  const refDayEl = document.getElementById("menu-ref-day");
  if (refDateEl?.value) menu10DaysConfig.refDate = refDateEl.value;
  if (refDayEl?.value) menu10DaysConfig.refDay = Math.min(10, Math.max(1, parseInt(refDayEl.value, 10) || 1));

  const week0 = getWeekDates(0);
  const week1 = getWeekDates(1);
  const activeWeekDays = selectedMenuWeek === 0 ? week0 : week1;
  const activeDay = activeWeekDays[selectedMenuDayOffset] || activeWeekDays[0];

  const statusEl = document.getElementById("cycle-status-text");
  if (statusEl) {
    statusEl.textContent = `Azi (${week0[0].shortDate}): Ziua ${week0[0].cycleIdx + 1}/10 (${week0[0].plan.meal}) · Next Week (${week1[0].shortDate}): Ziua ${week1[0].cycleIdx + 1}/10 (${week1[0].plan.meal})`;
  }

  const w0Dates = document.getElementById("week-dates-0");
  const w1Dates = document.getElementById("week-dates-1");
  if (w0Dates) w0Dates.textContent = `${week0[0].shortDate} — ${week0[4].shortDate}`;
  if (w1Dates) w1Dates.textContent = `${week1[0].shortDate} — ${week1[4].shortDate}`;

  const w0Btn = document.getElementById("week-btn-0");
  const w1Btn = document.getElementById("week-btn-1");
  if (w0Btn && w1Btn) {
    w0Btn.className =
      selectedMenuWeek === 0
        ? "min-h-20 rounded-2xl border border-orange-500/50 bg-orange-500/10 p-3 text-left"
        : "min-h-20 rounded-2xl border border-slate-700 bg-[#101a2a] p-3 text-left";
    w1Btn.className =
      selectedMenuWeek === 1
        ? "min-h-20 rounded-2xl border border-orange-500/50 bg-orange-500/10 p-3 text-left"
        : "min-h-20 rounded-2xl border border-slate-700 bg-[#101a2a] p-3 text-left";
    const t0 = document.getElementById("week-title-0");
    const t1 = document.getElementById("week-title-1");
    if (t0) t0.className = `block text-sm font-semibold ${selectedMenuWeek === 0 ? "text-orange-300" : "text-slate-100"}`;
    if (t1) t1.className = `block text-sm font-semibold ${selectedMenuWeek === 1 ? "text-orange-300" : "text-slate-100"}`;
  }

  const tabsEl = document.getElementById("menu-day-tabs");
  if (tabsEl) {
    tabsEl.innerHTML = activeWeekDays
      .map(
        (d, idx) => `
        <button type="button" onclick="selectMenuDayOffset(${idx})"
          class="flex min-h-[68px] flex-col items-center justify-center gap-1 rounded-xl ${
            selectedMenuDayOffset === idx ? "bg-orange-500 text-[#190e06]" : "text-slate-300 hover:bg-slate-800"
          }">
          <span class="text-sm font-medium">${escapeHtml(d.dayShort)}</span>
          <span class="text-xs">${escapeHtml(d.shortDate)}</span>
        </button>
      `
      )
      .join("");
  }

  const kickerEl = document.getElementById("day-card-kicker");
  const cardDateEl = document.getElementById("day-card-date");
  const mealTitleEl = document.getElementById("day-meal-title");
  const ingCountEl = document.getElementById("day-ingredients-count");
  const ingListEl = document.getElementById("day-ingredients-list");

  if (kickerEl) {
    kickerEl.textContent = `${selectedMenuWeek === 0 ? "SĂPTĂMÂNA CURENTĂ" : "NEXT WEEK"} · ZIUA ${activeDay.cycleIdx + 1} DIN 10`;
  }
  if (cardDateEl) {
    cardDateEl.textContent = activeDay.fullDate.charAt(0).toUpperCase() + activeDay.fullDate.slice(1);
  }
  if (mealTitleEl) mealTitleEl.textContent = activeDay.plan.meal;
  if (ingCountEl) ingCountEl.textContent = `${activeDay.plan.items.length} ingrediente`;
  if (ingListEl) {
    ingListEl.innerHTML = activeDay.plan.items
      .map(
        (it) => `
        <li class="flex min-h-14 items-center gap-3 border-b border-slate-700/70 py-3 text-sm last:border-0">
          <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-orange-400"></span>
          <span>${escapeHtml(it.name)} — ${escapeHtml(it.qty40)} ${escapeHtml(it.unit)}</span>
        </li>
      `
      )
      .join("");
  }

  document.getElementById("day-view-mode")?.classList.toggle("hidden", isEditingMenuDay);
  document.getElementById("day-edit-form")?.classList.toggle("hidden", !isEditingMenuDay);
  const editBtn = document.getElementById("toggle-edit-day-btn");
  if (editBtn) editBtn.textContent = isEditingMenuDay ? "Anulează" : "Editează";
  renderDashboardMenu();
};

window.toggleEditSelectedMenuDay = () => {
  const weekDays = selectedMenuWeek === 0 ? getWeekDates(0) : getWeekDates(1);
  const activeDay = weekDays[selectedMenuDayOffset];
  isEditingMenuDay = !isEditingMenuDay;
  if (isEditingMenuDay && activeDay) {
    const mealInput = document.getElementById("edit-day-meal");
    const ingInput = document.getElementById("edit-day-ingredients");
    if (mealInput) mealInput.value = activeDay.plan.meal;
    if (ingInput) {
      ingInput.value = activeDay.plan.items.map((it) => `${it.name} — ${it.qty40} ${it.unit}`).join("\n");
    }
  }
  window.renderMenu10Days();
};

document.getElementById("day-edit-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const weekDays = selectedMenuWeek === 0 ? getWeekDates(0) : getWeekDates(1);
  const activeDay = weekDays[selectedMenuDayOffset];
  if (!activeDay) return;

  const meal = document.getElementById("edit-day-meal")?.value.trim() || "";
  const lines = (document.getElementById("edit-day-ingredients")?.value || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsedItems = lines
    .map((line) => {
      const m = line.match(/^(.+?)\s*[—:-]\s*(\d+(?:[.,]\d+)?)\s*(kg|l|buc)$/i);
      if (!m) return null;
      return {
        name: m[1].trim(),
        qty40: parseFloat(m[2].replace(",", ".")),
        unit: m[3].toLowerCase() === "l" ? "L" : m[3].toLowerCase() === "buc" ? "buc" : "kg"
      };
    })
    .filter(Boolean);

  if (!meal || !parsedItems.length) {
    return window.showNotice("Scrie preparatul și cel puțin un ingredient valid (ex.: Cartofi — 4.4 kg).", "error");
  }

  menu10DaysConfig.days[activeDay.cycleIdx] = {
    dayNum: activeDay.cycleIdx + 1,
    meal,
    items: parsedItems
  };

  isEditingMenuDay = false;
  try {
    await setDoc(doc(db, "setari_aplicatie", "meniu_10_zile"), menu10DaysConfig, { merge: true });
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Meniul nu a putut fi sincronizat."), "error");
    return;
  }
  updateKnownProductsDatalist();
  window.renderMenu10Days();
  window.showNotice(`Ziua ${activeDay.cycleIdx + 1} din meniu a fost salvată!`, "success");
});

window.genereazaNextWeekDinMeniu10Zile = async () => {
  if (!isAdmin) return;
  const nextWeekDays = getWeekDates(1);

  const totalsMap = new Map();
  for (const nw of nextWeekDays) {
    for (const ing of nw.plan?.items || []) {
      const key = `${normalizeFoodKey(ing.name)}|${ing.unit}`;
      const prev = totalsMap.get(key) || { name: ing.name.trim(), unit: ing.unit, needed: 0 };
      prev.needed = Number((prev.needed + Number(ing.qty40 || 0)).toFixed(3));
      totalsMap.set(key, prev);
    }
  }

  let addedCount = 0;
  try {
    for (const [, req] of totalsMap.entries()) {
      const reqNorm = normalizeFoodKey(req.name);
      const inStock = allProvizii
        .filter((p) => normalizeFoodKey(p.nume) === reqNorm && p.unitate === req.unit)
        .reduce((acc, p) => acc + Number(p.cantitate_ramasa || 0), 0);

      const deficit = Number((req.needed - inStock).toFixed(2));
      if (deficit > 0) {
        const existingPending = shoppingItems.find(
          (s) => !s.cumparat && normalizeFoodKey(s.nume) === reqNorm && s.unitate === req.unit
        );
        if (existingPending) {
          const currentQty = Number(existingPending.cantitate || 0);
          const nextQty = existingPending.creat_de === "NextWeek (40 porții)"
            ? deficit
            : Math.max(currentQty, deficit);
          if (Math.abs(currentQty - nextQty) >= 0.01) {
            await updateDoc(doc(db, "lista_cumparaturi", existingPending.id), {
              cantitate: Number(nextQty.toFixed(2)),
              creat_de: existingPending.creat_de || "NextWeek (40 porții)"
            });
            addedCount++;
          }
        } else {
          await addDoc(collection(db, "lista_cumparaturi"), {
            nume: req.name,
            cantitate: deficit,
            unitate: req.unit,
            cumparat: false,
            taiat: false,
            creat_de: "NextWeek (40 porții)"
          });
          addedCount++;
        }
      }
    }

    window.showNotice(
      addedCount > 0
        ? `S-au actualizat ${addedCount} produse pe lista de cumpărături pentru Next Week (40 porții)!`
        : "Ai deja stoc suficient în cămară pentru Next Week (40 porții)!",
      "success"
    );
    window.switchTab("cumparaturi");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Eroare la calcularea cumpărăturilor."), "error");
  }
};

window.renderMenu10Days();

let currentReportRows = [];

window.exportPantryExcel = () => {
  if (!isAdmin) return;
  if (!window.XLSX) return window.showNotice("Biblioteca de export Excel nu este disponibilă.", "error");
  const rows = Array.from(getGroupedPantryProducts(allProvizii).values()).map((product) => ({
    Produs: product.name,
    Categorie: product.category,
    "Stoc disponibil": product.amount,
    Unitate: product.unit,
    "Stoc inițial": product.initial,
    "Data celui mai vechi lot": product.oldestDate.toLocaleDateString("ro-RO"),
    "Zile în stoc": product.maxDays,
    "Loturi active": product.lots.length,
    Furnizori: Array.from(new Set(product.lots.map((lot) => lot.furnizor).filter(Boolean))).join(", "),
    Facturi: Array.from(new Set(product.lots.map((lot) => lot.nr_factura).filter(Boolean))).join(", ")
  }));
  if (!rows.length) return window.showNotice("Cămara nu are produse active de exportat.", "info");
  const sheet = window.XLSX.utils.json_to_sheet(rows);
  sheet["!cols"] = [{ wch: 28 }, { wch: 22 }, { wch: 17 }, { wch: 10 }, { wch: 14 }, { wch: 24 }, { wch: 12 }, { wch: 13 }, { wch: 28 }, { wch: 26 }];
  const book = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(book, sheet, "Stoc activ");
  window.XLSX.writeFile(book, `Stoc_Depozit_Speranta_${localDateInputValue()}.xlsx`);
  window.showNotice(`Raportul de stoc a fost exportat (${rows.length} produse).`, "success");
};

window.loadAnseReport = async () => {
  if (!isAdmin) return;
  const startStr = document.getElementById("ansa-start-date")?.value || "";
  const endStr = document.getElementById("ansa-end-date")?.value || "";
  const tbody = document.getElementById("ansa-table-body");
  const summaryEl = document.getElementById("ansa-summary-text");
  if (!tbody) return;

  try {
    const qAnse = query(collection(db, "jurnal_trasabilitate"), orderBy("data_ora", "desc"));
    const snap = await getDocs(qAnse);

    const startDate = startStr ? new Date(`${startStr}T00:00:00`) : null;
    const endDate = endStr ? new Date(`${endStr}T23:59:59`) : null;

    currentReportRows = [];
    tbody.innerHTML = "";

    snap.forEach((d) => {
      const row = d.data();
      const dt = row.data_ora?.toDate ? row.data_ora.toDate() : new Date();
      if (startDate && !Number.isNaN(startDate.getTime()) && dt < startDate) return;
      if (endDate && !Number.isNaN(endDate.getTime()) && dt > endDate) return;

      currentReportRows.push({
        "Data & Ora": dt.toLocaleString("ro-RO"),
        Operațiune: row.tip_operatie,
        Produs: row.produs_nume,
        Cantitate: row.cantitate,
        Unitate: row.unitate,
        "Furnizor / Motiv": row.furnizor_sau_motiv || "",
        "Nr. Factură": row.nr_factura || "",
        Responsabil: row.responsabil || ""
      });

      const badge =
        row.tip_operatie === "INTRARE"
          ? '<span class="rounded-md bg-emerald-500/10 px-2 py-1 text-xs text-emerald-300">INTRARE</span>'
          : '<span class="rounded-md bg-red-500/10 px-2 py-1 text-xs text-red-300">IEȘIRE</span>';

      tbody.innerHTML += `
        <tr class="border-b border-slate-700">
          <td class="p-3.5">${escapeHtml(dt.toLocaleString("ro-RO"))}</td>
          <td class="p-3.5">${badge}</td>
          <td class="p-3.5">${escapeHtml(row.produs_nume)}</td>
          <td class="p-3.5">${Number(row.cantitate)} ${escapeHtml(row.unitate)}</td>
          <td class="p-3.5">${escapeHtml(row.furnizor_sau_motiv || "-")}<span class="mt-1 block text-xs text-slate-300">#${escapeHtml(row.nr_factura || "-")}</span></td>
          <td class="p-3.5">${escapeHtml(row.responsabil || "-")}</td>
        </tr>
      `;
    });

    if (summaryEl) {
      summaryEl.textContent = `${currentReportRows.length} operațiuni înregistrate · ${startStr || ""} — ${endStr || ""}`;
    }

    if (!currentReportRows.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="py-12 text-center text-sm text-slate-300">Nicio operațiune în acest interval.</td></tr>';
    }
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Eroare la încărcarea raportului ANSA."), "error");
  }
};

window.exportAnseExcel = () => {
  if (!currentReportRows.length) {
    return window.showNotice("Apasă mai întâi «Afișează» pentru a încărca raportul.", "error");
  }
  if (!window.XLSX) {
    return window.showNotice("Biblioteca de export Excel nu este disponibilă.", "error");
  }
  const ws = window.XLSX.utils.json_to_sheet(currentReportRows);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, "Raport_ANSA");
  window.XLSX.writeFile(wb, `Raport_ANSA_Depozit_Speranta_${new Date().toISOString().slice(0, 10)}.xlsx`);
  window.showNotice("Raportul Excel a fost descărcat!", "success");
};
