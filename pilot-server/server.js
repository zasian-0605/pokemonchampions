"use strict";

const http = require("node:http");
const { chromium } = require("playwright-core");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const { z } = require("zod");

const PORT = Number(process.env.PORT || 10000);
const ACCESS_TOKEN = process.env.PILOT_ACCESS_TOKEN;
const GAME_URL = "https://pokemonchampions.onrender.com";

let browser;
let page;
let browserStarting;

function json(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(JSON.stringify(body));
}

function authorized(req) {
  return Boolean(ACCESS_TOKEN) && req.headers.authorization === "Bearer " + ACCESS_TOKEN;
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
  const mcp = new McpServer({ name: "pokemon-game-pilot", version: "0.1.0" }, { capabilities: { tools: {} } });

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
  if (req.method === "GET" && req.url === "/health") {
    return json(res, 200, { ok: true, service: "pokemon-game-pilot", browserReady: Boolean(browser && page && !page.isClosed()) });
  }
  if (!req.url.startsWith("/mcp")) return json(res, 404, { error: "Not found" });
  if (!authorized(req)) return json(res, 401, { error: "Unauthorized" });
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

server.listen(PORT, "0.0.0.0", () => console.log("Pokémon Game Pilot server listening on " + PORT));
