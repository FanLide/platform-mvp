# 响应式适配规范 — 物語ライブラリ

## 断点系统

| 名称 | 范围 | 典型设备 |
|------|------|---------|
| 小手机 | ≤ 420px | iPhone SE、小屏安卓 |
| 手机 | ≤ 760px | 普通手机竖屏 |
| 平板 | 761–1024px | iPad、横屏手机 |
| PC | 1025–1599px | 笔记本、24寸显示器 |
| 大屏 | ≥ 1600px | 27寸及以上 |

CSS 文件中已有断点（`public/styles.css`）：
```css
@media (max-width: 420px)  { /* 小手机 */ }
@media (max-width: 760px)  { /* 手机 */ }
@media (max-width: 1024px) { /* 平板 */ }
@media (min-width: 1600px) { /* 大屏 */ }
```

## 布局规则

### 容器宽度
- 全局 `.container`：`max-width: 980px; margin: 0 auto; padding: 0 18px`
- 导航 `.nav-in`：全宽，`padding: 0 32px`
- Hero `.hero-band`：全宽突破 container（`width:100vw; margin-left:calc(50% - 50vw)`）

### 表单
- **窄表单**（登录/注册/找回密码）：`.form`，`max-width: 420px; margin: 30px auto`
- **宽表单**（章节编辑/作品编辑/改稿）：`.form-wide`，`max-width: 100%; margin: 30px 0`
- 宽表单支持两栏：`<div class="form-row-2">` — PC 并排，手机折叠为单列

### 卡片网格
- `.grid`：`repeat(auto-fill, minmax(200px, 1fr))`
- 手机：自动折 1–2 列

### 个人资料/设置类页面
- PC：左侧信息卡 + 右侧表单，两栏布局，`max-width: 860px`
- 平板：同 PC，间距缩小
- 手机：单列堆叠

## 实施检查清单

新页面或改造老页面时必须验证：

- [ ] 手机（375px）：无横向滚动，文字不截断，按钮可点击（最小高度 44px）
- [ ] 平板（768px）：布局合理，不出现大片空白
- [ ] PC（1280px）：内容不过宽，居中对齐
- [ ] 大屏（1920px）：内容有最大宽度限制，不拉伸变形
- [ ] 表单类：输入框 `font-size ≥ 16px`（防止 iOS 自动缩放）
- [ ] 触控友好：可点击元素最小 44×44px，间距 ≥ 8px

## 个人资料页标准布局模板

```ejs
<div class="profile-layout">
  <!-- 左侧：状态卡片区 -->
  <div class="profile-sidebar">
    <div class="panel">...</div>
    <div class="panel">...</div>
  </div>
  <!-- 右侧：表单区 -->
  <div class="profile-main">
    <div class="panel">
      <h2>...</h2>
      <form class="form-wide">...</form>
    </div>
  </div>
</div>
```

对应 CSS（已写入 `public/styles.css`）：
```css
.profile-layout {
  display: grid;
  grid-template-columns: 280px 1fr;
  gap: 24px;
  align-items: start;
  margin-top: 24px;
}
@media (max-width: 760px) {
  .profile-layout { grid-template-columns: 1fr; }
}
```

## 使用此规范

当用户说「做响应式」「多屏适配」「手机/平板/PC 都要好看」时：
1. 判断页面类型（表单/列表/详情/个人中心）
2. 套用对应布局模板
3. 按检查清单验证五个断点
4. 宽表单用 `.form-wide`，窄表单用 `.form`
5. 个人中心类用 `.profile-layout` 两栏
