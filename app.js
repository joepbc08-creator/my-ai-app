"use strict";
// A chat screen for the bot. Each chat is an issue in your private repository.
// The key is kept on this phone and is only ever sent to api.github.com.
const $ = (id) => document.getElementById(id);
const BOT = "github-actions[bot]";
const POLL = 6000;
const GIVE_UP = 15 * 60 * 1000;

let account = JSON.parse(localStorage.getItem("account") || "null");
let chat = null; // issue number, or null for a new chat
let messages = [];
let timer = 0;
let busy = false;

async function api(path, options = {}) {
  const response = await fetch(`https://api.github.com/repos/${account.repo}${path}`, {
    method: options.body ? "POST" : "GET",
    cache: "no-store",
    headers: { Authorization: `Bearer ${account.key}`, Accept: "application/vnd.github+json" },
    body: options.body && JSON.stringify(options.body),
  });
  if (!response.ok) {
    const why = {
      401: "GitHub didn't accept the key. It may have expired.",
      403: "The key isn't allowed to do that. Check that Issues is set to Read and write.",
      404: "Repository not found. Check its name and that the key can reach it.",
    }[response.status];
    throw new Error(why || `GitHub answered with error ${response.status}. Try again.`);
  }
  return response.json();
}

function draftIn(message) {
  const found = message && !message.mine && message.text.match(/Draft for \w+:\n\n````\n([\s\S]*?)\n````\n/);
  return found ? found[1] : null;
}

// Everything from GitHub is added as text, never as HTML.
function bubble(message) {
  const box = document.createElement("div");
  box.className = `message ${message.mine ? "mine" : ""}`;
  const parts = message.text.split(/^(`{3,})([^\n`]*)\n([\s\S]*?)\n\1$/m);
  for (let i = 0; i < parts.length; i += 4) {
    if (parts[i].trim()) box.append(parts[i].trim());
    if (parts[i + 3] === undefined) continue;
    const code = parts[i + 3];
    const block = document.createElement("pre");
    block.textContent = code;
    if (parts[i + 1].length > 3) block.className = "post";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "copy";
    copy.textContent = "Copy";
    copy.onclick = () => navigator.clipboard.writeText(code).then(
      () => { copy.textContent = "Copied"; }, () => { copy.textContent = "Couldn't copy"; });
    box.append(block, copy);
  }
  return box;
}

function note(text) {
  const box = document.createElement("div");
  box.className = "message note";
  box.textContent = text;
  return box;
}

function waiting() {
  const last = messages.at(-1);
  return Boolean(last && last.mine && Date.now() - last.at < GIVE_UP);
}

function draw(problem) {
  const last = messages.at(-1);
  const area = $("messages");
  area.replaceChildren(...messages.map(bubble));
  if (!messages.length) area.append(note("Ask anything, or start with “draft:” and a topic to write a post."));
  if (waiting()) area.append(note("Working on it. This usually takes about 2 minutes, and you can close the app."));
  else if (last && last.mine) area.append(note("No answer yet. The repository's Actions tab on GitHub shows why."));
  if (problem) area.append(note(problem));
  $("draft-actions").hidden = draftIn(last) === null;
  area.scrollTop = area.scrollHeight;
  $("send").disabled = busy || waiting();
}

async function load() {
  clearTimeout(timer);
  const wanted = chat;
  if (wanted === null) return;
  try {
    const issue = await api(`/issues/${wanted}`);
    const list = [];
    for (let page = 1; ; page++) {
      const batch = await api(`/issues/${wanted}/comments?per_page=100&page=${page}`);
      list.push(...batch);
      if (batch.length < 100) break;
    }
    if (chat !== wanted) return; // Another chat was opened meanwhile.
    const owner = account.repo.split("/")[0].toLowerCase();
    const before = JSON.stringify(messages);
    messages = [{ user: issue.user, created_at: issue.created_at, body: `${issue.title}\n${issue.body || ""}` }, ...list]
      .filter((m) => m.user.login === BOT || m.user.login.toLowerCase() === owner)
      .map((m) => ({ mine: m.user.login !== BOT, at: Date.parse(m.created_at), text: (m.body || "").replace(/\r\n/g, "\n").trim() }));
    $("title").textContent = issue.title;
    // Redraw only on a change, so scrolling isn't interrupted.
    if (JSON.stringify(messages) !== before || !waiting()) draw();
  } catch (error) {
    if (chat === wanted) draw(error.message);
  }
  if (chat === wanted && waiting() && !document.hidden) timer = setTimeout(load, POLL);
}

function open(number) {
  clearTimeout(timer);
  chat = number;
  messages = [];
  localStorage.setItem("chat", JSON.stringify(number));
  $("title").textContent = number === null ? "New chat" : "Loading";
  draw();
  load();
}

async function send(text) {
  text = text.trim();
  if (!text || busy || waiting()) return false;
  busy = true;
  $("send").disabled = true;
  let problem;
  try {
    if (chat === null) {
      // An issue title has a length limit, so a long message continues in the body.
      let cut = text.indexOf("\n") < 0 ? text.length : text.indexOf("\n");
      if (cut > 200) cut = text.lastIndexOf(" ", 200) > 0 ? text.lastIndexOf(" ", 200) : 200;
      const issue = await api("/issues", { body: { title: text.slice(0, cut), body: text.slice(cut).trim() } });
      chat = issue.number;
      localStorage.setItem("chat", JSON.stringify(chat));
      $("title").textContent = issue.title;
    } else {
      await api(`/issues/${chat}/comments`, { body: { body: text } });
    }
    messages.push({ mine: true, at: Date.now(), text });
  } catch (error) {
    problem = `Not sent. ${error.message}`;
  }
  busy = false;
  draw(problem);
  if (!problem) timer = setTimeout(load, POLL);
  return !problem;
}

function start() {
  // Home Screen apps have their own storage, so other websites can't read the key.
  const installed = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  $("install").hidden = installed;
  $("setup").hidden = !installed || Boolean(account);
  $("chat").hidden = !installed || !account;
  if (!installed) return;
  if (account) {
    open(JSON.parse(localStorage.getItem("chat") || "null"));
  } else if (location.hostname.endsWith(".github.io")) {
    $("repo").value = `${location.hostname.split(".")[0]}/my-local-ai-bot`;
  }
}

$("setup").onsubmit = async (event) => {
  event.preventDefault();
  $("setup-error").textContent = "";
  const repo = $("repo").value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    $("setup-error").textContent = "Write the repository as name/repository.";
    return;
  }
  account = { repo, key: $("key").value.trim() };
  try {
    await api("/issues?per_page=1");
    localStorage.setItem("account", JSON.stringify(account));
    $("key").value = "";
    start();
  } catch (error) {
    account = null;
    $("setup-error").textContent = error.message;
  }
};

$("compose").onsubmit = async (event) => {
  event.preventDefault();
  if (await send($("text").value)) {
    $("text").value = "";
    $("text").style.height = "";
  }
};
$("text").oninput = () => {
  $("text").style.height = "";
  $("text").style.height = `${$("text").scrollHeight + 2}px`;
};
$("new").onclick = () => open(null);

$("draft-actions").onclick = (event) => {
  const what = event.target.dataset.do;
  const text = draftIn(messages.at(-1));
  if (what === "reject") send("reject");
  if (what === "edit") {
    $("text").value = `edit: ${text}`;
    $("text").oninput();
    $("text").focus();
  }
  if (what === "approve") {
    $("approve-text").textContent = text;
    $("when").value = "";
    $("approve").showModal();
  }
};
$("approve-form").onsubmit = () => {
  // Sent with its time zone, so the phone's local time is what counts.
  const when = $("when").value ? ` ${new Date($("when").value).toISOString().replace(".000Z", "+00:00")}` : "";
  send(`approve${when}`);
};

$("open-list").onclick = async () => {
  $("chats").textContent = "Loading";
  $("list").showModal();
  try {
    const issues = await api(`/issues?state=open&per_page=50&creator=${account.repo.split("/")[0]}`);
    const buttons = issues.filter((issue) => !issue.pull_request).map((issue) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = issue.title;
      button.onclick = () => { $("list").close(); open(issue.number); };
      return button;
    });
    $("chats").replaceChildren(...(buttons.length ? buttons : ["No chats yet."]));
  } catch (error) {
    $("chats").textContent = error.message;
  }
};
$("forget").onclick = () => {
  clearTimeout(timer);
  localStorage.clear();
  account = null;
  chat = null;
  $("list").close();
  start();
};
for (const button of document.querySelectorAll("[data-close]")) {
  button.onclick = () => button.closest("dialog").close();
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && account) load(); });
start();
