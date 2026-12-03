"use strict";

const express = require("express");
const {
    createRun,
    getRuns,
    getRun,
    deleteRun,
    approveRun,
    rejectRun,
    retryRun,
    appendRunEvent,
} = require("../controllers/run.controller");

function createRunRouter({ readLimiter, mutationLimiter } = {}) {
    const router = express.Router();
    const passThrough = (_req, _res, next) => next();
    const readGuard = readLimiter || passThrough;
    const mutationGuard = mutationLimiter || passThrough;

    router.post("/", mutationGuard, createRun);
    router.get("/", readGuard, getRuns);
    router.get("/:id", readGuard, getRun);
    router.delete("/:id", mutationGuard, deleteRun);
    router.post("/:id/approve", mutationGuard, approveRun);
    router.post("/:id/retry", mutationGuard, retryRun);
    router.post("/:id/reject", mutationGuard, rejectRun);
    // Internal agent callback route authenticated by x-agent-callback-token
    router.post("/:id/events", appendRunEvent);

    return router;
}

const defaultRouter = createRunRouter();
module.exports = defaultRouter;
module.exports.createRunRouter = createRunRouter;
