const STORAGE_KEYS = {
  githubToken: "githubToken",
  githubUser: "githubUser",
  selectedRepo: "selectedRepo",
  lastSync: "lastSync"
};

const pendingSubmissions = new Map();
const latestSubmissionByTab = new Map();
const completedSubmissions = new Set();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  log("received runtime message", {
    type: message?.type,
    tabId: sender.tab?.id ?? null
  });

  void handleMessage(message, sender)
    .then((result) => {
      log("message handled successfully", {
        type: message?.type,
        result
      });
      sendResponse({ ok: true, ...result });
    })
    .catch((error) => {
      log("message handling failed", {
        type: message?.type,
        error: error.message
      });
      sendResponse({ ok: false, error: error.message });
    });

  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "LEETCODE_SUBMIT":
      return recordSubmission(message.payload, sender);
    case "LEETCODE_ACCEPTED":
      return processAcceptedSubmission(message.payload, sender);
    case "GITHUB_GET_SETTINGS":
      return getSettings();
    case "GITHUB_AUTHENTICATE":
      return authenticateGitHub(message.token);
    case "GITHUB_LIST_REPOS":
      return listRepositories();
    case "GITHUB_SAVE_REPO":
      return saveRepository(message.repoFullName);
    default:
      throw new Error("Unknown message type");
  }
}

function recordSubmission(payload, sender) {
  const tabId = sender.tab?.id ?? -1;
  const submission = {
    ...payload,
    tabId,
    receivedAt: Date.now()
  };

  latestSubmissionByTab.set(tabId, submission);

  if (payload?.submissionId) {
    pendingSubmissions.set(String(payload.submissionId), submission);
  }

  log("recorded submission payload", {
    submissionId: payload?.submissionId || null,
    tabId,
    problem: submission.problem,
    language: submission.language
  });

  return {};
}

async function processAcceptedSubmission(payload, sender) {
  const submissionId = String(payload?.submissionId ?? "");
  const tabId = sender.tab?.id ?? -1;

  if (!submissionId) {
    throw new Error("Missing submission id");
  }

  if (completedSubmissions.has(submissionId)) {
    log("submission already processed; skipping", { submissionId });
    return {};
  }

  const submission =
    pendingSubmissions.get(submissionId) ?? latestSubmissionByTab.get(tabId);

  if (!submission?.code) {
    throw new Error("No submission code found for accepted result");
  }

  log("processing accepted submission", {
    submissionId,
    tabId,
    problem: submission.problem,
    language: submission.language
  });

  const settings = await chrome.storage.local.get([
    STORAGE_KEYS.githubToken,
    STORAGE_KEYS.selectedRepo
  ]);
  const token = settings[STORAGE_KEYS.githubToken];
  const repoFullName = settings[STORAGE_KEYS.selectedRepo];

  if (!token) {
    throw new Error("GitHub token is not configured");
  }

  if (!repoFullName) {
    throw new Error("GitHub repository is not selected");
  }

  log("loaded GitHub settings", {
    repoFullName,
    hasToken: Boolean(token)
  });

  const uploadResult = await uploadSubmissionToGitHub({
    token,
    repoFullName,
    submission
  });

  completedSubmissions.add(submissionId);
  pendingSubmissions.delete(submissionId);

  const lastSync = {
    syncedAt: new Date().toISOString(),
    submissionId,
    repoFullName,
    filePath: uploadResult.path,
    commitUrl: uploadResult.commitUrl,
    title: submission.problem?.title || submission.problem?.slug || "Unknown"
  };

  await chrome.storage.local.set({
    [STORAGE_KEYS.lastSync]: lastSync
  });

  log("stored last sync metadata", lastSync);

  return { lastSync };
}

async function getSettings() {
  const settings = await chrome.storage.local.get([
    STORAGE_KEYS.githubUser,
    STORAGE_KEYS.selectedRepo,
    STORAGE_KEYS.lastSync
  ]);

  return {
    githubUser: settings[STORAGE_KEYS.githubUser] || null,
    selectedRepo: settings[STORAGE_KEYS.selectedRepo] || "",
    lastSync: settings[STORAGE_KEYS.lastSync] || null
  };
}

async function authenticateGitHub(token) {
  const normalizedToken = String(token || "").trim();

  if (!normalizedToken) {
    throw new Error("GitHub token is required");
  }

  const user = await githubRequest("/user", {
    token: normalizedToken
  });

  log("authenticated GitHub user", {
    login: user.login
  });

  await chrome.storage.local.set({
    [STORAGE_KEYS.githubToken]: normalizedToken,
    [STORAGE_KEYS.githubUser]: {
      login: user.login,
      name: user.name || "",
      avatarUrl: user.avatar_url || ""
    }
  });

  return {
    githubUser: {
      login: user.login,
      name: user.name || "",
      avatarUrl: user.avatar_url || ""
    }
  };
}

async function listRepositories() {
  const { [STORAGE_KEYS.githubToken]: token } = await chrome.storage.local.get(
    STORAGE_KEYS.githubToken
  );

  if (!token) {
    throw new Error("Authenticate with GitHub first");
  }

  const repos = await githubRequest(
    "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator",
    { token }
  );

  log("loaded repositories", {
    count: repos.length
  });

  return {
    repositories: repos.map((repo) => ({
      fullName: repo.full_name,
      private: Boolean(repo.private),
      defaultBranch: repo.default_branch
    }))
  };
}

async function saveRepository(repoFullName) {
  const normalizedRepo = String(repoFullName || "").trim();

  if (!normalizedRepo) {
    throw new Error("Repository selection is required");
  }

  await chrome.storage.local.set({
    [STORAGE_KEYS.selectedRepo]: normalizedRepo
  });

  log("saved selected repository", {
    repoFullName: normalizedRepo
  });

  return { selectedRepo: normalizedRepo };
}

async function uploadSubmissionToGitHub({ token, repoFullName, submission }) {
  const [owner, repo] = repoFullName.split("/");

  if (!owner || !repo) {
    throw new Error("Invalid repository name");
  }

  const filePath = buildFilePath(submission.problem, submission.language);
  let sha = null;

  log("preparing GitHub upload", {
    repoFullName,
    filePath
  });

  try {
    const existingFile = await githubRequest(
      `/repos/${owner}/${repo}/contents/${encodePath(filePath)}`,
      { token }
    );
    sha = existingFile.sha || null;
    log("existing file found; will update", {
      filePath,
      sha
    });
  } catch (error) {
    if (!isGitHubNotFound(error)) {
      throw error;
    }

    log("file does not exist yet; will create", {
      filePath
    });
  }

  const commitMessage = `Add LeetCode solution: ${buildDisplayName(
    submission.problem
  )}`;
  const content = base64Encode(submission.code);

  const response = await githubRequest(
    `/repos/${owner}/${repo}/contents/${encodePath(filePath)}`,
    {
      token,
      method: "PUT",
      body: {
        message: commitMessage,
        content,
        sha
      }
    }
  );

  log("GitHub upload completed", {
    filePath,
    commitUrl:
      response.commit?.html_url ||
      response.commit?.url ||
      `https://github.com/${owner}/${repo}`
  });

  return {
    path: filePath,
    commitUrl:
      response.commit?.html_url ||
      response.commit?.url ||
      `https://github.com/${owner}/${repo}`
  };
}

function log(message, details) {
  if (details === undefined) {
    console.info(`[LeetSync Auto Push][background] ${message}`);
    return;
  }

  console.info(`[LeetSync Auto Push][background] ${message}`, details);
}

function buildFilePath(problem = {}, language = "") {
  const extension = LANGUAGE_EXTENSIONS[normalizeLanguageKey(language)] || ".txt";
  const baseName = sanitizeFileName(buildDisplayName(problem) || "solution");
  return `${baseName}${extension}`;
}

function buildDisplayName(problem = {}) {
  if (problem.frontendId && problem.title) {
    return `${problem.frontendId}. ${problem.title}`;
  }

  if (problem.title) {
    return problem.title;
  }

  if (problem.slug) {
    return titleCase(problem.slug.replace(/-/g, " "));
  }

  return "solution";
}

function sanitizeFileName(value) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001F]/g, "").trim();
}

function normalizeLanguageKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

function titleCase(value) {
  return value.replace(/\b\w/g, (char) => char.toUpperCase());
}

function encodePath(path) {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function base64Encode(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

async function githubRequest(path, options) {
  const response = await fetch(`https://api.github.com${path}`, {
    method: options.method || "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${options.token}`,
      "Content-Type": "application/json"
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  if (!response.ok) {
    const error = new Error(`GitHub API error (${response.status})`);
    error.status = response.status;
    error.details = await safeJson(response);
    throw error;
  }

  return safeJson(response);
}

async function safeJson(response) {
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

function isGitHubNotFound(error) {
  return error?.status === 404;
}

const LANGUAGE_EXTENSIONS = {
  bash: ".sh",
  c: ".c",
  c_sharp: ".cs",
  cpp: ".cpp",
  dart: ".dart",
  elixir: ".ex",
  erlang: ".erl",
  golang: ".go",
  graphql: ".graphql",
  java: ".java",
  javascript: ".js",
  kotlin: ".kt",
  mysql: ".sql",
  ms_sql_server: ".sql",
  oracle: ".sql",
  pandas: ".py",
  php: ".php",
  postgres: ".sql",
  python: ".py",
  python3: ".py",
  racket: ".rkt",
  ruby: ".rb",
  rust: ".rs",
  scala: ".scala",
  swift: ".swift",
  typescript: ".ts"
};
