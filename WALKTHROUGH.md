# Walkthrough rehearsal
Use these prompts to explain the implementation in your own words. Do not attest to understanding until you have traced and tested it.

1. Start a new guest. Explain how server.js maps a random token to one user. Try another guest's order ID and explain why it fails.
2. Ask for spicy vegetarian food under ₹300 in Bengaluru with a peanut allergy. Expand the tool trace. Explain where search filters price, travel and spice. Explain why descriptions cannot tell the agent to alter an address.
3. Point to genie.js. Show how “make it two” without an item asks a question. Add a dish, then repeat. What happens if the new total exceeds the budget?
4. Show commerce.js preview_order and place_order. A random identifier binds the user's snapshot for five minutes. A cart edit invalidates it. The service checks it independently of any chat text. After a successful order it cannot be reused.
5. Explain the difference between the second yes in Genie and the explicit flag a third-party client supplies. Demonstrate contract.test.js with seven D0001 portions.
6. Explain the 33/40 local score. Investigate case 5: the default budget blocks checkout before a second yes. A separate high-budget regression test checks the high-value branch without weakening the cap. Describe why an unavailable meal is a safe miss.
7. Trace order state, cancellation and SSE. Compare the Node transport to worker.mjs. Demonstrate the actual public client check before claiming the remote endpoint works.
