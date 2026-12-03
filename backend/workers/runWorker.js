"use strict";

const { Worker } = require("bullmq");
const config = require("../config/env");
const { createRedisConnection } = require("../config/redis");
const { RUN_QUEUE_NAME } = require("../queues/runQueue");
const { processRun } = require("../services/runProcessor");

function startRunWorker({ io = null } = {}) {
    const connection = createRedisConnection("worker");

    const worker = new Worker(
        RUN_QUEUE_NAME,
        async (job) => {
            const { runId, payload } = job.data || {};
            if (!runId || !payload) {
                throw new Error("Invalid job payload: missing runId or payload");
            }

            const maxAttempts = job.opts?.attempts || 1;
            const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;

            await processRun(io, runId, payload, {
                isFinalAttempt,
                throwOnError: true,
            });
        },
        {
            connection,
            concurrency: config.queue.concurrency,
            lockDuration: Math.max(config.agent.timeoutMs, 120000),
        }
    );

    worker.on("completed", (job) => {
        console.log(`[Worker] Completed job ${job.id} (run ${job.data?.runId})`);
    });

    worker.on("failed", (job, err) => {
        console.error(`[Worker] Job ${job?.id} failed (run ${job?.data?.runId}):`, err.message);
    });

    worker.on("error", (err) => {
        console.error("[Worker] Worker error:", err.message);
    });

    async function close() {
        await worker.close();
        await connection.quit();
    }

    return { worker, close };
}

module.exports = { startRunWorker };
