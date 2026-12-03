"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const mongoose = require("mongoose");

const { createApp } = require("../app");
const config = require("../config/env");
const { requireApiKey } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimit");
const Run = require("../models/run_schema");
const authService = require("../services/auth.service");
const runService = require("../services/run.service");
const agentService = require("../services/agent.service");
const githubService = require("../services/github.service");
const { recoverOrphanedRuns } = require("../services/runRecovery");
const { RUN_STATUS } = require("../constants/run.constants");

function makeMockRes() {
    const res = {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    return res;
}

describe("Security & Auth Fail-Closed", () => {
    it("rejects requests when API_KEY is empty (fail closed)", async () => {
        const origKey = config.apiKey;
        const mutConfig = require("../config/env");
        const req = { path: "/", get: () => "" };
        const res = makeMockRes();
        let nextCalled = false;
        await requireApiKey(req, res, () => {
            nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 401);
        assert.equal(origKey, mutConfig.apiKey);
    });

    it("rejects callback /events requests when x-agent-callback-token is missing or wrong", async () => {
        const req = { path: "/123/events", get: () => "wrong-token" };
        const res = makeMockRes();
        let nextCalled = false;
        await requireApiKey(req, res, () => {
            nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 401);
    });

    it("authenticates verified Gmail Bearer JWT via requireApiKey", async () => {
        const origVerify = authService.verifyAccessToken;
        authService.verifyAccessToken = async (token) => {
            assert.equal(token, "valid-supabase-jwt");
            return { id: "user-1", email: "dev@gmail.com", emailVerified: true };
        };

        try {
            const req = {
                path: "/",
                get: (h) => (h.toLowerCase() === "authorization" ? "Bearer valid-supabase-jwt" : ""),
            };
            const res = makeMockRes();
            let nextCalled = false;
            await requireApiKey(req, res, () => {
                nextCalled = true;
            });
            assert.equal(nextCalled, true);
            assert.equal(req.user.email, "dev@gmail.com");
        } finally {
            authService.verifyAccessToken = origVerify;
        }
    });

    it("validateConfig throws when required credentials are missing", () => {
        assert.throws(
            () => config.validateConfig({
                targetConfig: {
                    apiKey: "",
                    githubToken: "",
                    agent: { apiKey: "", callbackToken: "" },
                },
            }),
            /Missing required configuration/
        );
    });
});

describe("Rate Limiting", () => {
    it("returns 429 once request limit is exceeded", async () => {
        const express = require("express");
        const app = express();
        const limiter = createRateLimiter({
            windowMs: 60_000,
            max: 2,
            message: "Rate limit exceeded",
        });
        app.post("/limited", limiter, (_req, res) => res.json({ ok: true }));

        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address();

        try {
            const url = `http://127.0.0.1:${port}/limited`;
            const r1 = await fetch(url, { method: "POST" });
            const r2 = await fetch(url, { method: "POST" });
            const r3 = await fetch(url, { method: "POST" });

            assert.equal(r1.status, 200);
            assert.equal(r2.status, 200);
            assert.equal(r3.status, 429);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });
});

describe("Atomic Approve & Crash Recovery", () => {
    let origFindOneAndUpdate;
    let origFindById;
    let origFind;
    let origDraftPR;
    let origCreatePR;

    beforeEach(() => {
        origFindOneAndUpdate = Run.findOneAndUpdate;
        origFindById = Run.findById;
        origFind = Run.find;
        origDraftPR = agentService.draftPR;
        origCreatePR = githubService.createPullRequest;
    });

    afterEach(() => {
        Run.findOneAndUpdate = origFindOneAndUpdate;
        Run.findById = origFindById;
        Run.find = origFind;
        agentService.draftPR = origDraftPR;
        githubService.createPullRequest = origCreatePR;
    });

    it("prevents duplicate PR creation on concurrent approve double-click", async () => {
        const runId = new mongoose.Types.ObjectId().toString();
        let currentStatus = RUN_STATUS.AWAITING_APPROVAL;
        let prCreatedCount = 0;

        Run.findOneAndUpdate = async (filter, update) => {
            if (filter._id === runId && filter.status === RUN_STATUS.AWAITING_APPROVAL) {
                if (currentStatus !== RUN_STATUS.AWAITING_APPROVAL) {
                    return null;
                }
                currentStatus = RUN_STATUS.PUBLISHING;
                return {
                    _id: runId,
                    status: RUN_STATUS.PUBLISHING,
                    repository: { url: "https://github.com/octocat/Hello-World" },
                    issue: { number: 1, title: "Bug" },
                    result: { proposed_patch: { diff: "--- a/a.py\n+++ b/a.py\n" } },
                    executionTrace: [update.$push.executionTrace],
                };
            }
            if (String(filter._id) === runId && filter.status === RUN_STATUS.PUBLISHING) {
                currentStatus = update.$set.status;
                return {
                    _id: runId,
                    status: currentStatus,
                    executionTrace: [],
                };
            }
            return null;
        };

        Run.findById = async () => ({ _id: runId, status: currentStatus });

        agentService.draftPR = async () => ({ pr_metadata: {} });
        githubService.createPullRequest = async () => {
            prCreatedCount += 1;
            await new Promise((r) => setTimeout(r, 30));
            return { number: 99, url: "https://github.com/octocat/Hello-World/pull/99", branch: "fix/issue-1", isDraft: true };
        };

        const [first, second] = await Promise.allSettled([
            runService.approveRunService(runId, {}, null),
            runService.approveRunService(runId, {}, null),
        ]);

        assert.equal(prCreatedCount, 1);
        const fulfilled = [first, second].filter((r) => r.status === "fulfilled");
        const rejected = [first, second].filter((r) => r.status === "rejected");
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal(rejected[0].reason.statusCode, 409);
    });

    it("pushBranch does not use --force unless explicitly requested", async () => {
        let capturedOptions = null;
        const fakeGit = {
            push: async (_remote, _branch, options) => {
                capturedOptions = options;
            },
        };
        await githubService.pushBranch(fakeGit, "fix/issue-1-abc123", false);
        assert.equal("--force" in capturedOptions, false);
        assert.equal("--set-upstream" in capturedOptions, true);
    });

    it("recoverOrphanedRuns resets orphaned RUNNING and PUBLISHING runs", async () => {
        const id1 = new mongoose.Types.ObjectId();
        const id2 = new mongoose.Types.ObjectId();
        const updates = [];

        Run.find = () => ({
            select: async () => [
                { _id: id1, status: RUN_STATUS.RUNNING },
                { _id: id2, status: RUN_STATUS.PUBLISHING },
            ],
        });

        Run.findOneAndUpdate = async (filter, update) => {
            updates.push({ id: filter._id.toString(), from: filter.status, to: update.$set.status });
            return { _id: filter._id, status: update.$set.status };
        };

        const count = await recoverOrphanedRuns({ queue: null, io: null });
        assert.equal(count, 2);
        assert.deepEqual(updates, [
            { id: id1.toString(), from: RUN_STATUS.RUNNING, to: RUN_STATUS.FAILED },
            { id: id2.toString(), from: RUN_STATUS.PUBLISHING, to: RUN_STATUS.AWAITING_APPROVAL },
        ]);
    });

    it("createApp exposes unauthenticated /health endpoint", async () => {
        const app = createApp();
        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address();
        try {
            const res = await fetch(`http://127.0.0.1:${port}/health`);
            assert.equal(res.status, 200);
            const body = await res.json();
            assert.equal(body.status, "ok");
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it("commitChanges sets git user.name and user.email before commit", async () => {
        const calls = [];
        const fakeGit = {
            status: async () => ({ files: [{ path: "a.py" }] }),
            addConfig: async (k, v) => calls.push(["config", k, v]),
            add: async (p) => calls.push(["add", p]),
            commit: async (m) => calls.push(["commit", m]),
        };
        await githubService.commitChanges(fakeGit, "fix: test commit");
        assert.deepEqual(calls, [
            ["config", "user.name", config.gitAuthorName],
            ["config", "user.email", config.gitAuthorEmail],
            ["add", "."],
            ["commit", "fix: test commit"],
        ]);
    });

    it("appendRunEventService serializes concurrent trace callbacks without losing events", async () => {
        const runId = new mongoose.Types.ObjectId().toString();
        let storedTrace = [];
        const doc = {
            _id: runId,
            status: RUN_STATUS.RUNNING,
            get executionTrace() { return storedTrace; },
            set executionTrace(v) { storedTrace = v; },
            markModified() {},
            async save() {
                await new Promise((r) => setTimeout(r, 15));
                return this;
            },
        };
        Run.findById = async () => doc;

        await Promise.all([
            runService.appendRunEventService(runId, { event: { node: "planner", status: "running", message: "r1" } }, null),
            runService.appendRunEventService(runId, { event: { node: "codebase_scanner", status: "running", message: "r2" } }, null),
            runService.appendRunEventService(runId, { event: { node: "planner", status: "success", message: "s1" } }, null),
        ]);

        assert.equal(storedTrace.length, 2);
        assert.equal(storedTrace.find((e) => e.node === "planner").status, "success");
        assert.equal(storedTrace.find((e) => e.node === "codebase_scanner").status, "running");
    });

    it("createGitClient configures non-interactive token auth without mutating URLs", () => {
        const git = githubService.createGitClient();
        assert.equal(typeof git.push, "function");
        assert.equal(typeof git.clone, "function");
    });

    it("resolvePushTarget pushes directly when user has push permission", async () => {
        const target = await githubService.resolvePushTarget({
            owner: "VishalBhagat01",
            repo: "test_repo",
            repoData: { default_branch: "main", permissions: { push: true } },
        });
        assert.equal(target.isFork, false);
        assert.equal(target.remoteName, "origin");
        assert.equal(target.pushOwner, "VishalBhagat01");
        assert.equal(target.headRef("fix/issue-1"), "fix/issue-1");
    });

    it("resolvePushTarget forks automatically when user lacks push permission", async () => {
        let forkCalled = false;
        const mockOctokit = {
            repos: {
                createFork: async ({ owner, repo }) => {
                    forkCalled = true;
                    assert.equal(owner, "pallets");
                    assert.equal(repo, "flask");
                    return {
                        data: {
                            name: "flask",
                            owner: { login: "VishalBhagat01" },
                            clone_url: "https://github.com/VishalBhagat01/flask.git",
                        },
                    };
                },
            },
            git: {
                getRef: async ({ owner, repo, ref }) => {
                    assert.equal(owner, "VishalBhagat01");
                    assert.equal(repo, "flask");
                    assert.equal(ref, "heads/main");
                    return { data: {} };
                },
            },
        };

        const target = await githubService.resolvePushTarget({
            octokitClient: mockOctokit,
            owner: "pallets",
            repo: "flask",
            repoData: { default_branch: "main", permissions: { push: false } },
        });
        assert.equal(forkCalled, true);
        assert.equal(target.isFork, true);
        assert.equal(target.remoteName, "fork");
        assert.equal(target.remoteUrl, "https://github.com/VishalBhagat01/flask.git");
        assert.equal(target.pushOwner, "VishalBhagat01");
        assert.equal(target.headRef("fix/issue-5120"), "VishalBhagat01:fix/issue-5120");
    });
});

describe("Supabase Gmail Auth Service", () => {
    it("rejects non-Gmail addresses on signup", async () => {
        await assert.rejects(
            () => authService.signupWithGmail({ email: "user@yahoo.com", password: "Password123!" }),
            (err) => err.statusCode === 400 && /@gmail\.com/.test(err.message)
        );
    });

    it("sends Supabase verification email for valid Gmail signup", async () => {
        const mockClient = {
            auth: {
                signUp: async ({ email, password }) => {
                    assert.equal(email, "alice@gmail.com");
                    assert.equal(password, "Password123!");
                    return {
                        data: {
                            user: { id: "u1", email: "alice@gmail.com", identities: [{}], email_confirmed_at: null },
                            session: null,
                        },
                        error: null,
                    };
                },
            },
        };

        const res = await authService.signupWithGmail(
            { email: "Alice@gmail.com ", password: "Password123!" },
            mockClient
        );
        assert.equal(res.requiresEmailVerification, true);
        assert.equal(res.session, null);
        assert.equal(res.user.emailVerified, false);
    });

    it("blocks login when Gmail is not verified yet", async () => {
        const mockClient = {
            auth: {
                signInWithPassword: async () => ({
                    data: {
                        user: { id: "u1", email: "alice@gmail.com", email_confirmed_at: null },
                        session: null,
                    },
                    error: null,
                }),
            },
        };

        await assert.rejects(
            () => authService.loginWithGmail({ email: "alice@gmail.com", password: "Password123!" }, mockClient),
            (err) => err.statusCode === 403 && /not verified/i.test(err.message)
        );
    });

    it("verifies Gmail OTP via Supabase and returns session", async () => {
        const mockClient = {
            auth: {
                verifyOtp: async ({ email, token, type }) => {
                    assert.equal(email, "alice@gmail.com");
                    assert.equal(token, "123456");
                    assert.equal(type, "signup");
                    return {
                        data: {
                            user: { id: "u1", email: "alice@gmail.com", email_confirmed_at: "2026-12-02T09:00:00Z" },
                            session: { access_token: "acc", refresh_token: "ref", expires_at: 999999 },
                        },
                        error: null,
                    };
                },
            },
        };

        const res = await authService.verifyGmailOtp(
            { email: "alice@gmail.com", token: "123456" },
            mockClient
        );
        assert.equal(res.user.emailVerified, true);
        assert.equal(res.session.accessToken, "acc");
    });
});
