# Storybook Rsbuild: adding a story can cause an unhandled rejection

With `storybook dev` running, add a story file and select it as soon as it appears in the sidebar. If the index reaches the browser before the preview's hot update, the browser can report `Cannot find module './Design.stories.js'`. The story **does render after HMR catches up**. Checking only the final button misses the rejection.

This is a standalone React project. It uses the published `storybook-builder-rsbuild` and `storybook-react-rsbuild` **4.0.1**, Storybook **11.0.7**, and Rsbuild **2.3.10**. No Modern.js addon or patched dependencies are involved.

## Reproduce

Use Node.js 22.12+ and pnpm 10.13.1 on a machine that can run Chrome. Tested on Linux with Node.js 22.21.1.

```sh
git clone https://github.com/GiveMe-A-Name/storybook-sidebar-race-demo.git
cd storybook-sidebar-race-demo
pnpm install --frozen-lockfile
pnpm exec puppeteer browsers install chrome
pnpm repro
pnpm control
```

| Command | What to look for |
| --- | --- |
| `pnpm repro` | Default lazy compilation: `Browser pageerror: Cannot find module './Design.stories.js'`, then `REPRODUCED` once the new button is visible. |
| `pnpm control` | Same interaction with only `framework.options.builder.lazyCompilation` set to `false`: the button appears without a page error or unhandled rejection. Prints `CONTROL PASSED`. |

`pnpm repro` exits **0 when it reproduces the bug**. It requires both Puppeteer's `pageerror` and the browser's native `unhandledrejection` to report the missing story. A timeout, a different error, or a successful render without the rejection is not a reproduction. To watch the interaction on a desktop, use `pnpm repro --headed`. The Chrome sandbox is enabled by default. Only in an isolated container that cannot start sandboxed Chrome, prefix the browser commands with `DEMO_NO_SANDBOX=1`.

## What the demo does

1. Opens the existing story and waits for its button to appear.
2. Temporarily holds real `*hot-update*` requests using Chrome DevTools Protocol, then copies [`Design.stories.js`](new-story/Design.stories.js) into the running app. Index requests continue normally. No response is rewritten and no error is injected.
3. Waits until the preview iframe has received the new index **and** `Design` is visible in the sidebar. Hovers over `Design`, then clicks through to `Preview`. A preload can encounter the missing module before the click itself.
4. Releases HMR, verifies the `New preview` button appears, and checks the browser errors. Each run starts a fresh browser and app copy. The [runner](scripts/repro.mjs) applies the same request ordering to both configurations.

**Expected:** the preview may wait for the update, but a temporarily unavailable story should not cause an unhandled rejection. Disabling lazy compilation is a diagnostic control, not a proposed fix.

## 中文说明

按上面的命令安装并运行。`pnpm repro` 验证「侧栏索引先到、预览热更新后到」时，新增 story 最终能显示，但浏览器已报告未处理的 Promise 拒绝。`pnpm control` 只关闭懒编译，用于对照。只有捕获到目标异常并确认按钮最终可见，才算复现成功。
