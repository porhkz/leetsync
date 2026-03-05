const tokenInput = document.getElementById("token");
const connectButton = document.getElementById("connect");
const refreshButton = document.getElementById("refresh");
const repoSelect = document.getElementById("repo");
const saveRepoButton = document.getElementById("saveRepo");
const userText = document.getElementById("user");
const lastSyncText = document.getElementById("lastSync");
const statusText = document.getElementById("status");

document.addEventListener("DOMContentLoaded", initialize);
connectButton.addEventListener("click", authenticate);
refreshButton.addEventListener("click", refreshRepositories);
saveRepoButton.addEventListener("click", saveRepository);

async function initialize() {
  setStatus("");

  const settings = await sendMessage({
    type: "GITHUB_GET_SETTINGS"
  });

  renderUser(settings.githubUser);
  renderLastSync(settings.lastSync);

  if (settings.githubUser) {
    await refreshRepositories(settings.selectedRepo);
  }
}

async function authenticate() {
  const token = tokenInput.value.trim();

  if (!token) {
    setStatus("Enter a GitHub token first.");
    return;
  }

  setStatus("Validating token...");

  const response = await sendMessage({
    type: "GITHUB_AUTHENTICATE",
    token
  });

  renderUser(response.githubUser);
  tokenInput.value = "";
  setStatus("GitHub connected.");
  await refreshRepositories();
}

async function refreshRepositories(preselectedRepo = "") {
  setStatus("Loading repositories...");

  const response = await sendMessage({
    type: "GITHUB_LIST_REPOS"
  });

  repoSelect.innerHTML = "";

  if (!response.repositories.length) {
    repoSelect.appendChild(new Option("No repositories found", ""));
    setStatus("No repositories available.");
    return;
  }

  for (const repo of response.repositories) {
    const label = repo.private ? `${repo.fullName} (private)` : repo.fullName;
    const option = new Option(label, repo.fullName);
    repoSelect.appendChild(option);
  }

  if (preselectedRepo) {
    repoSelect.value = preselectedRepo;
  }

  setStatus("");
}

async function saveRepository() {
  const repoFullName = repoSelect.value;

  if (!repoFullName) {
    setStatus("Select a repository first.");
    return;
  }

  await sendMessage({
    type: "GITHUB_SAVE_REPO",
    repoFullName
  });

  setStatus(`Saved ${repoFullName}.`);
}

function renderUser(user) {
  if (!user) {
    userText.textContent = "No GitHub account connected yet.";
    return;
  }

  const name = user.name ? `${user.name} (${user.login})` : user.login;
  userText.textContent = `Connected as ${name}.`;
}

function renderLastSync(lastSync) {
  if (!lastSync) {
    lastSyncText.textContent = "No successful sync yet.";
    return;
  }

  const timestamp = new Date(lastSync.syncedAt).toLocaleString();
  lastSyncText.textContent = `${lastSync.title} -> ${lastSync.repoFullName}/${lastSync.filePath} at ${timestamp}`;
}

function setStatus(message) {
  statusText.textContent = message;
}

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      if (!response?.ok) {
        reject(new Error(response?.error || "Unknown extension error"));
        return;
      }

      resolve(response);
    });
  }).catch((error) => {
    setStatus(error.message);
    throw error;
  });
}
