'use strict';

// P1-2 Markdown HTML 消毒回归测试（由 2026-12-01 盘点刻画测试改写）
//
// 覆盖：
//   - 组 1（原 6 项 XSS 向量 + 协议/伪造强化）：所有危险标签、事件处理器、非法协议均必须被清理；
//   - 组 2（原 6 项合法内容基线 + ruby 注音）：合法排版、ruby/rt/rp、代码块、表格、安全链接/图片与有声跟读不得误伤。

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  renderSafeMarkdown,
  sanitizeChapterHtml,
} = require('../services/markdown');
const { renderMarkdownWithBlocks } = require('../services/audio-timeline');

describe('Markdown 消毒回归：恶意构造必须被清理', () => {
  it('清理 <script> 标签及其内容', () => {
    const payload = '<script>alert(1)</script>安全正文';
    const html = renderSafeMarkdown(payload);
    const withBlocks = renderMarkdownWithBlocks(payload).html;

    for (const out of [html, withBlocks]) {
      assert.ok(!out.includes('<script'), '不得残留 <script> 标签');
      assert.ok(!out.includes('alert(1)'), '不得残留脚本正文');
      assert.ok(out.includes('安全正文'), '相邻合法文本应保留');
    }
  });

  it('清理 onerror 事件处理器及非白名单 img（独立块与段落内联）', () => {
    const blockPayload = '<img src=x onerror=alert(1)>';
    const inlinePayload = '正文开始 <img src="x" onerror="alert(1)"> 正文继续';
    const httpsOnerror = '图 <img src="https://cdn.example.com/a.png" onerror="alert(1)" alt="ok">';

    assert.ok(!renderSafeMarkdown(blockPayload).includes('onerror'));
    assert.ok(!renderSafeMarkdown(blockPayload).includes('<img'));
    assert.ok(!renderMarkdownWithBlocks(blockPayload).html.includes('onerror'));

    const inlineHtml = renderSafeMarkdown(inlinePayload);
    const inlineWithBlocks = renderMarkdownWithBlocks(inlinePayload).html;
    assert.ok(!inlineHtml.includes('onerror'));
    assert.ok(!inlineHtml.includes('<img'));
    assert.ok(inlineHtml.includes('正文开始') && inlineHtml.includes('正文继续'));

    assert.ok(!inlineWithBlocks.includes('onerror'));
    assert.ok(!inlineWithBlocks.includes('<img'));
    assert.match(inlineWithBlocks, /<p data-audio-block="[a-f0-9]{12}">/);

    const safeImgOut = renderSafeMarkdown(httpsOnerror);
    assert.ok(!safeImgOut.includes('onerror'));
    assert.ok(safeImgOut.includes('src="https://cdn.example.com/a.png"'));
  });

  it('清理 javascript:/vbscript:/data:/协议相对 链接与非站内非 https 图片', () => {
    const linkPayload = '[点击跳转](javascript:alert(1))';
    const mixedCasePayload = '[大小写绕过](JaVaScRiPt:alert(1))';
    const entityPayload = '<a href="&#x6a;avascript:alert(1)">实体绕过</a>';
    const vbsPayload = '<a href="vbscript:msgbox(1)">vbs</a>';
    const dataLinkPayload = '<a href="data:text/html,<script>alert(1)</script>">data</a>';
    const protoRelLink = '[协议相对](//evil.example/phish)';

    for (const p of [linkPayload, mixedCasePayload, entityPayload, vbsPayload, dataLinkPayload, protoRelLink]) {
      const out = renderSafeMarkdown(p);
      assert.ok(!/href=/i.test(out), `非法链接协议不得保留 href: ${p} -> ${out}`);
      assert.ok(!/javascript:|vbscript:|data:/i.test(out));
    }

    const withBlocksLink = renderMarkdownWithBlocks(linkPayload).html;
    assert.ok(!/href=/i.test(withBlocksLink));

    const badImgs = [
      '![恶意图](javascript:alert(1))',
      '![http图](http://insecure.example/a.png)',
      '![data图](data:image/png;base64,AAAA)',
      '![协议相对图](//evil.example/a.png)',
      '<img src="/\\evil.example/a.png" alt="bs">',
    ];
    for (const imgMd of badImgs) {
      const out = renderSafeMarkdown(imgMd);
      assert.ok(!out.includes('<img'), `非法图片 src 必须被移除: ${imgMd} -> ${out}`);
    }
  });

  it('清理 <iframe>、<style>、<form> 及内联 style 属性', () => {
    const payload = [
      '<iframe src="https://evil.example/phish">fallback</iframe>',
      '<style>body{display:none}</style>',
      '<div style="position:fixed;inset:0">伪造遮罩</div>',
      '<form action="https://evil.example"><input name="pw"><button>提交</button></form>',
    ].join('\n');

    for (const out of [renderSafeMarkdown(payload), renderMarkdownWithBlocks(payload).html]) {
      assert.ok(!out.includes('<iframe'));
      assert.ok(!out.includes('fallback'));
      assert.ok(!out.includes('<style'));
      assert.ok(!out.includes('display:none'));
      assert.ok(!out.includes('<div'));
      assert.ok(!out.includes('style='));
      assert.ok(!out.includes('<form'));
      assert.ok(!out.includes('<input'));
      assert.ok(!out.includes('<button'));
    }
  });

  it('清理 <svg onload> 与 <details ontoggle> 等非常规事件载体', () => {
    const svgPayload = '<svg onload="alert(1)"><circle r="10"/></svg>';
    const detailsPayload = '<details open ontoggle="alert(1)"><summary>展开</summary></details>';

    for (const out of [renderSafeMarkdown(svgPayload), renderMarkdownWithBlocks(svgPayload).html]) {
      assert.ok(!out.includes('<svg'));
      assert.ok(!out.includes('onload'));
      assert.ok(!out.includes('<circle'));
    }
    const detailsOut = renderSafeMarkdown(detailsPayload);
    assert.ok(!detailsOut.includes('<details'));
    assert.ok(!detailsOut.includes('ontoggle'));
  });

  it('清理原始 HTML <a> 的 javascript: 与 onclick，且阻止伪造 data-audio-block', () => {
    const payload = '请看 <a href="javascript:alert(1)" onclick="alert(2)">这里</a>';
    const rendered = renderMarkdownWithBlocks(payload);

    assert.equal(rendered.blocks.length, 1);
    assert.ok(rendered.html.includes(`data-audio-block="${rendered.blocks[0].blockId}"`));
    assert.ok(!rendered.html.includes('javascript:'));
    assert.ok(!rendered.html.includes('onclick'));
    assert.ok(!/href=/i.test(rendered.html));

    // 作者手写伪造 data-audio-block 必须被剥除
    const spoofMd = '<p data-audio-block="deadbeef1234">伪造段落</p>\n\n真实段落';
    assert.ok(!renderSafeMarkdown(spoofMd).includes('data-audio-block'));
    const spoofWithBlocks = renderMarkdownWithBlocks(spoofMd);
    assert.ok(!spoofWithBlocks.html.includes('deadbeef1234'));
    assert.ok(spoofWithBlocks.html.includes(`data-audio-block="${spoofWithBlocks.blocks[0].blockId}"`));
  });
});

describe('Markdown 消毒回归：合法内容基线（不得误伤）', () => {
  it('保留段落、多语言文本、种子章引用块与 ruby/rt/rp 注音排版', () => {
    const md = [
      '> 化学が好きで、歴史が好きで、星が好きだった。——只是这样，他就被叫做“变人”。',
      '',
      '第一段正文，含注音：<ruby>本能寺<rp>（</rp><rt>ほんのうじ</rt><rp>）</rp></ruby>与上下标 H<sub>2</sub>O / x<sup>2</sup>。',
      '',
      '第二段正文，含 English 与日本語。',
    ].join('\n');

    const html = renderSafeMarkdown(md);
    assert.match(html, /<blockquote>\s*<p>化学が好きで/);
    assert.ok(html.includes('<ruby>本能寺<rp>（</rp><rt>ほんのうじ</rt><rp>）</rp></ruby>'));
    assert.ok(html.includes('H<sub>2</sub>O'));
    assert.ok(html.includes('x<sup>2</sup>'));
    assert.ok(html.includes('<p>第二段正文，含 English 与日本語。</p>'));
  });

  it('保留标题、粗体、斜体、删除线与分隔线', () => {
    const md = [
      '## 第一节',
      '',
      '### 小节标题',
      '',
      '这里有 **粗体**、*斜体*、~~删除线~~。',
      '',
      '---',
    ].join('\n');

    const html = renderSafeMarkdown(md);
    assert.ok(html.includes('<h2>第一节</h2>'));
    assert.ok(html.includes('<h3>小节标题</h3>'));
    assert.ok(html.includes('<strong>粗体</strong>'));
    assert.ok(html.includes('<em>斜体</em>'));
    assert.ok(html.includes('<del>删除线</del>'));
    assert.match(html, /<hr\s*\/?>/);
  });

  it('保留无序列表、有序列表（含 start）与引用', () => {
    const md = [
      '- 条目一',
      '- 条目二',
      '',
      '3. 步骤三',
      '4. 步骤四',
      '',
      '> 引文第一行',
    ].join('\n');

    const html = renderSafeMarkdown(md);
    assert.match(html, /<ul>[\s\S]*<li>条目一<\/li>[\s\S]*<li>条目二<\/li>[\s\S]*<\/ul>/);
    assert.match(html, /<ol start="3">[\s\S]*<li>步骤三<\/li>[\s\S]*<li>步骤四<\/li>[\s\S]*<\/ol>/);
    assert.match(html, /<blockquote>[\s\S]*<p>引文第一行<\/p>[\s\S]*<\/blockquote>/);
  });

  it('保留安全链接（http / https / mailto / 站内相对路径）与安全插图（https / 站内）', () => {
    const md = [
      '参考 [站内作品](/work/honnoji)、[HTTP链接](http://example.org)、[外部资料](https://example.com/ref "参考") 与 [联系](mailto:editor@example.com)。',
      '',
      '![](https://cdn.example.com/chapters/honnoji/ch001-img1.png)',
      '',
      '![插图说明](/uploads/scene-01.webp)',
    ].join('\n');

    const html = renderSafeMarkdown(md);
    assert.ok(html.includes('<a href="/work/honnoji">站内作品</a>'));
    assert.ok(html.includes('<a href="http://example.org" rel="noopener noreferrer">HTTP链接</a>'));
    assert.ok(html.includes('<a href="https://example.com/ref" title="参考" rel="noopener noreferrer">外部资料</a>'));
    assert.ok(html.includes('<a href="mailto:editor@example.com">联系</a>'));
    assert.match(html, /<img src="https:\/\/cdn\.example\.com\/chapters\/honnoji\/ch001-img1\.png" alt=""\s*\/?>/);
    assert.match(html, /<img src="\/uploads\/scene-01\.webp" alt="插图说明"\s*\/?>/);
  });

  it('保留 GFM 表格（含对齐）与行内/区块代码（含 language-* class）', () => {
    const md = [
      '| 名称 | 成分 | 比例 |',
      '| :--- | :---: | ---: |',
      '| 黑火药 | 硝石、硫磺、木炭 | 75% |',
      '',
      '行内代码 `KNO3` 与代码块：',
      '',
      '```text',
      '2 KNO3 + S + 3 C',
      '```',
    ].join('\n');

    const html = renderSafeMarkdown(md);
    assert.ok(html.includes('<table>'));
    assert.ok(html.includes('<thead>'));
    assert.ok(html.includes('<tbody>'));
    assert.ok(html.includes('<th align="left">名称</th>'));
    assert.ok(html.includes('<th align="center">成分</th>'));
    assert.ok(html.includes('<th align="right">比例</th>'));
    assert.ok(html.includes('<td align="left">黑火药</td>'));
    assert.ok(html.includes('<code>KNO3</code>'));
    assert.match(html, /<pre><code class="language-text">2 KNO3 \+ S \+ 3 C\n<\/code><\/pre>/);

    // 任意非 language-* class 应被剥除
    const badClass = sanitizeChapterHtml('<code class="evil-class language-js">x</code>');
    assert.equal(badClass, '<code class="language-js">x</code>');
  });

  it('renderMarkdownWithBlocks 保留合法 data-audio-block 及段内格式、ruby 与安全图片', () => {
    const md = [
      '> 引言段落。',
      '',
      '第一段包含 **重点**、*强调*、<ruby>織田<rt>おだ</rt></ruby> 与 [链接](https://example.com)。',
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
    assert.ok(rendered.html.includes('<ruby>織田<rt>おだ</rt></ruby>'));
    assert.ok(rendered.html.includes('<a href="https://example.com" rel="noopener noreferrer">链接</a>'));
    assert.match(rendered.html, /<img src="https:\/\/cdn\.example\.com\/scene\.png" alt=""\s*\/?>/);
  });
});
