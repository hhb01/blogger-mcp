#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BLOG_ID, blogger, formatGoogleError } from "./google.js";

type Post = Record<string, any>;

const server = new McpServer({ name: "blogger-mcp", version: "0.1.0" });

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function fail(err: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: formatGoogleError(err) }] };
}
async function run(fn: () => Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(e);
  }
}

function summary(p: Post) {
  return {
    id: p.id,
    title: p.title,
    url: p.url,
    labels: p.labels ?? [],
    published: p.published,
    updated: p.updated,
    status: p.status,
  };
}

function full(p: Post) {
  return {
    ...summary(p),
    content: p.content,
  };
}

/** 找出 HTML 裡所有 Blogger 上傳的圖片網址（用來檢查更新時有沒有弄丟圖片） */
function bloggerImages(html: string | undefined): string[] {
  if (!html) return [];
  const re = /https?:\/\/[^"'\s<>)]*(?:blogger\.googleusercontent\.com|bp\.blogspot\.com)[^"'\s<>)]*/g;
  // 只比對到圖片 ID（去掉 /s1600/ 之類的尺寸段），避免換尺寸就被當成遺失
  const norm = (u: string) => u.replace(/^https?:/, "").replace(/\/(s|w|h)\d+[^/]*\//, "/*/").replace(/=[swh]\d+.*$/, "");
  return [...new Set((html.match(re) || []).map(norm))];
}

const StatusEnum = z.enum(["live", "draft", "scheduled"]);

server.registerTool(
  "list_posts",
  {
    description: "列出網誌文章（不含內文）。可依狀態、標籤篩選並分頁。",
    inputSchema: {
      status: z.union([StatusEnum, z.array(StatusEnum)]).optional().describe("live / draft / scheduled，可傳陣列；預設全部"),
      label: z.string().optional().describe("標籤篩選，多個用逗號分隔"),
      maxResults: z.number().int().min(1).max(500).optional().describe("預設 20"),
      pageToken: z.string().optional(),
    },
  },
  async ({ status, label, maxResults, pageToken }) =>
    run(async () => {
      const statuses = status ? (Array.isArray(status) ? status : [status]) : ["live", "draft", "scheduled"];
      const res = await blogger().posts.list({
        blogId: BLOG_ID,
        status: statuses,
        labels: label,
        maxResults: maxResults ?? 20,
        pageToken,
        view: "ADMIN",
        fetchBodies: false,
        fields: "nextPageToken,items(id,title,url,labels,published,updated,status)",
      });
      return {
        posts: (res.data.items ?? []).map(summary),
        nextPageToken: res.data.nextPageToken ?? null,
      };
    })
);

server.registerTool(
  "get_post",
  {
    description: "讀取單篇文章完整 HTML（草稿也可）。",
    inputSchema: { postId: z.string() },
  },
  async ({ postId }) =>
    run(async () => {
      const res = await blogger().posts.get({ blogId: BLOG_ID, postId, view: "ADMIN" });
      return full(res.data);
    })
);

server.registerTool(
  "create_post",
  {
    description: "新增文章，一律存成草稿。",
    inputSchema: {
      title: z.string(),
      content: z.string().describe("文章 HTML"),
      labels: z.array(z.string()).optional(),
    },
  },
  async ({ title, content, labels }) =>
    run(async () => {
      const body: Post = { title, content };
      if (labels) body.labels = labels;
      const res = await blogger().posts.insert({ blogId: BLOG_ID, isDraft: true, requestBody: body });
      return summary(res.data);
    })
);

server.registerTool(
  "update_post",
  {
    description:
      "部分更新文章（posts.patch），只改有傳入的欄位。傳 content 時會檢查原有的 Blogger 圖片是否仍在新 HTML 中，缺少就拒絕更新（除非 allowImageRemoval=true）。labels 會整組取代。",
    inputSchema: {
      postId: z.string(),
      title: z.string().optional(),
      content: z.string().optional().describe("完整的新 HTML（請保留原有 <img> / 圖片連結）"),
      labels: z.array(z.string()).optional().describe("整組取代原標籤；傳 [] 會清空"),
      allowImageRemoval: z.boolean().optional().describe("確定要移除圖片時才設 true"),
    },
  },
  async ({ postId, title, content, labels, allowImageRemoval }) =>
    run(async () => {
      const api = blogger();
      const body: Post = {};
      if (title !== undefined) body.title = title;
      if (labels !== undefined) body.labels = labels;
      if (content !== undefined) {
        body.content = content;
        if (!allowImageRemoval) {
          const cur = await api.posts.get({ blogId: BLOG_ID, postId, view: "ADMIN", fields: "content" });
          const before = bloggerImages(cur.data.content ?? "");
          const after = new Set(bloggerImages(content));
          const missing = before.filter((u) => !after.has(u));
          if (missing.length) {
            throw new Error(
              `新的 content 少了 ${missing.length} 張原有的 Blogger 圖片，已取消更新以免圖片遺失。請先用 get_post 取得原 HTML 並保留圖片；若確定要移除，設 allowImageRemoval=true。缺少：${missing.join(", ")}`
            );
          }
        }
      }
      if (Object.keys(body).length === 0) throw new Error("沒有要更新的欄位");
      const res = await api.posts.patch({ blogId: BLOG_ID, postId, requestBody: body });
      return full(res.data);
    })
);

server.registerTool(
  "publish_post",
  {
    description:
      "發佈文章（或傳 publishDate 預約發佈）。只有使用者明確要求發佈時才呼叫。" +
      "永久連結在第一次發佈/預約時由當下標題產生，之後不會再變；中文標題會得到 blog-post_xx.html。" +
      "傳 permalinkSlug 時會：暫時把標題改成 slug 對應的英文 → 發佈 → 改回原標題，藉此得到自訂網址（只對從未發佈過的文章有效）。",
    inputSchema: {
      postId: z.string(),
      publishDate: z.string().optional().describe("RFC 3339，例如 2026-12-01T09:00:00+08:00；未來時間＝預約發佈"),
      permalinkSlug: z
        .string()
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "只能用小寫英文、數字、連字號")
        .optional()
        .describe("想要的網址代稱，例如 keyboard-mouse-tester → /yyyy/mm/keyboard-mouse-tester.html"),
    },
  },
  async ({ postId, publishDate, permalinkSlug }) =>
    run(async () => {
      const api = blogger();
      if (!permalinkSlug) {
        const res = await api.posts.publish({ blogId: BLOG_ID, postId, publishDate });
        return summary(res.data);
      }
      const cur = (await api.posts.get({ blogId: BLOG_ID, postId, view: "ADMIN", fields: "title,url" })).data;
      if (cur.url && /\.html$/.test(cur.url)) {
        throw new Error(`這篇文章的永久連結已經固定為 ${cur.url}，API 無法再修改，請到後台「永久連結 → 自訂永久連結」手動改。`);
      }
      const originalTitle = cur.title ?? "";
      await api.posts.patch({ blogId: BLOG_ID, postId, requestBody: { title: permalinkSlug.replace(/-/g, " ") }, fields: "id" });
      let published: Post;
      try {
        published = (await api.posts.publish({ blogId: BLOG_ID, postId, publishDate })).data;
      } finally {
        // 不論發佈成功與否都把標題改回來
        await api.posts.patch({ blogId: BLOG_ID, postId, requestBody: { title: originalTitle }, fields: "id" });
      }
      const result: Post = { ...summary(published), title: originalTitle };
      if (!published.url?.endsWith(`/${permalinkSlug}.html`)) {
        result.warning = `實際網址與指定的 slug 不同（Blogger 可能截短過長的代稱）：${published.url}`;
      }
      return result;
    })
);

server.registerTool(
  "revert_post",
  {
    description: "把已發佈（或預約中）的文章改回草稿。",
    inputSchema: { postId: z.string() },
  },
  async ({ postId }) =>
    run(async () => {
      const res = await blogger().posts.revert({ blogId: BLOG_ID, postId });
      return summary(res.data);
    })
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("blogger-mcp 已啟動（stdio）");
