import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const { app } = await createApp(config);
await app.listen(config.API_PORT, '127.0.0.1');
console.log(
  `ABOS API listening on http://127.0.0.1:${config.API_PORT}/api/v1 (OpenAPI: /api/v1/openapi.json)`,
);
