import { config } from "dotenv";
import { resolve } from "path";
// Load .env from project root (two levels up from backend/src/)
config({ path: resolve(__dirname, "../../.env") });

import http from "http";
import app from "./app";
import { logger } from "./lib/logger";
import { setupWebSocket } from "./lib/websocket";

const port = Number(process.env.PORT || 8080);

const server = http.createServer(app);

setupWebSocket(server);

server.listen(port, "0.0.0.0", () => {
  logger.info({ port }, `Backend API & WebSocket server running at http://localhost:${port}`);
});

server.on("error", (err) => {
  logger.error({ err }, "Server error");
  process.exit(1);
});
