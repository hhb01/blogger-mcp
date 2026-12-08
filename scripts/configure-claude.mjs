#!/usr/bin/env node
// 把 blogger MCP 合併進 Claude 桌面 App 的 claude_desktop_config.json（保留其他設定，並先備份）
// 用法：node scripts/configure-claude.mjs --blog-id <ID> [--secret <path>] [--config <path>] [--name blogger]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => {
    if (a.startsWith("--")) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : "true"]);
    return acc;
  }, [])
);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverJs = path.join(repoRoot, "dist", "index.js");
const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");

/** 找 Claude 桌面 App 實際讀的設定檔 */
function findConfig() {
  const candidates = [];
  // 新版桌面 App：%LOCALAPPDATA%\Claude-Data\<id>\claude_desktop_config.json
  const dataRoot = path.join(localAppData, "Claude-Data");
  if (fs.existsSync(dataRoot)) {
    for (const d of fs.readdirSync(dataRoot)) {
      const dir = path.join(dataRoot, d);
      if (fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, "config.json"))) {
        candidates.push(path.join(dir, "claude_desktop_config.json"));
      }
    }
  }
  // Microsoft Store（MSIX）版
  const pkgRoot = path.join(localAppData, "Packages");
  if (fs.existsSync(pkgRoot)) {
    for (const d of fs.readdirSync(pkgRoot).filter((x) => /^Claude_/i.test(x))) {
      const dir = path.join(pkgRoot, d, "LocalCache", "Roaming", "Claude");
      if (fs.existsSync(dir)) candidates.push(path.join(dir, "claude_desktop_config.json"));
    }
  }
  // 傳統安裝版（macOS 為 ~/Library/Application Support/Claude）
  if (process.platform === "darwin") {
    candidates.push(path.join(os.homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json"));
  } else {
    candidates.push(path.join(appData, "Claude", "claude_desktop_config.json"));
  }
  return candidates.find((c) => fs.existsSync(c)) || candidates[0];
}

if (args["print-path"]) {
  console.log(args.config || findConfig());
  process.exit(0);
}

const blogId = args["blog-id"];
if (!blogId || !/^\d+$/.test(blogId)) {
  console.error("請用 --blog-id 指定數字的 Blog ID（npm run auth 完成後會列出）");
  process.exit(1);
}
if (!fs.existsSync(serverJs)) {
  console.error(`找不到 ${serverJs}，請先執行 npm install（會自動編譯）`);
  process.exit(1);
}

const configPath = args.config || findConfig();
const name = args.name || "blogger";
let config = {};
if (fs.existsSync(configPath)) {
  const raw = fs.readFileSync(configPath, "utf8").replace(/^﻿/, "");
  config = raw.trim() ? JSON.parse(raw) : {};
  const backup = `${configPath}.bak-blogger-mcp`;
  fs.copyFileSync(configPath, backup);
  console.log(`已備份原設定：${backup}`);
} else {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
}

const env = { BLOGGER_BLOG_ID: blogId };
if (args.secret) env.BLOGGER_CLIENT_SECRET_PATH = path.resolve(args.secret);

config.mcpServers = config.mcpServers || {};
config.mcpServers[name] = { command: process.execPath, args: [serverJs], env };

const tmp = `${configPath}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
fs.renameSync(tmp, configPath);
console.log(`已寫入 Claude 設定：${configPath}`);
console.log(JSON.stringify({ [name]: config.mcpServers[name] }, null, 2));
