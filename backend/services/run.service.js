"use strict";

const mongoose = require("mongoose");
const Run = require("../models/run_schema");
const runQueue = require("../queues/runQueue");
const githubService = require("./github.service");
const agentService = require("./agent.service");
const { emitRunUpdate, emitRunEvent } = require("./socket.service");
const { RUN_STATUS, REVIEW_ACTION } = require("../constants/run.constants");

/**
 * Custom error with HTTP status code support.
 */
class ServiceError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.statusCode = statusCode;
    }
}

/**
 * Validates ObjectId format and retrieves a Run document.
 * Throws ServiceError with status 404 if invalid or not found.
 */
async function findRunOrThrow(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        throw new ServiceError("Invalid run id.", 404);
    }

    const run = await Run.findById(id);
    if (!run) {
        throw new ServiceError("Run not found.", 404);
    }

    return run;
}

function assertRunAccess(run, user) {
    if (user?.id && run?.userId && run.userId !== user.id) {
        throw new ServiceError("You do not have permission to access this run.", 403);
    }
}

/**
 * Creates and queues a new run for a GitHub issue.
 */
async function createRunService({ repoUrl, issueNumber, io, user = null }) {
    if (!repoUrl || !issueNumber) {
        throw new ServiceError("repoUrl and issueNumber are required.", 400);
    }

    const parsedIssue = Number(issueNumber);
    if (!Number.isInteger(parsedIssue) || parsedIssue <= 0) {
        throw new ServiceError("issueNumber must be a positive integer.", 400);
    }

    try {
        githubService.parseRepoUrl(repoUrl);
    } catch (urlErr) {
        throw new ServiceError(urlErr.message || "Invalid GitHub repository URL", 400);
    }

    const githubIssue = await githubService.getIssueDetails(repoUrl, parsedIssue);

    const run = await Run.create({
        ...(user?.id ? { userId: user.id, userEmail: user.email } : {}),
        repository: { url: repoUrl },
        issue: {
            number: parsedIssue,
            title: githubIssue.title,
            body: githubIssue.body,
            labels: githubIssue.labels,
            comments: githubIssue.comments,
        },
        status: RUN_STATUS.QUEUED,
    });

    await runQueue.dispatchRun(io, run._id, {
        repo_url: repoUrl,
        issue_number: parsedIssue,
        issue_title: githubIssue.title,
        issue_body: githubIssue.body,
        labels: githubIssue.labels,
        comments: githubIssue.comments,
    });

    return { runId: run._id };
}

/**
 * Retrieves all runs (scoped to authenticated user when present), sorted latest first.
 */
async function getRunsService(user = null) {
    const filter = user?.id ? { userId: user.id } : {};
    const runs = await Run.find(filter).sort({ createdAt: -1 }).lean();
    return { count: runs.length, runs };
}

/**
 * Retrieves a single run by ID.
 */
async function getRunByIdService(id, user = null) {
    const run = await findRunOrThrow(id);
    assertRunAccess(run, user);
    return { run };
}

/**
 * Deletes a run by ID.
 */
async function deleteRunService(id, user = null) {
    const run = await findRunOrThrow(id);
    assertRunAccess(run, user);
    await run.deleteOne();
    return { message: "Run deleted successfully." };
}

/**
 * Approves a run atomically, calls agent to draft PR, and opens GitHub pull request.
 */
async function approveRunService(id, { reviewNotes, feedback, asDraft = true } = {}, io, user = null) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        throw new ServiceError("Invalid run id.", 404);
    }

    const reviewerComments = (reviewNotes || feedback || "").trim();
    const startDraftEvent = {
        node: "draft_pr",
        status: "running",
        message: "Drafting Pull Request with AI incorporating human review...",
        details: { reviewerComments: reviewerComments || "Approved without extra notes" },
        timestamp: new Date().toISOString(),
    };

    const ownershipFilter = user?.id
        ? { $or: [{ userId: user.id }, { userId: { $exists: false } }, { userId: null }] }
        : {};

    const run = await Run.findOneAndUpdate(
        {
            _id: id,
            status: RUN_STATUS.AWAITING_APPROVAL,
            "result.proposed_patch.diff": { $exists: true, $nin: ["", null] },
            ...ownershipFilter,
        },
        {
            $set: { status: RUN_STATUS.PUBLISHING },
            $push: {
                reviews: {
                    action: REVIEW_ACTION.APPROVED,
                    feedback: reviewerComments || undefined,
                    timestamp: new Date(),
                },
                executionTrace: startDraftEvent,
            },
        },
        { new: true }
    );

    if (!run) {
        const current = await Run.findById(id);
        if (!current) {
            throw new ServiceError("Run not found.", 404);
        }
        assertRunAccess(current, user);
        if (current.status === RUN_STATUS.COMPLETED) {
            return {
                alreadyCompleted: true,
                message: "Run already approved and completed.",
                pullRequest: current.pullRequest,
            };
        }
        if (current.status === RUN_STATUS.PUBLISHING) {
            throw new ServiceError("Run approval is already in progress.", 409);
        }
        if (current.status !== RUN_STATUS.AWAITING_APPROVAL) {
            throw new ServiceError("Run is not awaiting approval.", 400);
        }
        throw new ServiceError("No approved patch is available.", 400);
    }

    const diff = run.result?.proposed_patch?.diff;

    emitRunEvent(io, run._id, startDraftEvent, run.executionTrace);
    emitRunUpdate(io, run._id, RUN_STATUS.PUBLISHING);

    try {
        // Synthesize release metadata via agent
        try {
            const drafted = await agentService.draftPR({
                repo_url: run.repository?.url || "",
                issue_number: run.issue?.number || 0,
                issue_title: run.issue?.title || "Bug fix",
                issue_body: run.issue?.body || "",
                patch: diff,
                changed_files: run.result?.proposed_patch?.changed_files || [],
                human_feedback: reviewerComments,
                test_summary: JSON.stringify(run.result?.proposed_patch?.test_result || {}),
                is_draft: asDraft,
            });

            if (drafted?.pr_metadata) {
                run.result = run.result || {};
                run.result.pr_metadata = drafted.pr_metadata;
            }
        } catch (draftErr) {
            console.warn("[approveRun] Drafting PR agent call failed, continuing with cached metadata:", draftErr.message);
        }

        const pullRequest = await githubService.createPullRequest(run, diff, { isDraft: asDraft });

        const successDraftEvent = {
            node: "draft_pr",
            status: "success",
            message: `Draft Pull Request #${pullRequest.number} created on GitHub.`,
            details: {
                prNumber: pullRequest.number,
                prUrl: pullRequest.url,
                branch: pullRequest.branch,
                isDraft: pullRequest.isDraft,
            },
            timestamp: new Date().toISOString(),
        };

        const completedRun = await Run.findOneAndUpdate(
            { _id: run._id, status: RUN_STATUS.PUBLISHING },
            {
                $set: {
                    status: RUN_STATUS.COMPLETED,
                    pullRequest,
                    completedAt: new Date(),
                    result: run.result,
                    error: undefined,
                },
                $push: { executionTrace: successDraftEvent },
            },
            { new: true }
        );

        const finalTrace = completedRun?.executionTrace || [...(run.executionTrace || []), successDraftEvent];
        emitRunEvent(io, run._id, successDraftEvent, finalTrace);
        emitRunUpdate(io, run._id, RUN_STATUS.COMPLETED);

        return {
            message: "Run approved and PR drafted successfully.",
            pullRequest,
        };
    } catch (error) {
        // Rollback state atomically if GitHub PR publishing failed
        try {
            const failedEvent = {
                node: "draft_pr",
                status: "failed",
                message: `PR creation failed: ${error.message}`,
                timestamp: new Date().toISOString(),
            };
            const rollbackRun = await Run.findOneAndUpdate(
                { _id: id, status: RUN_STATUS.PUBLISHING },
                {
                    $set: {
                        status: RUN_STATUS.AWAITING_APPROVAL,
                        error: error.message,
                    },
                    $push: { executionTrace: failedEvent },
                },
                { new: true }
            );
            if (rollbackRun) {
                emitRunEvent(io, rollbackRun._id, failedEvent, rollbackRun.executionTrace);
                emitRunUpdate(io, rollbackRun._id, RUN_STATUS.AWAITING_APPROVAL);
            }
        } catch (rollbackErr) {
            console.error("[approveRun] Rollback failed:", rollbackErr.message);
        }

        throw error;
    }
}

/**
 * Rejects a run awaiting human review atomically.
 */
async function rejectRunService(id, io, user = null) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        throw new ServiceError("Invalid run id.", 404);
    }

    const ownershipFilter = user?.id
        ? { $or: [{ userId: user.id }, { userId: { $exists: false } }, { userId: null }] }
        : {};

    const run = await Run.findOneAndUpdate(
        { _id: id, status: RUN_STATUS.AWAITING_APPROVAL, ...ownershipFilter },
        {
            $set: { status: RUN_STATUS.REJECTED },
            $push: { reviews: { action: REVIEW_ACTION.REJECTED, timestamp: new Date() } },
        },
        { new: true }
    );

    if (!run) {
        const current = await Run.findById(id);
        if (!current) {
            throw new ServiceError("Run not found.", 404);
        }
        assertRunAccess(current, user);
        assertRunAccess(current, user);
        if (current.status === RUN_STATUS.REJECTED) {
            return {
                alreadyRejected: true,
                message: "Run already rejected.",
            };
        }
        throw new ServiceError("Run is not awaiting approval.", 400);
    }

    emitRunUpdate(io, run._id, run.status);

    return { message: "Run rejected successfully." };
}

/**
 * Retries an awaiting run atomically with reviewer instructions.
 */
async function retryRunService(id, { feedback } = {}, io, user = null) {
    if (!feedback || typeof feedback !== "string" || !feedback.trim()) {
        throw new ServiceError("Feedback is required.", 400);
    }

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        throw new ServiceError("Invalid run id.", 404);
    }

    const trimmedFeedback = feedback.trim();
    const ownershipFilter = user?.id
        ? { $or: [{ userId: user.id }, { userId: { $exists: false } }, { userId: null }] }
        : {};

    const run = await Run.findOneAndUpdate(
        { _id: id, status: RUN_STATUS.AWAITING_APPROVAL, ...ownershipFilter },
        {
            $set: { status: RUN_STATUS.QUEUED },
            $push: {
                reviews: {
                    action: REVIEW_ACTION.RETRY,
                    feedback: trimmedFeedback,
                    timestamp: new Date(),
                },
            },
        },
        { new: true }
    );

    if (!run) {
        const current = await Run.findById(id);
        if (!current) {
            throw new ServiceError("Run not found.", 404);
        }
        assertRunAccess(current, user);
        assertRunAccess(current, user);
        throw new ServiceError("Run is not awaiting approval.", 400);
    }

    emitRunUpdate(io, run._id, run.status);

    await runQueue.dispatchRun(io, run._id, {
        repo_url: run.repository.url,
        issue_number: run.issue.number,
        issue_title: run.issue.title,
        issue_body: run.issue?.body || "",
        feedback: trimmedFeedback,
        previous_result: run.result,
        retry: true,
    });

    return { message: "Run retried successfully." };
}

// Per-run async mutex to serialize concurrent trace callback writes
const runEventLocks = new Map();

function withRunEventLock(runId, fn) {
    const key = String(runId);
    const prev = runEventLocks.get(key) || Promise.resolve();
    const next = prev.then(fn, fn).finally(() => {
        if (runEventLocks.get(key) === next) {
            runEventLocks.delete(key);
        }
    });
    runEventLocks.set(key, next);
    return next;
}

/**
 * Appends or updates a live execution trace event safely under concurrent callbacks.
 */
async function appendRunEventService(id, { event }, io) {
    if (!event) {
        throw new ServiceError("Event data is required.", 400);
    }

    return withRunEventLock(id, async () => {
        const current = await findRunOrThrow(id);
        const trace = current.executionTrace || [];

        // Update matching running node in-place (even if another node logged concurrently)
        let matchIdx = -1;
        for (let i = trace.length - 1; i >= 0; i -= 1) {
            if (trace[i]?.node === event.node && trace[i]?.status === "running") {
                matchIdx = i;
                break;
            }
        }

        if (matchIdx >= 0 && event.status !== "running") {
            current.executionTrace[matchIdx] = event;
            current.markModified("executionTrace");
        } else {
            current.executionTrace.push(event);
        }

        const run = await current.save();

        emitRunEvent(io, run._id, event, run.executionTrace);
        emitRunUpdate(io, run._id, run.status);

        return { message: "Event appended successfully." };
    });
}

module.exports = {
    ServiceError,
    findRunOrThrow,
    createRunService,
    getRunsService,
    getRunByIdService,
    deleteRunService,
    approveRunService,
    rejectRunService,
    retryRunService,
    appendRunEventService,
};
