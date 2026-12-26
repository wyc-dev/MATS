// ─── MATS starts here ───

import { config } from './config/index.ts';
import { dataPath } from './config/data-dir.ts';
import { getCliLoginManager, initializeLLM } from './llm/index.ts';
import { keepGoing, rootLogger as log } from './observability/logger.ts';
import { Mats } from './runtime/mats.ts';
import { routesOf } from './runtime/routes.ts';
import { addressOf, Server } from './server.ts';
import { openBrowserUrl, shouldAutoOpenBrowser } from './utils/open-browser.ts';
import { portIsFree } from './utils/port.ts';
import { gracefulShutdown, registerShutdownHandler, setupShutdownHandlers } from './utils/shutdown.ts';

/** `npm start` (scripts/start.mjs) knows this number. */
const EXIT_PORT_TAKEN = 3;

const port = config.system.apiPort;
const host = process.env['API_HOST']?.trim() || '127.0.0.1';
// A second MATS would trade beside the first one and write over its books.
if (!(await portIsFree(port, host))) {
  console.error(`Port ${port} is taken: MATS is running already, or another program uses it (then set API_PORT in .env).`);
  process.exit(EXIT_PORT_TAKEN);
}

const mats: Mats = new Mats(dataPath('evolution'), () => server.push());
const server: Server = new Server({ ...routesOf(mats, () => void gracefulShutdown('the button on the page')), view: () => mats.view() }, port, host);

setupShutdownHandlers();
registerShutdownHandler('trading', () => mats.stop(), 0);
registerShutdownHandler('page', async () => {
  // A sign-in that nobody finished would go on waiting for an answer that MATS no longer sees.
  getCliLoginManager().cancelAll();
  await server.stop();
}, 1);

await server.start();
const address = addressOf(host, port);
log.info(`The dashboard: ${address}`);
if (shouldAutoOpenBrowser()) openBrowserUrl(address);

await initializeLLM();
mats.start();
keepGoing();
server.ready = true;
