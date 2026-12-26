import {
  Account,
  Client,
  Query,
  TablesDB,
  Users
} from "node-appwrite";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const MAX_MESSAGES = 8;
const MAX_CONTENT_LENGTH = 2_000;
const DAILY_LIMIT = 25;
const STATE_CHUNK_LENGTH = 8_000;
const MAX_STATE_LENGTH = 1_000_000;

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function env(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

function optionalEnv(name) {
  return process.env[name]?.trim() || "";
}

function adminClient() {
  return new Client()
    .setEndpoint(env("APPWRITE_ENDPOINT"))
    .setProject(env("APPWRITE_PROJECT_ID"))
    .setKey(env("APPWRITE_API_KEY"));
}

function getTables() {
  return {
    db: env("APPWRITE_DATABASE_ID"),
    state: env("APPWRITE_STATE_TABLE_ID"),
    tokens: env("APPWRITE_TOKENS_TABLE_ID"),
    connections: env("APPWRITE_CONNECTIONS_TABLE_ID"),
    activities: env("APPWRITE_ACTIVITIES_TABLE_ID"),
    oauth: env("APPWRITE_OAUTH_TABLE_ID"),
    usage: env("APPWRITE_USAGE_TABLE_ID")
  };
}

function jsonResponse(res, payload, status = 200, headers = {}) {
  return res.json(payload, status, headers);
}

function safeEqualRedirect(value, expected) {
  return Boolean(value && expected && value === expected);
}

function getOriginHeader(headers) {
  return getHeader(headers, "origin");
}

function getHeader(headers, name) {
  if (typeof headers?.get === "function") {
    const value = headers.get(name);
    if (value !== null && value !== undefined) return String(value);
  }
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === name.toLowerCase()) return String(value);
  }
  return "";
}

function corsHeaders(origin) {
  const allowed = optionalEnv("APP_ALLOWED_ORIGINS").split(",").map((item) => item.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Content-Type, X-Stride-User-JWT, X-Appwrite-User-JWT",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Max-Age": "600",
    Vary: "Origin"
  };
}

export function getUserJwt(req) {
  return getHeader(req.headers, "x-stride-user-jwt")
    || getHeader(req.headers, "x-appwrite-user-jwt");
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function forEachBatch(items, batchSize, callback) {
  for (let offset = 0; offset < items.length; offset += batchSize) {
    const batch = items.slice(offset, offset + batchSize);
    await Promise.all(batch.map((item, index) => callback(item, offset + index)));
  }
}

function tableApi() {
  return { db: new TablesDB(adminClient()), ids: getTables() };
}

async function authenticatedUser(req) {
  const jwt = getUserJwt(req);
  if (!jwt) throw new HttpError("Sign in to continue.", 401);
  const client = new Client()
    .setEndpoint(env("APPWRITE_ENDPOINT"))
    .setProject(env("APPWRITE_PROJECT_ID"))
    .setJWT(jwt);
  try {
    return await new Account(client).get();
  } catch (error) {
    if (error?.code === 401) throw new HttpError("Your session expired. Sign in again.", 401);
    throw error;
  }
}

async function getUserState(userId, api) {
  const { db, ids } = api;
  const result = await db.listRows({
    databaseId: ids.db,
    tableId: ids.state,
    queries: [Query.equal("userId", userId), Query.orderAsc("chunkIndex"), Query.limit(200)]
  });
  if (!result.rows.length) return null;
  const serialized = result.rows.map((row) => row.data).join("");
  try {
    return JSON.parse(serialized);
  } catch {
    throw new Error("The saved account data is invalid and could not be loaded.");
  }
}

async function saveUserState(userId, data, api) {
  const serialized = JSON.stringify(data);
  if (serialized.length > MAX_STATE_LENGTH) {
    throw new HttpError("Your saved data is too large to sync. Remove older imported route data and try again.", 413);
  }
  const { db, ids } = api;
  const existing = await db.listRows({
    databaseId: ids.db,
    tableId: ids.state,
    queries: [Query.equal("userId", userId), Query.limit(200)]
  });
  const chunks = [];
  for (let offset = 0; offset < serialized.length; offset += STATE_CHUNK_LENGTH) {
    chunks.push(serialized.slice(offset, offset + STATE_CHUNK_LENGTH));
  }
  if (!chunks.length) chunks.push("{}");

  await forEachBatch(chunks, 25, (chunk, chunkIndex) => db.upsertRow({
    databaseId: ids.db,
    tableId: ids.state,
    rowId: hash(`${userId}:${chunkIndex}`).slice(0, 32),
    data: { userId, chunkIndex, data: chunk }
  }));
  const stale = existing.rows.filter((row) => row.chunkIndex >= chunks.length);
  await forEachBatch(stale, 25, (row) => db.deleteRow({
    databaseId: ids.db,
    tableId: ids.state,
    rowId: row.$id
  }));
}

function tokenKey() {
  const key = Buffer.from(env("TOKEN_ENCRYPTION_KEY"), "base64url");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be a base64url-encoded 32-byte key.");
  return key;
}

function encryptToken(token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", tokenKey(), iv);
  const value = {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: token.expires_at,
    scope: token.scope
  };
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return {
    ciphertext: Buffer.concat([ciphertext, cipher.getAuthTag()]).toString("base64url"),
    iv: iv.toString("base64url")
  };
}

function decryptToken(ciphertext, iv) {
  const bytes = Buffer.from(ciphertext, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", tokenKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  const plain = Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

function redirectToApp(res, redirectUrl, result, detail) {
  const target = new URL(redirectUrl);
  target.searchParams.set(result === "connected" ? "strava" : "strava_error", detail || result);
  return res.redirect(target.toString(), 302);
}

async function stravaTokenRequest(params) {
  const response = await fetch("https://www.strava.com/api/v3/oauth/token", {
    method: "POST",
    signal: AbortSignal.timeout(20_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params)
  });
  if (!response.ok) throw new Error("Strava authorization could not be completed.");
  const token = await response.json();
  if (!token.access_token || !token.refresh_token || !token.expires_at) {
    throw new Error("Strava returned an invalid authorization response.");
  }
  return token;
}

async function handleStravaCallback(req, res) {
  const state = req.query?.state;
  if (!state || typeof state !== "string") {
    return redirectToApp(res, env("APP_REDIRECT_URL"), "error", "invalid_callback");
  }
  const { db, ids } = tableApi();
  const stateId = hash(state).slice(0, 32);
  let stored;
  try {
    stored = await db.getRow({ databaseId: ids.db, tableId: ids.oauth, rowId: stateId });
  } catch (error) {
    if (error?.code === 404) {
      return redirectToApp(res, env("APP_REDIRECT_URL"), "error", "invalid_or_expired_state");
    }
    throw error;
  }
  if (new Date(stored.expiresAt).getTime() <= Date.now()) {
    try { await db.deleteRow({ databaseId: ids.db, tableId: ids.oauth, rowId: stateId }); } catch {}
    return redirectToApp(res, stored.redirectUrl, "error", "invalid_or_expired_state");
  }
  try {
    await db.deleteRow({ databaseId: ids.db, tableId: ids.oauth, rowId: stateId });
  } catch {
    return redirectToApp(res, stored.redirectUrl, "error", "invalid_or_expired_state");
  }
  if (req.query?.error) return redirectToApp(res, stored.redirectUrl, "error", "authorization_cancelled");
  const code = req.query?.code;
  if (typeof code !== "string" || !code) return redirectToApp(res, stored.redirectUrl, "error", "invalid_callback");

  try {
    const token = await stravaTokenRequest({
      client_id: env("STRAVA_CLIENT_ID"),
      client_secret: env("STRAVA_CLIENT_SECRET"),
      code,
      grant_type: "authorization_code"
    });
    const encrypted = encryptToken(token);
    const now = new Date().toISOString();
    await Promise.all([
      db.upsertRow({
        databaseId: ids.db,
        tableId: ids.tokens,
        rowId: stored.userId,
        data: {
          userId: stored.userId,
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          expiresAt: new Date(token.expires_at * 1000).toISOString()
        }
      }),
      db.upsertRow({
        databaseId: ids.db,
        tableId: ids.connections,
        rowId: stored.userId,
        data: {
          userId: stored.userId,
          scopes: token.scope || "read,activity:read_all",
          connectedAt: now,
          lastSyncedAt: null
        }
      })
    ]);
    return redirectToApp(res, stored.redirectUrl, "connected");
  } catch (error) {
    console.error("Strava callback failed.", error instanceof Error ? error.message : "unknown error");
    return redirectToApp(res, stored.redirectUrl, "error", "token_exchange_failed");
  }
}

async function authorizeStrava(userId, body, api) {
  const webRedirects = (optionalEnv("APP_REDIRECT_URLS") || env("APP_REDIRECT_URL"))
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const nativeRedirect = optionalEnv("APP_NATIVE_REDIRECT_URL");
  const redirectUrl = body.redirectUrl || webRedirects[0];
  if (!webRedirects.some((allowed) => safeEqualRedirect(redirectUrl, allowed)) &&
      !safeEqualRedirect(redirectUrl, nativeRedirect)) {
    throw new HttpError("The Strava return URL is not allowed.");
  }
  const state = randomBytes(32).toString("base64url");
  const stateId = hash(state).slice(0, 32);
  await api.db.createRow({
    databaseId: api.ids.db,
    tableId: api.ids.oauth,
    rowId: stateId,
    data: {
      userId,
      redirectUrl,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      usedAt: null
    }
  });
  const authorizeUrl = new URL("https://www.strava.com/oauth/authorize");
  authorizeUrl.search = new URLSearchParams({
    client_id: env("STRAVA_CLIENT_ID"),
    response_type: "code",
    redirect_uri: env("STRAVA_REDIRECT_URI"),
    approval_prompt: "auto",
    scope: "activity:read_all",
    state
  }).toString();
  return { authorizeUrl: authorizeUrl.toString() };
}

async function refreshStravaToken(userId, token, api) {
  if (token.expires_at > Math.floor(Date.now() / 1000) + 60) return token;
  const refreshed = await stravaTokenRequest({
    client_id: env("STRAVA_CLIENT_ID"),
    client_secret: env("STRAVA_CLIENT_SECRET"),
    refresh_token: token.refresh_token,
    grant_type: "refresh_token"
  });
  const encrypted = encryptToken(refreshed);
  await api.db.upsertRow({
    databaseId: api.ids.db,
    tableId: api.ids.tokens,
    rowId: userId,
    data: {
      userId,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      expiresAt: new Date(refreshed.expires_at * 1000).toISOString()
    }
  });
  return refreshed;
}

async function syncStrava(userId, api) {
  const { db, ids } = api;
  let stored;
  try {
    stored = await db.getRow({ databaseId: ids.db, tableId: ids.tokens, rowId: userId });
  } catch (error) {
    if (error?.code === 404) throw new HttpError("Connect Strava before syncing activities.", 409);
    throw error;
  }
  let token = decryptToken(stored.ciphertext, stored.iv);
  token = await refreshStravaToken(userId, token, api);
  const activities = [];
  for (let page = 1; page <= 3; page += 1) {
    const response = await fetch(`https://www.strava.com/api/v3/athlete/activities?per_page=100&page=${page}`, {
      signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token.access_token}` }
    });
    if (!response.ok) throw new Error("Strava could not provide your activity history.");
    const pageActivities = await response.json();
    if (!Array.isArray(pageActivities)) throw new Error("Strava returned an invalid activity list.");
    activities.push(...pageActivities);
    if (pageActivities.length < 100) break;
  }
  const runs = activities.filter((activity) =>
    ["Run", "TrailRun", "VirtualRun"].includes(activity.type) && Number(activity.distance) > 0
  ).map((activity) => ({
    id: String(activity.id),
    name: String(activity.name || "Strava run").slice(0, 120),
    date: String(activity.start_date_local || activity.start_date).slice(0, 10),
    distance: Number(activity.distance) / 1000,
    durationSeconds: Number(activity.moving_time) || 0,
    heartRate: Number.isFinite(Number(activity.average_heartrate)) ? Number(activity.average_heartrate) : null,
    type: activity.type
  }));
  await forEachBatch(runs, 25, (activity) => db.upsertRow({
    databaseId: ids.db,
    tableId: ids.activities,
    rowId: hash(`${userId}:${activity.id}`).slice(0, 32),
    data: {
      userId,
      externalId: activity.id,
      data: JSON.stringify(activity)
    }
  }));
  const syncedAt = new Date().toISOString();
  const connection = await db.getRow({ databaseId: ids.db, tableId: ids.connections, rowId: userId });
  await db.updateRow({
    databaseId: ids.db,
    tableId: ids.connections,
    rowId: userId,
    data: { lastSyncedAt: syncedAt }
  });
  return { activities: runs, syncedAt, connection: { connected: true, ...connection, lastSyncedAt: syncedAt } };
}

async function disconnectStrava(userId, api) {
  const { db, ids } = api;
  let warning = null;
  try {
    const stored = await db.getRow({ databaseId: ids.db, tableId: ids.tokens, rowId: userId });
    const token = decryptToken(stored.ciphertext, stored.iv);
    const response = await fetch("https://www.strava.com/oauth/deauthorize", {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token.access_token}` }
    });
    if (!response.ok) warning = "Stride removed its saved connection, but Strava could not confirm revocation. Check Strava’s connected apps settings.";
  } catch (error) {
    if (error?.code !== 404) {
      warning = "Stride removed its saved connection, but remote revocation could not be confirmed. Check Strava’s connected apps settings.";
    }
  }
  for (const tableId of [ids.tokens, ids.connections]) {
    try { await db.deleteRow({ databaseId: ids.db, tableId, rowId: userId }); } catch (error) {
      if (error?.code !== 404) throw new Error("Could not remove all Strava connection data.");
    }
  }
  const activities = await db.listRows({
    databaseId: ids.db,
    tableId: ids.activities,
    queries: [Query.equal("userId", userId), Query.limit(5000)]
  });
  await forEachBatch(activities.rows, 25, (row) => db.deleteRow({
    databaseId: ids.db,
    tableId: ids.activities,
    rowId: row.$id
  }));
  return { disconnected: true, revocationWarning: warning };
}

async function assistantReply(userId, messages, api) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_MESSAGES) {
    throw new HttpError("Send between 1 and 8 recent messages.");
  }
  const normalized = messages.map((message) => {
    if (!["user", "assistant"].includes(message?.role || "") ||
        typeof message.content !== "string" ||
        !message.content.trim() ||
        message.content.length > MAX_CONTENT_LENGTH) {
      throw new HttpError("Messages must contain a supported role and 1–2,000 characters.");
    }
    return { role: message.role, content: message.content.trim() };
  });
  if (normalized.at(-1).role !== "user") throw new HttpError("The last message must be from you.");

  const day = new Date().toISOString().slice(0, 10);
  const rowId = hash(`${userId}:${day}`).slice(0, 32);
  try {
    await api.db.createRow({
      databaseId: api.ids.db,
      tableId: api.ids.usage,
      rowId,
      data: { userId, day, used: 1 }
    });
  } catch {
    try {
      await api.db.incrementRowColumn({
        databaseId: api.ids.db,
        tableId: api.ids.usage,
        rowId,
        column: "used",
        value: 1,
        max: DAILY_LIMIT + 1
      });
    } catch {
      try {
        const current = await api.db.getRow({
          databaseId: api.ids.db,
          tableId: api.ids.usage,
          rowId
        });
        if (current.used >= DAILY_LIMIT) {
          throw new HttpError("You’ve reached today’s assistant limit. Try again tomorrow.", 429);
        }
      } catch (error) {
        if (error instanceof HttpError) throw error;
      }
      throw new Error("Could not verify the assistant usage limit.");
    }
  }
  const usage = await api.db.getRow({ databaseId: api.ids.db, tableId: api.ids.usage, rowId });
  if (usage.used > DAILY_LIMIT) throw new HttpError("You’ve reached today’s assistant limit. Try again tomorrow.", 429);

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    signal: AbortSignal.timeout(25_000),
    headers: { Authorization: `Bearer ${env("OPENAI_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: optionalEnv("OPENAI_MODEL") || "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "You are Stride, a helpful running and training assistant. Give general educational guidance only. Do not diagnose, prescribe treatment, or claim health data you were not given. Be conservative about injury, illness, extreme fatigue, and rapid training increases; recommend qualified care for concerning symptoms. Do not invent a user's training history or claim to modify a plan."
        },
        ...normalized
      ],
      max_tokens: 700,
      temperature: 0.4
    })
  });
  if (!response.ok) {
    console.error("OpenAI assistant request failed with status", response.status);
    throw new HttpError("The AI provider could not complete this request. Please try again later.", 502);
  }
  const result = await response.json();
  const reply = result.choices?.[0]?.message?.content;
  if (typeof reply !== "string" || !reply.trim()) {
    throw new HttpError("The AI provider returned no response.", 502);
  }
  return { reply: reply.trim() };
}

async function deleteUser(userId, api) {
  let revocationWarning = null;
  try {
    const stored = await api.db.getRow({ databaseId: api.ids.db, tableId: api.ids.tokens, rowId: userId });
    const token = decryptToken(stored.ciphertext, stored.iv);
    const response = await fetch("https://www.strava.com/oauth/deauthorize", {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token.access_token}` }
    });
    if (!response.ok) revocationWarning = "Strava could not confirm revocation. Check Strava’s connected apps settings.";
  } catch (error) {
    if (error?.code !== 404) {
      revocationWarning = "Remote Strava revocation could not be confirmed. Check Strava’s connected apps settings.";
    }
  }
  for (const tableId of [api.ids.state, api.ids.tokens, api.ids.connections, api.ids.activities, api.ids.oauth, api.ids.usage]) {
    const rows = await api.db.listRows({
      databaseId: api.ids.db,
      tableId,
      queries: [Query.equal("userId", userId), Query.limit(5000)]
    });
    await forEachBatch(rows.rows, 25, (row) => api.db.deleteRow({
      databaseId: api.ids.db,
      tableId,
      rowId: row.$id
    }));
  }
  await new Users(adminClient()).delete({ userId });
  return { deleted: true, revocationWarning };
}

export default async ({ req, res, log, error }) => {
  const origin = getOriginHeader(req.headers);
  const headers = corsHeaders(origin);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method === "GET") return handleStravaCallback(req, res);
  if (origin && Object.keys(headers).length === 0) {
    return jsonResponse(res, { error: "This app origin is not allowed." }, 403);
  }
  if (req.method !== "POST") return jsonResponse(res, { error: "Method not allowed." }, 405, headers);

  try {
    const user = await authenticatedUser(req);
    const body = req.bodyJson || {};
    const api = tableApi();
    let result;
    switch (body.action) {
      case "state-get":
        result = await getUserState(user.$id, api);
        break;
      case "state-save":
        if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) {
          throw new HttpError("The account data must be a JSON object.");
        }
        await saveUserState(user.$id, body.data, api);
        result = { saved: true };
        break;
      case "assistant":
        result = await assistantReply(user.$id, body.messages, api);
        break;
      case "strava-authorize":
        result = await authorizeStrava(user.$id, body, api);
        break;
      case "strava-status": {
        try {
          const connection = await api.db.getRow({
            databaseId: api.ids.db,
            tableId: api.ids.connections,
            rowId: user.$id
          });
          result = { connection: { connected: true, ...connection } };
        } catch (caught) {
          if (caught?.code !== 404) throw caught;
          result = { connection: null };
        }
        break;
      }
      case "strava-sync":
        result = await syncStrava(user.$id, api);
        break;
      case "strava-disconnect":
        result = await disconnectStrava(user.$id, api);
        break;
      case "delete-account":
        result = await deleteUser(user.$id, api);
        break;
      default:
        throw new HttpError("Unsupported API action.");
    }
    return jsonResponse(res, result ?? {}, 200, headers);
  } catch (caught) {
    const status = caught instanceof HttpError ? caught.status : 500;
    const message = status === 500
      ? "The Appwrite service could not complete this request. Check the function logs for details."
      : caught.message;
    if (status === 500) error(caught instanceof Error ? caught.message : "Unknown Appwrite API error");
    return jsonResponse(res, { error: message }, status, headers);
  }
};
