// Bot entrypoint: run by the grader as `node /bot/main.ts` (Node strips the types; no
// build, no install). The strategy lives in strategy.ts; the protocol shim is the kit's
// sdk/ts/makefun-bot.ts, vendored byte for byte in vendor/.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
