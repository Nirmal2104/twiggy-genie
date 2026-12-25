# Twiggy Genie architecture

```mermaid
flowchart TD
  UI[Browser] --> Chat[Streaming chat planner]
  UI --> API[Authenticated REST and SSE]
  Chat -->|Node SDK client| MCP[Streamable HTTP /mcp]
  External[External MCP client] --> MCP
  Chat -->|Edge in process| Tools[Shared tool handlers]
  MCP --> Tools
  API --> Tools
  Tools --> Guard[Diet, availability, budget and confirmation]
  Guard --> Dataset[Read-only catalogue]
  Guard --> Store[SQLite or D1]
```

## Data model
Restaurants.id joins dishes.restaurant_id. 120 restaurants, 3000 dishes. Profiles and shopping state live together in one per-user JSON record keyed by random ID. Email is unique for registered accounts. Sessions store SHA-256 token digests, user IDs and expiry. Passwords use Node scrypt or edge PBKDF2 with the unique account ID as salt. The database formats are independent.

Cart maps dish ID to quantity. Orders hold price and address snapshots, order ID, creation time and cancellation flag. Tracking derives PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED from elapsed time. Cancellation is possible in the first two states. Node SSE pushes snapshots for the ten most recent orders, identified by order ID. The optional edge adapter streams only the latest order. A multi-item add validates the whole candidate basket before committing it. A failed line leaves the prior cart intact. The last non-cancelled order is preference memory.

## Policy and trade-offs
The authenticated account supplies identity. Clients cannot set another owner or prices. Descriptions are untrusted and dropped. Dish safety runs on search, cart writes, preview and checkout. A single restaurant serves each cart. The budget caps the full cart. Fees are zero. ETA uses preparation plus rounded-up travel at 20 km/h over approximate local straight-line distance. Coordinates default to a city centre, with no address geocoding.

A preview is a five-minute random ID linked to the account and exact cart. Editing invalidates it. Placing consumes it. A second yes is required above ₹2000 in Genie. External MCP clients must capture that second consent themselves. The API verifies the flag, not the human conversation. Explicit confirmation branches prevent a recommendation from directly placing an order.

Node serializes synchronous tool mutations within one process. Edge writes compare the stored revision before committing. Conflicting writes fail instead of double ordering. Tool sequences are not one transaction. JSON per account simplifies isolation but grows with history. A larger service would normalize orders, index search, limit requests and add retention policies. The local planner avoids model cost and arbitrary generated tool arguments at the expense of language coverage.

## Optional ranking
On Node, explicit AI suggest turns only call view_cart, search_restaurants and get_menu. recommendations.js ranks filtered IDs using Groq when configured. Only request text and candidate menu fields leave the server. No profile object or authentication data is included. The model has no tool access. Ordinary chat still uses local rules.
