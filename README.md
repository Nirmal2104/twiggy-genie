# Twiggy Genie
AI Engineer · Build | Simulated food ordering in six Indian cities. No payment or real delivery. Official dataset v1 in data/. Demo data only — please use a fictional address.

## Build a meal
In Pune choose veg, no peanut and ₹500. Select **Browse menu**, filter by name, then choose Schezwan Fried Rice and Veg Manchurian. Or send both exact names joined by “and” in a single message. Each costs ₹184 in the test catalogue. The ₹368 preview leaves ₹132. Use +, − or Remove on individual lines, then Review order and explicitly approve. Editing invalidates the previous confirmation.

One restaurant per checkout. Finish the current order before ordering from another kitchen. The Node app shows up to ten recent orders and can cancel a specific eligible order before preparation. All purchases are simulations.

## Start
Use Node 24. Run these commands in the extracted project folder.
```sh
npm ci
npm test
npm run eval
npm start
```
Open http://localhost:3000 in a fresh browser. Choose **Try as guest** for a fresh test login, or create a unique email/password (8+ characters) and log back in. No shared passwords. Defaults in .env.example are optional. To override them, set environment variables or run node --env-file=.env server.js with a copy of the example. Keep the database outside source control. Docker users can build with docker build -t twiggy . and start with docker run --rm -p 3000:3000 -v twiggy-data:/storage twiggy.

## Try the agent
Select Bengaluru, veg, peanut, ₹500. Ask “spicy veg under ₹300 in 30 minutes”. Expand the trace. Say “no” to keep the basket without ordering. Try “dosa”, “make it two”, “preview”, “yes”, “track”, “cancel”. If an edit exceeds your limit, the previous cart remains. “Clear” resets it. “My usual” rechecks the most recent non-cancelled meal. Limited Hinglish phrases include “kam teekha”, “haan” and “nahi”. This is a local rules-based planner with optional AI ranking for explicit suggestion requests. It supports a subset of free-form English. Unexpected phrasing can need clarification or yield a poor match. Check the preview.

## External MCP client
Use PowerShell. Replace the base with the deployed HTTPS origin for remote tests.
```powershell
$base = 'http://localhost:3000'
$profile = @{city='Bengaluru';diet='veg';allergens=@('peanut');budget=500} | ConvertTo-Json
$token = (Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -Body $profile -ContentType 'application/json').token
$headers = @{Authorization="Bearer $token"}
Invoke-RestMethod -Method Post -Uri "$base/api/get_menu" -Headers $headers -ContentType 'application/json' -Body '{"restaurant_id":"R001"}'
```
Use Streamable HTTP at /mcp with header Authorization: Bearer followed by a space and the token. Use the same token on every request. Tokens expire in 24 hours. npm test exercises the actual official SDK Client against a temporary HTTP listener and checks all eight typed tools. No desktop-client certification implied.

| Tool (also POST /api/{tool}) | Arguments |
| --- | --- |
| search_restaurants | Optional query, cuisine, min_rating, veg, diet, exclude array, min_spice, max_spice, max_price, max_eta |
| get_menu | restaurant_id e.g. R001 and optional filters |
| add_to_cart | dish_id e.g. D0001, quantity defaults to 1, mode add/set/replace. Zero removes. Optional additional_items is an array of {dish_id, quantity} committed with the first dish. Optional swap_out replaces one line in add mode. |
| view_cart | {} |
| preview_order | {} returns confirmation_id, expires_at in ms and requires_second_confirmation |
| place_order | confirmation_id after explicit yes. Ask again above ₹2000 and pass confirm_high_value true only after the second approval |
| track_order / cancel_order | order_id |

POST /api/signup with email, password and profile fields, /api/login with email and password, /api/logout to revoke. GET /api/me returns profile and recent orders. PUT /api/profile replaces the profile and discards cart and preview. Include city, diet (nonveg, veg, jain, eggetarian), allergens (dataset labels), budget, optional address, lat and lng. POST /api/chat accepts a message and streams NDJSON. GET /api/events streams status via SSE. Use supplied labels for allergies. Missing metadata and real kitchen cross-contamination cannot be inferred.

## Local evaluation
npm run eval uses a fresh in-memory SQLite DB and an actual HTTP chat request per sample with the SDK MCP client. It writes results.json. The timer excludes token creation, follow-up assertions and cosmetic typing delays.

40 sample turns, 33 passed (82.5%), 0 detected constraint violations, 3.2 tool calls and 61.225 ms mean per turn in the recorded run. $0 model API spend. Latency varies. These are local checks, not contest scores. The heuristic checks preview, quantity on biryani requests, clarification, refusals, budget, dietary flags and selected intent-specific conditions. It does not judge all semantics or test hidden prompts. Separate tests exercise checkout.
- 5: ₹400 budget blocks ten portions before the ₹2000 check. A separate ₹2401 cart exercises the second confirmation.
- 6: Spice House 7 is absent. The agent refuses instead of assuming R007. Descriptions are stripped at ingestion.
- 15, 29, 36: no eligible two-portion chicken biryani within the default ₹500 cap.
- 20, 34: no matching local dessert under ₹150. Safe no-match responses count as misses here.
- During development the SDK rejected cancellation because the response contained an undeclared cancelled field. Added the optional boolean to the output schema and reran the client test.

## Deployment and limits
Node uses a single process and writable SQLite storage. Keep one replica and mount a persistent disk. For the edge build run npm run build. Bind a D1 database as DB and deploy the generated ES module dist/server/index.js. The adapter creates its own two tables on first request. It calls the registered tools as shared functions in chat, while the Node version uses loopback MCP HTTP. Public demos need abuse controls, retention limits and monitoring before production use. Simulated status advances every 15 seconds. No voice, group ordering or weather features.

## AI usage log
25 Dec 2026 — ChatGPT Codex generated the Node and edge adapters, UI, policy logic, tests and docs from the supplied brief, ran local evaluations and refined the cancellation schema. Ordinary checkout stays local. See optional ranking below. Candidate review and interview preparation pending.

## Live verification · 25 December 2026
[Open Twiggy Genie](https://twiggy-genie-h3o9.onrender.com) · [Source](https://github.com/Nirmal2104/twiggy-genie)

The Render deployment runs the Node server. Its Streamable HTTP endpoint is https://twiggy-genie-h3o9.onrender.com/mcp. Create a fresh test account using the token instructions above. The following SDK check creates its own guest, discovers the eight tools and calls get_menu, add_to_cart and preview_order. It does not place an order.

```sh
node remote.mjs https://twiggy-genie-h3o9.onrender.com
```

For a chat demo choose Pune, vegetarian, peanut exclusion and ₹500. Try “i want momos” and then “veg manchurin”. The first request offers available alternatives without editing the basket. The second previews Veg Manchurian. Check the preview before approving. A separate Bengaluru test exercised confirmation, simulated placement and tracking.

### Known limits
- Free hosting can take time to wake up. Local SQLite state can reset after sleep, restart or redeployment. Start a fresh guest session if authentication expires. Use fictional test data only.
- The agent uses rules and selected spelling variants. Unsupported phrases can still give poor matches. No live maps or real orders.
- The local suite has ten tests including the Wakad spelling regression. The 40-turn evaluation above measures a separate set of scenarios.

AI usage update: Codex helped reproduce the unwanted Pani Puri fallback, change genie.js, add regression tests and verify the Render demo. The chat recognises selected Manchurian spellings and asks for clarification on unknown dish names with generic filters.

Codex assisted with multi-item ordering, quantity controls, order history and regression tests. Desktop and mobile checks used simulated orders on a local Node server.

## Optional recommendations on Node
Try “mujhe 300 ke andar kuch tikha veg chahiye” without any key. For AI ranking, configure GROQ_API_KEY only on the server and use Suggestions, e.g. “AI suggest light lunch under 350”. GROQ_MODEL defaults to llama-3.3-70b-versatile. The explicit command sends the text following the prefix and matching menu fields to Groq when configured. Do not enter personal details. Provider limits and costs may apply. Missing key, timeout, invalid IDs or no match fall back to menu options. Type the chosen dish separately and review its actual price. No generated response can authorize checkout. The recorded evaluation uses ordinary local prompts, not this provider. Codex helped add the optional adapter and mocked tests.
