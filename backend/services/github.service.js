const fsp = require("fs/promises");
const path = require("path");

const simpleGit = require("simple-git");
const { Octokit } = require("@octokit/rest");
const config = require("../config/env");

const octokit = new Octokit({
    auth: config.githubToken || undefined,
});

const TEMP_DIR = config.reposDir || path.join(__dirname, "../../cloned_repos");

/**
 * Creates a simple-git instance configured with non-interactive GitHub HTTPS
 * auth via GIT_CONFIG_COUNT env (never persists tokens into .git/config or URLs).
 */
function createGitClient(repoPath = null) {
    const baseEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
    };

    if (config.githubToken && config.githubToken.trim()) {
        const basicAuth = Buffer.from(`x-access-token:${config.githubToken.trim()}`).toString("base64");
        baseEnv.GIT_CONFIG_COUNT = "1";
        baseEnv.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
        baseEnv.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basicAuth}`;
    }

    const options = { unsafe: { allowUnsafeConfigEnvCount: true } };
    const git = repoPath ? simpleGit(repoPath, options) : simpleGit(options);
    return git.env(baseEnv);
}

function parseRepoUrl(repoUrl) {
    if (!repoUrl || typeof repoUrl !== "string") {
        throw new Error("Repository URL must be a valid string");
    }

    const match = repoUrl.match(/^(?:https?:\/\/)?github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?\/?$/)
        || repoUrl.match(/^git@github\.com:([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?$/);

    if (!match || match[1] === ".." || match[2] === ".." || match[1].includes("/") || match[2].includes("/")) {
        throw new Error("Invalid GitHub repository URL");
    }

    return {
        owner: match[1],
        repo: match[2],
    };
}

async function cloneRepository(repoUrl) {
    await fsp.mkdir(TEMP_DIR, { recursive: true });

    const { owner, repo } = parseRepoUrl(repoUrl);
    const repoPath = path.join(TEMP_DIR, `${owner}_${repo}`);

    try {
        await fsp.access(repoPath);
        console.log("Repository already exists. Pulling latest changes...");
        await createGitClient(repoPath).pull();
    } catch {
        console.log("Cloning repository...");
        await createGitClient().clone(repoUrl, repoPath);
    }

    return repoPath;
}

async function getIssueDetails(repoUrl, issueNumber) {
    const { owner, repo } = parseRepoUrl(repoUrl);

    try {
        // Fetch issue and comments concurrently
        const [issueRes, commentsRes] = await Promise.all([
            octokit.issues.get({ owner, repo, issue_number: issueNumber }),
            octokit.issues.listComments({
                owner,
                repo,
                issue_number: issueNumber,
                per_page: 100,
            }),
        ]);

        const issue = issueRes.data;
        const comments = commentsRes.data;

        if (issue.pull_request) throw new Error("Pull requests cannot be processed as issues.");

        return {
            title: issue.title,
            body: issue.body || "",
            labels: issue.labels.map((label) => typeof label === "string" ? label : label.name),
            comments: comments.map((comment) => comment.body || ""),
        };
    } catch (err) {
        if (err.status === 404) {
            const error = new Error(`GitHub issue #${issueNumber} was not found in repository "${owner}/${repo}". Please verify the repository owner/name and issue number.`);
            error.statusCode = 404;
            throw error;
        }
        if (err.status === 403) {
            const error = new Error(`GitHub API rate limit exceeded or access forbidden: ${err.message}`);
            error.statusCode = 403;
            throw error;
        }
        throw err;
    }
}

async function createBranch(repoPath, branchName, defaultBranch = null) {
    const git = createGitClient(repoPath);

    await git.fetch();

    // Checkout repository's actual default branch first
    const current = await git.branch();
    const candidates = defaultBranch ? [defaultBranch] : ["main", "master"];

    if (!candidates.includes(current.current)) {
        let checkedOut = false;
        for (const baseBranch of candidates) {
            try {
                await git.checkout(baseBranch);
                await git.pull("origin", baseBranch);
                checkedOut = true;
                break;
            } catch {
                // Try next candidate
            }
        }
        if (!checkedOut) {
            throw new Error(`Could not checkout base branch (${candidates.join(", ")})`);
        }
    }

    const branches = await git.branchLocal();

    if (branches.all.includes(branchName)) {
        console.log(`Checking out existing branch ${branchName}`);
        await git.checkout(branchName);
    } else {
        console.log(`Creating branch ${branchName}`);
        await git.checkoutLocalBranch(branchName);
    }

    return git;
}

async function commitChanges(git, message) {
    const status = await git.status();

    if (status.files.length === 0) {
        throw new Error("No modified files found to commit.");
    }

    await git.addConfig("user.name", config.gitAuthorName);
    await git.addConfig("user.email", config.gitAuthorEmail);
    await git.add(".");
    await git.commit(message);
}

async function pushBranch(git, branchName, force = false, remote = "origin") {
    const options = {
        "--set-upstream": null,
    };
    if (force) {
        options["--force"] = null;
    }
    await git.push(remote, branchName, options);
}

/**
 * Polls GitHub until an asynchronously created fork has initialized its default branch ref.
 */
async function waitForForkReady(octokitClient, forkOwner, forkRepo, defaultBranch, maxAttempts = 8) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            await octokitClient.git.getRef({
                owner: forkOwner,
                repo: forkRepo,
                ref: `heads/${defaultBranch}`,
            });
            return;
        } catch (err) {
            if (attempt === maxAttempts) {
                throw new Error(`Fork ${forkOwner}/${forkRepo} did not become ready in time: ${err.message}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 1500));
        }
    }
}

/**
 * Determines whether to push directly to upstream `origin` or automatically create/use
 * a fork when the authenticated token lacks push access on the target repository.
 */
async function resolvePushTarget({ octokitClient = octokit, owner, repo, repoData }) {
    const defaultBranch = repoData.default_branch;
    const canPushDirect = Boolean(repoData.permissions?.push);

    if (canPushDirect) {
        return {
            remoteName: "origin",
            remoteUrl: null,
            pushOwner: owner,
            pushRepo: repo,
            headRef: (branchName) => branchName,
            defaultBranch,
            isFork: false,
        };
    }

    let forkData;
    try {
        const res = await octokitClient.repos.createFork({ owner, repo });
        forkData = res.data;
    } catch (forkErr) {
        if (forkErr.status === 403 || forkErr.status === 404) {
            throw new Error(
                `GitHub denied fork creation for "${owner}/${repo}". Ensure your token has 'Contents: Read and write' and 'Pull requests: Read and write' permissions.`
            );
        }
        throw forkErr;
    }

    const forkOwner = forkData.owner?.login;
    const forkRepo = forkData.name || repo;
    if (!forkOwner) {
        throw new Error(`Could not determine fork owner for "${owner}/${repo}".`);
    }

    await waitForForkReady(octokitClient, forkOwner, forkRepo, defaultBranch);

    return {
        remoteName: "fork",
        remoteUrl: forkData.clone_url || `https://github.com/${forkOwner}/${forkRepo}.git`,
        pushOwner: forkOwner,
        pushRepo: forkRepo,
        headRef: (branchName) => `${forkOwner}:${branchName}`,
        defaultBranch,
        isFork: true,
    };
}

async function openPullRequest(owner, repo, headRef, run, isDraft = true, defaultBranch = null) {
    let baseBranch = defaultBranch;
    if (!baseBranch) {
        const { data: repoData } = await octokit.repos.get({ owner, repo });
        baseBranch = repoData.default_branch;
    }

    const { data: pr } = await octokit.pulls.create({
        owner,
        repo,
        title: run.title,
        head: headRef,
        base: baseBranch,
        body: run.prDescription,
        draft: Boolean(isDraft),
    });

    return pr;
}

async function createPullRequest(run, diff, options = {}) {
    const repoPath = path.join(TEMP_DIR, `run-${run._id}`);
    try {
        const repoUrl = run.repository.url;
        const { owner, repo } = parseRepoUrl(repoUrl);

        await fsp.rm(repoPath, { recursive: true, force: true });
        await createGitClient().clone(repoUrl, repoPath);

        // Leverage PR metadata from agent if available, with run-unique branch naming
        const prMeta = run.result?.pr_metadata || {};
        const runTail = run._id.toString().slice(-6);
        let branchName = prMeta.branch_name || `osa/issue-${run.issue.number}-${run._id}`;
        if (!branchName.endsWith(runTail) && !branchName.includes(run._id.toString())) {
            branchName = `${branchName}-${runTail}`;
        }
        const commitMessage = prMeta.commit_message || `Fix issue #${run.issue.number}: ${run.issue.title}`;
        const prTitle = prMeta.pr_title || prMeta.title || run.issue.title;
        const prBody = prMeta.pr_body || prMeta.body || `Automated patch for issue #${run.issue.number}.`;
        const isDraft = options.isDraft !== undefined ? options.isDraft : (prMeta.is_draft !== false);

        const { data: repoData } = await octokit.repos.get({ owner, repo });
        const target = await resolvePushTarget({
            octokitClient: octokit,
            owner,
            repo,
            repoData,
        });

        // If a remote branch with this name already exists on the push target, generate a unique suffix.
        try {
            await octokit.git.getRef({
                owner: target.pushOwner,
                repo: target.pushRepo,
                ref: `heads/${branchName}`,
            });
            branchName = `${branchName}-${Date.now().toString(36)}`;
        } catch {
            // 404 means branch does not exist remotely — safe to create
        }

        const git = await createBranch(repoPath, branchName, target.defaultBranch);
        if (target.isFork && target.remoteUrl) {
            await git.addRemote(target.remoteName, target.remoteUrl);
        }

        const patchPath = path.join(repoPath, ".osa.patch");
        const normalizedDiff = diff.endsWith("\n") ? diff : `${diff}\n`;
        await fsp.writeFile(patchPath, normalizedDiff, "utf8");
        await git.raw(["apply", "--whitespace=fix", patchPath]);
        await fsp.unlink(patchPath);

        await commitChanges(git, commitMessage);
        try {
            await pushBranch(git, branchName, false, target.remoteName);
        } catch (pushErr) {
            const msg = String(pushErr.message || "");
            if (msg.includes("403") || msg.toLowerCase().includes("denied")) {
                throw new Error(
                    `Git push rejected (403/Access Denied) for "${target.pushOwner}/${target.pushRepo}". Ensure your GitHub token has 'Contents: Read and write' permission.`
                );
            }
            throw pushErr;
        }

        const prHead = target.headRef(branchName);

        let pr;
        try {
            pr = await openPullRequest(
                owner,
                repo,
                prHead,
                { title: prTitle, prDescription: prBody },
                isDraft,
                target.defaultBranch
            );
        } catch (openErr) {
            // Check if PR already exists or was opened for this branch
            try {
                const existingPrs = await octokit.pulls.list({
                    owner,
                    repo,
                    head: `${target.pushOwner}:${branchName}`,
                    state: "all",
                });
                if (existingPrs.data && existingPrs.data.length > 0) {
                    pr = existingPrs.data[0];
                    try {
                        const updatedPr = await octokit.pulls.update({
                            owner,
                            repo,
                            pull_number: pr.number,
                            title: prTitle,
                            body: prBody,
                        });
                        pr = updatedPr.data;
                    } catch {
                        // Retain original PR info if update call fails
                    }
                }
            } catch (listErr) {
                // Ignore list error
            }

            if (!pr) {
                if (openErr.status === 403) {
                    throw new Error(
                        "GitHub returned 403 Forbidden: Personal Access Token does not have 'Pull requests: Read and write' permission on this repository."
                    );
                }
                throw openErr;
            }
        }

        let commitSha = "";
        try {
            commitSha = (await git.revparse(["HEAD"])).trim();
        } catch (revErr) {
            commitSha = "";
        }

        return {
            number: pr.number,
            url: pr.html_url,
            branch: branchName,
            commit: commitSha,
            isDraft: Boolean(pr.draft),
        };
    } catch (err) {
        const token = config.githubToken;
        if (token && typeof err.message === "string" && err.message.includes(token)) {
            err.message = err.message.split(token).join("[REDACTED]");
        }
        console.error("Failed to create pull request:", err.message);
        throw err;
    } finally {
        try {
            await fsp.rm(repoPath, { recursive: true, force: true });
        } catch (cleanErr) {
            // Ignore directory cleanup locks on Windows
        }
    }
}

module.exports = {
    parseRepoUrl,
    createGitClient,
    resolvePushTarget,
    getIssueDetails,
    cloneRepository,
    createBranch,
    commitChanges,
    pushBranch,
    openPullRequest,
    createPullRequest,
};
