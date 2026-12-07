import { auth, db, messaging, getToken } from "./firebase-config.js";
import { MENU_2026_2027 } from "./menu-2026-2027.js";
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
  isLikelyInvoiceProductName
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
let selectedShoppingMenuDays = new Set([1, 2]);
let isEditingMenuDay = false;
let isGeneratingMenuShoppingList = false;
let unsubProvizii = null;
let unsubShopping = null;
let unsubUsageHistory = null;
let unsubMenuSettings = null;
let unsubUsersList = null;
let invoicePreviewUrl = null;
let sharedOcrWorker = null;
let realtimeListenerState = { pantry: false, shopping: false, usage: false };

window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];

// --- MENIU OFICIAL 2026–2027 (40 PORȚII) ---
const MENU_SOURCE_VERSION = "meniu-copii-2026-2027-v1";
const MENU_CYCLE_START = "2026-12-07";
const DEFAULT_MENU_10_DAYS = MENU_2026_2027;

function cloneDefaultMenuDays() {
  return JSON.parse(JSON.stringify(DEFAULT_MENU_10_DAYS));
}

let menu10DaysConfig = {
  sourceVersion: MENU_SOURCE_VERSION,
  refDate: MENU_CYCLE_START,
  refDay: 6,
  days: cloneDefaultMenuDays()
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

const FOOD_NAME_ALIASES = new Map([
  ["arza lba", "Varză albă"],
  ["arza alba", "Varză albă"],
  ["varza", "Varză albă"],
  ["varza alba", "Varză albă"],
  ["oua", "Ouă"],
  ["oua de gaina", "Ouă"],
  ["oua de gaina l fine life", "Ouă"],
  ["fileu de pui", "Piept de pui"],
  ["carne de porcina degresata", "Carne de porc"],
  ["gamba sold de pui fara piele", "Pulpe de pui"],
  ["cascaval", "Cașcaval"],
  ["branza vaca", "Brânză de vaci"],
  ["branza de vaca", "Brânză de vaci"],
  ["pulpa porc f os degresata gst", "Carne de porc"],
  ["pulpa porc", "Carne de porc"],
  ["ardei kapia rosu", "Ardei dulci"],
  ["ardei kapia", "Ardei dulci"],
  ["ceai negru", "Ceai plicuri"],
  ["lapte pasteurizat", "Lapte"],
  ["tomate in suc", "Tomate în suc propriu"],
  ["rosii in suc", "Tomate în suc propriu"],
  ["pasta de tomate", "Pastă de tomate"],
  ["tomate in suc propriu", "Tomate în suc propriu"],
  ["ceai plicuri", "Ceai plicuri"],
  ["ulei de floarea soarelui nerafinat", "Ulei de floarea soarelui"],
  ["ulei de floarea soarelui", "Ulei de floarea soarelui"]
]);

function getMenuProductNames() {
  const names = new Set();
  for (const day of menu10DaysConfig.days || []) {
    for (const item of day.items || []) names.add(String(item.name || "").trim());
  }
  for (const item of allProvizii) {
    if (item.nume) names.add(String(item.nume).trim());
  }
  return Array.from(names).filter(Boolean);
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const previous = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = previous;
    }
  }
  return row[b.length];
}

function canonicalFoodName(rawName) {
  const raw = String(rawName || "").trim();
  const key = normalizeFoodKey(raw);
  if (!key) return raw;

  const alias = Array.from(FOOD_NAME_ALIASES.entries()).sort((a, b) => b[0].length - a[0].length)
    .find(([from]) => key === from || key.startsWith(`${from} `));
  if (alias) return alias[1];

  const catalog = getMenuProductNames();
  const exact = catalog.find((name) => normalizeFoodKey(name) === key);
  if (exact) return exact;

  if (key.length >= 6) {
    let best = null;
    for (const name of catalog) {
      const candidate = normalizeFoodKey(name);
      if (candidate.length < 4) continue;
      const score = 1 - editDistance(key, candidate) / Math.max(key.length, candidate.length);
      if (!best || score > best.score) best = { name, score };
    }
    if (best?.score >= 0.72) return best.name;
  }
  return raw.replace(/\s+/g, " ");
}

function formatMenuText(value) {
  let text = String(value || "").replace(/\s+/g, " ").trim();
  const corrections = [
    [/brînză/gi, "brânză"], [/smîntînă/gi, "smântână"], [/lămâe/gi, "lămâie"],
    [/grîu/gi, "grâu"], [/pînă/gi, "până"], [/pîrjoală/gi, "pârjoală"],
    [/naut/gi, "năut"], [/tocanita/gi, "tocănița"], [/friptura/gi, "friptură"],
    [/supa crema/gi, "supă cremă"], [/fasole\/\s*năut/gi, "Fasole / năut"],
    [/lamaie/gi, "lămâie"]
  ];
  for (const [pattern, replacement] of corrections) {
    text = text.replace(pattern, (match) => (/^[A-ZĂÂÎȘȚ]/.test(match)
      ? `${replacement.charAt(0).toLocaleUpperCase("ro-RO")}${replacement.slice(1)}`
      : replacement));
  }
  return text;
}

function getMenuMealLines(plan = {}) {
  if (Array.isArray(plan.meals) && plan.meals.length) return plan.meals.map(formatMenuText).filter(Boolean);
  return String(plan.meal || "").split(/\s*·\s*/).map(formatMenuText).filter(Boolean);
}

function canonicalFoodKey(name) {
  return normalizeFoodKey(canonicalFoodName(name));
}

function inferredFoodUnit(name, existingUnit = "kg") {
  const key = normalizeFoodKey(canonicalFoodName(name));
  if (key === "oua" || key === "ceai plicuri") return "buc";
  return existingUnit || "kg";
}

function normalizePantryUnit(name, rawUnit) {
  const unitKey = normalizeFoodKey(rawUnit || "").replace(/[^a-z]/g, "");
  if (["buc", "bucata", "bucati", "bu", "pc", "pcs", "unit", "units"].includes(unitKey)) return "buc";
  if (["l", "lt", "litru", "litri"].includes(unitKey)) return "L";
  if (["kg", "kgs", "kilogram", "kilograme"].includes(unitKey)) return "kg";
  const inferred = inferredFoodUnit(name, rawUnit || "kg");
  return inferred === "buc" ? "buc" : inferred || "kg";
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
  const source = item?.data_intrare_reala || item?.data_intrare || item?.createdAt;
  if (!source) return new Date();
  if (typeof source.toDate === "function") return source.toDate();
  if (source instanceof Date) return source;
  const parsed = new Date(source);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function updateKnownProductsDatalist() {
  const dl = document.getElementById("known-products-datalist");
  if (!dl) return;
  const uniqueNames = new Set();
  getMenuProductNames().forEach((name) => uniqueNames.add(canonicalFoodName(name)));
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
    if (!request) {
      const user = auth.currentUser;
      const role = user?.uid === FIXED_ACCOUNT_ROLES.manager.uid ? "manager"
        : user?.uid === FIXED_ACCOUNT_ROLES.buyer.uid ? "cumparator" : null;
      if (!user || !role) return;
      let saved = false;
      try {
        saved = await persistPushTokenForRole(role, value, user.uid);
      } catch (err) {
        console.warn("Tokenul push reînnoit nu a putut fi salvat:", err);
      }
      if (saved) await updatePushOptInCard();
      return;
    }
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
      id: "depozit-updates-v2",
      name: "Actualizări Depozit",
      description: "Actualizări despre lista de cumpărături",
      importance: 4,
      visibility: 0,
      sound: "speranta_chime.wav",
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
  const copy = document.getElementById("push-opt-in-copy");
  const buttons = Array.from(document.querySelectorAll(".enable-push-btn"));
  if (!auth.currentUser) return;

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
  if (permission === "granted" && !tokenRegistered) {
    if (copy) copy.textContent = "Permisiunea este activă, dar telefonul nu s-a conectat încă. Apasă pentru a reîncerca.";
  } else if (permission === "denied") {
    if (copy) copy.textContent = "Permisiunea este blocată. Activează notificările Depozit Speranța din setările telefonului sau browserului.";
  } else if (permission === "unsupported") {
    if (copy) copy.textContent = "Acest dispozitiv sau browser nu acceptă notificări push.";
  } else if (permission === "granted" && tokenRegistered) {
    if (copy) copy.textContent = "Notificările sunt active pe acest dispozitiv.";
  } else {
    if (copy) copy.textContent = "Activează notificările pentru actualizările listei de cumpărături.";
  }
  buttons.forEach((button) => {
    button.textContent = permission === "granted" && tokenRegistered
      ? "🔔 Notificări active"
      : permission === "granted"
        ? "🔔 Reînregistrează notificările"
        : "🔔 Activează notificările";
  });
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
    bottomGrid.classList.add(isAdmin ? "grid-cols-6" : "grid-cols-1");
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
  if (!titleEl || !subEl) return;

  const map = {
    camara: ["Cămara", "Produse disponibile și loturi în stoc."],
    utilizat: ["Înregistrează consumul", "Alege produsul și cantitatea folosită."],
    cumparaturi: ["Lista de cumpărături", "Bifează produsele cumpărate."],
    factura: ["Scanează o factură", "Verifică produsele înainte de salvare."],
    meniu: ["Meniu școlar 2026–2027", "Mese și ingrediente pentru 40 de porții."],
    ansa: ["Raport de trasabilitate", "Intrări și consumuri înregistrate."]
  };

  const entry = map[tabName] || map.camara;
  titleEl.innerHTML = entry[0];
  subEl.textContent = entry[1];
};

window.switchTab = (tabName) => {
  let targetTab = tabName;
  const availableTabs = ["camara", "utilizat", "cumparaturi", "factura", "meniu", "ansa"];
  if (!availableTabs.includes(targetTab)) targetTab = isAdmin ? "camara" : "cumparaturi";
  if (!isAdmin && ["camara", "utilizat", "factura", "meniu", "ansa"].includes(targetTab)) {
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

let menuVersionMigrationPromise = null;
let pantryDatesMigratedUid = null;
let pantryDateMigrationPromise = null;

function saveDefaultMenuVersion() {
  if (!isAdmin) return Promise.resolve();
  if (menuVersionMigrationPromise) return menuVersionMigrationPromise;
  const config = {
    sourceVersion: MENU_SOURCE_VERSION,
    refDate: menu10DaysConfig.refDate,
    refDay: menu10DaysConfig.refDay,
    days: cloneDefaultMenuDays(),
    updatedAt: Timestamp.now()
  };
  menuVersionMigrationPromise = setDoc(doc(db, "setari_aplicatie", "meniu_10_zile"), config, { merge: true })
    .then(() => {
      menu10DaysConfig = { ...config, days: cloneDefaultMenuDays() };
      updateKnownProductsDatalist();
      window.renderMenu10Days();
    })
    .finally(() => { menuVersionMigrationPromise = null; });
  return menuVersionMigrationPromise;
}

async function migratePantryEntryDatesOnce() {
  const uid = auth.currentUser?.uid;
  if (!uid || !isAdmin || pantryDatesMigratedUid === uid) return;
  const lots = allProvizii.filter((item) => item.id && !item.data_intrare_reala);
  if (!lots.length) {
    pantryDatesMigratedUid = uid;
    return;
  }

  const journal = await getDocs(query(collection(db, "jurnal_trasabilitate"), where("tip_operatie", "==", "INTRARE")));
  const entryDates = new Map();
  journal.docs.forEach((snapshot) => {
    const row = snapshot.data();
    const date = row.data_ora;
    if (!date) return;
    const invoice = normalizeFoodKey(row.nr_factura || "");
    const product = canonicalFoodKey(row.produs_nume || "");
    const key = `${invoice}|${product}`;
    const existing = entryDates.get(key);
    if (!existing || getEntryDate({ data_intrare: date }).getTime() > getEntryDate({ data_intrare: existing }).getTime()) {
      entryDates.set(key, date);
    }
  });

  const updates = lots.map((lot) => {
    const key = `${normalizeFoodKey(lot.nr_factura || "")}|${canonicalFoodKey(lot.nume || "")}`;
    const actualDate = entryDates.get(key);
    return actualDate ? { lot, actualDate } : null;
  }).filter(Boolean);

  for (let offset = 0; offset < updates.length; offset += 400) {
    const batch = writeBatch(db);
    updates.slice(offset, offset + 400).forEach(({ lot, actualDate }) => {
      const patch = { data_intrare_reala: actualDate };
      if (!lot.data_factura && lot.data_intrare) patch.data_factura = lot.data_intrare;
      batch.update(doc(db, "provizii", lot.id), patch);
    });
    await batch.commit();
  }
  pantryDatesMigratedUid = uid;
}

function migratePantryEntryDates() {
  if (pantryDateMigrationPromise) return pantryDateMigrationPromise;
  pantryDateMigrationPromise = migratePantryEntryDatesOnce().finally(() => { pantryDateMigrationPromise = null; });
  return pantryDateMigrationPromise;
}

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
        migratePantryEntryDates().catch((err) => console.warn("Data reală a loturilor nu a putut fi sincronizată:", err));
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
        if (data.sourceVersion === MENU_SOURCE_VERSION && Array.isArray(data.days) && data.days.length === 10) {
          menu10DaysConfig = {
            ...menu10DaysConfig,
            sourceVersion: data.sourceVersion,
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
        } else if (isAdmin) {
          saveDefaultMenuVersion().catch((err) => console.warn("Meniul oficial nu s-a putut sincroniza:", err));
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

    const canonicalName = canonicalFoodName(item.nume);
    const unit = normalizePantryUnit(canonicalName, item.unitate);
    const key = `${normalizeFoodKey(canonicalName)}|${unit}`;
    const entryDate = getEntryDate(item);
    const zile = Math.max(0, Math.floor((Date.now() - entryDate.getTime()) / 86400000));
    const init = Number(item.cantitate_initiala ?? rem);

    if (!grouped.has(key)) {
      grouped.set(key, {
        key,
        name: canonicalName || "Produs",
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
  const countEl = document.getElementById("pantry-current-count");
  const searchTerm = normalizeFoodKey(document.getElementById("search-pantry-input")?.value || "");
  const sortMode = document.getElementById("sort-pantry-select")?.value || "FIFO";
  const clearFilterBtn = document.getElementById("clear-pantry-filter-btn");
  if (clearFilterBtn) clearFilterBtn.classList.toggle("hidden", !searchTerm && pantryCategory === "Toate produsele");

  const activeProducts = getGroupedPantryProducts(allProvizii);
  if (countEl) countEl.textContent = `${activeProducts.size} ${activeProducts.size === 1 ? "produs" : "produse"} în stoc`;

  const filtered = allProvizii.filter((item) => {
    if (Number(item.cantitate_ramasa || 0) <= 0) return false;
    const category = item.categorie || guessCategory(item.nume);
    const matchesCategory = pantryCategory === "Toate produsele" || category === pantryCategory;
    const matchesSearch = !searchTerm ||
      normalizeFoodKey(canonicalFoodName(item.nume)).includes(searchTerm) ||
      normalizeFoodKey(item.nr_factura || "").includes(searchTerm) ||
      normalizeFoodKey(item.furnizor || "").includes(searchTerm);
    return matchesCategory && matchesSearch;
  });

  const products = Array.from(getGroupedPantryProducts(filtered).values());
  products.sort((a, b) => {
    if (sortMode === "AZ") return a.name.localeCompare(b.name, "ro");
    if (sortMode === "QTY_ASC") return a.amount - b.amount;
    return a.oldestDate.getTime() - b.oldestDate.getTime();
  });

  if (!container) return;
  container.innerHTML = "";
  if (!products.length) {
    container.innerHTML = '<div class="figma-panel col-span-full p-8 text-center text-sm text-slate-300">Nu există produse care corespund căutării.</div>';
    return;
  }

  products.forEach((product) => {
    const date = product.oldestDate.toLocaleDateString("ro-RO", { day: "numeric", month: "long", year: "numeric" });
    const safeName = escapeHtml(product.name);
    const safeUnit = escapeHtml(product.unit);
    container.innerHTML += `
      <article class="figma-panel p-4 sm:p-5">
        <button type="button" onclick="openLotDetailsModal('${encodeURIComponent(product.key)}')" class="w-full text-left">
          <div class="flex items-center gap-3">
            <img src="${getFoodPhoto(product.name)}" alt="${safeName}" data-fallback="${FALLBACK_FOOD_SVG}"
              onerror="if(this.src!==this.dataset.fallback)this.src=this.dataset.fallback"
              class="h-14 w-14 shrink-0 rounded-2xl object-cover bg-[#253228]" />
            <div class="min-w-0 flex-1">
              <span class="block text-xs text-slate-400">${escapeHtml(product.category)}</span>
              <h3 class="mt-0.5 truncate text-base font-semibold text-white">${safeName}</h3>
              <p class="mt-1 text-sm text-slate-300">Intrat: ${escapeHtml(date)}</p>
            </div>
            <strong class="shrink-0 text-right text-lg font-bold text-emerald-300">${product.amount}<span class="ml-1 text-xs font-medium">${safeUnit}</span></strong>
          </div>
          <span class="mt-3 block text-xs text-slate-400">${product.lots.length} ${product.lots.length === 1 ? "lot disponibil" : "loturi disponibile"} · Detalii loturi →</span>
        </button>
      </article>
    `;
  });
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
            const invoiceDate = lot.data_factura ? getEntryDate({ data_intrare: lot.data_factura }) : null;
            const zile = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 86400000));
            const rem = Number(lot.cantitate_ramasa || 0);
            const init = Number(lot.cantitate_initiala ?? rem);
            return `
              <li class="rounded-2xl border border-slate-700 bg-[#0c1524] p-4">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p class="text-xs text-slate-300">Intrat în cămară</p>
                    <p class="mt-1 text-sm font-semibold">${escapeHtml(dt.toLocaleDateString("ro-RO", { day: "numeric", month: "long", year: "numeric" }))}</p>
                    ${invoiceDate ? `<p class="mt-1 text-xs text-slate-400">Factură: ${escapeHtml(invoiceDate.toLocaleDateString("ro-RO"))}</p>` : ""}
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
    qtyInput.min = grouped.unit === "buc" ? "1" : "0.001";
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
        transaction.update(lotRefs[index], {
          cantitate_ramasa: remaining,
          unitate: normalizePantryUnit(grouped.name, lotData.unitate)
        });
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
  return normalizeInvoiceProducts(parseMetroInvoiceText(text));
}

function normalizeInvoiceProducts(items) {
  const cleanedItems = mergeDuplicateInvoiceItems((items || []).filter((item) =>
    isLikelyInvoiceProductName(item?.nume || item?.name || "")
  ));
  const normalized = cleanedItems.map((item) => {
    const name = canonicalFoodName(item?.nume || item?.name || "");
    const unit = inferredFoodUnit(name, item?.unitate || item?.unit || "kg");
    return { ...item, nume: name, unitate: unit };
  });
  return mergeDuplicateInvoiceItems(normalized);
}

function normalizeInvoiceDate(value) {
  const raw = String(value || "").trim();
  const isoMatch = raw.match(/^(20\d{2})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2].padStart(2, "0")}-${isoMatch[3].padStart(2, "0")}`;
  const match = raw.match(/^(\d{1,2})[-./](\d{1,2})[-./](20\d{2})$/);
  return match ? `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}` : "";
}

async function prepareInvoiceForVision(file) {
  const maxBytes = 5 * 1024 * 1024;
  if (!file || file.size <= maxBytes) return file;

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    const cleanup = () => URL.revokeObjectURL(objectUrl);
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        const scale = Math.min(1, 2400 / Math.max(width, height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          cleanup();
          return resolve(file);
        }
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          canvas.width = 0;
          canvas.height = 0;
          cleanup();
          resolve(blob && blob.size < file.size ? blob : file);
        }, "image/jpeg", 0.9);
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

async function scanInvoiceWithMultimodalApi(file, setProgress) {
  setProgress("Analiză multimodală factură...", 30);
  if (!auth.currentUser) throw new Error("Intră în cont înainte să scanezi o factură.");
  const visionFile = await prepareInvoiceForVision(file);
  const base64Data = await fileToBase64(visionFile);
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
        mimeType: visionFile.type || file.type || "image/jpeg"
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

    const merged = normalizeInvoiceProducts(data.items);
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

function groupTesseractWordsIntoRows(tsv) {
  const words = [];
  for (const rawLine of String(tsv || "").split(/\r?\n/)) {
    const columns = rawLine.split("\t");
    if (columns.length < 12 || Number(columns[0]) !== 5) continue;
    const text = columns.slice(11).join(" ").trim();
    const left = Number(columns[6]);
    const top = Number(columns[7]);
    const width = Number(columns[8]);
    const height = Number(columns[9]);
    const confidence = Number(columns[10]);
    if (!text || ![left, top, width, height].every(Number.isFinite)) continue;
    words.push({ text, left, top, width, height, confidence: Number.isFinite(confidence) ? confidence : 0 });
  }

  words.sort((a, b) => (a.top + a.height / 2) - (b.top + b.height / 2) || a.left - b.left);
  const rows = [];
  for (const word of words) {
    const centerY = word.top + word.height / 2;
    let bestRow = null;
    let bestDistance = Infinity;
    for (const row of rows) {
      const distance = Math.abs(row.centerY - centerY);
      const tolerance = Math.max(7, Math.min(row.height, word.height) * 0.6);
      if (distance <= tolerance && distance < bestDistance) {
        bestRow = row;
        bestDistance = distance;
      }
    }
    if (!bestRow) {
      rows.push({ centerY, height: word.height, words: [word] });
    } else {
      bestRow.words.push(word);
      const count = bestRow.words.length;
      bestRow.centerY += (centerY - bestRow.centerY) / count;
      bestRow.height = Math.max(bestRow.height, word.height);
    }
  }

  return rows.sort((a, b) => a.centerY - b.centerY).map((row) => {
    const orderedWords = row.words.sort((a, b) => a.left - b.left);
    const charCount = orderedWords.reduce((sum, word) => sum + Math.max(1, word.text.length), 0);
    const confidence = charCount
      ? orderedWords.reduce((sum, word) => sum + word.confidence * Math.max(1, word.text.length), 0) / charCount
      : null;
    return {
      text: orderedWords.map((word) => word.text).join(" ").replace(/\s+/g, " ").trim(),
      confidence: Number.isFinite(confidence) ? Math.round(confidence) : null
    };
  }).filter((row) => row.text);
}

function parseTesseractInvoiceResult(data) {
  const rows = groupTesseractWordsIntoRows(data?.tsv);
  const rowCandidates = rows.flatMap((row) => parseMetroInvoiceText(row.text).map((item) => ({
    ...item,
    ocrConfidence: row.confidence,
    ocrEvidence: row.text
  })));

  const wholeTextCandidates = parseMetroInvoiceText(data?.text || "");
  const rowKeys = new Set(rowCandidates.map((item) => invoiceItemKey(item)));
  const extraTextCandidates = wholeTextCandidates
    .filter((item) => !rowKeys.has(invoiceItemKey(item)))
    .map((item) => ({ ...item, ocrConfidence: null, ocrEvidence: "" }));
  return [...rowCandidates, ...extraTextCandidates];
}

function invoiceItemKey(item) {
  const name = canonicalFoodName(item?.nume || item?.name || "");
  const unit = inferredFoodUnit(name, item?.unitate || item?.unit || "kg");
  return `${canonicalFoodKey(name)}|${unit}`;
}

function invoiceProductNameKey(item) {
  return canonicalFoodKey(item?.nume || item?.name || "");
}

function reconcileInvoiceCandidates(aiItems, ocrItems) {
  const normalizedAi = normalizeInvoiceProducts(aiItems || []);
  const normalizedOcr = normalizeInvoiceProducts(ocrItems || []);
  const ocrConfidence = new Map();
  for (const item of ocrItems || []) {
    if (item?.ocrConfidence == null) continue;
    const confidence = Number(item?.ocrConfidence);
    if (!Number.isFinite(confidence)) continue;
    const key = invoiceProductNameKey(item);
    const current = ocrConfidence.get(key) || [];
    current.push(confidence);
    ocrConfidence.set(key, current);
  }

  const confidenceFor = (item) => {
    const values = ocrConfidence.get(invoiceProductNameKey(item)) || [];
    return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
  };
  const output = normalizedAi.map((item) => ({
    ...item,
    scanSource: "AI",
    scanReview: "Citit de AI; verifică produsul și cantitatea înainte de salvare."
  }));
  for (const ocrItem of normalizedOcr) {
    const key = invoiceItemKey(ocrItem);
    const productNameKey = invoiceProductNameKey(ocrItem);
    const match = output.find((item) => invoiceItemKey(item) === key)
      || output.find((item) => invoiceProductNameKey(item) === productNameKey);
    const confidence = confidenceFor(ocrItem);
    if (!match) {
      const review = confidence === null
        ? "Citit doar de OCR; verifică produsul și cantitatea."
        : confidence < 65
          ? `Citit doar de OCR · încredere ${confidence}%; verifică produsul și cantitatea.`
          : `Citit doar de OCR · încredere ${confidence}%; verifică rândul.`;
      output.push({ ...ocrItem, scanSource: "OCR", ocrConfidence: confidence, scanReview: review });
      continue;
    }

    match.scanSource = "AI + OCR";
    match.ocrConfidence = confidence;
    const aiQty = Number(match.cantitate || 0);
    const ocrQty = Number(ocrItem.cantitate || 0);
    if (match.unitate !== ocrItem.unitate) {
      match.scanReview = `Unități diferite: AI ${aiQty} ${match.unitate}, OCR ${ocrQty} ${ocrItem.unitate}. Verifică unitatea pe factură.`;
      continue;
    }
    const tolerance = Math.max(0.01, aiQty * 0.03);
    if (Math.abs(aiQty - ocrQty) > tolerance) {
      match.scanReview = `Cantități diferite: AI ${aiQty} ${match.unitate}, OCR ${ocrQty} ${ocrItem.unitate}. Verifică factura.`;
    } else if (confidence !== null && confidence < 65) {
      match.scanReview = `AI și OCR au citit aceeași cantitate, dar OCR are încredere mică (${confidence}%). Verifică rândul.`;
    } else {
      match.scanReview = confidence === null
        ? "Produs găsit de AI și OCR. Verifică totuși cantitatea pe factură."
        : `Produs găsit de AI și OCR · încredere OCR ${confidence}%.`;
    }
  }

  return output;
}

async function runLocalInvoiceOcr(file, setProgress) {
  const worker = await getSharedOcrWorker((progress) => {
    setProgress("OCR local · citesc rândurile tabelului...", 25 + progress * 45);
  });
  const tableImage = await createMetroEnhancedImageDataUrl(file, true);

  if (worker) {
    const tableResult = await worker.recognize(tableImage, {}, { text: true, tsv: true });
    let candidates = parseTesseractInvoiceResult(tableResult?.data);
    if (candidates.length) return candidates;

    setProgress("Tabelul nu s-a citit clar · încerc factura întreagă...", 70);
    const fullImage = await createMetroEnhancedImageDataUrl(file, false);
    const fullResult = await worker.recognize(fullImage, {}, { text: true, tsv: true });
    detectMetroHeader(fullResult?.data?.text || "");
    return parseTesseractInvoiceResult(fullResult?.data);
  }

  if (window.Tesseract && typeof window.Tesseract.recognize === "function") {
    const result = await window.Tesseract.recognize(tableImage, "ron+eng");
    return parseMetroInvoiceText(result?.data?.text || "").map((item) => ({
      ...item,
      ocrConfidence: result?.data?.confidence != null && Number.isFinite(Number(result.data.confidence)) ? Math.round(Number(result.data.confidence)) : null,
      ocrEvidence: ""
    }));
  }
  return [];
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
    setProgress("Analizez factura cu AI și OCR local...", 12);
    const [aiResult, ocrResult] = await Promise.allSettled([
      scanInvoiceWithMultimodalApi(file, () => {}),
      runLocalInvoiceOcr(file, setProgress)
    ]);
    const aiItems = aiResult.status === "fulfilled" && Array.isArray(aiResult.value) ? aiResult.value : [];
    const ocrItems = ocrResult.status === "fulfilled" && Array.isArray(ocrResult.value) ? ocrResult.value : [];

    setProgress("Compar rândurile citite și cantitățile...", 88);
    const combined = reconcileInvoiceCandidates(aiItems, ocrItems);

    if (combined.length > 0) {
      window.extractedInvoiceItems = combined;
      window.renderExtractedInvoiceItems();
      const reviewCount = combined.filter((item) => item.scanReview && !item.scanReview.startsWith("Produs găsit de AI și OCR")).length;
      setProgress(`AI și OCR au identificat ${combined.length} produse · verifică marcajele`, 100);
      window.showNotice(
        `AI și OCR au identificat ${combined.length} produse. ${reviewCount ? `${reviewCount} rânduri cer verificare atentă.` : "Verifică lista înainte de salvare."}`,
        reviewCount ? "info" : "success"
      );
    } else {
      if (!Array.isArray(window.extractedInvoiceItems) || !window.extractedInvoiceItems.length) {
        window.extractedInvoiceItems = [{ nume: "", cantitate: 1, unitate: "kg" }];
      }
      window.renderExtractedInvoiceItems();
      setProgress("Nu am putut confirma rânduri de produse", 100);
      window.showNotice("Nu am putut citi sigur produsele. Încearcă o fotografie dreaptă, luminoasă, cu tabelul și cantitățile vizibile, apoi verifică sau introdu produsele manual.", "info");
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
    const reviewTone = item.scanReview?.startsWith("Produs găsit de AI și OCR")
      ? "text-emerald-300"
      : item.scanReview
        ? "text-amber-200"
        : "text-slate-400";
    const sourceLabel = item.scanSource === "AI + OCR"
      ? "AI + OCR"
      : item.scanSource === "OCR"
        ? `OCR${item.ocrConfidence != null && Number.isFinite(Number(item.ocrConfidence)) ? ` · ${Math.round(Number(item.ocrConfidence))}%` : ""}`
        : item.scanSource === "AI"
          ? "AI"
          : "Manual";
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
        <p data-scan-review="${idx}" class="w-full px-1 text-xs ${reviewTone}"><span class="font-semibold">${escapeHtml(sourceLabel)}</span>${item.scanReview ? ` · ${escapeHtml(item.scanReview)}` : ""}</p>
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
  const reviewEl = document.querySelector(`[data-scan-review="${idx}"]`);
  if (reviewEl) {
    reviewEl.className = "w-full px-1 text-xs text-sky-300";
    reviewEl.innerHTML = "Valoare modificată manual · verificată de manager.";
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

  const entryTs = Timestamp.now();
  let invoiceTs = null;
  if (invDateStr) {
    const parsed = new Date(`${invDateStr}T12:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      invoiceTs = Timestamp.fromDate(parsed);
    }
  }

  const valid = normalizeInvoiceProducts(window.extractedInvoiceItems || []);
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
        data_intrare: entryTs,
        data_intrare_reala: entryTs,
        data_factura: invoiceTs
      });

      batch.set(doc(collection(db, "jurnal_trasabilitate")), {
        data_ora: nowTs,
        data_factura: invoiceTs,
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
      (s) => s.creat_de !== "NextWeek (40 porții)" && !String(s.creat_de || "").startsWith("MENU2026-2027:") &&
        !s.cumparat && !s.taiat && normalizeFoodKey(s.nume) === normalizeFoodKey(name) && s.unitate === unit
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

  const doneCount = shoppingItems.filter((s) => Boolean(s.cumparat)).length;
  const legacyStruckCount = shoppingItems.filter((s) => !s.cumparat && s.taiat).length;
  const remainingCount = shoppingItems.filter((s) => !Boolean(s.cumparat)).length;
  const pantryShoppingStat = document.getElementById("stat-shopping-count");
  if (pantryShoppingStat) pantryShoppingStat.textContent = String(remainingCount);
  if (summaryEl) {
    summaryEl.textContent = `${doneCount} din ${shoppingItems.length} produse bifate / tăiate`;
  }
  if (clearBoughtBtn) {
    clearBoughtBtn.classList.toggle("hidden", !isAdmin || doneCount + legacyStruckCount === 0);
  }

  box.innerHTML = "";
  if (!shoppingItems.length) {
    box.innerHTML = '<div class="py-10 text-center text-sm text-slate-400">Lista de cumpărături este goală. Adaugă un produs mai jos.</div>';
    return;
  }

  const sorted = [...shoppingItems].sort((a, b) => Number(Boolean(a.cumparat)) - Number(Boolean(b.cumparat)));

  sorted.forEach((item) => {
    const isChecked = Boolean(item.cumparat);
    const isStruck = isChecked;
    const safeId = escapeHtml(item.id);
    box.innerHTML += `
      <div class="my-2 flex min-h-16 items-center justify-between gap-3 rounded-2xl border ${
        isStruck ? "border-slate-800 bg-[#0b1320]/70" : "border-white/[.07] bg-[#0e1828]"
      } px-4 py-3 transition hover:border-orange-500/30">
        <button type="button" aria-pressed="${isChecked}" aria-label="${isChecked ? "Readu în listă" : "Marchează cumpărat"}: ${escapeHtml(item.nume)}"
          onclick="toggleBought('${safeId}', ${!isChecked})"
          class="flex min-w-0 flex-1 cursor-pointer items-center text-left">
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium ${
              isStruck ? "text-slate-400 line-through" : "text-white"
            }">${escapeHtml(item.nume)}</span>
            <span class="mt-0.5 block text-[11px] text-slate-400">
              ${isStruck ? "Atins pentru a readuce în listă" : "Atinge produsul pentru a-l marca"}
            </span>
          </span>
        </button>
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

function getMenuDisplayItems(items = []) {
  const rows = [];
  const includedGroups = new Set();
  for (const item of items) {
    if (item.alternativeGroup) {
      if (includedGroups.has(item.alternativeGroup)) continue;
      includedGroups.add(item.alternativeGroup);
      const choices = items.filter((candidate) => candidate.alternativeGroup === item.alternativeGroup);
      rows.push({
        label: choices.map((choice) => `${formatMenuText(choice.name)} ${choice.qty40} ${choice.unit}`).join(" sau ")
      });
    } else {
      rows.push({ label: `${formatMenuText(item.name)} ${item.qty40} ${item.unit}` });
    }
  }
  return rows;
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
  mealEl.textContent = getMenuMealLines(nextMeal.plan).join(" · ");
  dateEl.textContent = nextMeal.fullDate;
}

async function loadSavedMenu10Days() {
  let shouldMigrate = true;
  try {
    const snap = await getDoc(doc(db, "setari_aplicatie", "meniu_10_zile"));
    if (snap.exists()) {
      const data = snap.data();
      if (data.sourceVersion === MENU_SOURCE_VERSION && Array.isArray(data.days) && data.days.length === 10) {
        const fixLegacyWeekTwoAnchor = data.refDate === MENU_CYCLE_START && Number(data.refDay) === 1;
        menu10DaysConfig = {
          sourceVersion: MENU_SOURCE_VERSION,
          refDate: data.refDate || MENU_CYCLE_START,
          refDay: fixLegacyWeekTwoAnchor ? 6 : Number(data.refDay || 6),
          days: data.days
        };
        shouldMigrate = false;
        if (fixLegacyWeekTwoAnchor && isAdmin) {
          await setDoc(
            doc(db, "setari_aplicatie", "meniu_10_zile"),
            { refDay: 6, updatedAt: Timestamp.now() },
            { merge: true }
          ).catch((err) => console.warn("Referința meniului rămâne corectată local până la sincronizare:", err));
        }
      }
    } else if (!isAdmin) {
      shouldMigrate = false;
    }
  } catch {
    shouldMigrate = false;
  }

  if (shouldMigrate && isAdmin) {
    try { await saveDefaultMenuVersion(); } catch (err) {
      console.warn("Meniul nou rămâne disponibil local până la sincronizare:", err);
    }
  }

  updateKnownProductsDatalist();
  window.renderMenu10Days();
}

window.saveMenuReferenceSettings = async () => {
  window.renderMenu10Days();
  if (!isAdmin) return;
  try {
    await setDoc(
      doc(db, "setari_aplicatie", "meniu_10_zile"),
      { sourceVersion: MENU_SOURCE_VERSION, refDate: menu10DaysConfig.refDate, refDay: menu10DaysConfig.refDay },
      { merge: true }
    );
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Setările meniului nu au putut fi sincronizate."), "error");
  }
};

window.resetMenuToOriginal = async () => {
  if (!isAdmin) return;
  if (!window.confirm("Restaurezi meniul oficial inițial din Excel pentru toate cele 10 zile? Modificările făcute manual vor fi înlocuite.")) return;

  const resetBtn = document.getElementById("menu-reset-btn");
  if (resetBtn) resetBtn.disabled = true;
  const originalMenu = {
    sourceVersion: MENU_SOURCE_VERSION,
    refDate: MENU_CYCLE_START,
    refDay: 6,
    days: cloneDefaultMenuDays(),
    updatedAt: Timestamp.now()
  };

  try {
    await setDoc(doc(db, "setari_aplicatie", "meniu_10_zile"), originalMenu, { merge: true });
    menu10DaysConfig = originalMenu;
    selectedMenuWeek = 0;
    selectedMenuDayOffset = 0;
    isEditingMenuDay = false;
    updateKnownProductsDatalist();
    window.renderMenu10Days();
    window.showNotice("Meniul oficial inițial a fost restaurat. Regenerează lista Metro ca să folosească meniul restaurat.", "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Meniul inițial nu a putut fi restaurat."), "error");
  } finally {
    if (resetBtn) resetBtn.disabled = false;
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
  if (statusEl) statusEl.textContent = "Meniu școlar 2026–2027 · 40 de porții";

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

  const shoppingDaysEl = document.getElementById("shopping-menu-days");
  if (shoppingDaysEl) {
    shoppingDaysEl.innerHTML = activeWeekDays.map((day, idx) => {
      const selected = selectedShoppingMenuDays.has(idx);
      return `<button type="button" aria-pressed="${selected}" onclick="toggleShoppingMenuDay(${idx})"
        class="min-h-12 rounded-xl border px-1.5 py-2 text-center text-xs font-semibold ${selected ? "border-orange-400/70 bg-orange-500/15 text-orange-200" : "border-slate-700 bg-[#101a2a] text-slate-300"}">
        <span class="block">${escapeHtml(day.dayShort)}</span><span class="mt-0.5 block text-[10px] opacity-75">${escapeHtml(day.shortDate)}</span>
      </button>`;
    }).join("");
  }

  const kickerEl = document.getElementById("day-card-kicker");
  const cardDateEl = document.getElementById("day-card-date");
  const mealTitleEl = document.getElementById("day-meal-title");
  const ingCountEl = document.getElementById("day-ingredients-count");
  const ingListEl = document.getElementById("day-ingredients-list");

  if (kickerEl) {
    kickerEl.textContent = `${selectedMenuWeek === 0 ? "SĂPTĂMÂNA ÎN CURS" : "SĂPTĂMÂNA URMĂTOARE"} · ZIUA ${activeDay.cycleIdx + 1} DIN 10`;
  }
  if (cardDateEl) {
    cardDateEl.textContent = activeDay.fullDate.charAt(0).toUpperCase() + activeDay.fullDate.slice(1);
  }
  if (mealTitleEl) mealTitleEl.textContent = getMenuMealLines(activeDay.plan).join("\n");
  const displayItems = getMenuDisplayItems(activeDay.plan.items || []);
  if (ingCountEl) ingCountEl.textContent = `${displayItems.length} ${displayItems.length === 1 ? "ingredient" : "ingrediente"}`;
  if (ingListEl) {
    ingListEl.innerHTML = displayItems
      .map(
        (it) => `
        <li class="flex min-h-14 items-center gap-3 border-b border-slate-700/70 py-3 text-sm last:border-0">
          <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-orange-400"></span>
          <span>${escapeHtml(it.label)}</span>
        </li>
      `
      )
      .join("");
  }

  document.getElementById("day-view-mode")?.classList.toggle("hidden", isEditingMenuDay);
  document.getElementById("day-edit-form")?.classList.toggle("hidden", !isEditingMenuDay);
  const editBtn = document.getElementById("toggle-edit-day-btn");
  if (editBtn) editBtn.textContent = isEditingMenuDay ? "Închide editorul" : "Editează ziua / adaugă preparat";
  const swapSelect = document.getElementById("menu-swap-target");
  if (swapSelect) swapSelect.value = String((selectedMenuDayOffset + 1) % 5);
  renderDashboardMenu();
};

window.toggleShoppingMenuDay = (offset) => {
  if (selectedShoppingMenuDays.has(offset)) selectedShoppingMenuDays.delete(offset);
  else selectedShoppingMenuDays.add(offset);
  window.renderMenu10Days();
};

window.addMenuMealLine = () => {
  if (!isAdmin) return;
  const input = document.getElementById("edit-day-meal");
  if (!input) return;
  input.value = `${input.value.trim()}${input.value.trim() ? "\n" : ""}`;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
};

window.swapSelectedMenuDay = async () => {
  if (!isAdmin) return;
  const weekDays = selectedMenuWeek === 0 ? getWeekDates(0) : getWeekDates(1);
  const otherOffset = Number(document.getElementById("menu-swap-target")?.value);
  const activeDay = weekDays[selectedMenuDayOffset];
  const otherDay = weekDays[otherOffset];
  if (!activeDay || !otherDay || activeDay.cycleIdx === otherDay.cycleIdx) return;

  const nextDays = [...menu10DaysConfig.days];
  [nextDays[activeDay.cycleIdx], nextDays[otherDay.cycleIdx]] = [nextDays[otherDay.cycleIdx], nextDays[activeDay.cycleIdx]];
  nextDays[activeDay.cycleIdx] = { ...nextDays[activeDay.cycleIdx], dayNum: activeDay.cycleIdx + 1 };
  nextDays[otherDay.cycleIdx] = { ...nextDays[otherDay.cycleIdx], dayNum: otherDay.cycleIdx + 1 };

  try {
    await setDoc(doc(db, "setari_aplicatie", "meniu_10_zile"), { ...menu10DaysConfig, days: nextDays }, { merge: true });
    menu10DaysConfig = { ...menu10DaysConfig, days: nextDays };
    updateKnownProductsDatalist();
    window.renderMenu10Days();
    const targetName = otherDay.dayShort;
    window.showNotice(`Meniurile de ${activeDay.dayShort} și ${targetName} au fost schimbate.`, "success");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Meniul nu a putut fi actualizat."), "error");
  }
};

window.toggleEditSelectedMenuDay = () => {
  if (!isAdmin) return;
  const weekDays = selectedMenuWeek === 0 ? getWeekDates(0) : getWeekDates(1);
  const activeDay = weekDays[selectedMenuDayOffset];
  isEditingMenuDay = !isEditingMenuDay;
  if (isEditingMenuDay && activeDay) {
    const mealInput = document.getElementById("edit-day-meal");
    const ingInput = document.getElementById("edit-day-ingredients");
    if (mealInput) mealInput.value = getMenuMealLines(activeDay.plan).join("\n");
    if (ingInput) {
      ingInput.value = (activeDay.plan.items || []).map((it) => `${formatMenuText(it.name)} — ${it.qty40} ${it.unit}`).join("\n");
    }
  }
  window.renderMenu10Days();
};

document.getElementById("day-edit-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!isAdmin) return;
  const weekDays = selectedMenuWeek === 0 ? getWeekDates(0) : getWeekDates(1);
  const activeDay = weekDays[selectedMenuDayOffset];
  if (!activeDay) return;

  const meals = (document.getElementById("edit-day-meal")?.value || "")
    .split(/\r?\n/).map(formatMenuText).filter(Boolean);
  const meal = meals.join(" · ");
  const lines = (document.getElementById("edit-day-ingredients")?.value || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const sourceItems = activeDay.plan.items || [];

  const parsedItems = lines
    .map((line) => {
      const m = line.match(/^(.+?)\s*[—:-]\s*(\d+(?:[.,]\d+)?)\s*(kg|l|buc)$/i);
      if (!m) return null;
      const item = {
        name: formatMenuText(m[1]),
        qty40: parseFloat(m[2].replace(",", ".")),
        unit: m[3].toLowerCase() === "l" ? "L" : m[3].toLowerCase() === "buc" ? "buc" : "kg"
      };
      const originalItem = sourceItems.find((existing) =>
        canonicalFoodKey(existing.name) === canonicalFoodKey(item.name) && (existing.unit || "kg") === item.unit
      );
      return originalItem?.alternativeGroup ? { ...item, alternativeGroup: originalItem.alternativeGroup } : item;
    })
    .filter((item) => item && item.name && item.qty40 > 0);

  if (!meal || !parsedItems.length || parsedItems.length !== lines.length) {
    return window.showNotice("Scrie preparatul și cel puțin un ingredient valid (ex.: Cartofi — 4.4 kg).", "error");
  }

  const nextDays = [...menu10DaysConfig.days];
  nextDays[activeDay.cycleIdx] = {
    dayNum: activeDay.cycleIdx + 1,
    meals,
    meal,
    items: parsedItems
  };

  try {
    await setDoc(doc(db, "setari_aplicatie", "meniu_10_zile"), { ...menu10DaysConfig, days: nextDays }, { merge: true });
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Meniul nu a putut fi sincronizat."), "error");
    return;
  }
  menu10DaysConfig = { ...menu10DaysConfig, days: nextDays };
  isEditingMenuDay = false;
  updateKnownProductsDatalist();
  window.renderMenu10Days();
  window.showNotice(`Ziua ${activeDay.cycleIdx + 1} din meniu a fost salvată!`, "success");
});

function localMenuDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function stableShoppingId(value) {
  let hash = 2166136261;
  for (const char of String(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}

window.genereazaNextWeekDinMeniu10Zile = async () => {
  if (!isAdmin || isGeneratingMenuShoppingList) return;
  const weekDays = selectedMenuWeek === 0 ? getWeekDates(0) : getWeekDates(1);
  const plannedDays = weekDays.filter((_, idx) => selectedShoppingMenuDays.has(idx));
  if (!plannedDays.length) return window.showNotice("Alege cel puțin o zi pentru lista Metro.", "error");

  isGeneratingMenuShoppingList = true;
  const generateBtn = document.getElementById("menu-generate-list-btn");
  const oldButtonText = generateBtn?.textContent;
  if (generateBtn) {
    generateBtn.disabled = true;
    generateBtn.textContent = "Se recalculează…";
  }

  const requirements = new Map();
  const alternatives = new Map();
  const addRequirement = (item) => {
    const name = canonicalFoodName(item.name);
    const unit = item.unit || inferredFoodUnit(name);
    const key = `${canonicalFoodKey(name)}|${unit}`;
    const entry = requirements.get(key) || { name, unit, needed: 0 };
    entry.needed = Number((entry.needed + Number(item.qty40 || 0)).toFixed(3));
    requirements.set(key, entry);
  };

  try {
    const [pantrySnapshot, shoppingSnapshot] = await Promise.all([
      getDocs(collection(db, "provizii")),
      getDocs(collection(db, "lista_cumparaturi"))
    ]);
    const currentLots = pantrySnapshot.docs.map((entry) => entry.data());
    const allItems = shoppingSnapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
    const stockFor = (name, unit) => currentLots
      .filter((lot) => canonicalFoodKey(lot.nume) === canonicalFoodKey(name) && normalizePantryUnit(lot.nume, lot.unitate) === unit)
      .reduce((total, lot) => total + Number(lot.cantitate_ramasa || 0), 0);

    for (const plannedDay of plannedDays) {
      const dayGroups = new Map();
      for (const item of plannedDay.plan?.items || []) {
        if (item.alternativeGroup) {
          const group = dayGroups.get(item.alternativeGroup) || [];
          group.push(item);
          dayGroups.set(item.alternativeGroup, group);
        } else {
          addRequirement(item);
        }
      }
      for (const [groupId, items] of dayGroups) alternatives.set(`${plannedDay.cycleIdx + 1}-${groupId}`, items);
    }

    for (const options of alternatives.values()) {
      const ranked = options.map((item, index) => {
        const stock = stockFor(item.name, item.unit || inferredFoodUnit(item.name));
        const needed = Number(item.qty40 || 0);
        return { item, index, coverage: needed > 0 ? Math.min(1, stock / needed) : 0 };
      }).sort((a, b) => b.coverage - a.coverage || a.index - b.index);
      if (ranked[0]) addRequirement(ranked[0].item);
    }

    const dateKeys = plannedDays.map((day) => localMenuDateKey(day.date));
    const marker = `MENU2026-2027:${dateKeys.join("_")}`;
    const periodId = stableShoppingId(dateKeys.join("|"));
    const generated = allItems.filter((item) =>
      item.creat_de === "NextWeek (40 porții)" || String(item.creat_de || "").startsWith("MENU2026-2027:")
    );
    const currentGenerated = generated.filter((item) => item.creat_de === marker);
    const manualItems = allItems.filter((item) =>
      item.creat_de !== "NextWeek (40 porții)" && !String(item.creat_de || "").startsWith("MENU2026-2027:")
    );
    const keyFor = (item) => `${canonicalFoodKey(item.nume)}|${item.unitate || "kg"}`;
    const currentByKey = new Map();
    for (const item of currentGenerated) {
      const key = keyFor(item);
      const rows = currentByKey.get(key) || [];
      rows.push(item);
      currentByKey.set(key, rows);
    }

    const batch = writeBatch(db);
    let changeCount = 0;
    for (const item of generated) {
      if (item.creat_de !== marker) {
        batch.delete(doc(db, "lista_cumparaturi", item.id));
        changeCount++;
      }
    }

    const validKeys = new Set(requirements.keys());
    for (const [key, req] of requirements) {
      const rows = currentByKey.get(key) || [];
      const boughtRows = rows.filter((item) => item.cumparat);
      const boughtQty = boughtRows.reduce((total, item) => total + Number(item.cantitate || 0), 0);
      const manualQty = manualItems
        .filter((item) => keyFor(item) === key)
        .reduce((total, item) => total + Number(item.cantitate || 0), 0);
      const inStock = stockFor(req.name, req.unit);
      const deficit = Number(Math.max(0, req.needed - inStock - manualQty - boughtQty).toFixed(3));
      const itemHash = stableShoppingId(`${key}|${periodId}`);
      const completedId = `menu_${itemHash}_done`;
      const pendingId = `menu_${itemHash}_pending`;

      if (boughtRows.length) {
        const doneQty = Number(boughtQty.toFixed(3));
        batch.set(doc(db, "lista_cumparaturi", completedId), {
          nume: req.name,
          cantitate: doneQty,
          unitate: req.unit,
          cumparat: true,
          taiat: false,
          creat_de: marker
        });
        changeCount++;
      }

      if (deficit > 0) {
        batch.set(doc(db, "lista_cumparaturi", pendingId), {
          nume: req.name,
          cantitate: deficit,
          unitate: req.unit,
          cumparat: false,
          taiat: false,
          creat_de: marker
        });
        changeCount++;
      }

      const keepIds = new Set([
        ...(boughtRows.length ? [completedId] : []),
        ...(deficit > 0 ? [pendingId] : [])
      ]);
      for (const row of rows) {
        if (!keepIds.has(row.id)) {
          batch.delete(doc(db, "lista_cumparaturi", row.id));
          changeCount++;
        }
      }
    }

    for (const item of currentGenerated) {
      if (!validKeys.has(keyFor(item))) {
        batch.delete(doc(db, "lista_cumparaturi", item.id));
        changeCount++;
      }
    }

    if (changeCount) await batch.commit();
    const datesLabel = plannedDays.map((day) => `${day.dayShort} ${day.shortDate}`).join(" + ");
    window.showNotice(
      changeCount
        ? `Lista pentru ${datesLabel} a fost recalculată după meniu și cămară, fără să dubleze cantitățile.`
        : `Lista pentru ${datesLabel} este deja actualizată.`,
      "success"
    );
    window.switchTab("cumparaturi");
  } catch (err) {
    window.showNotice(getFriendlyFirebaseError(err, "Eroare la calcularea cumpărăturilor."), "error");
  } finally {
    isGeneratingMenuShoppingList = false;
    if (generateBtn) {
      generateBtn.disabled = false;
      generateBtn.textContent = oldButtonText || "🛒 Actualizează lista pentru zilele alese";
    }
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
