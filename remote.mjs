import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import assert from "node:assert/strict";
const base = process.argv[2] || "http://localhost:3000";
const res = await fetch(new URL("/api/eval/token", base), {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    city: "Bengaluru",
    diet: "veg",
    budget: 500,
    allergens: ["peanut"],
  }),
});
assert.equal(res.status, 200);
const { token } = await res.json();
assert.ok(token);
console.log("Fresh account ready");
const client = new Client({ name: "twiggy-remote-test", version: "1" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(process.argv[3] || "/mcp", base), {
    requestInit: { headers: { Authorization: "Bearer " + token } },
  }),
);
const { tools } = await client.listTools();
assert.equal(tools.length, 8);
console.log(tools.map((t) => t.name));
for (const [name, args] of [
  ["get_menu", { restaurant_id: "R001" }],
  ["add_to_cart", { dish_id: "D0001" }],
  ["preview_order", {}],
]) {
  const r = await client.callTool({ name, arguments: args });
  assert.ok(!r.isError && r.structuredContent);
  console.log(name, "ok");
}
await client.close();
