/**
 * SECURITY: Start the local Express API with the configured SQLite database and release it on
 * shutdown.
 */

import { loadConfig } from "./app/config/runtime.js";
import { openDatabase } from "./app/storage/connection.js";
import { createApp } from "./app/api/app.js";

const config = loadConfig();
const db = openDatabase(config.databasePath);
// SECURITY: Bind to loopback because this API is intended for local use and has no user
// authentication.
const server = createApp(db, config).listen(config.port, "127.0.0.1", () => {
  console.log(`AI Training Lead Intelligence API: http://127.0.0.1:${config.port}`);
});

server.once("error", (error) => {
  console.error(error.message);
  db.close();
  process.exitCode = 1;
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => db.close()));
}
