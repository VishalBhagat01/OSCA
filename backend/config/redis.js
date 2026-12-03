"use strict";

const IORedis = require("ioredis");
const config = require("../config/env");

function createRedisConnection(name = "default") {
    const client = new IORedis(config.redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
    });

    client.on("error", (err) => {
        console.error(`[Redis:${name}] Connection error:`, err.message);
    });

    return client;
}

module.exports = { createRedisConnection };
