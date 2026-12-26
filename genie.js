// Local intent planner. Only the exact confirmation branch can place an order.
const dishes = require("./data/dishes.json");
const names = [
  ...new Set(dishes.map((d) => d.name.split(" (")[0].toLowerCase())),
].sort((a, b) => b.length - a.length);
module.exports = async function genie(raw, s, user, call, recommend) {
  const suggest = /^ai suggest\s+/i.test(raw);
  const t = raw
    .replace(/^ai suggest\s+/i, "")
    .toLowerCase()
    .replace(/\bmanchur(?:in|an|ien)\b/g, "manchurian")
    .replace(/[.!?]+$/, "")
    .replace(/(?:₹\s*)?(\d+)\s*(?:rs\.?|rupaye|rupees)?\s*(?:ke andar|tak)\b/g, "within $1")
    .replace(/\b(?:teekha|tikha|teekhi|tikhi|chatpata)\b/g, "spicy")
    .replace(/^kam spicy$/,"less spicy").replace(/\bkam spicy\b/g,"mild")
    .replace(/\b(?:moongfali|mungfali|peanuts?)\s*(?:nahi|mat|nhi)\b/g,"no peanut")
    .replace(/\b(?:bina|without) (?:moongfali|mungfali)\b/g,"no peanut")
    .replace(/\b(?:do plate|do plates)\b/g, "two")
    .replace(/\b(?:mujhe|mujhe kuch|chahiye|dikhao|batao|bata|kuch|khana|khane|mein|wala|lao|bhai)\b/g," ")
    .replace(/\s+/g," ").trim();
  const last = user.orders.find((o) => !o.cancelled);
  // Leave this path before processing any command that can change state.
  if (suggest) {
    delete s.pending;
    delete s.twice;
    if (!recommend) return "Use Browse menu for suggestions on this server.";
    const cart = await call("view_cart");
    const cap = t.match(/(?:under|below|within|budget)\s*₹?\s*(\d+)/);
    const filters = {
      max_price: Math.min(user.profile.budget, s.cap ?? Infinity,
        cap ? Number(cap[1]) - (/under|below/.test(cap[0]) ? 1 : 0) : Infinity),
      exclude: ["peanut","soy","gluten","dairy","egg","shellfish","tree_nut"].filter(x=>t.includes(x))
    };
    if (/\bveg\b|vegetarian/.test(t)) filters.veg = true;
    if (t.includes("jain")) filters.diet = "jain";
    if (/mild|not spicy|less spicy/.test(t)) filters.max_spice = 2;
    else if (t.includes("spicy")) filters.min_spice = 4;
    const eta = t.match(/(\d+)\s*min/);
    if (eta) filters.max_eta = Number(eta[1]);
    return recommend(raw.replace(/^ai suggest\s+/i,""), filters, cart, call);
  }
  const yes = /^(yes|haan|ha|confirm|yes please)[.!?]*$/i.test(raw.trim());
  async function preview() {
    const v = await call("preview_order");
    s.pending = v.confirmation_id;
    s.high = v.requires_second_confirmation;
    return (
      v.items.map((d) => d.quantity + " × " + d.name).join(", ") +
      " · ₹" +
      v.total +
      " · " +
      Math.max(...v.items.map((d) => d.eta_minutes)) +
      " min to " +
      v.address +
      ". Place this order? Say yes or no."
    );
  }
  if (yes) {
    if (!s.pending)
      return "There is no active preview. What would you like to order?";
    if (s.high && !s.twice) {
      s.twice = true;
      return "This is above ₹2,000. Confirm a second time with yes?";
    }
    const o = await call("place_order", {
      confirmation_id: s.pending,
      confirm_high_value: !!s.twice,
    });
    delete s.pending;
    delete s.filters;
    delete s.cap;
    return (
      "Placed ₹" + o.total + " · " + o.order_id + ". I’ll show updates here."
    );
  }
  delete s.pending;
  delete s.twice;
  if (/^(no|nope|nahi)$/.test(t)) return "Nothing placed. Your cart is saved.";
  const orderCommand = t.match(
    /^(track|status|cancel)(?: (?:my |the )?(?:last |latest )?order)?(?: ([a-f0-9-]{36}))?$/,
  );
  if (orderCommand) {
    const target = orderCommand[2] || last?.order_id;
    if (!target) return "There is no previous order.";
    if (
      !orderCommand[2] &&
      orderCommand[1] === "cancel" &&
      user.orders.filter(
        (o) => !o.cancelled && Date.now() - o.created_at < 30000,
      ).length > 1
    )
      return "Which order? Use Cancel on the order card you want.";

    return (
      await call(t.includes("cancel") ? "cancel_order" : "track_order", {
        order_id: target,
      })
    ).status;
  }
  const basket = await call("view_cart");
  const targetLine = basket.items.filter((d) =>
    t.includes(d.name.split(" (")[0].toLowerCase()),
  );
  const current = targetLine.length === 1 ? targetLine[0] : basket.items.at(-1);
  if (!current) {
    delete s.cap;
    delete s.filters;
  }
  const change = t.match(/^(increase|decrease|remove) (d\d+)$/);
  if (change) {
    const line = basket.items.find((i) => i.id === change[2].toUpperCase());
    if (!line) return "That item is no longer in your cart.";
    const quantity =
      change[1] === "remove"
        ? 0
        : line.quantity + (change[1] === "increase" ? 1 : -1);
    if (
      basket.total + (quantity - line.quantity) * line.price >
      Math.min(s.cap ?? Infinity, user.profile.budget)
    )
      return "That exceeds your budget. Your cart is unchanged.";
    const updated = await call("add_to_cart", {
      dish_id: line.id,
      mode: "set",
      quantity,
    });
    if (!updated.items.length) {
      delete s.filters;
      delete s.cap;
      return "Cart cleared.";
    }
    return preview();
  }
  if (/^(cart|checkout|preview|view cart|show cart|show my cart|view my cart)$/.test(t))
    return current ? preview() : "Your cart is empty. What would you like?";
  if (/^(clear|empty cart|remove)$/.test(t)) {
    for (const d of basket.items)
      await call("add_to_cart", { dish_id: d.id, quantity: 0 });
    delete s.filters;
    delete s.cap;
    return "Cart cleared.";
  }
  if (/usual|reorder|same again/.test(t)) {
    if (!last) return "No previous order yet. What should we try?";
    if (current)
      return "Your cart already has food. Finish this order or clear the cart before reordering.";
    const [first, ...rest] = last.items.map((d) => ({
      dish_id: d.id,
      quantity: d.quantity,
    }));
    await call("add_to_cart", { ...first, additional_items: rest });
    s.cap = user.profile.budget;
    return preview();
  }
  if (
    /^(?:(?:show|list|browse)(?: me)?(?: the)? )?(?:menu|available dishes|dishes|what is available|what can i order)$/.test(
      t,
    )
  ) {
    const { restaurants } = await call("search_restaurants");
    const prices = new Map();
    for (const r of restaurants.filter(
      (r) => !current || r.id === current.restaurant_id,
    )) {
      const menu = await call("get_menu", { restaurant_id: r.id });
      for (const d of menu.dishes) {
        const name = d.name.split(" (")[0];
        prices.set(name, Math.min(prices.get(name) ?? Infinity, d.price));
      }
    }
    if (!prices.size)
      return "No dishes match your current profile in this city.";
    const list = [...prices]
      .sort((a, b) => a[1] - b[1])
      .map(([name, price]) => name + " · from ₹" + price);
    return (
      user.profile.city +
      " menu — " +
      prices.size +
      " dishes matching your profile. Choose a dish to add. One restaurant per order.\n" +
      list.join("\n")
    );
  }
  const edit = /make it (?:one|two|three|[0-9])|quantity|kar do|^two$/.test(t);
  const swap = /swap|less spicy|kam teekha|milder/.test(t);
  const amount = Number(
    t.match(/(?:order |make it |for |quantity |^)(\d+)\b/)?.[1] ||
      (/\b(two|do plate)\b/.test(t)
        ? 2
        : /\bthree\b/.test(t)
          ? 3
          : swap
            ? current?.quantity || 1
            : 1),
  );
  if ((edit || swap) && !current) return "Which dish should I change?";
  if (swap && basket.items.length > 1 && targetLine.length !== 1)
    return "Which dish should I swap? Include its name with less spicy.";
  if (edit && basket.items.length > 1 && !swap)
    return "Which item? Use the + or − button beside the dish in your cart.";
  if (edit && !swap) {
    if (!/\d|one|two|three/.test(t)) return "How many portions would you like?";
    if (current.price * amount > (s.cap ?? Infinity))
      return "That exceeds your requested budget. Choose a smaller quantity?";
    await call("add_to_cart", {
      dish_id: current.id,
      mode: "set",
      quantity: amount,
    });
    return preview();
  }
  const f = swap ? { ...s.filters } : {};
  const cap = t.match(/(?:under|below|within|budget|tak)\s*₹?\s*(\d+)/);
  const requestedLimit = swap
    ? s.cap
    : cap
      ? Number(cap[1]) - (/under|below/.test(t) ? 1 : 0)
      : user.profile.budget;
  const limit = Math.min(
    requestedLimit ?? Infinity,
    current ? (s.cap ?? Infinity) : Infinity,
    user.profile.budget,
  );
  if (!amount || amount > 100) return "Choose between 1 and 100 portions.";
  f.max_price = Math.floor(
    Math.min(limit ?? Infinity, user.profile.budget) / amount,
  );
  const eta = t.match(/(\d+)\s*min/);
  if (eta) f.max_eta = Number(eta[1]);
  if (/vegetarian|\bveg\b/.test(t) && !/non.?veg/.test(t)) f.veg = true;
  if (t.includes("jain")) f.diet = "jain";
  if (/spicy|teekha/.test(t)) f.min_spice = 4;
  if (swap || /mild|not spicy/.test(t)) {
    delete f.min_spice;
    delete f.query;
    f.max_spice = swap ? current.spice_level - 1 : 2;
    if (!f.max_spice) return "This dish is already at the lowest spice level.";
  }
  const avoid = [
    "peanut",
    "tree_nut",
    "egg",
    "gluten",
    "soy",
    "dairy",
    "shellfish",
    "milk",
    "nuts",
  ].filter((a) =>
    new RegExp(
      "(?:no |without |allergic to |avoid )" + a + "|" + a + "[ -]free",
    ).test(t),
  );
  f.exclude = [...new Set([...(f.exclude || []), ...avoid])];
  // A named unavailable dish must never fall through to a generic budget search.
  const missing = t.match(
    /\b(magg(?:i|ie|y)|momos?|dumplings?|pizza|burgers?|sushi|sandwich|pasta)\b/,
  )?.[0];
  if (missing && !names.some((name) => name.includes(missing))) {
    const label = /^magg/.test(missing)
      ? "Maggi"
      : /^momos?$/.test(missing)
        ? "Momos"
        : missing;
    const { restaurants } = await call("search_restaurants", {
      ...f,
      query: missing,
    });
    if (!restaurants.length) {
      const nearby = /momo|dumpling|magg/.test(missing) ? "chinese" : undefined;
      const options = await call("search_restaurants", {
        ...f,
        cuisine: nearby,
      });
      const picks = [
        ...new Set(
          options.restaurants.map((r) => r.best_match.name.split(" (")[0]),
        ),
      ].slice(0, 2);
      const intro =
        "Unavailable on this menu: " + label + ". Your cart hasn't changed.";
      return (
        intro +
        (picks.length
          ? " Would you like " + picks.join(" or ") + " instead?"
          : " Which other dish would you like?")
      );
    }
  }
  // Resolve named combinations against one kitchen before making a single write.
  const parts = t
    .split(/\s+(?:and|aur|with|plus)\s+|\s*[+,]\s*/)
    .filter(Boolean);
  const wanted = parts.map((part) => names.find((n) => part.includes(n)));
  if (!swap && parts.length > 1 && wanted.filter(Boolean).length > 1) {
    if (wanted.some((n) => !n))
      return "Please enter the exact dish names separated by 'and'. Your cart is unchanged.";
    const quantities = parts.map((part) =>
      Number(
        part.match(/^(?:(?:add|order|get) )?(\d+)\b/)?.[1] ||
          (/\btwo\b/.test(part) ? 2 : 1),
      ),
    );
    if (quantities.some((q) => q < 1 || q > 100))
      return "Choose 1 to 100 portions of each dish.";
    const combined = { ...f, max_price: limit };
    const { restaurants } = await call("search_restaurants", combined);
    let best;
    for (const r of restaurants) {
      if (current && current.restaurant_id !== r.id) continue;
      const { dishes } = await call("get_menu", {
        ...combined,
        restaurant_id: r.id,
      });
      const match = wanted.map((n) =>
        dishes.find((d) => d.name.toLowerCase().split(" (")[0] === n),
      );
      if (match.some((d) => !d)) continue;
      const total =
        basket.total +
        match.reduce((sum, d, i) => sum + quantities[i] * d.price, 0);
      if (total <= limit && (!best || total < best.total))
        best = { total, match, r };
    }
    if (!best)
      return "No single restaurant can fill that combination within your budget. Your cart is unchanged. Try separate orders.";
    const [first, ...others] = best.match.map((d, i) => ({
      dish_id: d.id,
      quantity: quantities[i],
    }));
    await call("add_to_cart", { ...first, additional_items: others });
    s.cap = limit;
    s.filters = combined;
    return best.r.name + " · " + (await preview());
  }
  if (
    !swap &&
    wanted.some(Boolean) &&
    parts.some(
      (part, i) =>
        !wanted[i] &&
        !/^(?:no |without |under |below |in |max |within |less |extra |spicy|mild|jain|veg$|gluten.free)/.test(
          part,
        ),
    )
  )
    return "I could only identify part of that request. Please choose each item from Browse menu.";
  const query =
    names.find((n) => t.includes(n)) ||
    t.match(
      /manchurian|chicken biryani|paneer biryani|biryani|paneer|dosa|pizza|burger|chicken|prawn|noodles|salad|rice|spice house \d+/,
    )?.[0];
  if (!swap && query) f.query = query;
  const cuisine = t.match(
    /chinese|south indian|north indian|dessert|seafood|healthy|street food/,
  )?.[0];
  if (cuisine) f.cuisine = cuisine;
  // Unknown dish names should not turn "veg" into permission to pick anything.
  if (!swap && !query && !cuisine) {
    const unknown = t
      .replace(
        /\b(i|am|m|want|please|order|me|get|a|an|some|something|food|dish|lunch|dinner|breakfast|light|spicy|veg|vegetarian|jain|under|below|within|budget|in|minutes?|mins?|that|arrives|no|without|free|peanuts?|dairy|gluten|soy|nuts?|eggs?|milk|for|two|one|and|recommend|suggest|mild|teekha)\b/g,
        " ",
      )
      .replace(/[^a-z]+/g, " ")
      .trim();
    if (unknown)
      return "I couldn't identify the dish. Type menu to see available dishes. Which dish or cuisine should I search for?";
  }
  if (
    !swap &&
    !query &&
    !cuisine &&
    !f.veg &&
    !f.diet &&
    !f.min_spice &&
    !f.max_spice &&
    !cap
  )
    return "What dish or cuisine are you in the mood for?";
  const { restaurants } = await call("search_restaurants", f);
  if (!restaurants.length)
    return "No safe match within your location, diet and budget. Would you like another dish or cuisine?";
  const r =
    current && (!swap || basket.items.length > 1)
      ? restaurants.find((x) => x.id === current.restaurant_id)
      : restaurants[0];
  if (!r)
    return "This dish needs a different restaurant. Your cart is unchanged. Finish the current order or clear it first.";
  const menu = await call("get_menu", { ...f, restaurant_id: r.id });
  const d = menu.dishes[0];
  const total =
    basket.total +
    d.price * amount -
    (swap ? current.price * current.quantity : 0);
  if (total > limit)
    return (
      "That would total ₹" +
      total +
      ", above your ₹" +
      limit +
      " limit. Your cart is unchanged."
    );
  await call("add_to_cart", {
    dish_id: d.id,
    mode: "add",
    ...(swap ? { swap_out: current.id } : {}),
    quantity: amount,
  });
  s.filters = f;
  s.cap = limit;
  return r.name + " · " + (await preview());
};
