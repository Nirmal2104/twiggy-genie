const express = require("express"),
  crypto = require("node:crypto"),
  { z } = require("zod");
const { DatabaseSync } = require("node:sqlite");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const {
  StreamableHTTPServerTransport,
} = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const {
  StreamableHTTPClientTransport,
} = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const {
  inputs,
  outputs,
  execute,
  profile,
  status,
  cities,
} = require("./commerce");
const agent = require("./genie");
const { recommend } = require("./recommendations");
const db = new DatabaseSync(process.env.DB || "twiggy.sqlite");
db.exec(
  "CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE,password TEXT,state TEXT);CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid TEXT,expiry INTEGER)",
);
const app = express();
app.use(express.json({ limit: "16kb" }), express.static("public"));
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
const password = async (s, salt) =>
  (await require("node:util").promisify(crypto.scrypt)(s, salt, 64)).toString(
    "hex",
  );
const load = (id) =>
  JSON.parse(db.prepare("SELECT state FROM users WHERE id=?").get(id).state);
function update(id, fn) {
  // No await between read and write. Failed guards discard the private copy.
  const u = load(id),
    result = fn(u);
  db.prepare("UPDATE users SET state=? WHERE id=?").run(JSON.stringify(u), id);
  return result;
}
function session(uid) {
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
    hash(token),
    uid,
    Date.now() + 86400000,
  );
  return { token };
}
const credentials = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(128),
});
app.get("/cities", (req, res) => res.json(Object.keys(cities)));
app.post(["/api/eval/token", "/api/signup"], async (req, res) => {
  const uid = crypto.randomUUID(),
    p = profile.parse(req.body);
  const c = req.path === "/api/signup" ? credentials.parse(req.body) : null;
  const pw = c ? await password(c.password, uid) : null;
  const result = db
    .prepare("INSERT OR IGNORE INTO users VALUES(?,?,?,?)")
    .run(
      uid,
      c?.email ?? null,
      pw,
      JSON.stringify({ profile: p, cart: {}, orders: [] }),
    );
  if (!result.changes)
    return res.status(409).json({ error: "Email already registered" });
  res.json(session(uid));
});
app.post("/api/login", async (req, res) => {
  const c = credentials.parse(req.body),
    row = db
      .prepare("SELECT id,password FROM users WHERE email=?")
      .get(c.email);
  const pw = await password(c.password, row?.id || "missing");
  if (
    !row ||
    !crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(row.password))
  )
    return res.status(401).json({ error: "Invalid credentials" });
  res.json(session(row.id));
});
app.use((req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  req.uid =
    token &&
    db
      .prepare("SELECT uid FROM sessions WHERE hash=? AND expiry>?")
      .get(hash(token), Date.now())?.uid;
  if (!req.uid) return res.status(401).json({ error: "Bearer token required" });
  req.token = token;
  res.set("Cache-Control", "no-store");
  next();
});
app.post("/api/logout", (req, res) => {
  db.prepare("DELETE FROM sessions WHERE hash=?").run(hash(req.token));
  res.json({ ok: true });
});
app.get("/api/me", (req, res) => {
  const { profile, orders } = load(req.uid);
  res.json({
    profile,
    orders: orders.slice(0, 10).map((o) => ({ ...o, status: status(o) })),
  });
});
app.put("/api/profile", (req, res) =>
  res.json(
    update(req.uid, (u) => {
      u.cart = {};
      delete u.preview;
      delete u.dialog;
      return (u.profile = profile.parse(req.body));
    }),
  ),
);
const descriptions = [
  "Search open local restaurants and cheapest matching dishes; prices in INR, ETA in minutes.",
  "Get safe menu by restaurant_id.",
  "Add by dish_id. mode set updates quantity, zero removes, replace resets basket. Send additional_items to add a meal atomically.",
  "Get current basket.",
  "Get final total and five-minute confirmation_id. Show to user.",
  "Only after user agrees. Above 2000 ask again before confirm_high_value=true.",
  "Read current order status.",
  "Cancel before preparation.",
];
Object.keys(inputs).forEach((name) =>
  app.post("/api/" + name, (req, res) =>
    res.json(update(req.uid, (u) => execute(u, name, req.body || {}))),
  ),
);
app.post("/mcp", async (req, res) => {
  if (
    req.headers.origin &&
    new URL(req.headers.origin).host !== req.headers.host
  )
    return res.sendStatus(403);
  const server = new McpServer({ name: "twiggy", version: "1.0.0" });
  Object.keys(inputs).forEach((name, i) =>
    server.registerTool(
      name,
      {
        description: descriptions[i],
        inputSchema: inputs[name],
        outputSchema: outputs[name],
      },
      async (args) => {
        try {
          const data = update(req.uid, (u) => execute(u, name, args));
          return {
            content: [{ type: "text", text: JSON.stringify(data) }],
            structuredContent: data,
          };
        } catch (e) {
          return {
            isError: true,
            content: [{ type: "text", text: e.message }],
          };
        }
      },
    ),
  );
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  res.on("close", () => server.close().catch(() => {}));
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.all("/mcp", (req, res) => res.sendStatus(405));
const busy = new Set();
app.post("/api/chat", async (req, res) => {
  const text = z.string().trim().min(1).max(600).parse(req.body.message);
  if (busy.has(req.uid))
    return res.status(409).json({ error: "Wait for the last turn" });
  busy.add(req.uid);
  res.set({
    "Content-Type": "application/x-ndjson",
    "X-Accel-Buffering": "no",
  });
  const emit = (data) => res.write(JSON.stringify(data) + "\n");
  const client = new Client({ name: "genie", version: "1.0.0" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL("http://127.0.0.1:" + req.socket.localPort + "/mcp"),
        { requestInit: { headers: { Authorization: "Bearer " + req.token } } },
      ),
    );
    async function call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const { confirmation_id, ...visible } = args;
      emit({ tool: name, args: visible, ok: !result.isError });
      if (result.isError) throw Error(result.content[0].text);
      return result.structuredContent;
    }
    const u = load(req.uid),
      dialog = u.dialog || {};
    const answer = await agent(text, dialog, u, call, recommend);
    update(req.uid, (current) => {
      current.dialog = dialog;
    });
    for (const part of answer.match(/\S+\s*/g) || []) {
      emit({ part });
      if (!process.env.FAST && answer.length < 350)
        await new Promise((r) => setTimeout(r, 18));
    }
  } catch (e) {
    emit({ error: e.message });
  } finally {
    busy.delete(req.uid);
    res.end();
    await client.close().catch(() => {});
  }
});
app.get("/api/events", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
  let last = "";
  function tick() {
    const orders = load(req.uid)
      .orders.slice(0, 10)
      .map((o) => ({ id: o.order_id, status: status(o) }));
    const msg = JSON.stringify({ ...orders[0], orders });
    if (msg !== last) res.write("data: " + msg + "\n\n");
    else res.write(": ping\n\n");
    last = msg;
  }
  tick();
  const timer = setInterval(tick, 3000);
  res.on("close", () => clearInterval(timer));
});
app.use((e, req, res, next) =>
  res.status(400).json({ error: e.issues?.[0]?.message || e.message }),
);
module.exports = app;
if (require.main === module)
  app.listen(Number(process.env.PORT || 3000), () =>
    console.log("Twiggy running"),
  );
