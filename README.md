# Stride alpha

Stride is a mobile-first running companion with Appwrite email authentication, per-account cloud persistence, custom training plans, an OpenAI-backed assistant, Strava activity import, and optional Apple Health / Health Connect reads. The browser build remains usable, but native health-store access is available only in the installed iOS or Android app.

## Development

Requirements: Node.js 24 or newer, npm, and an Appwrite project. Native builds additionally require Android Studio/SDK; iOS builds require macOS, iOS 16 or newer, and Xcode 27.

1. Copy `.env.example` to `.env`. Set `VITE_APPWRITE_ENDPOINT`, `VITE_APPWRITE_PROJECT_ID`, and `VITE_APPWRITE_FUNCTION_URL`.
2. Install and start the web app:

   ```sh
   npm install
   npm run dev
   ```

3. Configure and deploy the Appwrite Function described below before using sign-up, account data sync, AI, or Strava.
4. Build the production web assets with `npm run build`.

The app does not load or upload any prior browser-local demo data. New accounts start empty. Existing Supabase accounts and cloud data are not migrated automatically; the old Supabase variables, if present in a local `.env`, are no longer read.

## Appwrite setup

Create an Appwrite project and add a **Web platform** for each development and production hostname. For native builds, also allow the `stride://` redirect scheme for authentication callbacks. Set email/password authentication and configure email delivery in the Appwrite Console. The account flow sends verification and password-recovery links to the URLs configured below.

Create one TablesDB database and six tables. Do not grant the `Any` role read or write access to these tables; the API function accesses them using a server-only API key.

| Table | Columns (key — type; size where applicable) |
|---|---|
| `app_state` | `userId` — string 36; `chunkIndex` — integer; `data` — string 8000. Add an index on `userId`. |
| `provider_tokens` | `userId` — string 36; `ciphertext` — string 2048; `iv` — string 64; `expiresAt` — datetime. |
| `provider_connections` | `userId` — string 36; `scopes` — string 256; `connectedAt` — datetime; `lastSyncedAt` — optional datetime. |
| `provider_activities` | `userId` — string 36; `externalId` — string 32; `data` — string 2048. Add an index on `userId`. |
| `oauth_states` | `userId` — string 36; `redirectUrl` — string 512; `expiresAt` — datetime. |
| `assistant_usage` | `userId` — string 36; `day` — string 10; `used` — integer. |

Use the corresponding table IDs in the function environment. Account state is split into 8,000-character rows and capped at 1 MB per account. Add an ascending index on `userId` in each table; for `app_state`, add a composite ascending index on `userId` and `chunkIndex` to support the sorted read. Appwrite string columns should use the sizes above; use the Console’s current column and index screens to create them. Leave row security enabled but grant no client roles; only the Function API key should read or write these records.

### Appwrite API Function

The repository includes `appwrite.config.json` linked to the Appwrite project and defining the function ID `stride-api`. Deploy this project's function. Install and sign in to the Appwrite CLI, then push the function from the project root:

```sh
npm install -g appwrite-cli
appwrite login
appwrite push functions
```

The CLI creates/deploys `stride-api` from `functions/appwrite-api` with Node.js 22, a 60-second timeout, public execution (needed for the Strava OAuth callback), and entry point `src/main.js`. All POST actions that read or change user data still require a valid user JWT, sent by the app as `X-Stride-User-JWT`; the Function also accepts `X-Appwrite-User-JWT` for compatibility. Appwrite may provide a region-specific `.appwrite.run` domain or an edge `.appwrite.network` domain; use the exact active Function domain shown in the Appwrite Console for `VITE_APPWRITE_FUNCTION_URL`.

In the Appwrite Console, add the server-only Function variables below. Replace placeholders with your project values. Keep all API keys and provider secrets in the Function’s server-side variables only—never in chat, the README, `.env`, `VITE_*` variables, source control, or browser code. If a secret has already been shared or committed, revoke it and create a replacement before using the integration.

```text
APPWRITE_ENDPOINT=https://YOUR_REGION.cloud.appwrite.io/v1
APPWRITE_PROJECT_ID=YOUR_APPWRITE_PROJECT_ID
APPWRITE_API_KEY=YOUR_SERVER_ONLY_APPWRITE_API_KEY
APPWRITE_DATABASE_ID=YOUR_DATABASE_ID
APPWRITE_STATE_TABLE_ID=app_state
APPWRITE_TOKENS_TABLE_ID=provider_tokens
APPWRITE_CONNECTIONS_TABLE_ID=provider_connections
APPWRITE_ACTIVITIES_TABLE_ID=provider_activities
APPWRITE_OAUTH_TABLE_ID=oauth_states
APPWRITE_USAGE_TABLE_ID=assistant_usage
APP_ALLOWED_ORIGINS=http://localhost:5173
APP_REDIRECT_URL=http://localhost:5173/
APP_REDIRECT_URLS=http://localhost:5173/
APP_NATIVE_REDIRECT_URL=stride://auth/strava
STRAVA_REDIRECT_URI=https://YOUR_FUNCTION_DOMAIN
STRAVA_CLIENT_ID=YOUR_STRAVA_CLIENT_ID
STRAVA_CLIENT_SECRET=YOUR_STRAVA_CLIENT_SECRET
TOKEN_ENCRYPTION_KEY=GENERATE_A_32_BYTE_BASE64URL_KEY
OPENAI_API_KEY=YOUR_OPENAI_API_KEY
OPENAI_MODEL=gpt-4o-mini
```

Create a dedicated project API key in the Appwrite Console (**API Keys** → **Create API key**), name it for the `stride-api` Function, and grant only these scopes:

- `rows.read` and `rows.write` — load and save app state, Strava tokens/activities, OAuth state, and assistant usage rows.
- `users.write` — delete a user account when the user requests account deletion.

The Function does not need `users.read`, `databases.write`, table/column/index write scopes, `keys.*`, or broad “all scopes” access. Appwrite API-key scopes apply across the project rather than to individual tables, so keep this key only in the Function’s server-side `APPWRITE_API_KEY` variable; never expose it to the browser. Set an expiration if appropriate for your test deployment and rotate the key if it is exposed.

Set `APP_ALLOWED_ORIGINS` to exact browser origins, with no trailing slash (for example `http://localhost:5173`); add your production app origin and any required native WebView origins (commonly `capacitor://localhost` or `http://localhost`) when needed. Do not put a trailing slash on origins. `APP_REDIRECT_URLS`, by contrast, contains complete redirect URLs including their paths; add the production app URL there only after you have one. Remove the localhost URL when deploying a production-only build if it is not needed.

The Strava **Authorization Callback Domain** must be the Function hostname only—no scheme or path. `STRAVA_REDIRECT_URI` must be the exact deployed Function URL, including its scheme and any path shown in the Console. The local `.env` needs only the public `VITE_APPWRITE_ENDPOINT`, `VITE_APPWRITE_PROJECT_ID`, and `VITE_APPWRITE_FUNCTION_URL` settings. Never put the server API key or provider secrets in `.env`.

Generate the token-encryption key locally as 32 random bytes encoded in base64url. Keep it private and set it only as a Function variable. If you rotate it after tokens have been stored, those existing Strava tokens must be re-encrypted with the old key or removed and re-authorized with Strava.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

### Strava

Create a Strava API application and set its **Authorization Callback Domain** to the host serving the Appwrite Function. Use the exact Function URL for `STRAVA_REDIRECT_URI`. The app requests `activity:read_all`, stores OAuth tokens encrypted with `TOKEN_ENCRYPTION_KEY`, and syncs activities only after the user taps **Sync activities**. Each sync checks up to the 300 most recent Strava activities and imports runs only. OAuth state is single-use and expires after ten minutes. Disconnect asks Strava to revoke access and removes the stored Stride copy; if remote revocation cannot be confirmed, the app tells the user to revoke Stride from Strava’s connected-app settings.

### Assistant

The assistant requires `OPENAI_API_KEY`; requests are authenticated, limited to 25 per account per day, and capped at eight recent messages of up to 2,000 characters each. Only the messages in the current chat are sent to OpenAI, not the user’s training, nutrition, or recovery records. Regular chats are stored in the signed-in user’s account. Ghost Mode avoids saving the chat in Stride but still sends its messages to OpenAI; the UI explains this before use.

## Native platforms and health data

Generate the native projects and sync Capacitor plugins:

```sh
npx cap add android
npx cap add ios
npm run build
npx cap sync
```

Open the native projects with `npx cap open android` or `npx cap open ios`. iOS project creation/building and signing require a Mac with Xcode. Before distributing:

- Set the final reverse-domain application ID in `capacitor.config.ts` before generating native projects.
- For iOS, enable the HealthKit capability and add `NSHealthShareUsageDescription` to the generated app’s `Info.plist`. Stride reads workouts and sleep only and does not write health records.
- For Android, remove unused Health Connect permissions from the merged manifest and declare only workout and sleep read access. Complete Google Play’s Health Connect declarations if distributing through Play.
- Publish and configure a privacy policy for Health Connect. `public/privacypolicy.html` is copied into the app assets; set `health_connect_privacy_policy_url` in the generated Android `strings.xml` to its hosted HTTPS URL. Add the product owner’s contact details and have the notice reviewed before public release.
- Register the `stride://auth/strava` and `stride://auth/callback` deep links in the generated iOS `Info.plist` and Android `MainActivity` intent filters. On iOS, add both schemes under one `CFBundleURLTypes` entry:

  ```xml
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>stride</string>
      </array>
    </dict>
  </array>
  ```

  On Android, add an intent filter to `MainActivity` for each callback path:

  ```xml
  <intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="stride" android:host="auth" android:path="/strava" />
  </intent-filter>
  ```

  Duplicate the Android filter with `android:path="/callback"` for email links. Set `APP_NATIVE_REDIRECT_URL` and `VITE_STRAVA_NATIVE_REDIRECT_URL` to `stride://auth/strava`, and `VITE_AUTH_NATIVE_REDIRECT_URL` to `stride://auth/callback`.

The app asks for permission to read workouts and sleep. Health data is imported to the signed-in Stride account only after the user grants system permission. Health Connect limits history to the recent 30 days by default. **Zepp is not a direct API integration:** its data appears only when the user has configured Zepp to write that data to Apple Health or Health Connect and the health platform exposes it to Stride. Imported health-store workouts can be removed from Stride by disconnecting.

## Data and privacy

Appwrite Auth handles account credentials. Account training, activities, recovery preferences, and conversations are stored in private TablesDB rows that are accessible only to the server Function. Imported activity files are parsed on-device, but imported run details and route points, when present, are saved to the account. Strava OAuth tokens are encrypted server-side. The OpenAI key, Strava client secret, Appwrite API key, and token encryption key exist only in the Function environment. Account deletion removes the Appwrite user and its stored application/provider data, and attempts to revoke Strava access.

Review `public/privacypolicy.html` and the provider terms before inviting customers. The current alpha does not provide background health sync, push reminders, direct Zepp authorization, or medical advice.
