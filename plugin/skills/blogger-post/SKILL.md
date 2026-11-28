---
name: "blogger-post"
description: "把文章（含圖片、封面）發到 Blogger：Chrome 在編輯器上傳圖片取得 Blogger 圖床網址，再用 blogger MCP 寫入內文、標籤、自訂網址並發布。"
---

# 發文到 Blogger（blogger MCP + Claude in Chrome）

> 開始前先把下面的設定換成自己的（或寫在專案的 CLAUDE.md 裡）：
>
> | 設定 | 說明 |
> |---|---|
> | `{BLOG_ID}` | 網誌 ID，`npm run auth` 完成後會列出 |
> | `{SITE_URL}` | 網站網址，例如 `https://example.blogspot.com` |
> | `{COVER_DIR}` | 封面圖輸出資料夾（選用） |
> | `{ASSET_POST_ID}` | 用來放封面、分享圖的「資源草稿」postId（選用，這篇草稿不能刪） |

- 文字、標籤、網址代稱、發布：用 blogger MCP（工具名稱含 `blogger`：`list_posts`、`get_post`、`create_post`、`update_post`、`publish_post`、`revert_post`）
- 圖片：用 Claude in Chrome 貼進 Blogger 編輯器，讓圖片放在 Blogger 自己的圖床（`blogger.googleusercontent.com`）
- Blogger API v3 沒有上傳媒體的端點，`data:` URI 也不會顯示，所以圖片一定要走編輯器

## 流程

### 1. 先把文章寫好
- 用使用者的語言寫，內容要實用、可以照著做
- 使用者給的指令、型號、規格，不確定的先上網查證，不要用猜的
- 用 HTML 排版：`<h2>`/`<h3>`、`<p>`、`<ul>`、`<pre><code>`
- 圖片位置先放佔位符 `{{COVER}}`、`{{IMG1}}`、`{{IMG2}}`……
- 標籤盡量沿用網站上既有的（用 `list_posts` 看已有的標籤）
- 網址代稱用簡短的英文小寫加連字號，例如 `fortigate-ipsec-vpn`
- 把標題、標籤、代稱、大綱給使用者確認。如果使用者已經說「直接發」就不用問

### 1.5 做封面（選用，YouTube 縮圖風）
Blogger 會用文章第一張圖當首頁縮圖與分享預覽圖。

1. 用圖片生成工具（例如 codex-image MCP 的 `generate_image`）生 16:9 背景照片，存到 `{COVER_DIR}`，照片裡**不放字**：
   > YouTube-style thumbnail background, 16:9, photorealistic cinematic photo. RIGHT half: {主題場景與人物表情、相關物件}. LEFT 45% of the frame dark and uncluttered for large overlay text. Shallow depth of field. Absolutely no readable text, letters, numbers, brand logos or watermark.
   - 不畫真實人物、品牌 logo
2. 用程式（例如 Python Pillow）疊中文標語（AI 直接畫中文容易錯字，一律用疊的）：
   - 字型用 Noto Sans CJK Black，輸出 1280×720
   - 第一行主標語約 100～110px、6～7 個字內；第二行副標約 50～70px
   - 白 `#FFFFFF`、黃 `#FFD400`、紅 `#FF3B30` 分段上色，黑色描邊加陰影，放左側暗區、垂直置中，寬度上限約 560px，超過自動縮字
3. 先看一次成品，確認字沒壓到主體，再給使用者看

### 2. 用 MCP 建立草稿
- 用 `create_post` 建立草稿（一律是草稿），內文先放純文字版
- 記下回傳的 postId
- 沒有圖片的話跳到第 4 步

### 3. 用 Chrome 上傳圖片
1. 開新分頁：`https://www.blogger.com/blog/post/edit/{BLOG_ID}/{postId}`，等編輯器載入
   - 貼圖要在「撰寫模式」；如果開起來是 HTML 檢視（`.CodeMirror` 可見），先切回撰寫模式
   - 封面圖當第一張上傳，對應到 `{{COVER}}`
2. 用 javascript_tool 注入隱藏的上傳框（編輯器的「插入圖片」視窗是跨網域 iframe，沒辦法直接操作，所以改成模擬貼上）：

```js
(()=>{
  const fr=[...document.querySelectorAll('iframe')].find(f=>{try{const d=f.contentDocument;return d&&(d.designMode==='on'||d.body?.isContentEditable)}catch(e){return false}});
  const i=document.createElement('input');
  i.type='file';i.accept='image/*';i.id='claude-img';
  i.setAttribute('aria-label','claude image loader');
  i.style.cssText='position:fixed;top:0;left:0;opacity:.01;z-index:99999';
  i.onchange=()=>{
    const b=fr.contentDocument.body;b.focus();
    const dt=new DataTransfer();dt.items.add(i.files[0]);
    b.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
    i.value='';
  };
  document.body.appendChild(i);
  window.__fr=fr;
  return !!fr;
})()
```

3. 用 `find` 找到「claude image loader」的 ref，再用 `file_upload` 一次上傳一張圖
4. 等 3 到 5 秒，讀出已上傳圖片的網址：

```js
[...__fr.contentDocument.querySelectorAll('img')].map(x=>x.src).filter(s=>s.includes('googleusercontent.com'))
```

5. 確認新圖片的網址出現後，再傳下一張，照順序對應到佔位符
6. 全部拿到後直接關掉分頁，**不要按編輯器的儲存或發布**
   - 這一步一定要在第 4 步之前做完，不然編輯器自動儲存會把 MCP 寫進去的內文蓋掉

### 4. 用 MCP 寫入完整內文
- 內文最前面放封面（不要加 `loading="lazy"`，它是首屏圖）：

```html
<figure class="cover"><img src="{封面網址 /s1600/}" alt="{主標語｜副標}" width="1280" height="720"></figure>
```

- 其他佔位符換成：

```html
<figure><a href="{原圖網址}"><img src="{網址，尺寸改成 /s1600/}" alt="{圖片說明}" width="{寬}" height="{高}" loading="lazy"></a><figcaption>{說明，可省略}</figcaption></figure>
```

- 網址裡的尺寸段（例如 `/s320/`、`/w400-h300/`）統一改成 `/s1600/`
- 用 `update_post` 寫入標題、內文、標籤
  - `update_post` 會拒絕移除既有圖片，所以內文要包含所有已上傳的圖
  - `labels` 是整組取代，要加標籤請先讀出原本的
- 用 `get_post` 讀回來檢查：圖片數量、標籤、標題都對

### 5. 發布
- **使用者明確同意後**才用 `publish_post` 發布
- 要自訂網址就傳 `permalinkSlug`（只在第一次發佈有效，建議搭配 `publishDate` 預約發佈）
- 回報文章網址
- 發布後要改內容：用 `update_post`；要退回草稿：用 `revert_post`
- MCP 沒有刪除功能，要刪文章請使用者自己到後台刪

## 幫既有文章換封面（選用）
- 照 1.5 做好封面，貼到 `{ASSET_POST_ID}` 資源草稿取得網址
- 到該文章編輯器切到 HTML 檢視，用 javascript_tool 在 `.CodeMirror` 的內容最前面插入 `<figure class="cover">…</figure>`，再按「更新」
  - 比用 `update_post` 重送整篇內文省 token，也不會被圖片檢查擋
- 改完到文章頁確認有 `class="cover"`、`og:image` 是新封面

## 出錯時
- 找不到可編輯的 iframe，或貼上後沒出現圖片：Blogger 編輯器可能改版了，先截圖看結構，調整 iframe 的選擇方式或貼上事件，改好後更新這個 skill
- MCP 回 401 或 `invalid_grant`：OAuth 權杖過期（應用程式在「測試中」狀態時權杖 7 天就會過期），請使用者重新執行 `npm run auth`
- MCP 回「尚未設定 BLOGGER_BLOG_ID」：在 MCP 設定的 `env` 加上網誌 ID
