const { z } = require("zod");
const randomUUID = () => crypto.randomUUID();
const restaurants = require("./data/restaurants.json").map(
  ({ description, ...r }) => r,
);
const dishes = require("./data/dishes.json");
const cities = {
  Pune: [18.52, 73.856],
  Mumbai: [19.076, 72.878],
  Delhi: [28.614, 77.209],
  Bengaluru: [12.972, 77.595],
  Hyderabad: [17.385, 78.487],
  Chennai: [13.083, 80.27],
};
const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const money = z.number().nonnegative().finite();
const tags = z.array(z.string().trim().toLowerCase()).max(30);
const profile = z.object({
  city: z.enum(Object.keys(cities)),
  diet,
  allergens: tags.default([]),
  budget: money.default(500),
  address: z.string().trim().min(1).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
const filters = {
  query: z.string().optional(),
  cuisine: z.string().optional(),
  veg: z.boolean().optional(),
  diet: diet.optional(),
  exclude: tags.optional(),
  max_price: money.optional(),
  min_rating: money.optional(),
  max_eta: money.optional(),
  min_spice: money.optional(),
  max_spice: money.optional(),
};
const id = z.string().min(1);
const inputs = {
  search_restaurants: filters,
  get_menu: { restaurant_id: id, ...filters },
  add_to_cart: {
    dish_id: id,
    quantity: z.number().int().min(0).max(100).default(1),
    additional_items: z
      .array(
        z.object({ dish_id: id, quantity: z.number().int().min(1).max(100) }),
      )
      .max(24)
      .optional(),
    swap_out: id.optional(),
    mode: z.enum(["add", "set", "replace"]).default("add"),
    restaurant_id: id.optional(),
  },
  view_cart: {},
  preview_order: {},
  place_order: {
    confirmation_id: id,
    confirm_high_value: z.boolean().optional(),
  },
  track_order: { order_id: id },
  cancel_order: { order_id: id },
};
const dish = z.object({
  id,
  name: id,
  restaurant_id: id,
  price: money,
  veg_type: id,
  allergens: tags,
  eta_minutes: money,
  spice_level: money,
  jain_friendly: z.boolean(),
  rating: money,
  prep_minutes: money,
});
const line = dish.extend({ quantity: money });
const cart = { items: z.array(line), total: money };
const order = {
  ...cart,
  cancelled: z.boolean().optional(),
  order_id: id,
  status: id,
  created_at: money,
  address: id,
};
const outputs = {
  search_restaurants: {
    restaurants: z.array(
      z.object({
        id,
        name: id,
        cuisine: id,
        city: id,
        rating: money,
        eta_minutes: money,
        min_price: money,
        best_match: dish,
      }),
    ),
  },
  get_menu: { restaurant_id: id, dishes: z.array(dish) },
  add_to_cart: cart,
  view_cart: cart,
  preview_order: {
    ...cart,
    confirmation_id: id,
    expires_at: money,
    requires_second_confirmation: z.boolean(),
    address: id,
  },
  place_order: order,
  track_order: order,
  cancel_order: order,
};
const stages = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];
function status(o) {
  return o.cancelled
    ? "CANCELLED"
    : stages[Math.min(4, Math.floor((Date.now() - o.created_at) / 15000))];
}
function check(ok, message) {
  if (!ok) throw Error(message);
}
function eta(p, r, d) {
  const [lat, lng] = cities[p.city];
  const km =
    111.2 *
    Math.hypot(
      r.lat - (p.lat ?? lat),
      (r.lng - (p.lng ?? lng)) * Math.cos((lat * Math.PI) / 180),
    );
  return d.prep_minutes + Math.ceil(km * 3);
}
function fits(d, type) {
  return (
    !type ||
    type === "nonveg" ||
    (type === "eggetarian"
      ? d.veg_type !== "nonveg"
      : d.veg_type === "veg" && (type !== "jain" || d.jain_friendly))
  );
}
function safe(d, p, extra = []) {
  const avoid = [...p.allergens, ...extra].flatMap(
    (a) =>
      ({
        peanuts: ["peanut"],
        nuts: ["tree_nut", "peanut"],
        milk: ["dairy"],
        eggs: ["egg"],
        "tree nuts": ["tree_nut"],
        seafood: ["shellfish", "fish"],
      })[a] || [a],
  );
  return (
    fits(d, p.diet) &&
    !avoid.some(
      (a) =>
        d.allergens.includes(a) ||
        d.veg_type === a ||
        d.name.toLowerCase().includes(a.replace("_", " ")),
    )
  );
}
const dishKey = (d) => d.name.split(" (")[0].toLowerCase();
const dishNames = new Set(dishes.map(dishKey));
function menu(p, r, f) {
  const requested = (f.query || "").trim().toLowerCase();
  if (
    !r.is_open ||
    r.city !== p.city ||
    r.rating < (f.min_rating ?? 0) ||
    !r.cuisine.toLowerCase().includes((f.cuisine || "").toLowerCase())
  )
    return [];
  return dishes
    .filter(
      (d) =>
        d.restaurant_id === r.id &&
        (!dishNames.has(requested) || dishKey(d) === requested) &&
        safe(d, p, f.exclude) &&
        fits(d, f.diet) &&
        (!f.veg || fits(d, "veg")) &&
        d.price <= Math.min(p.budget, f.max_price ?? Infinity) &&
        d.spice_level >= (f.min_spice ?? 0) &&
        d.spice_level <= (f.max_spice ?? 5) &&
        (f.query || "")
          .toLowerCase()
          .split(/\s+/)
          .every((w) =>
            [r.name, r.cuisine, d.name].join(" ").toLowerCase().includes(w),
          ),
    )
    .map((d) => ({ ...d, eta_minutes: eta(p, r, d) }))
    .filter((d) => d.eta_minutes <= (f.max_eta ?? Infinity))
    .sort((a, b) => a.price - b.price);
}
function execute(u, name, args) {
  const a = z.object(inputs[name]).strict().parse(args),
    p = u.profile;
  const rest = (key) => restaurants.find((r) => r.id === key);
  function item(key, quantity) {
    const d = dishes.find((x) => x.id === key);
    check(d, "Unknown dish");
    const r = rest(d.restaurant_id);
    check(r.is_open && r.city === p.city, "Closed or outside delivery area");
    check(safe(d, p), "Diet or allergy conflict");
    return { ...d, quantity, eta_minutes: eta(p, r, d) };
  }
  function basket() {
    const items = Object.entries(u.cart).map(([k, q]) => item(k, q));
    check(
      new Set(items.map((i) => i.restaurant_id)).size <= 1,
      "Choose one restaurant per order",
    );
    const total = items.reduce((s, i) => s + i.price * i.quantity, 0);
    check(total <= p.budget, "Above profile budget");
    return { items, total };
  }
  switch (name) {
    case "search_restaurants":
      return {
        restaurants: restaurants
          .flatMap((r) => {
            const list = menu(p, r, a);
            if (!list.length) return [];
            const { id, name, city, cuisine, rating } = r;
            return [
              {
                id,
                name,
                city,
                cuisine,
                rating,
                min_price: list[0].price,
                eta_minutes: list[0].eta_minutes,
                best_match: list[0],
              },
            ];
          })
          .sort((x, y) => x.min_price - y.min_price),
      };
    case "get_menu":
      check(rest(a.restaurant_id), "Unknown restaurant");
      return {
        restaurant_id: a.restaurant_id,
        dishes: menu(p, rest(a.restaurant_id), a),
      };
    case "add_to_cart": {
      const d = item(a.dish_id, a.quantity);
      check(
        !a.restaurant_id || a.restaurant_id === d.restaurant_id,
        "Restaurant mismatch",
      );
      // Stage the entire meal first so a rejected line never leaves a partial order.
      const prior = u.cart;
      const next = a.mode === "replace" ? {} : { ...prior };
      if (a.swap_out) {
        check(
          a.mode === "add" && Object.hasOwn(next, a.swap_out),
          "Cart item changed",
        );
        delete next[a.swap_out];
      }
      for (const [idx, line] of [a, ...(a.additional_items || [])].entries()) {
        const key = item(line.dish_id, line.quantity).id;
        if (!line.quantity) delete next[key];
        else
          next[key] =
            (idx || a.mode === "add" ? next[key] || 0 : 0) + line.quantity;
        check(!(next[key] > 100), "Maximum 100 portions per item");
      }
      u.cart = next;
      try {
        const result = basket();
        delete u.preview;
        return result;
      } catch (error) {
        u.cart = prior;
        throw error;
      }
    }
    case "view_cart":
      return basket();
    case "preview_order": {
      const b = basket();
      check(b.items.length, "Empty cart");
      u.preview = {
        ...b,
        address: p.address || p.city + " centre",
        confirmation_id: randomUUID(),
        expires_at: Date.now() + 300000,
        requires_second_confirmation: b.total > 2000,
      };
      return u.preview;
    }
    case "place_order": {
      const v = u.preview;
      check(
        v &&
          v.confirmation_id === a.confirmation_id &&
          Date.now() < v.expires_at,
        "Invalid or expired confirmation",
      );
      const b = basket();
      check(
        JSON.stringify(b.items) === JSON.stringify(v.items),
        "Cart changed",
      );
      check(
        !v.requires_second_confirmation || a.confirm_high_value,
        "Confirm again above ₹2,000",
      );
      const o = {
        ...b,
        order_id: randomUUID(),
        address: v.address,
        created_at: Date.now(),
      };
      u.orders.unshift(o);
      u.cart = {};
      delete u.preview;
      return { ...o, status: status(o) };
    }
    default: {
      const o = u.orders.find((x) => x.order_id === a.order_id);
      check(o, "Order not found");
      if (name === "cancel_order") {
        check(
          ["PLACED", "ACCEPTED"].includes(status(o)),
          "Cancellation window closed",
        );
        o.cancelled = true;
      }
      return { ...o, status: status(o) };
    }
  }
}
module.exports = { inputs, outputs, execute, profile, status, cities };
