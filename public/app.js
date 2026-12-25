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
let revision = 0;
async function refresh() {
  const version = ++revision;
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
  if (version !== revision) return;
  const count = cart.items.reduce((sum, i) => sum + i.quantity, 0);
  $("count").textContent = count + " item" + (count === 1 ? "" : "s");
  $("jump").textContent = "Cart · " + count;
  $("cart").replaceChildren();
  $("kitchen").textContent = count
    ? "One restaurant per order · " +
      Math.max(...cart.items.map((i) => i.eta_minutes)) +
      " min"
    : "Choose a dish to start your order.";
  for (const i of cart.items) {
    const card = append($("cart"), "", "line", "article");
    const heading = append(card, "", "spread");
    append(heading, i.name, "", "strong");
    append(heading, "₹" + i.quantity * i.price, "", "b");
    append(
      card,
      [
        i.veg_type,
        "spice " + i.spice_level + "/5",
        i.allergens.join(", ") || "No listed allergens",
      ].join(" · "),
      "",
      "small",
    );
    const row = append(card, "", "row quantity");
    for (const [sign, action] of [
      ["−", "decrease"],
      ["+", "increase"],
      ["Remove", "remove"],
    ]) {
      if (sign === "+") append(row, String(i.quantity), "", "strong");
      const btn = append(
        row,
        sign,
        action === "remove" ? "remove" : "",
        "button",
      );
      btn.setAttribute("aria-label", action + " " + i.name);
      btn.onclick = () => send(action + " " + i.id, action + " · " + i.name);
    }
  }
  $("total").textContent = "₹" + cart.total;
  $("fill").style.width = (p.budget ? (cart.total / p.budget) * 100 : 0) + "%";
  $("balance").textContent =
    "₹" + (p.budget - cart.total) + " of ₹" + p.budget + " left";
  for (const b of $("actions").querySelectorAll("button")) b.disabled = !count;
  $("orders").replaceChildren();
  if (orders.length) append($("orders"), "Recent orders", "", "h2");
  for (const order of orders) {
    const card = append($("orders"), "", "ticket", "article");
    const row = append(card, "", "spread");
    const short = order.order_id.slice(0, 6);
    append(row, "#" + short, "", "strong");
    const closed = ["CANCELLED", "DELIVERED"].includes(order.status);
    append(
      row,
      order.status.replaceAll("_", " "),
      closed ? "state closed" : "state",
      "span",
    );
    append(
      card,
      order.items.map((i) => i.quantity + " × " + i.name).join(", "),
      "",
      "p",
    );
    append(
      card,
      "₹" +
        order.total +
        " · " +
        new Date(order.created_at).toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      "",
      "small",
    );
    if (["ACCEPTED", "PLACED"].includes(order.status)) {
      const cancel = append(card, "Cancel order", "compact", "button");
      cancel.onclick = () => {
        if (confirm("Cancel order #" + short + "?"))
          send("cancel " + order.order_id, "Cancel #" + short);
      };
    }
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
  const previous = new Map();
  let started = false;
  await lines(await api("events"), (e) => {
    for (const order of e.orders || (e.id ? [e] : [])) {
      if (started && previous.get(order.id) !== order.status)
        say(
          "Order #" +
            order.id.slice(0, 6) +
            " · " +
            order.status.replaceAll("_", " "),
        );
      previous.set(order.id, order.status);
    }
    started = true;
    refresh().catch(() => {
      $("notice").textContent = "Refresh to reconnect.";
    });
  });
}
async function send(message, label = message) {
  if (!token) return $("modal").showModal();
  if (working || !message.trim()) return;
  if (/^ai suggest\s+/i.test(message.trim()) && !confirm("If AI is enabled, Groq receives the request text and matching food options. Do not include private details. Continue?")) return;
  for (const b of $("log").querySelectorAll(".approval")) b.remove();
  working = true;
  $("notice").textContent = "Checking…";
  $("message").value = "";
  say(label, true);
  if (innerWidth <= 800) $("log").scrollIntoView({ block: "center" });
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
      b.classList.add("menu");
      b.textContent = heading;
      const search = append(b, "", "", "input");
      search.placeholder = "Search this menu";
      search.setAttribute("aria-label", "Search this menu");
      for (const row of rows) {
        const [name, price] = row.split(" · from ");
        const choice = append(b, name, "choice", "button");
        append(choice, price + "  +", "", "b");
        choice.onclick = () => send(name);
      }
      const empty = append(b, "No matches in this menu.", "", "small");
      empty.hidden = true;
      search.oninput = () => {
        let shown = 0;
        for (const btn of b.querySelectorAll(".choice")) {
          btn.hidden = !btn.textContent
            .toLowerCase()
            .includes(search.value.trim().toLowerCase());
          if (!btn.hidden) shown++;
        }
        empty.hidden = !!shown;
      };
      $("log").scrollTop =
        b.getBoundingClientRect().top -
        $("log").getBoundingClientRect().top +
        $("log").scrollTop;
    }
    if (/say yes|with yes/i.test(b?.textContent))
      for (const word of ["Yes", "No"])
        append(
          $("log"),
          word,
          word === "Yes" ? "approval primary" : "approval",
          "button",
        ).onclick = () => send(word);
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
  b.onclick = () =>
    send(b.textContent === "Review order" ? "preview" : b.textContent);
$("jump").onclick = () => $("panel").scrollIntoView({ behavior: "smooth" });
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
  const ideas = append($("ideas"), "Suggestions", "", "button");
  ideas.onclick = () => {
    $("message").value = "AI suggest ";
    $("notice").textContent = "When enabled, Groq receives this food request and matching menu options. Avoid personal details.";
    $("message").focus();
  };
  menuButton.onclick = () => send("menu");
  $("account").textContent = "Preferences";
  $("exit").hidden = false;
  $("creds").hidden = true;
  for (const b of $("auth").querySelectorAll("button"))
    b.hidden = b.value !== "profile";
  $("title").textContent = "Your preferences";
  say(
    "Choose one or more dishes from the same restaurant. Try “Schezwan Fried Rice and Veg Manchurian”. I’ll show your total before checkout.",
  );
  watch().catch(() => say("Live updates paused. Ask for status."));
}
start();
