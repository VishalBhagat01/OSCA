"use strict";

const path = require("path");
const dotenv = require("dotenv");

// Load .env from backend root if not already loaded
dotenv.config({ path: path.join(__dirname, "../.env") });

const port = parseInt(process.env.PORT, 10) || 5000;
const mongoUri = process.env.MONGO_URL || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/osa";
const backendUrl = process.env.BACKEND_URL || `http://127.0.0.1:${port}`;

function validateConfig({ requireGithub = true, targetConfig = null } = {}) {
    const cfg = targetConfig || config;
    const missing = [];

    if (!cfg.apiKey || !cfg.apiKey.trim()) {
        missing.push("API_KEY");
    }
    if (!cfg.agent?.apiKey || !cfg.agent.apiKey.trim()) {
        missing.push("AGENT_API_KEY");
    }
    if (!cfg.agent?.callbackToken || !cfg.agent.callbackToken.trim()) {
        missing.push("AGENT_CALLBACK_TOKEN");
    }
    if (requireGithub && (!cfg.githubToken || !cfg.githubToken.trim())) {
        missing.push("GITHUB_TOKEN");
    }

    if (cfg.auth?.requireUserAuth) {
        if (!cfg.supabase?.url || !cfg.supabase.url.trim()) {
            missing.push("SUPABASE_URL");
        }
        if (!cfg.supabase?.anonKey || !cfg.supabase.anonKey.trim()) {
            missing.push("SUPABASE_ANON_KEY");
        }
    }

    if (missing.length > 0) {
        throw new Error(
            `Missing required configuration environment variable(s): ${missing.join(", ")}. ` +
            "Refusing to start with empty security credentials."
        );
    }
}

const supabaseUrl = (process.env.SUPABASE_URL || "").trim();
const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || "").trim();
const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);
const requireUserAuth =
    process.env.REQUIRE_USER_AUTH === "true" ||
    (supabaseConfigured && process.env.REQUIRE_USER_AUTH !== "false");

const allowedEmailDomains = (process.env.AUTH_ALLOWED_EMAIL_DOMAINS || "gmail.com")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);

const config = Object.freeze({
    nodeEnv: process.env.NODE_ENV || "development",
    port,
    mongoUri,
    redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
    backendUrl,
    frontendOrigin: process.env.FRONTEND_ORIGIN || "http://localhost:5173",
    trustProxy: process.env.TRUST_PROXY === "true" || process.env.TRUST_PROXY === "1",
    apiKey: process.env.API_KEY || "",
    githubToken: process.env.GITHUB_TOKEN || "",
    gitAuthorName: process.env.GIT_AUTHOR_NAME || "OSA Agent",
    gitAuthorEmail: process.env.GIT_AUTHOR_EMAIL || "osa-agent@users.noreply.github.com",
    reposDir: process.env.OSA_REPOS_DIR || process.env.CLONED_REPOS_DIR || path.join(__dirname, "../../cloned_repos"),
    supabase: Object.freeze({
        url: supabaseUrl,
        anonKey: supabaseAnonKey,
        serviceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
        emailRedirectTo:
            (process.env.AUTH_EMAIL_REDIRECT_TO || "").trim() ||
            `${(process.env.FRONTEND_ORIGIN || "http://localhost:5173").split(",")[0].trim()}/auth/callback`,
    }),
    auth: Object.freeze({
        requireUserAuth,
        allowedEmailDomains,
    }),
    queue: Object.freeze({
        enabled: process.env.USE_QUEUE !== "false",
        embeddedWorker: process.env.EMBEDDED_WORKER === "true",
        concurrency: parseInt(process.env.WORKER_CONCURRENCY, 10) || 2,
        jobAttempts: parseInt(process.env.QUEUE_JOB_ATTEMPTS, 10) || 2,
    }),
    rateLimit: Object.freeze({
        windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 60 * 1000,
        maxReads: parseInt(process.env.RATE_LIMIT_MAX_READS, 10) || 120,
        maxMutations: parseInt(process.env.RATE_LIMIT_MAX_MUTATIONS, 10) || 15,
    }),
    agent: Object.freeze({
        apiUrl: process.env.AGENT_API_URL || "http://127.0.0.1:8000",
        apiKey: process.env.AGENT_API_KEY || "",
        callbackToken: process.env.AGENT_CALLBACK_TOKEN || "",
        timeoutMs: parseInt(process.env.AGENT_TIMEOUT_MS, 10) || 900000,
        draftTimeoutMs: parseInt(process.env.AGENT_DRAFT_TIMEOUT_MS, 10) || 60000,
    }),
    validateConfig,
});

module.exports = config;
