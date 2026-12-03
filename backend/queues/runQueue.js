"use strict";

const { Queue } = require("bullmq");
const config = require("../config/env");
const { createRedisConnection } = require("../config/redis");
const runProcessor = require("../services/runProcessor");

const RUN_QUEUE_NAME = "osa-runs";

let queueInstance = null;
let queueConnection = null;

function getRunQueue() {
    if (!queueInstance) {
        queueConnection = createRedisConnection("queue");
        queueInstance = new Queue(RUN_QUEUE_NAME, {
            connection: queueConnection,
            defaultJobOptions: {
                attempts: config.queue.jobAttempts,
                backoff: {
                    type: "exponential",
                    delay: 3000,
                },
                removeOnComplete: 100,
                removeOnFail: 200,
            },
        });
    }
    return queueInstance;
}

async function enqueueRunJob(runId, payload) {
    const queue = getRunQueue();
    const job = await queue.add(
        "analyze-run",
        {
            runId: runId.toString(),
            payload,
        },
        {
            jobId: `${runId.toString()}-${Date.now()}`,
        }
    );
    return job;
}

async function dispatchRun(io, runId, payload) {
    if (config.queue.enabled) {
        return enqueueRunJob(runId, payload);
    }
    return runProcessor.processRun(io, runId, payload);
}

async function closeRunQueue() {
    if (queueInstance) {
        await queueInstance.close();
        queueInstance = null;
    }
    if (queueConnection) {
        await queueConnection.quit();
        queueConnection = null;
    }
}

module.exports = {
    RUN_QUEUE_NAME,
    getRunQueue,
    enqueueRunJob,
    dispatchRun,
    closeRunQueue,
};
