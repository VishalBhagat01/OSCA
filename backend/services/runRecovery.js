"use strict";

const Run = require("../models/run_schema");
const { RUN_STATUS } = require("../constants/run.constants");
const { emitRunUpdate } = require("./socket.service");

/**
 * Reconciles orphaned runs left in RUNNING or PUBLISHING after a process crash/restart.
 * Any run without an active BullMQ job is cleanly transitioned out of limbo.
 */
async function recoverOrphanedRuns({ queue = null, io = null } = {}) {
    let activeRunIds = new Set();

    if (queue) {
        try {
            const [activeJobs, waitingJobs] = await Promise.all([
                queue.getJobs(["active"]),
                queue.getJobs(["waiting", "delayed"]),
            ]);
            for (const job of [...activeJobs, ...waitingJobs]) {
                if (job?.data?.runId) {
                    activeRunIds.add(String(job.data.runId));
                }
            }
        } catch (err) {
            console.warn("[Recovery] Could not inspect BullMQ jobs:", err.message);
        }
    }

    const stuckRuns = await Run.find({
        status: { $in: [RUN_STATUS.RUNNING, RUN_STATUS.PUBLISHING] },
    }).select("_id status");

    let recoveredCount = 0;

    for (const run of stuckRuns) {
        const idStr = run._id.toString();
        if (activeRunIds.has(idStr)) {
            continue;
        }

        if (run.status === RUN_STATUS.PUBLISHING) {
            await Run.findOneAndUpdate(
                { _id: run._id, status: RUN_STATUS.PUBLISHING },
                {
                    $set: {
                        status: RUN_STATUS.AWAITING_APPROVAL,
                        error: "Service restarted while publishing PR. Please re-approve to retry.",
                    },
                }
            );
            emitRunUpdate(io, idStr, RUN_STATUS.AWAITING_APPROVAL);
            recoveredCount += 1;
        } else if (run.status === RUN_STATUS.RUNNING) {
            await Run.findOneAndUpdate(
                { _id: run._id, status: RUN_STATUS.RUNNING },
                {
                    $set: {
                        status: RUN_STATUS.FAILED,
                        completedAt: new Date(),
                        error: "Worker restarted while run was in progress.",
                    },
                }
            );
            emitRunUpdate(io, idStr, RUN_STATUS.FAILED);
            recoveredCount += 1;
        }
    }

    if (recoveredCount > 0) {
        console.log(`[Recovery] Reconciled ${recoveredCount} orphaned run(s).`);
    }

    return recoveredCount;
}

module.exports = { recoverOrphanedRuns };
