"use strict";

const Run = require("../models/run_schema");
const config = require("../config/env");
const { runAgent } = require("./agent.service");
const { emitRunUpdate } = require("./socket.service");
const { RUN_STATUS } = require("../constants/run.constants");

async function processRun(io, runId, payload, { isFinalAttempt = true, throwOnError = false } = {}) {
    try {
        await Run.findByIdAndUpdate(runId, {
            status: RUN_STATUS.RUNNING,
            startedAt: new Date(),
            $unset: { error: "" },
        });

        emitRunUpdate(io, runId, RUN_STATUS.RUNNING);

        const callbackUrl = `${config.backendUrl}/api/runs/${runId}/events`;

        const result = await runAgent({
            ...payload,
            run_id: runId.toString(),
            callback_url: callbackUrl,
            callback_token: config.agent.callbackToken,
        });

        const succeeded = result?.proposed_patch?.can_generate_patch === true;
        const status = succeeded ? RUN_STATUS.AWAITING_APPROVAL : RUN_STATUS.FAILED;
        const error = succeeded
            ? undefined
            : result?.proposed_patch?.reason || "Run did not satisfy acceptance criteria.";

        // Prefer authoritative ordered LangGraph trace merged with early workspace/scanner events
        const currentRun = await Run.findById(runId).lean();
        const liveTrace = currentRun?.executionTrace || [];
        const agentTrace = result?.execution_trace || [];
        const earlyEvents = liveTrace.filter(
            (ev) => ev?.node === "workspace" || ev?.node === "codebase_scanner"
        );
        const finalTrace =
            agentTrace.length > 0
                ? [...earlyEvents, ...agentTrace]
                : liveTrace;

        await Run.findByIdAndUpdate(runId, {
            status,
            completedAt: new Date(),
            result,
            executionTrace: finalTrace,
            ...(error ? { error } : {}),
        });

        emitRunUpdate(io, runId, status);
    } catch (err) {
        console.error(`[processRun] Failed for run ${runId}:`, err.message);

        if (isFinalAttempt) {
            await Run.findByIdAndUpdate(runId, {
                status: RUN_STATUS.FAILED,
                completedAt: new Date(),
                error: err.message,
            });

            emitRunUpdate(io, runId, RUN_STATUS.FAILED);
        }

        if (throwOnError) {
            throw err;
        }
    }
}

module.exports = { processRun };
