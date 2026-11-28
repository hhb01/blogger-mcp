# Blogger MCP（本機）— 專案規格

## 目標
寫一個本機 stdio MCP server，讓 Claude 桌面 App（一般對話與 Code 分頁）可以透過 Blogger API v3 讀寫我的 Blogger 文章。
**圖片上傳不在這個 MCP 的範圍**：圖片由 Claude in Chrome 在編輯器上傳（另有 skill），這個 MCP 只處理文字內容、標籤和草稿狀態。

## 已知資訊
- Blog ID：`8304008131094505230`（網誌名稱：祥祥哥資訊，約 97 篇文章）
- 測試草稿 postId：`7641199559763009017`（未命名，內含一張已上傳到 blogger.googleusercontent.com 的圖片，可隨意測試）
- 流程：Claude in Chrome 開新草稿並上傳圖片 → 從編輯頁網址 `.../post/edit/{blogId}/{postId}` 取得 postId → 呼叫本 MCP 的 `update_post` 寫入完整 HTML 與標籤

## 技術選擇
- Node.js + TypeScript，`@modelcontextprotocol/sdk`、`googleapis`
- OAuth 2.0「電腦版應用程式」用戶端，scope：`https://www.googleapis.com/auth/blogger`
- 第一次執行 `npm run auth`：開瀏覽器授權、用 loopback 接收 code，把 refresh token 存到使用者設定資料夾（例如 `%APPDATA%\blogger-mcp\token.json`），**不要放在專案資料夾裡，也不要 commit**
- client_secret 的 JSON 檔路徑用環境變數 `BLOGGER_CLIENT_SECRET_PATH` 指定
- token 和 secret 永遠不輸出到 log 或工具回傳內容

## MCP 工具
| 工具 | 說明 |
|---|---|
| `list_posts` | 參數：status（live/draft/scheduled）、label、maxResults、pageToken。只回傳 id、title、url、labels、published、status，不回傳內文 |
| `get_post` | 參數：postId。草稿要用 `view=ADMIN` 才讀得到。回傳完整 HTML |
| `create_post` | 參數：title、content（HTML）、labels[]。**一律存成草稿**（isDraft=true） |
| `update_post` | 參數：postId，加上可選的 title、content、labels[]。使用 `posts.patch`，只更新有傳入的欄位，不能把圖片弄丟 |
| `publish_post` | 參數：postId，可選 publishDate（預約發佈）。只有我明確要求時才會被呼叫 |
| `revert_post` | 參數：postId。把已發佈的文章改回草稿 |

- **不提供刪除工具**
- 錯誤訊息要回傳 Google API 的實際錯誤內容（HTTP 狀態碼和 message），方便判斷問題

## 需要實測確認的事（測完把結果補寫到這份文件最下面）
1. 用 `update_post` 修改測試草稿的內文和標籤後，原本那張圖片是否還在
2. API 能否設定**搜尋說明（meta description）**：試試 posts 資源中未列在官方文件的欄位（例如 `customMetaData`），用 `get_post` 讀回來，並到後台確認是否生效
3. API 能否設定**自訂永久連結**：試試 `url` 欄位，或在第一次發佈時用標題決定網址的行為
4. 預約發佈（`publish` 帶 `publishDate`）是否正常

確認可行的欄位，加進 `create_post` 和 `update_post` 的參數；不可行的，在文件裡寫明「需要到後台手動設定」。

## 安裝到 Claude 桌面 App
完成後幫我產生 `claude_desktop_config.json` 要加入的 `mcpServers` 設定（Windows 路徑），並說明要重開 App。桌面 App 會把這個設定檔裡的 MCP 同時載入一般對話和 Code 分頁。

## 驗收標準
- `npm run auth` 能完成授權並存下 token
- 在 Claude 桌面 App 裡能呼叫 `list_posts` 列出文章
- 能用 `update_post` 修改測試草稿的內文與標籤，圖片保留
- 上面「需要實測確認的事」都有記錄結果

---

## 實測結果（2026-11-27）

實作位置：`src/google.ts`（OAuth／錯誤格式）、`src/auth.ts`（`npm run auth`）、`src/index.ts`（MCP 工具）。
Blog ID 由環境變數 `BLOGGER_BLOG_ID` 指定（必填，`npm run auth` 完成後會列出帳號下的網誌 ID）。
token 存在 `%APPDATA%\blogger-mcp\token.json`；未設定 `BLOGGER_CLIENT_SECRET_PATH` 時預設讀 `%APPDATA%\blogger-mcp\client_secret.json`。
OAuth 同意畫面是「測試」狀態：帳號必須在「測試使用者」名單內，且 refresh token 7 天會失效，屆時重跑 `npm run auth`。

1. **`update_post` 後圖片是否保留** ✅
   - 用 `posts.patch` 改測試草稿的標題、內文（保留原 `<div class="separator">…<img>` 區塊）和標籤，讀回後圖片網址完整保留。
   - 只傳 `labels`（不傳 content）時內文完全不受影響。
   - 額外保護：傳 `content` 時會先讀原文，若原有的 `blogger.googleusercontent.com` / `bp.blogspot.com` 圖片在新 HTML 中消失就拒絕更新（比對時忽略 `/s1600/` 這類尺寸段），除非傳 `allowImageRemoval: true`。
   - 注意：`labels` 是整組取代，不是附加。

2. **搜尋說明（meta description）** ❌ 需要到後台手動設定
   - `customMetaData`、`searchDescription` 用 patch 和 update（PUT）都不會報錯，但會被靜默忽略，讀回沒有這個欄位；50 篇文章的 `customMetaData` 也都是空的。
   - 後台文章設定側欄目前沒有「搜尋說明」區塊 → 網誌層級的「設定 → 中繼標記 → 啟用搜尋說明」是關閉的。要用的話先到後台開啟，再於每篇文章側欄手動填寫。

3. **自訂永久連結** ⚠️ 不能直接設定，但有可行的替代做法
   - 直接 patch `url` 欄位會被忽略。
   - 永久連結是在**第一次發佈／預約的當下，用當時的標題**產生（例如標題 `MCP Permalink Test` → `/2027/12/mcp-permalink-test.html`；年月取自 publishDate）。之後改標題、revert 回草稿都**不會**改變網址。
   - 因此 `publish_post` 新增可選參數 `permalinkSlug`：暫時把標題改成 slug 對應的英文 → 發佈 → 改回原標題。實測新草稿用 `mcp-custom-slug-test` 預約後得到 `/2027/12/mcp-custom-slug-test.html`，標題已還原成中文。
   - 限制：只對從未發佈過的文章有效（網址已固定時工具會拒絕，請到後台「永久連結 → 自訂永久連結」手動改）。立即發佈（非預約）時，文章會有約 1 秒以英文標題上線，RSS 可能抓到英文標題，所以建議搭配預約發佈使用。

4. **預約發佈** ✅
   - `publish_post` 帶未來的 `publishDate`（RFC 3339，例如 `2027-12-31T09:00:00+08:00`）→ status 變成 `SCHEDULED`，`list_posts status=scheduled` 列得到；`revert_post` 可以改回 `DRAFT`。

### 測試留下的資料
- 測試草稿 `7641199559763009017`：標題改為「MCP 測試草稿」，標籤「MCP測試」，永久連結已被鎖定為 `/2027/12/mcp-permalink-test.html`，發佈日期顯示 2027/12/31（仍是草稿）。
- 新增草稿 `7775584493545243577`「MCP 永久連結測試（可刪除）」，網址鎖定為 `/2027/12/mcp-custom-slug-test.html`。MCP 不提供刪除，請到後台手動刪除。

### 錯誤格式
Google API 錯誤會回傳 `Google API 錯誤 HTTP 404：Requested entity was not found. (reason: notFound)` 這種格式，不含 token。

### Claude 桌面 App 設定
`examples/claude_desktop_config.example.json` 裡的 `mcpServers.blogger`（填入自己的路徑與 Blog ID）要合併到桌面 App 的設定檔（桌面 App →「設定 → 開發人員 → 編輯設定」）。存檔後要完全結束 App（包含系統匣圖示）再重開。
