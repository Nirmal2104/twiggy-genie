process.env.DB = ":memory:";
process.env.FAST = "1";
const app = require("./server");
module.exports = async (fn) => {
  const server = app.listen(0, "127.0.0.1");
  await require("node:events").once(server, "listening");
  const root = "http://127.0.0.1:" + server.address().port;
  async function api(path, data, token) {
    const res = await fetch(root + "/api/" + path, {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
    });
    const body = await res.text();
    if (!res.ok) throw Error(body);
    if (path !== "chat") return JSON.parse(body);
    const events = body.trim().split("\n").map(JSON.parse);
    return {
      reply: events.map((e) => e.error || e.part).join(""),
      tools: events.filter((e) => e.tool),
      error: events.find((e) => e.error),
    };
  }
  try {
    return await fn(api, root);
  } finally {
    server.close();
  }
};
