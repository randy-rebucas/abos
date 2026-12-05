import { ConfigStore, defaultConfigPath } from './config.js';
import { createBridge, VERSION } from './server.js';
import { startTray, type Tray } from './tray.js';

/**
 * ABOS hardware bridge: lets the till in the browser print receipts and open the cash drawer on
 * printers a browser cannot reach (network printers, Windows shared printers, device files).
 *
 *   node dist/main.js [--config <file>] [--pair] [--no-tray]
 *
 * --pair prints a pairing code to the console; with the tray, "Pair a till..." shows one.
 */
async function main() {
  const args = process.argv.slice(2);
  const arg = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const store = new ConfigStore(arg('--config') ?? defaultConfigPath());
  const config = await store.load();
  const bridge = createBridge(config, store);
  const port = await bridge.listen();
  console.log(`ABOS hardware bridge ${VERSION} on http://127.0.0.1:${port}`);
  console.log(`Configuration: ${store.path}`);
  console.log(
    `Printers: ${Object.keys(config.printers).join(', ') || 'none yet (edit the configuration file)'}`,
  );
  console.log(`Allowed sites: ${config.allowedOrigins.join(', ')}`);

  const showCode = () => {
    const code = bridge.pairing.issue();
    console.log(`Pairing code: ${code} (valid 5 minutes)`);
    tray?.showCode(code);
  };
  let tray: Tray | null = null;
  const quit = () => {
    tray?.close();
    void bridge.close().then(() => process.exit(0));
  };
  if (!args.includes('--no-tray')) {
    tray = startTray({ pair: showCode, quit });
    tray?.status(`ABOS bridge on port ${port}`);
  }
  if (args.includes('--pair') || config.clients.length === 0) showCode();
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
