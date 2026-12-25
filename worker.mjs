import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport as Transport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import domain from "./commerce.js";
import agent from "./genie.js";
import html from "./public/index.html";
import js from "./public/app.js.txt";
const { profile, inputs, outputs, execute, cities, status } = domain;
const json = (o, s = 200) =>
  Response.json(o, { status: s, headers: { "cache-control": "no-store" } });
const bytes = (s) => new TextEncoder().encode(s);
const hex = (b) =>
  Array.from(new Uint8Array(b), (v) => v.toString(16).padStart(2, "0")).join(
    "",
  );
const hash = async (s) => hex(await crypto.subtle.digest("SHA-256", bytes(s)));
async function pw(s, salt) {
  const k = await crypto.subtle.importKey("raw", bytes(s), "PBKDF2", false, [
    "deriveBits",
  ]);
  return hex(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: bytes(salt),
        iterations: 100000,
      },
      k,
      256,
    ),
  );
}
let ready;
async function handle(req, { DB }) {
  const path = new URL(req.url).pathname.replace("/api/mcp", "/mcp");
  if (path === "/" || path === "/app.js")
    return new Response(path === "/" ? html : js, {
      headers: {
        "Content-Type":
          path === "/"
            ? "text/html; charset=utf-8"
            : "text/javascript; charset=utf-8",
      },
    });
  if (path === "/cities") return json(Object.keys(cities));
  if (path === "/mcp" && req.method !== "POST")
    return new Response(null, { status: 405 });
  const stmt = (sql, ...a) =>
    a.length ? DB.prepare(sql).bind(...a) : DB.prepare(sql);
  if (!ready) {
    await DB.batch([
      stmt(
        "CREATE TABLE IF NOT EXISTS customers(id TEXT PRIMARY KEY,email TEXT UNIQUE,pw TEXT,state TEXT,rev INTEGER DEFAULT 0)",
      ),
      stmt(
        "CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid TEXT,expiry INTEGER)",
      ),
    ]);
    ready = true;
  }
  const input = async () => {
    const s = await req.text();
    if (s.length > 16384) throw Error("Too long");
    return JSON.parse(s || "{}");
  };
  if (
    req.method === "POST" &&
    ["/api/login", "/api/signup", "/api/eval/token"].includes(path)
  ) {
    const data = await input();
    const c =
      path === "/api/eval/token"
        ? null
        : z
            .object({
              email: z.string().email().toLowerCase(),
              password: z.string().min(8).max(128),
            })
            .parse(data);
    let uid = crypto.randomUUID();
    if (path === "/api/login") {
      const row = await stmt(
        "SELECT id,pw FROM customers WHERE email=?",
        c.email,
      ).first();
      if ((await pw(c.password, row?.id || uid)) !== row?.pw)
        return json({ error: "Invalid credentials" }, 401);
      uid = row.id;
    } else {
      const state = JSON.stringify({
        profile: profile.parse(data),
        orders: [],
        cart: {},
      });
      const r = await stmt(
        "INSERT OR IGNORE INTO customers(id,email,pw,state) VALUES(?,?,?,?)",
        uid,
        c?.email ?? null,
        c ? await pw(c.password, uid) : null,
        state,
      ).run();
      if (!r.meta.changes) return json({ error: "Already registered" }, 409);
    }
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    await stmt(
      "INSERT INTO sessions VALUES(?,?,?)",
      await hash(token),
      uid,
      Date.now() + 86400000,
    ).run();
    return json({ token });
  }
  if (path === "/mcp" && req.headers.has("oai-authenticated-user-id")) {
    const rpc = await req.clone().json();
    if (rpc.method === "server/discover")
      return json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: {
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} },
        },
      });
  }
  const digest = await hash(
    req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1] || "",
  );
  const row = await stmt(
    "SELECT id,state,rev FROM customers JOIN sessions ON customers.id=sessions.uid WHERE hash=? AND expiry>?",
    digest,
    Date.now(),
  ).first();
  if (!row) return json({ error: "Bearer token required" }, 401);
  const u = JSON.parse(row.state);
  async function save() {
    const r = await stmt(
      "UPDATE customers SET state=?,rev=rev+1 WHERE id=? AND rev=?",
      JSON.stringify(u),
      row.id,
      row.rev,
    ).run();
    if (!r.meta.changes) throw Error("Cart changed, please refresh");
    row.rev++;
  }
  if (path === "/api/me")
    return json({
      profile: u.profile,
      orders: u.orders.slice(0, 10).map((o) => ({ ...o, status: status(o) })),
    });
  if (path === "/api/profile" && req.method === "PUT") {
    u.profile = profile.parse(await input());
    u.cart = {};
    delete u.preview;
    delete u.dialog;
    await save();
    return json(u.profile);
  }
  if (path === "/api/events") {
    let last = "";
    return new Response(
      new ReadableStream({
        async pull(ctrl) {
          const current = await stmt(
            "SELECT state FROM customers WHERE id=?",
            row.id,
          ).first();
          const o = JSON.parse(current.state).orders[0];
          const msg = JSON.stringify(
            o ? { id: o.order_id, status: status(o) } : {},
          );
          ctrl.enqueue(
            bytes(last === msg ? ": ping\n\n" : "data: " + msg + "\n\n"),
          );
          last = msg;
          await new Promise((r) => setTimeout(r, 4000));
        },
      }),
      {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
        },
      },
    );
  }
  if (req.method !== "POST") return new Response(null, { status: 405 });
  if (path === "/api/logout") {
    await stmt("DELETE FROM sessions WHERE hash=?", digest).run();
    return json({ ok: true });
  }
  async function tool(name, args = {}) {
    const result = execute(u, name, args);
    if (
      ["add_to_cart", "preview_order", "cancel_order", "place_order"].includes(
        name,
      )
    )
      await save();
    return result;
  }
  if (path === "/mcp") {
    const server = new McpServer({ name: "twiggy", version: "1.0.0" });
    for (const name of Object.keys(inputs))
      server.registerTool(
        name,
        {
          description:
            name === "place_order"
              ? "Present preview and obtain explicit approval. Above ₹2000 ask twice and set confirm_high_value."
              : name.replaceAll("_", " "),
          inputSchema: inputs[name],
          outputSchema: outputs[name],
        },
        async (args) => {
          try {
            const data = await tool(name, args);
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
      );
    const transport = new Transport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(req);
  }
  if (path === "/api/chat") {
    const message = z
      .string()
      .trim()
      .min(1)
      .max(600)
      .parse((await input()).message);
    return new Response(
      new ReadableStream({
        async start(ctrl) {
          const emit = (x) => ctrl.enqueue(bytes(JSON.stringify(x) + "\n"));
          try {
            u.dialog ??= {};
            const reply = await agent(
              message,
              u.dialog,
              u,
              async (name, args = {}) => {
                const { confirmation_id, ...visible } = args;
                try {
                  const data = await tool(name, args);
                  emit({ tool: name, args: visible, ok: true });
                  return data;
                } catch (e) {
                  emit({ tool: name, args: visible, ok: false });
                  throw e;
                }
              },
            );
            await save();
            for (const part of reply.match(/\S+\s*/g) || []) {
              emit({ part });
              await new Promise((r) => setTimeout(r, 15));
            }
          } catch (e) {
            emit({ error: e.message });
          } finally {
            ctrl.close();
          }
        },
      }),
      { headers: { "Content-Type": "application/x-ndjson" } },
    );
  }
  const key = path.slice(5);
  if (path.startsWith("/api/") && Object.hasOwn(inputs, key))
    return json(await tool(key, await input()));
  return json({ error: "Unknown route" }, 404);
}
export default {
  async fetch(req, env) {
    try {
      return await handle(req, env);
    } catch (e) {
      return json({ error: e.issues?.[0]?.message || e.message }, 400);
    }
  },
};
