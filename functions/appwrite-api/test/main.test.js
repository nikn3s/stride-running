import assert from "node:assert/strict";
import test from "node:test";
import handler, { getUserJwt } from "../src/main.js";

function responseRecorder() {
  return {
    json(body, status = 200, headers = {}) {
      return { body, status, headers };
    },
    empty(status = 204, headers = {}) {
      return { status, headers };
    },
    redirect(url, status = 302) {
      return { url, status };
    }
  };
}

test("authenticated API actions reject requests without a user JWT", async () => {
  process.env.APP_ALLOWED_ORIGINS = "http://localhost:5173";
  const res = responseRecorder();
  const result = await handler({
    req: {
      method: "POST",
      headers: { origin: "http://localhost:5173" },
      bodyJson: { action: "state-get" }
    },
    res,
    log() {},
    error() {}
  });

  assert.equal(result.status, 401);
  assert.equal(result.body.error, "Sign in to continue.");
  assert.equal(result.headers["Access-Control-Allow-Origin"], "http://localhost:5173");
});

test("browser requests from unconfigured origins are rejected", async () => {
  process.env.APP_ALLOWED_ORIGINS = "http://localhost:5173";
  const result = await handler({
    req: {
      method: "POST",
      headers: { origin: "https://untrusted.example" },
      bodyJson: { action: "state-get" }
    },
    res: responseRecorder(),
    log() {},
    error() {}
  });

  assert.equal(result.status, 403);
  assert.equal(result.body.error, "This app origin is not allowed.");
});

test("CORS preflight permits the app and Appwrite user JWT headers", async () => {
  process.env.APP_ALLOWED_ORIGINS = "http://localhost:5173";
  const result = await handler({
    req: {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-headers": "content-type,x-stride-user-jwt"
      }
    },
    res: responseRecorder(),
    log() {},
    error() {}
  });

  assert.equal(result.status, 204);
  assert.equal(result.headers.get("Access-Control-Allow-Origin"), "http://localhost:5173");
  assert.match(result.headers.get("Access-Control-Allow-Headers"), /X-Stride-User-JWT/i);
  assert.match(result.headers.get("Access-Control-Allow-Headers"), /X-Appwrite-User-JWT/i);
});

test("request headers can be read from a Fetch Headers instance", async () => {
  process.env.APP_ALLOWED_ORIGINS = "http://localhost:5173";
  const result = await handler({
    req: {
      method: "POST",
      headers: new Headers({ origin: "http://localhost:5173" }),
      bodyJson: { action: "state-get" }
    },
    res: responseRecorder(),
    log() {},
    error() {}
  });

  assert.equal(result.status, 401);
  assert.equal(result.body.error, "Sign in to continue.");
  assert.equal(result.headers["Access-Control-Allow-Origin"], "http://localhost:5173");
});

test("user JWT extraction supports the app header and legacy Appwrite header", () => {
  assert.equal(getUserJwt({
    headers: new Headers({ "X-Stride-User-JWT": "stride-token" })
  }), "stride-token");
  assert.equal(getUserJwt({
    headers: { "x-appwrite-user-jwt": "legacy-token" }
  }), "legacy-token");
});
