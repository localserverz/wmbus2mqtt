import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bridge, VERSION } from './bridge.js';
import { loadConfig } from './config.js';
import { log } from './log.js';
import { startWeb } from './web.js';

const dataDir = process.env.WMBUS2MQTT_DATA ?? '/app/data';
const binary = process.env.WMBUS2MQTT_WMBUSMETERS ?? 'wmbusmeters';
const configPath = join(dataDir, 'configuration.yaml');
const uiDir = join(dirname(fileURLToPath(import.meta.url)), 'ui');

mkdirSync(dataDir, { recursive: true });
const config = loadConfig(configPath);
log.info(`wmbus2mqtt ${VERSION}: serial ${config.serial.port}, mqtt ${config.mqtt.server}`);

const bridge = new Bridge(config, configPath, dataDir, binary);
bridge.start();
const stopWeb = await startWeb(bridge, config.frontend.port, uiDir);
log.info(`frontend on port ${config.frontend.port}`);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info(`${signal}, stopping`);
  await stopWeb();
  await bridge.stop();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
