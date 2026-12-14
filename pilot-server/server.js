"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const { chromium } = require("playwright-core");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const { z } = require("zod");

const PORT = Number(process.env.PORT || 10000);
const LOGIN_PASSWORD = process.env.PILOT_LOGIN_PASSWORD;
const BASE_URL = "https://pokemon-game-pilot.onrender.com";
const RESOURCE = BASE_URL + "/mcp";
const ISSUER = BASE_URL;
const GAME_URL = "https://pokemonchampions.onrender.com";
const ACCESS_TTL_SECONDS = 3600;
const pendingCodes = new Map();

let browser;
let page;
let browserStarting;

function json(res, status, body, headers = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers
  });
  res.end(JSON.stringify(body));
}

function html(res, status, body) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  });
  res.end(body);
}

function b64url(value) {
  return Buffer.from(value).toString("base64url");
}

function signToken(payload) {
  const encoded = b64url(JSON.stringify(payload));
  const signature = crypto.createHmac("sha256", LOGIN_PASSWORD).update(encoded).digest("base64url");
  return encoded + "." + signature;
}

function verifyToken(token) {
  if (!LOGIN_PASSWORD || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const expected = crypto.createHmac("sha256", LOGIN_PASSWORD).update(parts[0]).digest();
  let actual;
  try { actual = Buffer.from(parts[1], "base64url"); } catch { return false; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); } catch { return false; }
  return payload.iss === ISSUER && payload.aud === RESOURCE && payload.exp > Math.floor(Date.now() / 1000);
}

function authorized(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") && verifyToken(header.slice(7));
}

function formPage(params, error = "") {
  const hidden = Object.entries(params).filter(([k]) => k !== "password").map(([k, v]) =>
    '<input type="hidden" name="' + k + '" value="' + String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;") + '">'
  ).join("");
  return '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pokemon champions 認証</title><body style="font-family:system-ui;max-width:480px;margin:48px auto;padding:20px"><h1>Pokemon champions</h1><p>自分のゲーム操作サーバーへの接続を許可します。</p>' +
    (error ? '<p role="alert">' + error + '</p>' : '') +
    '<form method="post" action="/authorize">' + hidden +
    '<label>Renderに設定した接続パスワード<br><input name="password" type="password" autocomplete="current-password" required style="box-sizing:border-box;width:100%;padding:12px;margin:10px 0"></label>' +
    '<button type="submit" style="padding:10px 18px">接続を許可</button></form><p>このパスワードはChatGPTには送信されず、このサーバーで確認されます。</p></body></html>';
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20000) throw new Error("Request too large");
  }
  return new URLSearchParams(raw);
}

function safeRedirect(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" && u.hostname === "chatgpt.com" && (u.pathname.startsWith("/") ) ? u.toString() : null;
  } catch { return null; }
}

function oauthMetadata() {
  return {
    issuer: ISSUER,
    authorization_endpoint: ISSUER + "/authorize",
    token_endpoint: ISSUER + "/token",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["mcp:tools"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true
  };
}

async function ensurePage() {
  if (page && !page.isClosed()) return page;
  if (browserStarting) return browserStarting;
  browserStarting = (async () => {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || "/usr/bin/chromium",
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--no-zygote", "--single-process"]
    });
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, deviceScaleFactor: 1 });
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    return page;
  })();
  try { return await browserStarting; } finally { browserStarting = undefined; }
}

function textResult(value) {
  return { content: [{ type: "text", text: String(value).slice(0, 14000) }] };
}

function makeServer() {
  const mcp = new McpServer({ name: "pokemon-game-pilot", version: "0.2.0" }, { capabilities: { tools: {} } });

  mcp.tool("open_game", "Open the Pokémon Champions game in the remote browser.", {}, async () => {
    const p = await ensurePage();
    await p.goto(GAME_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await p.waitForTimeout(1500);
    return textResult("ゲームを開きました。\nURL: " + p.url() + "\nタイトル: " + await p.title());
  });

  mcp.tool("inspect_page", "Read the current game page title, URL, and visible text.", {}, async () => {
    const p = await ensurePage();
    if (p.url() === "about:blank") await p.goto(GAME_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    const visibleText = await p.locator("body").innerText({ timeout: 10000 }).catch(() => "");
    return textResult("タイトル: " + await p.title() + "\nURL: " + p.url() + "\n\n画面の文字:\n" + visibleText);
  });

  mcp.tool("take_screenshot", "Capture the current game screen and return it as an image.", {}, async () => {
    const p = await ensurePage();
    if (p.url() === "about:blank") await p.goto(GAME_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    const shot = await p.screenshot({ type: "png", fullPage: false });
    return { content: [{ type: "image", data: shot.toString("base64"), mimeType: "image/png" }] };
  });

  mcp.tool("click_text", "Click a visible element by its exact text.", { text: z.string().min(1).max(120) }, async ({ text }) => {
    const p = await ensurePage();
    await p.getByText(text, { exact: true }).first().click({ timeout: 10000 });
    return textResult("クリックしました: " + text);
  });

  mcp.tool("click_coordinates", "Click a point in the 1365x900 game viewport.", {
    x: z.number().int().min(0).max(1364), y: z.number().int().min(0).max(899)
  }, async ({ x, y }) => {
    const p = await ensurePage();
    await p.mouse.click(x, y);
    return textResult("クリックしました: (" + x + ", " + y + ")");
  });

  mcp.tool("fill_labeled_input", "Fill a game input by its accessible label.", {
    label: z.string().min(1).max(100), value: z.string().max(500)
  }, async ({ label, value }) => {
    const p = await ensurePage();
    await p.getByLabel(label, { exact: true }).fill(value);
    return textResult("入力しました: " + label);
  });

  mcp.tool("close_browser", "Close the remote browser session.", {}, async () => {
    if (browser) await browser.close().catch(() => {});
    browser = undefined; page = undefined;
    return textResult("ブラウザを閉じました。");
  });

  return mcp;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE_URL);

  if (req.method === "GET" && url.pathname === "/health") {
    return json(res, 200, { ok: true, service: "pokemon-game-pilot", browserReady: Boolean(browser && page && !page.isClosed()), oauthConfigured: Boolean(LOGIN_PASSWORD) });
  }

  if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource") {
    return json(res, 200, { resource: RESOURCE, authorization_servers: [ISSUER], scopes_supported: ["mcp:tools"], bearer_methods_supported: ["header"] });
  }

  if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
    return json(res, 200, oauthMetadata());
  }

  if (req.method === "GET" && url.pathname === "/authorize") {
    if (!LOGIN_PASSWORD) return json(res, 503, { error: "OAuth login password is not configured" });
    const p = Object.fromEntries(url.searchParams.entries());
    const redirect = safeRedirect(p.redirect_uri);
    if (p.response_type !== "code" || !redirect || !p.client_id || !/^https:\/\/chatgpt\\.com\/oauth\/(?:client|[A-Za-z0-9_-]+\/client)\.json$/.test(p.client_id) || !p.code_challenge || p.code_challenge_method !== "S256" || p.resource !== RESOURCE) {
      return json(res, 400, { error: "Invalid OAuth authorization request" });
    }
    if (p.iss && p.iss !== ISSUER) return json(res, 400, { error: "Invalid issuer" });
    return html(res, 200, formPage(p));
  }

  if (req.method === "POST" && url.pathname === "/authorize") {
    if (!LOGIN_PASSWORD) return json(res, 503, { error: "OAuth login password is not configured" });
    try {
      const form = await readBody(req);
      const p = Object.fromEntries(form.entries());
      const redirect = safeRedirect(p.redirect_uri);
      if (!redirect || p.response_type !== "code" || !p.client_id || !/^https:\/\/chatgpt\\.com\/oauth\/(?:client|[A-Za-z0-9_-]+\/client)\.json$/.test(p.client_id) || !p.code_challenge || p.code_challenge_method !== "S256" || p.resource !== RESOURCE) {
        return json(res, 400, { error: "Invalid OAuth authorization request" });
      }
      const supplied = Buffer.from(p.password || "");
      const expected = Buffer.from(LOGIN_PASSWORD);
      if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        return html(res, 401, formPage(p, "パスワードが違います。もう一度入力してください。"));
      }
      const code = crypto.randomBytes(32).toString("base64url");
      pendingCodes.set(code, { clientId: p.client_id, redirect, challenge: p.code_challenge, resource: p.resource, expires: Date.now() + 5 * 60 * 1000 });
      const callback = new URL(redirect);
      callback.searchParams.set("code", code);
      if (p.state) callback.searchParams.set("state", p.state);
      callback.searchParams.set("iss", ISSUER);
      res.writeHead(302, { location: callback.toString(), "cache-control": "no-store" });
      return res.end();
    } catch {
      return json(res, 400, { error: "Invalid request" });
    }
  }

  if (req.method === "POST" && url.pathname === "/token") {
    try {
      const form = await readBody(req);
      const code = form.get("code");
      const entry = pendingCodes.get(code);
      if (!entry || entry.expires < Date.now() || form.get("grant_type") !== "authorization_code" || form.get("redirect_uri") !== entry.redirect || form.get("client_id") !== entry.clientId || form.get("resource") !== RESOURCE) {
        return json(res, 400, { error: "invalid_grant" });
      }
      const verifier = form.get("code_verifier") || "";
      const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
      if (challenge !== entry.challenge) return json(res, 400, { error: "invalid_grant" });
      pendingCodes.delete(code);
      const now = Math.floor(Date.now() / 1000);
      const accessToken = signToken({ iss: ISSUER, aud: RESOURCE, sub: entry.clientId, iat: now, exp: now + ACCESS_TTL_SECONDS, scope: "mcp:tools" });
      return json(res, 200, { access_token: accessToken, token_type: "Bearer", expires_in: ACCESS_TTL_SECONDS, scope: "mcp:tools" });
    } catch {
      return json(res, 400, { error: "invalid_request" });
    }
  }

  if (!url.pathname.startsWith("/mcp")) return json(res, 404, { error: "Not found" });
  if (!authorized(req)) {
    return json(res, 401, { error: "Unauthorized" }, {
      "www-authenticate": 'Bearer resource_metadata="' + BASE_URL + '/.well-known/oauth-protected-resource", scope="mcp:tools"'
    });
  }
  try {
    const mcp = makeServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
    res.on("close", () => {
      transport.close().catch(() => {});
      mcp.close().catch(() => {});
    });
  } catch (error) {
    console.error("[mcp] request failed", error);
    if (!res.headersSent) json(res, 500, { error: "MCP request failed" });
  }
});

server.listen(PORT, "0.0.0.0", () => console.log("Pokémon Game Pilot OAuth MCP server listening on " + PORT));
