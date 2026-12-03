"use strict";

const mongoose = require("mongoose");
const config = require("./config/env");
const connectDB = require("./config/db");
const { createRedisConnection } = require("./config/redis");
const { getRunQueue, closeRunQueue } = require("./queues/runQueue");
const { setSocketPublisher } = require("./services/socket.service");
const { recoverOrphanedRuns } = require("./services/runRecovery");
const { startRunWorker } = require("./workers/runWorker");

async function main() {
    config.validateConfig();
    await connectDB();

    const pubClient = createRedisConnection("worker-socket-pub");
    setSocketPublisher(pubClient);

    const queue = getRunQueue();
    await recoverOrphanedRuns({ queue });

    const { close: closeWorker } = startRunWorker();
    console.log(`[Worker] Listening on BullMQ queue with concurrency=${config.queue.concurrency}`);

    async function shutdown(signal) {
        console.log(`\n[Worker] ${signal} received. Shutting down gracefully...`);
        try {
            await closeWorker();
            await closeRunQueue();
            await pubClient.quit();
            await mongoose.connection.close(false);
        } catch (err) {
            console.error("[Worker] Error during shutdown:", err.message);
        } finally {
            process.exit(0);
        }
    }

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
    console.error("[Worker] Fatal startup error:", err.message);
    process.exit(1);
});
