# EdgeVault Sizer checks

Taken from EdgeVault's Sizer as live on edgevault.ai. No dependencies.

- `src/preTradeChecks.ts` builds the "Before the order" rows, which are loss at stop against the daily loss limit, time since the last loss, the break state, and how far liquidation sits from the stop.
- `src/gumLiquidation.ts` works out GUM's liquidation price and maintenance margin, with the taker and liquidation fees included (https://docs.gum.ag/perps/liquidation).
- `src/sizerLink.ts` reads entry, stop, leverage, side, risk and account from a link, and refuses any value that isn't a plain, sensible number.

Run the tests with `npm test` (Node 22.18 or later, which runs the TypeScript files directly).
