import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getMessaging, getToken, isSupported } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging.js";

const firebaseConfig = {
  apiKey: "AIzaSyA73dc8GmXaqCCNB80k0ZwBVsKcGOCU_Fg",
  authDomain: "speranta-bulboaca.firebaseapp.com",
  projectId: "speranta-bulboaca",
  storageBucket: "speranta-bulboaca.firebasestorage.app",
  messagingSenderId: "390792657659",
  appId: "1:390792657659:web:b65adcda9b096c9d5ece5e",
  measurementId: "G-5BPL36Y0X2"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const messaging = (await isSupported()) ? getMessaging(app) : null;
export { getToken };
