import http from "node:http";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { google } from "googleapis";
import { SCOPES, TOKEN_PATH, newOAuthClient, saveToken, formatGoogleError } from "./google.js";

function openBrowser(url: string) {
  if (process.platform === "win32") {
    spawn("rundll32", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  }
}

async function main() {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}`;
  const client = newOAuthClient(redirectUri);

  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const state = Math.random().toString(36).slice(2);
  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256" as any,
  });

  const code = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("等待授權逾時（5 分鐘）")), 5 * 60_000);
    server.on("request", (req, res) => {
      const u = new URL(req.url || "/", redirectUri);
      if (u.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      const err = u.searchParams.get("error");
      const c = u.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      if (err || !c || u.searchParams.get("state") !== state) {
        res.end("<h2>授權失敗，請回到終端機查看。</h2>");
        clearTimeout(timer);
        reject(new Error(`授權失敗：${err || "缺少 code 或 state 不符"}`));
        return;
      }
      res.end("<h2>Blogger MCP 授權完成，可以關閉這個分頁。</h2>");
      clearTimeout(timer);
      resolve(c);
    });
    console.log("正在開啟瀏覽器進行 Google 授權…");
    console.log("如果瀏覽器沒有自動開啟，請手動打開這個網址：\n" + authUrl + "\n");
    openBrowser(authUrl);
  }).finally(() => server.close());

  const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: redirectUri });
  if (!tokens.refresh_token) {
    console.warn("警告：這次沒有拿到 refresh token。請到 Google 帳戶的第三方存取權移除此 App 後重新執行 npm run auth。");
  }
  saveToken(tokens);
  console.log(`授權成功，token 已存到：${TOKEN_PATH}`);

  // 列出這個帳號的網誌，方便填 BLOGGER_BLOG_ID
  client.setCredentials(tokens);
  try {
    const res = await google.blogger({ version: "v3", auth: client }).blogs.listByUser({ userId: "self", fields: "items(id,name,url)" });
    const items = res.data.items ?? [];
    if (items.length) {
      console.log("\n你的網誌（把要用的 ID 填到 BLOGGER_BLOG_ID）：");
      for (const b of items) console.log(`  ${b.id}  ${b.name}  ${b.url}`);
    }
  } catch (e) {
    console.warn("無法列出網誌：" + formatGoogleError(e));
  }
}

main().catch((e) => {
  console.error(formatGoogleError(e));
  process.exit(1);
});
