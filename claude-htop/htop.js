#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const os = require("os");

/* ---------------- CONFIG ---------------- */

const REFRESH_INTERVAL = 5000;

/* ---------------- ANSI ---------------- */

const ANSI = {
  clear: "\x1b[2J",
  home: "\x1b[H",
  hideCursor: "\x1b[?25l",
  showCursor: "\x1b[?25h",
  reset: "\x1b[0m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
  bold: "\x1b[1m",
  reverse: "\x1b[7m",
  clearLine: "\x1b[2K",
};

/* ---------------- Helpers ---------------- */

function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

function normalizeContent(rawContent) {
  if (!rawContent) return "";
  if (typeof rawContent === "string") return rawContent;
  if (Array.isArray(rawContent)) {
    return rawContent.map((p) => p?.text || "").join(" ");
  }
  return "";
}

function formatAge(timestamp) {
  const diff = Date.now() - timestamp;
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function pad(str, width) {
  if (str.length >= width) return str;
  return str + " ".repeat(width - str.length);
}

/* ---------------- Scan ---------------- */

function walk(dir) {
  let results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      results = results.concat(walk(full));
    } else if (entry.name.endsWith(".jsonl")) {
      const stat = fs.statSync(full);
      results.push({
        fullPath: full,
        sessionId: entry.name.replace(".jsonl", ""),
        mtime: stat.mtime.getTime(),
      });
    }
  }
  return results;
}

function findSessions() {
  const root = path.join(os.homedir(), ".claude");
  if (!fs.existsSync(root)) return [];
  return walk(root);
}

function inferProject(filePath) {
  const parts = filePath.split(path.sep);
  const idx = parts.indexOf("projects");
  if (idx !== -1 && parts[idx + 1]) return parts[idx + 1];
  return "unknown";
}

function analyze(session) {
  const content = fs.readFileSync(session.fullPath, "utf-8");
  const lines = content.split("\n").filter(Boolean);

  let tokens = 0;
  let messages = 0;

  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      const text = normalizeContent(obj?.message?.content);
      if (!text) continue;

      tokens += estimateTokens(text);
      messages++;
    } catch {}
  }

  return {
    project: inferProject(session.fullPath),
    sessionId: session.sessionId,
    tokens,
    messages,
    age: formatAge(session.mtime),
  };
}

/* ---------------- State ---------------- */

let data = [];
let selected = 0;
let scroll = 0;
let previousSelected = -1;

let projectWidth = 0;
let sessionWidth = 0;
let tokenWidth = 12;
let msgWidth = 8;
let ageWidth = 6;

/* ---------------- Render ---------------- */

function renderHeader() {
  process.stdout.write(ANSI.clear);
  process.stdout.write(ANSI.home);
  process.stdout.write(ANSI.hideCursor);

  console.log(
    `${ANSI.cyan}${ANSI.bold} Claude Monitor  ↑↓ scroll  q quit ${ANSI.reset}`,
  );
}

function renderTableStructure() {
  projectWidth = Math.max(...data.map((d) => d.project.length), 10) + 2;
  sessionWidth = Math.max(...data.map((d) => d.sessionId.length), 12) + 2;

  const header =
    pad("Project", projectWidth) +
    pad("Session ID", sessionWidth) +
    pad("Tokens", tokenWidth) +
    pad("Msgs", msgWidth) +
    pad("Age", ageWidth);

  console.log(header);
  console.log("-".repeat(header.length));
}

function drawRow(index, screenRow) {
  const rows = process.stdout.rows;
  if (screenRow >= rows - 1) return;

  process.stdout.write(`\x1b[${screenRow};1H`);
  process.stdout.write(ANSI.clearLine);

  const s = data[index];
  if (!s) return;

  let row =
    pad(s.project, projectWidth) +
    pad(s.sessionId, sessionWidth) +
    pad(s.tokens.toLocaleString(), tokenWidth) +
    pad(s.messages.toString(), msgWidth) +
    pad(s.age, ageWidth);

  if (index === selected) {
    row = ANSI.reverse + row + ANSI.reset;
  }

  process.stdout.write(row);
}

function renderVisibleRows() {
  const visibleHeight = process.stdout.rows - 4;

  for (let i = 0; i < visibleHeight; i++) {
    const dataIndex = scroll + i;
    drawRow(dataIndex, i + 3);
  }
}

function renderFooter() {
  const totalTokens = data.reduce((sum, s) => sum + s.tokens, 0);
  process.stdout.write(`\x1b[${process.stdout.rows};1H`);
  process.stdout.write(ANSI.clearLine);
  process.stdout.write(
    `${ANSI.gray} Sessions: ${data.length} | Total Tokens: ${totalTokens.toLocaleString()} ${ANSI.reset}`,
  );
}

function fullRender() {
  renderHeader();
  renderTableStructure();
  renderVisibleRows();
  renderFooter();
}

/* ---------------- Input ---------------- */

process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.setEncoding("utf8");

process.stdin.on("data", (key) => {
  if (key === "q") {
    process.stdout.write(ANSI.showCursor);
    process.exit();
  }

  if (key === "\u001b[A") {
    if (selected > 0) {
      previousSelected = selected;
      selected--;
      if (selected < scroll) scroll--;
    }
  }

  if (key === "\u001b[B") {
    if (selected < data.length - 1) {
      previousSelected = selected;
      selected++;
      const visibleHeight = process.stdout.rows - 4;
      if (selected >= scroll + visibleHeight) scroll++;
    }
  }

  if (previousSelected !== -1) {
    drawRow(previousSelected, previousSelected - scroll + 3);
    drawRow(selected, selected - scroll + 3);
    previousSelected = -1;
    renderFooter();
  }
});

/* ---------------- Refresh Loop ---------------- */

function refreshData() {
  const files = findSessions();
  const analyzed = files.map(analyze).filter((s) => s.tokens > 0);
  analyzed.sort((a, b) => b.tokens - a.tokens);
  data = analyzed;
}

refreshData();
fullRender();

setInterval(() => {
  refreshData();
  fullRender();
}, REFRESH_INTERVAL);
