"use strict";

const http = require("http");
const { Server } = require("socket.io");
const mongoose = require("mongoose");

const config = require("./config/env");
const { createApp } = require("./app");
const connectDB = require("./config/db");
const { createRedisConnection } = require("./config/redis");
const { socketCorsOptions } = require("./config/cors");
const { attachSocketRedisSubscriber } = require("./services/socket.service");
const { getRunQueue, closeRunQueue } = require("./queues/runQueue");
const { recoverOrphanedRuns } = require("./services/runRecovery");
const { startRunWorker } = require("./workers/runWorker");

async function startServer() {
    config.validateConfig();
    await connectDB();

    let rateLimitRedis = null;
    let socketSubClient = null;
    let embeddedWorkerHandle = null;

    if (config.queue.enabled) {
        rateLimitRedis = createRedisConnection("rate-limit");
        socketSubClient = createRedisConnection("socket-sub");
    }

    const app = createApp({ redisClient: rateLimitRedis });
    const server = http.createServer(app);

    const io = new Server(server, {
        cors: socketCorsOptions,
    });

    app.set("io", io);

    if (socketSubClient) {
        attachSocketRedisSubscriber(io, socketSubClient);
    }

    io.on("connection", (socket) => {
        socket.on("disconnect", () => {
            // Client disconnected
        });
    });

    if (config.queue.enabled && config.queue.embeddedWorker) {
        embeddedWorkerHandle = startRunWorker({ io });
        console.log("[Server] Embedded BullMQ worker started.");
    }

    const queue = config.queue.enabled ? getRunQueue() : null;
    await recoverOrphanedRuns({ queue, io });

    server.listen(config.port, () => {
        console.log(`Server running on port ${config.port}`);
    });

    // Graceful shutdown
    async function shutdown(signal) {
        console.log(`\n${signal} received. Shutting down gracefully...`);
        const forceTimer = setTimeout(() => {
            console.error("Forced shutdown after timeout.");
            process.exit(1);
        }, 5000);
        forceTimer.unref();

        try {
            io.close();
            if (server.closeIdleConnections) server.closeIdleConnections();
            if (server.closeAllConnections) server.closeAllConnections();

            await new Promise((resolve) => server.close(resolve));
            if (embeddedWorkerHandle) await embeddedWorkerHandle.close();
            await closeRunQueue();
            if (socketSubClient) await socketSubClient.quit();
            if (rateLimitRedis) await rateLimitRedis.quit();
            await mongoose.connection.close(false);
            console.log("Clean shutdown complete.");
            process.exit(0);
        } catch (err) {
            console.error("Error during shutdown:", err.message);
            process.exit(1);
        }
    }

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch((err) => {
    console.error("Fatal server startup error:", err.message);
    process.exit(1);
});
