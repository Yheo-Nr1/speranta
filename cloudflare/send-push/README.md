# Free push sender

This Worker replaces Firebase Cloud Functions for sending notifications. Firebase Cloud Messaging itself is no-cost; this Worker uses Cloudflare's Free plan and the existing Firestore Spark free quota. The Free plan allows 100,000 requests per day and caps each request at 10 ms of CPU. The Worker sends to at most 45 buyer devices per tap so its Google calls stay within Cloudflare's 50-subrequest limit. If a free quota is reached, requests are rejected until the quota resets; this setup does not enable a paid plan.

## Security

- The Worker verifies the Firebase ID token and accepts sends only from manager UID `utcmfzN2aWhshffi3J6rBAWc33s1`.
- It queries buyer devices only when both `role == "cumparator"` and the UID is Vlad's (`mkY9lWb4iXThE0IVkU1V9JfxU3Z2`). It also reads the manager's own device tokens and excludes those exact tokens, so a stale duplicate on the manager's phone cannot receive the message.
- The Google service-account JSON is a Cloudflare secret, not a source file. Never paste it into chat or commit it.
- Give the service account only Firebase Cloud Messaging API send access (`roles/firebasecloudmessaging.admin`); it does not get Firestore access.

## One-time setup

1. In Google Cloud IAM for `speranta-bulboaca`, create a service account for this sender. Grant it only `roles/firebasecloudmessaging.admin`, then create a JSON key and keep it on your computer. Confirm that the Firebase Cloud Messaging API is enabled for the project.
2. Create or sign into a free Cloudflare account. From the project root, run `npx wrangler login`.
3. From the project root, run `npm run deploy`. The root Wrangler config publishes the `public/` app and routes `/send-push` and `/health` through this Worker at `https://depozit-speranta.teo-speranta-push.workers.dev`.
4. Add the service-account JSON as a Worker secret from the project root. Paste it only into Wrangler's secret prompt, or pipe it from the local key file:

   ```powershell
   Get-Content -Raw 'C:\path\to\service-account.json' | ConvertFrom-Json | ConvertTo-Json -Compress | npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON
   ```

   This uploads the key as an encrypted Cloudflare secret. Do not put the key in `wrangler.jsonc`, `.dev.vars`, or the app source. Delete the downloaded key after the secret is set.

5. From the project root, publish the updated `firestore.rules`. It permits the manager to read Vlad's buyer token records and the manager's own token records only. If Firebase CLI asks for login, run `firebase login --reauth`, then:

   ```powershell
   firebase deploy --only firestore:rules
   ```

   This grants only managers read access to buyer push-token records; buyers and other users remain denied. Firestore rules deployment does not require Blaze.
6. The app's `public/app.js` is already pointed at `https://depozit-speranta.teo-speranta-push.workers.dev/send-push`. Redeploy with `npm run deploy` after this change; for Android, run `npx cap sync android`, then build the APK from `android` with `./gradlew assembleDebug` (PowerShell: `./gradlew.bat assembleDebug`).
7. Check `https://depozit-speranta.teo-speranta-push.workers.dev/health`; it should return `{"ok":true,"service":"push"}`. Then send a notification from the manager account.

The project ID, manager UID, and Firebase Web API key in the root `wrangler.jsonc` are public application configuration. The API key is copied from `public/firebase-config.js`; it is not the service-account credential.
