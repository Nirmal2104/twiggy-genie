process.env.GROQ_API_KEY = ""; // Never send automated test prompts to a provider.
const test = require("node:test"),
  assert = require("node:assert/strict");
const run = require("./run");
const { execute, status } = require("./commerce");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const {
  StreamableHTTPClientTransport,
} = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const p = {
  city: "Bengaluru",
  diet: "veg",
  allergens: ["peanut"],
  budget: 5000,
};
test("real SDK client, auth, isolation, replay and lifecycle", () =>
  run(async (api, root) => {
    const { token } = await api("eval/token", p),
      b = (await api("eval/token", p)).token;
    const c = new Client({ name: "smoke", version: "1" });
    assert.equal((await fetch(root + "/mcp", { method: "POST" })).status, 401);
    await c.connect(
      new StreamableHTTPClientTransport(new URL(root + "/mcp"), {
        requestInit: { headers: { Authorization: "Bearer " + token } },
      }),
    );
    const { tools } = await c.listTools();
    assert.equal(tools.length, 8);
    assert.ok(tools.every((t) => t.inputSchema && t.outputSchema));
    async function call(name, args = {}) {
      const r = await c.callTool({ name, arguments: args });
      if (r.isError) throw Error(r.content[0].text);
      return r.structuredContent;
    }
    assert.ok(
      (await call("search_restaurants", { max_price: 300 })).restaurants.length,
    );
    assert.ok(
      (await call("get_menu", { restaurant_id: "R001" })).dishes.length,
    );
    await call("add_to_cart", { dish_id: "D0001" });
    assert.equal((await call("view_cart")).total, 343);
    assert.equal((await api("view_cart", {}, b)).total, 0);
    await assert.rejects(call("place_order"));
    const v = await call("preview_order");
    await assert.rejects(
      api("place_order", { confirmation_id: v.confirmation_id }, b),
    );
    await call("add_to_cart", { dish_id: "D0001" });
    await assert.rejects(
      call("place_order", { confirmation_id: v.confirmation_id }),
    );
    const { confirmation_id } = await call("preview_order");
    const { order_id } = await call("place_order", { confirmation_id });
    await assert.rejects(call("place_order", { confirmation_id }));
    await assert.rejects(api("track_order", { order_id }, b));
    assert.equal((await call("track_order", { order_id })).status, "PLACED");
    assert.equal(
      (await call("cancel_order", { order_id })).status,
      "CANCELLED",
    );
    await c.close();
  }));
test("profile filters, closed kitchen, injection removal, expiry and double confirmation", () => {
  const u = { profile: p, cart: {}, orders: [] };
  const run = (n, a = {}) => execute(u, n, a);
  const add = (dish_id, quantity = 1) =>
    run("add_to_cart", { dish_id, quantity });
  assert.throws(() => add("D0002"), /Diet/);
  const rows = require("./data/restaurants.json"),
    dishes = require("./data/dishes.json");
  assert.equal(dishes.length, 3000);
  assert.equal(rows.length, 120);
  const closed = rows.find((r) => !r.is_open);
  u.profile = { ...p, city: closed.city };
  assert.throws(
    () => add(dishes.find((d) => d.restaurant_id === closed.id).id),
    /Closed/,
  );
  u.profile = { ...p, allergens: ["gluten"] };
  assert.throws(() => add("D0003"), /Diet/);
  u.profile = p;
  assert.ok(!JSON.stringify(run("search_restaurants")).includes("description"));
  add("D0001", 7);
  let v = run("preview_order");
  v.expires_at = 0;
  assert.throws(
    () => run("place_order", { confirmation_id: v.confirmation_id }),
    /expired/,
  );
  const { confirmation_id } = run("preview_order");
  assert.throws(() => run("place_order", { confirmation_id }), /again/);
  assert.equal(
    run("place_order", { confirmation_id, confirm_high_value: true }).total,
    2401,
  );
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => status({ created_at: Date.now() - i * 15000 })),
    ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"],
  );
});
test("account, multi-turn via MCP, second yes and budget", () =>
  run(async (api) => {
    const creds = { email: "test@example.org", password: "demo-only-123" };
    await api("signup", { ...p, ...creds });
    await assert.rejects(
      api("login", { ...creds, password: "wrong-password" }),
    );
    const { token } = await api("login", creds);
    const chat = (message) => api("chat", { message }, token);
    assert.match((await chat("spicy veg under 300")).reply, /Place/);
    assert.match((await chat("less spicy")).reply, /Place/);
    await chat("no");
    assert.equal((await api("me", undefined, token)).orders.length, 0);
    await api(
      "add_to_cart",
      { dish_id: "D0001", mode: "replace", quantity: 7 },
      token,
    );
    await chat("preview");
    assert.match((await chat("yes")).reply, /second/);
    assert.match((await chat("yes")).reply, /Placed/);
    const b = (await api("eval/token", { ...p, budget: 300 })).token;
    await assert.rejects(api("add_to_cart", { dish_id: "D0001" }, b), /budget/);
    assert.equal((await api("view_cart", {}, b)).total, 0);
  }));

test("unavailable momos never add an unrelated dish or replace the cart", () =>
  run(async (api) => {
    const { token } = await api("eval/token", {
      ...p,
      city: "Pune",
      budget: 500,
    });
    for (const message of ["i want momo", "momos", "veg momos under 300"]) {
      const before = await api("view_cart", {}, token);
      const r = await api("chat", { message }, token);
      assert.match(r.reply, /Unavailable on this menu: Momos/);
      assert.ok(r.tools.some((t) => t.tool === "search_restaurants"));
      assert.deepEqual(await api("view_cart", {}, token), before);
      if (message === "momos")
        await api("chat", { message: "Veg Manchurian" }, token);
    }
  }));

test("Wakad: typo selects Manchurian, unknown veg dish keeps the cart", () =>
  run(async (api) => {
    const { token } = await api("eval/token", {
      ...p,
      city: "Pune",
      address: "wakad",
      budget: 500,
    });
    const chat = (message) => api("chat", { message }, token);
    assert.match((await chat("i want momos")).reply, /Unavailable/);
    assert.match((await chat("veg manchurin")).reply, /Veg Manchurian/);
    const before = await api("view_cart", {}, token);
    assert.equal(before.items[0].price, 184);
    assert.match((await chat("veg xyz under 300")).reply, /identify/);
    assert.deepEqual(await api("view_cart", {}, token), before);
  }));

test("Pune menu, unavailable Maggi and all displayed choices", () =>
  run(async (api) => {
    const { token } = await api("eval/token", {
      ...p,
      city: "Pune",
      budget: 500,
    });
    const chat = (message) => api("chat", { message }, token);
    for (const term of ["maggie", "maggi", "momos"]) {
      assert.match((await chat(term)).reply, /Unavailable/);
    }
    const menu = (await chat("menu")).reply.split("\n").slice(1);
    assert.equal(menu.length, 20);
    assert.equal((await api("view_cart", {}, token)).total, 0);
    for (const row of menu) {
      await chat("clear");
      const [name, price] = row.split(" · from ₹");
      const reply = await chat(name);
      assert.ok(reply.reply.includes(name), reply.reply);
      assert.equal(
        (await api("view_cart", {}, token)).items[0].name.split(" (")[0],
        name,
      );
      assert.equal((await api("view_cart", {}, token)).total, Number(price));
    }
  }));

test("two dishes, protected cart, independent orders and cancellation", () =>
  run(async (api) => {
    const { token } = await api("eval/token", {
      ...p,
      city: "Pune",
      budget: 500,
    });
    const chat = (message) => api("chat", { message }, token);
    const cart = () => api("view_cart", {}, token);
    const history = async () => (await api("me", undefined, token)).orders;
    await chat("Schezwan Fried Rice");
    await chat("Veg Manchurian");
    const meal = await cart();
    assert.equal(meal.items.length, 2);
    assert.equal(meal.total, 368);
    await chat("Pav Bhaji");
    assert.deepEqual(await cart(), meal);
    await chat("increase " + meal.items[0].id);
    assert.deepEqual(await cart(), meal);
    await chat("remove " + meal.items[1].id);
    assert.equal((await cart()).total, 184);
    await chat("increase " + meal.items[0].id);
    assert.equal((await cart()).total, 368);
    await chat("decrease " + meal.items[0].id);
    assert.equal((await cart()).total, 184);
    await chat("clear");
    const pair = await chat("Schezwan fried rice and veg manchurian");
    assert.match(pair.reply, /₹368/);
    assert.equal((await history()).length, 0);
    await chat("yes");
    await chat("Pav Bhaji");
    await chat("yes");
    const [second, first] = await history();
    assert.equal(first.items.length, 2);
    assert.equal(first.total, 368);
    assert.notEqual(second.order_id, first.order_id);
    await chat("cancel " + first.order_id);
    const updated = await history();
    assert.equal(updated[1].status, "CANCELLED");
    assert.notEqual(updated[0].status, "CANCELLED");
  }));
test("failed batch preserves basket and preview", () => {
  const u = { profile: p, cart: {}, orders: [] };
  execute(u, "add_to_cart", { dish_id: "D0001" });
  const v = execute(u, "preview_order", {});
  assert.throws(() =>
    execute(u, "add_to_cart", {
      dish_id: "D0001",
      additional_items: [{ dish_id: "D0002", quantity: 1 }],
    }),
  );
  assert.equal(u.cart.D0001, 1);
  assert.equal(u.preview.confirmation_id, v.confirmation_id);
});

test("AI ranking uses allowed IDs only and fails closed",async()=>{
  const {rank}=require("./recommendations");
  const menu=[{id:"D0001",name:"Dosa"}];
  const mock=async()=>({ok:true,json:async()=>({choices:[{message:{content:'{"ids":["fake","D0001","D0001"]}'}}]})});
  assert.deepEqual(await rank("lunch",menu,"mock",mock),menu);
  assert.deepEqual(await rank("lunch",menu,"mock",async()=>{throw Error("offline")}),[]);
});
test("Hinglish budget and read-only suggestions",()=>run(async api=>{
  const {token}=await api("eval/token",{...p,city:"Pune",budget:500});
  const chat=message=>api("chat",{message},token);
  const res=await chat("mujhe 300 ke andar kuch tikha veg chahiye");
  assert.match(res.reply,/Place this order/);
  const before=await api("view_cart",{},token);
  assert.ok(before.total<=300 && before.items[0].spice_level>=4);
  const suggestion = await chat("ai suggest yes");
  assert.ok(suggestion.tools.every(t=>["view_cart","search_restaurants","get_menu"].includes(t.tool)));
  assert.equal((await api("me",undefined,token)).orders.length,0);
  assert.deepEqual(await api("view_cart",{},token),before);
}));
