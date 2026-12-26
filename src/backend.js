import { Account, Client, ID } from "appwrite";

const endpoint = import.meta.env.VITE_APPWRITE_ENDPOINT?.trim();
const projectId = import.meta.env.VITE_APPWRITE_PROJECT_ID?.trim();
const functionUrl = import.meta.env.VITE_APPWRITE_FUNCTION_URL?.trim();

export const isBackendConfigured = Boolean(endpoint && projectId && functionUrl);
export const client = isBackendConfigured
  ? new Client().setEndpoint(endpoint).setProject(projectId)
  : null;
export const account = client ? new Account(client) : null;

function requireAccount() {
  if (!account) {
    throw new Error("Stride is not configured yet. Add the Appwrite endpoint, project ID, and API function URL to the deployment environment.");
  }
  return account;
}

export async function getCurrentUser() {
  try {
    return await requireAccount().get();
  } catch (error) {
    if (error?.code === 401) return null;
    throw error;
  }
}

export async function signUp(email, password, name) {
  return requireAccount().create({ userId: ID.unique(), email, password, name });
}

export async function signIn(email, password) {
  return requireAccount().createEmailPasswordSession({ email, password });
}

export async function sendVerification(url) {
  return requireAccount().createVerification({ url });
}

export async function verifyEmail(userId, secret) {
  return requireAccount().updateVerification({ userId, secret });
}

export async function sendPasswordRecovery(email, url) {
  return requireAccount().createRecovery({ email, url });
}

export async function updateRecoveredPassword(userId, secret, password) {
  return requireAccount().updateRecovery({
    userId,
    secret,
    password
  });
}

export async function updatePassword(password) {
  return requireAccount().updatePassword({ password });
}

export async function signOut() {
  return requireAccount().deleteSession({ sessionId: "current" });
}

export async function getAppState() {
  return invokeFunction("state-get");
}

export async function saveAppState(data, expectedUserId) {
  const user = await getCurrentUser();
  if (!user) throw new Error("Your session expired. Sign in again to save changes.");
  if (expectedUserId && user.$id !== expectedUserId) {
    throw new Error("Your account changed before this save completed. No data was written.");
  }
  await invokeFunction("state-save", { data });
}

async function invokeFunction(action, body = {}) {
  const activeAccount = requireAccount();
  const { jwt } = await activeAccount.createJWT();
  let response;
  try {
    response = await fetch(functionUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Stride-User-JWT": jwt
      },
      body: JSON.stringify({ action, ...body })
    });
  } catch (error) {
    throw new Error(`Could not reach the Appwrite API function: ${error.message}`);
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("The Appwrite API function returned an invalid response.");
  }
  if (!response.ok) {
    throw new Error(result.error || `The Appwrite service request failed (${response.status}).`);
  }
  return result;
}

export function invokeAssistant(messages) {
  return invokeFunction("assistant", { messages });
}

export function getStravaStatus() {
  return invokeFunction("strava-status");
}

export function beginStravaConnect(redirectUrl) {
  return invokeFunction("strava-authorize", { redirectUrl });
}

export function syncStravaActivities() {
  return invokeFunction("strava-sync");
}

export function disconnectStrava() {
  return invokeFunction("strava-disconnect");
}

export function deleteAccount() {
  return invokeFunction("delete-account");
}
