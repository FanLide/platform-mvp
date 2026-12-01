'use strict';

// P1-2 内容兼容性盘点：现状刻画测试（Characterization Tests）
//
// 注意：本文件中的「恶意构造透传」用例是**现状刻画**而非安全期望——
// 它们显式断言当前未消毒的 `marked.parse` 与 `renderMarkdownWithBlocks`
// 会将 XSS 载荷原样透传，作为 P1-2 风险成立的自动化证据。
// 当后续落地 Markdown HTML 消毒方案时，应将第一组用例反转为「已过滤/已移除」断言，
// 同时保持第二组「合法内容基线」用例全部通过，确保不破坏既有章节渲染与有声跟读。

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { marked } = require('marked');
const { renderMarkdownWithBlocks } = require('../services/audio-timeline');

describe('Markdown 渲染现状刻画：恶意构造透传（P1-2 XSS 证据）', () => {
  it('现状：<script> 标签在 marked.parse 与 renderMarkdownWithBlocks 中原样透传', () => {
    const payload = '<script>alert(1)</script>';
    const html = marked.parse(payload);
    const withBlocks = renderMarkdownWithBlocks(payload).html;

    assert.ok(html.includes('<script>alert(1)</script>'));
    assert.ok(withBlocks.includes('<script>alert(1)</script>'));
  });

  it('现状：onerror 事件处理器（独立块与段落内联）均原样透传', () => {
    const blockPayload = '<img src=x onerror=alert(1)>';
    const inlinePayload = '正文开始 <img src="x" onerror="alert(1)"> 正文继续';

    assert.ok(marked.parse(blockPayload).includes('onerror=alert(1)'));
    assert.ok(renderMarkdownWithBlocks(blockPayload).html.includes('onerror=alert(1)'));

    const inlineHtml = marked.parse(inlinePayload);
    const inlineWithBlocks = renderMarkdownWithBlocks(inlinePayload).html;
    assert.ok(inlineHtml.includes('onerror="alert(1)"'));
    assert.ok(inlineWithBlocks.includes('onerror="alert(1)"'));
    assert.match(inlineWithBlocks, /<p data-audio-block="[a-f0-9]{12}">/);
  });

  it('现状：javascript: 伪协议链接与图片（含大小写混淆）均原样透传', () => {
    const linkPayload = '[点击跳转](javascript:alert(1))';
    const mixedCasePayload = '[大小写绕过](JaVaScRiPt:alert(1))';
    const imgPayload = '![恶意图](javascript:alert(1))';

    assert.ok(marked.parse(linkPayload).includes('href="javascript:alert(1)"'));
    assert.ok(renderMarkdownWithBlocks(linkPayload).html.includes('href="javascript:alert(1)"'));
    assert.ok(marked.parse(mixedCasePayload).includes('href="JaVaScRiPt:alert(1)"'));
    assert.ok(marked.parse(imgPayload).includes('src="javascript:alert(1)"'));
  });

  it('现状：<iframe> 标签在两条渲染路径中均原样透传', () => {
    const payload = '<iframe src="https://evil.example/phish"></iframe>';

    assert.ok(marked.parse(payload).includes('<iframe src="https://evil.example/phish"></iframe>'));
    assert.ok(renderMarkdownWithBlocks(payload).html.includes('<iframe src="https://evil.example/phish"></iframe>'));
  });

  it('现状：<svg onload> 与 <details ontoggle> 等非常规事件载体原样透传', () => {
    const svgPayload = '<svg onload="alert(1)"><circle r="10"/></svg>';
    const detailsPayload = '<details open ontoggle="alert(1)"><summary>展开</summary></details>';

    assert.ok(marked.parse(svgPayload).includes('<svg onload="alert(1)">'));
    assert.ok(renderMarkdownWithBlocks(svgPayload).html.includes('<svg onload="alert(1)">'));
    assert.ok(marked.parse(detailsPayload).includes('ontoggle="alert(1)"'));
  });

  it('现状：原始 HTML <a> 标签携带 onclick 在有声块渲染中一并透传', () => {
    const payload = '请看 <a href="javascript:alert(1)" onclick="alert(2)">这里</a>';
    const rendered = renderMarkdownWithBlocks(payload);

    assert.equal(rendered.blocks.length, 1);
    assert.ok(rendered.html.includes(`data-audio-block="${rendered.blocks[0].blockId}"`));
    assert.ok(rendered.html.includes('href="javascript:alert(1)"'));
    assert.ok(rendered.html.includes('onclick="alert(2)"'));
  });
});

describe('Markdown 渲染现状刻画：合法内容基线（消毒后必须保留）', () => {
  it('基线：段落、多语言文本与种子章引用块结构正常渲染', () => {
    // 参照 lib/db.js 种子章 c_prologue 的典型构造（引用块 + 多段落）
    const md = [
      '> 化学が好きで、歴史が好きで、星が好きだった。——只是这样，他就被叫做“变人”。',
      '',
      '第一段正文。',
      '',
      '第二段正文，含 English 与日本語。',
    ].join('\n');

    const html = marked.parse(md);
    assert.match(html, /<blockquote>\s*<p>化学が好きで/);
    assert.ok(html.includes('<p>第一段正文。</p>'));
    assert.ok(html.includes('<p>第二段正文，含 English 与日本語。</p>'));
  });

  it('基线：标题、粗体、斜体、删除线与分隔线正常渲染', () => {
    const md = [
      '## 第一节',
      '',
      '### 小节标题',
      '',
      '这里有 **粗体**、*斜体*、~~删除线~~。',
      '',
      '---',
    ].join('\n');

    const html = marked.parse(md);
    assert.ok(html.includes('<h2>第一节</h2>'));
    assert.ok(html.includes('<h3>小节标题</h3>'));
    assert.ok(html.includes('<strong>粗体</strong>'));
    assert.ok(html.includes('<em>斜体</em>'));
    assert.ok(html.includes('<del>删除线</del>'));
    assert.match(html, /<hr\s*\/?>/);
  });

  it('基线：无序列表、有序列表与嵌套引用正常渲染', () => {
    const md = [
      '- 条目一',
      '- 条目二',
      '',
      '1. 步骤一',
      '2. 步骤二',
      '',
      '> 引文第一行',
    ].join('\n');

    const html = marked.parse(md);
    assert.match(html, /<ul>[\s\S]*<li>条目一<\/li>[\s\S]*<li>条目二<\/li>[\s\S]*<\/ul>/);
    assert.match(html, /<ol>[\s\S]*<li>步骤一<\/li>[\s\S]*<li>步骤二<\/li>[\s\S]*<\/ol>/);
    assert.match(html, /<blockquote>[\s\S]*<p>引文第一行<\/p>[\s\S]*<\/blockquote>/);
  });

  it('基线：安全链接（https / 站内相对路径）与章节插图（R2 / uploads）正常渲染', () => {
    // scripts/lib/illustrate.mjs 会以 ![](https://...) 向章节正文插入场景插图
    const md = [
      '参考 [站内作品](/work/honnoji) 与 [外部资料](https://example.com/ref "参考")。',
      '',
      '![](https://cdn.example.com/chapters/honnoji/ch001-img1.png)',
      '',
      '![插图说明](/uploads/scene-01.webp)',
    ].join('\n');

    const html = marked.parse(md);
    assert.ok(html.includes('<a href="/work/honnoji">站内作品</a>'));
    assert.ok(html.includes('<a href="https://example.com/ref" title="参考">外部资料</a>'));
    assert.ok(html.includes('<img src="https://cdn.example.com/chapters/honnoji/ch001-img1.png" alt="">'));
    assert.ok(html.includes('<img src="/uploads/scene-01.webp" alt="插图说明">'));
  });

  it('基线：GFM 表格与代码片段正常渲染', () => {
    const md = [
      '| 名称 | 成分 |',
      '| --- | --- |',
      '| 黑火药 | 硝石、硫磺、木炭 |',
      '',
      '行内代码 `KNO3` 与代码块：',
      '',
      '```text',
      '2 KNO3 + S + 3 C',
      '```',
    ].join('\n');

    const html = marked.parse(md);
    assert.ok(html.includes('<table>'));
    assert.ok(html.includes('<thead>'));
    assert.ok(html.includes('<tbody>'));
    assert.ok(html.includes('<th>名称</th>'));
    assert.ok(html.includes('<td>黑火药</td>'));
    assert.ok(html.includes('<code>KNO3</code>'));
    assert.match(html, /<pre><code[^>]*>2 KNO3 \+ S \+ 3 C\n<\/code><\/pre>/);
  });

  it('基线：renderMarkdownWithBlocks 保留 data-audio-block 属性及段内合法格式', () => {
    const md = [
      '> 引言段落。',
      '',
      '第一段包含 **重点**、*强调* 与 [链接](https://example.com)。',
      '',
      '![](https://cdn.example.com/scene.png)',
    ].join('\n');

    const rendered = renderMarkdownWithBlocks(md);
    assert.equal(rendered.blocks.length, 3);
    for (const block of rendered.blocks) {
      assert.match(block.blockId, /^[a-f0-9]{12}(?:-\d+)?$/);
      assert.ok(
        rendered.html.includes(`<p data-audio-block="${block.blockId}">`),
        `段落应包含 data-audio-block="${block.blockId}"`
      );
    }
    assert.ok(rendered.html.includes('<blockquote>'));
    assert.ok(rendered.html.includes('<strong>重点</strong>'));
    assert.ok(rendered.html.includes('<em>强调</em>'));
    assert.ok(rendered.html.includes('<a href="https://example.com">链接</a>'));
    assert.ok(rendered.html.includes('<img src="https://cdn.example.com/scene.png" alt="">'));
  });
});
