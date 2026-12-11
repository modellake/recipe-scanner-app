# Mise — AI Recipe Scanner & Cookbook

Snap a photo of any cookbook page, handwritten index card, or magazine clipping and turn it into a structured, scalable, cook-ready recipe card backed by Wrapflow.

## Customer Journeys

1. **Zero-signup try & cook mode:** Open Mise with no account, explore the interactive sample recipe card (clearly labeled `Sample recipe`), scale servings (`½×` / `1×` / `2×` / custom), check off ingredients as you prep, and start inline kitchen countdown timers detected from step text.
2. **AI photo-to-recipe scan:** Sign in via 1-step email code, drop or take a photo of a cookbook page or handwritten card, run `scan-recipe` (`input |> ai(...)` vision extraction), inspect the structured recipe beside the source photo, and reload to confirm persistence.
3. **Manual cookbook entry, edit & sharing:** Write or save a recipe manually (`create-recipe`), edit ingredients/steps/servings/public visibility (`update-recipe`), delete with confirmation (`delete-recipe`), and browse community-shared recipes (`public-recipes`).
4. **Member AI access (MCP):** Signed-in cooks click **Connect AI** (`/_wrapflow/connect-ai`) to link their private Mise cookbook into ChatGPT, Claude, Grok Build (Cursor), or Codex so their assistant can search ingredients, build grocery lists, and add new recipes directly.

## Visual Identity (Hallmark)

- **Genre:** Editorial culinary cookbook & kitchen index card.
- **Palette:** Warm sunlit kitchen linen (`#fbf8f3`) / warm espresso dark mode (`#171411`), deep charcoal ink, terracotta saffron accent (`#b84a27` light / `#e0704a` dark), sage herb status accents, neutral hairlines (no colored card borders).
- **Typography:** Native editorial serif display (`Iowan Old Style`, `Charter`, `Georgia`) paired with clean system sans UI and tabular numerals (`font-variant-numeric: tabular-nums`) for scaled quantities and countdown timers. Zero external font requests.
- **Responsive & accessible:** Zero horizontal overflow at `390px` and `1280px` in both light and dark mode, ≥ 4.5:1 contrast, global `[hidden] { display: none !important; }`, visible labels on all inputs, and official `Built with Wrapflow` badge.

## Architecture

- `flow.wf` — `recipes` table (`access: {rows: [creator]}`), `scan-recipe` (vision `ai(...)`), `create-recipe`, `update-recipe`, `delete-recipe`, `my-recipes` (`signedIn`), `public-recipes` (`public`), plus saved scenario `scan-and-member-isolation`.
- `ui/` — `index.html`, `style.css`, `app.js` using `/_wrapflow/client.mjs` (top-level imports & handlers).
