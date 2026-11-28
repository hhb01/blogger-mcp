import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { google } from "googleapis";
import type { OAuth2Client, Credentials } from "google-auth-library";

export const SCOPES = ["https://www.googleapis.com/auth/blogger"];
/** 要操作的網誌 ID，從環境變數 BLOGGER_BLOG_ID 讀取（npm run auth 完成後會列出你的網誌與 ID） */
export const BLOG_ID = process.env.BLOGGER_BLOG_ID ?? "";

/** 使用者設定資料夾：%APPDATA%\blogger-mcp（非 Windows 則 ~/.config/blogger-mcp） */
export function configDir(): string {
  const base =
    process.env.APPDATA ||
    (process.platform === "win32"
      ? path.join(os.homedir(), "AppData", "Roaming")
      : path.join(os.homedir(), ".config"));
  return path.join(base, "blogger-mcp");
}

export const TOKEN_PATH = path.join(configDir(), "token.json");

export function secretPath(): string {
  return (
    process.env.BLOGGER_CLIENT_SECRET_PATH ||
    path.join(configDir(), "client_secret.json")
  );
}

interface InstalledSecret {
  client_id: string;
  client_secret: string;
  redirect_uris?: string[];
}

export function loadSecret(): InstalledSecret {
  const p = secretPath();
  if (!fs.existsSync(p)) {
    throw new Error(
      `找不到 client secret 檔案：${p}（請設定環境變數 BLOGGER_CLIENT_SECRET_PATH）`
    );
  }
  const json = JSON.parse(fs.readFileSync(p, "utf8"));
  const s = json.installed || json.web;
  if (!s?.client_id || !s?.client_secret) {
    throw new Error(`client secret 檔案格式不正確：${p}`);
  }
  return s;
}

export function newOAuthClient(redirectUri?: string): OAuth2Client {
  const s = loadSecret();
  return new google.auth.OAuth2(s.client_id, s.client_secret, redirectUri);
}

export function saveToken(tokens: Credentials): void {
  fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
  let existing: Credentials = {};
  if (fs.existsSync(TOKEN_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(TOKEN_PATH, "utf8"));
    } catch {
      /* ignore */
    }
  }
  // Google 只在第一次授權時給 refresh_token，之後刷新時要保留舊的
  const merged = { ...existing, ...tokens };
  if (!tokens.refresh_token && existing.refresh_token) {
    merged.refresh_token = existing.refresh_token;
  }
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(merged, null, 2), { mode: 0o600 });
}

let cached: OAuth2Client | undefined;

export function getAuthorizedClient(): OAuth2Client {
  if (cached) return cached;
  if (!fs.existsSync(TOKEN_PATH)) {
    throw new Error(`尚未授權：找不到 ${TOKEN_PATH}，請先在專案資料夾執行 npm run auth`);
  }
  const client = newOAuthClient();
  client.setCredentials(JSON.parse(fs.readFileSync(TOKEN_PATH, "utf8")));
  client.on("tokens", (t) => saveToken(t));
  cached = client;
  return client;
}

export function blogger() {
  if (!BLOG_ID) {
    throw new Error("尚未設定環境變數 BLOGGER_BLOG_ID（執行 npm run auth 會列出你的網誌 ID）");
  }
  return google.blogger({ version: "v3", auth: getAuthorizedClient() });
}

/** 把 Google API 錯誤整理成「HTTP 狀態碼 + message」，不含任何 token */
export function formatGoogleError(err: unknown): string {
  const e = err as any;
  const status = e?.response?.status ?? e?.status ?? e?.code;
  const data = e?.response?.data;
  let message: string | undefined;
  if (data?.error) {
    message =
      typeof data.error === "string"
        ? `${data.error}${data.error_description ? `: ${data.error_description}` : ""}`
        : data.error.message;
    const reasons = Array.isArray(data.error?.errors)
      ? data.error.errors.map((x: any) => x.reason).filter(Boolean)
      : [];
    if (reasons.length) message += ` (reason: ${reasons.join(", ")})`;
  }
  message ||= e?.message || String(err);
  return status ? `Google API 錯誤 HTTP ${status}：${message}` : `錯誤：${message}`;
}
