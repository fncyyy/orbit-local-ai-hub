import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

test("chat Markdown safely renders code, lists and tables without raw HTML or unsafe links", () => {
  const markdown = '# Answer\n\n```js\nconst value = "<script>alert(1)</script>";\n```\n\n- first\n- second\n\n| Name | Value |\n| --- | --- |\n| Safe | Yes |\n\n<script>alert("xss")</script>\n\n[bad](javascript:alert(1))\n\n[good](https://example.com/docs)';
  const html = renderToStaticMarkup(createElement(ReactMarkdown, { skipHtml: true, remarkPlugins: [remarkGfm] }, markdown));
  assert.match(html, /<table>/);
  assert.match(html, /<ul>/);
  assert.match(html, /language-js/);
  assert.match(html, /&lt;script&gt;/);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("javascript:"));
  assert.match(html, /href="https:\/\/example.com\/docs"/);
});

test("the actual workspace keeps safe Markdown options, no fake responses and no attachment controls", async () => {
  const source = await readFile(new URL("../app/chat-workspace.tsx", import.meta.url), "utf8");
  assert.match(source, /<ReactMarkdown skipHtml remarkPlugins=\{\[remarkGfm\]\}/);
  assert.ok(!source.includes("dangerouslySetInnerHTML"));
  assert.ok(!source.includes("sampleAnswer"));
  assert.ok(!source.includes('type="file"'));
  assert.match(source, /remote images are not loaded/);
  assert.match(source, /controller\.abort\(\)/);
  assert.match(source, /followBottom\.current/);
  assert.match(source, /finishReason === "length"/);
  assert.ok(!source.includes("window.confirm"), "Chat confirmations must use accessible in-app dialogs, not blocking browser prompts");
  assert.match(source, /dialog\.current\?\.showModal/);
});
