"use strict";

const { SOCKET_EVENTS } = require("../constants/run.constants");

const SOCKET_CHANNEL = "osa:socket:broadcast";
let redisPublisher = null;

function setSocketPublisher(pubClient) {
    redisPublisher = pubClient;
}

function publishOrEmit(io, eventName, data) {
    if (io) {
        io.emit(eventName, data);
        return;
    }
    if (redisPublisher) {
        redisPublisher.publish(
            SOCKET_CHANNEL,
            JSON.stringify({ eventName, data })
        ).catch((err) => {
            console.error("[SocketBroadcast] Redis publish failed:", err.message);
        });
    }
}

function attachSocketRedisSubscriber(io, subClient) {
    if (!io || !subClient) return;
    subClient.subscribe(SOCKET_CHANNEL).catch((err) => {
        console.error("[SocketBroadcast] Redis subscribe failed:", err.message);
    });
    subClient.on("message", (channel, raw) => {
        if (channel !== SOCKET_CHANNEL) return;
        try {
            const { eventName, data } = JSON.parse(raw);
            if (eventName && data) {
                io.emit(eventName, data);
            }
        } catch (err) {
            console.error("[SocketBroadcast] Invalid pubsub payload:", err.message);
        }
    });
}

/**
 * Emits a run:update event over Socket.IO (directly or via Redis pub/sub).
 */
function emitRunUpdate(io, runId, status) {
    if (!runId) return;
    publishOrEmit(io, SOCKET_EVENTS.RUN_UPDATE, {
        runId: runId.toString(),
        status,
    });
}

/**
 * Emits a run:event event over Socket.IO (directly or via Redis pub/sub).
 */
function emitRunEvent(io, runId, event, executionTrace) {
    if (!runId) return;
    publishOrEmit(io, SOCKET_EVENTS.RUN_EVENT, {
        runId: runId.toString(),
        event,
        executionTrace,
    });
}

module.exports = {
    SOCKET_CHANNEL,
    setSocketPublisher,
    attachSocketRedisSubscriber,
    emitRunUpdate,
    emitRunEvent,
};
