const $ = (id) => document.getElementById(id);
let token = sessionStorage.token,
  working = false;
function append(parent, text, cls = "", tag = "div") {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}
function say(text, mine = false) {
  const b = append($("log"), text, mine ? "bubble mine" : "bubble");
  $("log").scrollTop = $("log").scrollHeight;
  return b;
}
async function api(path, data, method = data ? "POST" : "GET") {
  const res = await fetch("/api/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw Error((await res.json()).error);
  return path === "chat" || path === "events" ? res : res.json();
}
async function refresh() {
  const { profile: p, orders } = await api("me");
  $("me").textContent = p.address || p.city + " centre";
  $("prefs").textContent = [
    p.city,
    p.diet,
    "₹" + p.budget,
    ...p.allergens.map((a) => "No " + a),
  ].join(" · ");
  for (const k of ["city", "address", "budget", "diet", "allergens"])
    $("auth").elements[k].value = p[k] ?? "";
  const cart = await api("view_cart", {});
  $("cart").replaceChildren();
  if (!cart.items.length)
    append($("cart"), "Your first pick will appear here.", "", "small");
  for (const i of cart.items) {
    append(
      $("cart"),
      i.quantity + " × " + i.name + " · ₹" + i.quantity * i.price,
    );
    append(
      $("cart"),
      i.veg_type +
        " · spice " +
        i.spice_level +
        "/5 · " +
        i.eta_minutes +
        " min · " +
        (i.allergens.join(", ") || "No listed allergens"),
      "",
      "small",
    );
  }
  $("total").textContent = "₹" + cart.total;
  $("orders").replaceChildren();
  if (orders.length) {
    append($("orders"), orders[0].status.replaceAll("_", " "), "eyebrow");
    append($("orders"), orders[0].items.map((i) => i.name).join(", "));
    if (["PLACED", "ACCEPTED"].includes(orders[0].status))
      append($("orders"), "Cancel order", "", "button").onclick = () =>
        send("cancel");
  }
}
async function lines(res, fn) {
  let buffer = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const parts = (buffer + chunk).split("\n");
    buffer = parts.pop();
    for (const line of parts)
      if (line.startsWith("data: ") || line.startsWith("{"))
        fn(JSON.parse(line.replace(/^data: /, "")));
  }
}
async function watch() {
  await lines(await api("events"), (e) => {
    if (e.status) {
      say("Order " + e.id.slice(0, 6) + " · " + e.status.replaceAll("_", " "));
      refresh();
    }
  });
}
async function send(message) {
  if (!token) return $("modal").showModal();
  if (working || !message.trim()) return;
  for (const b of $("log").querySelectorAll("button")) b.disabled = true;
  working = true;
  $("notice").textContent = "Checking…";
  $("message").value = "";
  say(message, true);
  const trace = append($("log"), "", "", "details"),
    summary = append(trace, "Tools", "", "summary");
  let n = 0,
    b;
  try {
    await lines(await api("chat", { message }), (e) => {
      if (e.tool) {
        summary.textContent = ++n + " tool calls · " + e.tool;
        append(
          trace,
          (e.ok ? "✓ " : "× ") + e.tool + " " + JSON.stringify(e.args),
          "",
          "pre",
        );
      } else {
        b ??= say("");
        b.textContent += e.part || e.error;
      }
      $("log").scrollTop = $("log").scrollHeight;
    });
    if (!n) trace.remove();
    if (b?.textContent.includes(" · from ₹")) {
      const [heading, ...rows] = b.textContent.split("\n");
      b.textContent = heading;
      for (const row of rows) {
        const choice = append(b, row, "", "button");
        choice.style.cssText = "display:block;margin-top:6px;width:100%;text-align:left";
        choice.onclick = () => send(row.split(" · from ₹")[0]);
      }
      $("log").scrollTop = b.getBoundingClientRect().top - $("log").getBoundingClientRect().top + $("log").scrollTop;
    }
    if (/say yes|with yes/i.test(b?.textContent))
      for (const word of ["Yes", "No"])
        append($("log"), word, "", "button").onclick = () => send(word);
    if (!b?.querySelector("button")) $("log").scrollTop = $("log").scrollHeight;
    await refresh();
    $("notice").textContent = "";
  } catch (e) {
    $("notice").textContent = e.message;
  } finally {
    working = false;
  }
}
$("compose").onsubmit = (e) => {
  e.preventDefault();
  send($("message").value);
};
for (const b of document.querySelectorAll("#ideas button,#actions button"))
  b.onclick = () => send(b.textContent);
$("account").onclick = () => $("modal").showModal();
$("exit").onclick = async () => {
  await api("logout", {});
  sessionStorage.clear();
  location.reload();
};
$("auth").onsubmit = async (e) => {
  e.preventDefault();
  const path = e.submitter.value,
    data = Object.fromEntries(new FormData(e.target));
  data.budget = Number(data.budget);
  data.allergens = data.allergens
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  if (!data.address) delete data.address;
  if (!["signup", "login"].includes(path)) {
    delete data.email;
    delete data.password;
  }
  try {
    const result = await api(path, data, path === "profile" ? "PUT" : "POST");
    if (result.token) sessionStorage.token = result.token;
    location.reload();
  } catch (err) {
    $("error").textContent = err.message;
  }
};
async function start() {
  for (const city of await (await fetch("/cities")).json())
    append($("auth").elements.city, city, "", "option");
  if (!token) return $("modal").showModal();
  try {
    await refresh();
  } catch (e) {
    sessionStorage.clear();
    token = null;
    $("error").textContent = e.message;
    return $("modal").showModal();
  }
  const menuButton = append($("ideas"), "Browse menu", "primary", "button");
  $("ideas").prepend(menuButton);
  menuButton.onclick = () => send("menu");
  $("account").textContent = "Preferences";
  $("exit").hidden = false;
  $("creds").hidden = true;
  for (const b of $("auth").querySelectorAll("button"))
    b.hidden = b.value !== "profile";
  $("title").textContent = "Your preferences";
  say(
    "Tap Browse menu for available dishes and prices, or tell me a dish or budget. I’ll check your preferences and show the total before you order.",
  );
  watch().catch(() => say("Live updates paused. Ask for status."));
}
start();
