# Shelled AI build plan

The Shelled power-up needs real Shelled-built work in the repo (and the checkbox only once it's there). The core loop already works; these are the next stateful features, written as briefs to paste into Omni. Each one touches `src/bot.js` / `src/rules.js` and should ship with tests in `test/`.

Capture proof as you go: the `app.shelled.ai/share/<id>` link, the commits, or a screenshot of the session. Then fill the private 3-line receipt (what you asked, where it shone, where it broke).

## Ticket 1 — Gap claiming ("I'll take a side")

When a guest replies with a category instead of a dish ("I'll do a side", "put me down for drinks"), reserve that slot under their name, suggest 3 dishes that fit everyone's restrictions (e.g. no nuts if someone has a nut allergy, a vegetarian main if nobody has one yet), and confirm when they pick one. A claimed slot counts toward targets in `gaps()` so two people aren't both sent to the same gap.

State: guest `claims: [{category, at}]`; transitions claimed → dish chosen → done.

## Ticket 2 — Host commands

Host-only texts: `GUESTS 15` (change headcount, re-evaluate gaps), `REMOVE <name>`, `DATE Dec 25`, `NUDGE` (message every guest who joined but hasn't said what they're bringing, max once per 24h per guest), `CLOSE` (freeze the menu and send each guest a final "you're bringing X" confirmation). Reject these from non-hosts with a friendly reply.

## Ticket 3 — Day-before reminder

24 hours before the event (parse `date` into a real date when possible), text each guest "Tomorrow: you're bringing X. Text UNDO if plans changed" and text the host a final board. Needs a small scheduler loop with a `remindedAt` guard so a restart never double-sends.

## Ticket 4 — One person, several dinners

People go to two dinners in December. Let a person belong to several events: `DINNER <code>` switches the active one, replies name the dinner they apply to, and `STATUS` lists all of them when there's more than one.

## Ticket 5 — Smarter allergy fixes

When a conflict is found, offer the dish owner a one-word fix: "Reply SWAP for a nut-free version idea or LABEL to just mark it." SWAP suggests a safe variant via the Nebius model; LABEL records the label on the board so the host sees it's handled.
