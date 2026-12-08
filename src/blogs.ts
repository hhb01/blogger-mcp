// npm run blogs：列出授權帳號下的網誌（加 --json 輸出 JSON，給安裝腳本用）
import { google } from "googleapis";
import { getAuthorizedClient, formatGoogleError } from "./google.js";

try {
  const res = await google
    .blogger({ version: "v3", auth: getAuthorizedClient() })
    .blogs.listByUser({ userId: "self", fields: "items(id,name,url)" });
  const items = (res.data.items ?? []).map((b) => ({ id: b.id, name: b.name, url: b.url }));
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(items));
  } else {
    for (const b of items) console.log(`${b.id}  ${b.name}  ${b.url}`);
  }
} catch (e) {
  console.error(formatGoogleError(e));
  process.exit(1);
}
