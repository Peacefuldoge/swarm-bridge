// End-to-end checks using synthetic task data. No account, model calls or browser downloads.
import { existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { settings } from '../src/config.js';
import { Engine } from '../src/engine.js';
import { web } from '../src/web.js';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
const engine = new Engine({ ...settings({ demo: true }), project: 'example/release-check' }, async (ctx) => {
  if (ctx.prompt === 'native-test') {
    ctx.member('add', 'handoff');
    ctx.member('add', 'privacy');
    ctx.member('kill', 'handoff');
    await ctx.review();
  } else if (ctx.prompt === 'pause') {
    await sleep(6000, null, { signal: ctx.signal });
  } else if (ctx.prompt === 'challenge') {
    await ctx.approve({ title: '预览测试', detail: '长操作', truncated: true, canAllow: false });
    const approved = await ctx.approve({
      id: 'pending',
      title: '<img onerror=alert(3)>',
      detail: '授权测试',
      canAllow: true,
    });
    ctx.write(approved ? '确认授权' : '未授权');
  } else {
    await sleep(120, null, { signal: ctx.signal });
    ctx.write(
      ctx.prompt.includes('检查并汇总')
        ? '2 项检查已通过。\n\n界面已适配桌面与移动端，导出结果也已复核。建议发布前再检查生产环境配置。'
        : '已完成样例核验。'
    );
    if (ctx.swarm) while (await ctx.review()) ctx.write(' 收到追问');
  }
});
const site = await web(engine);
const issues = [];
let browser;
try {
  const exe =
    process.env.BROWSER_PATH ||
    [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
    ].find((path) => existsSync(path));
  if (!exe) throw new Error('Set BROWSER_PATH to a local Chromium executable');
  browser = await chromium.launch({ executablePath: exe, headless: true });
  const page = await browser.newPage({ viewport: { width: 1300, height: 820 }, locale: 'zh-CN' });
  page.setDefaultTimeout(5000);
  page.on('console', (m) => {
    if (m.type() !== 'debug') console.log(m.type(), m.text().slice(0, 180));
  });
  page.on('pageerror', (e) => issues.push(e.message));
  const at = (s) => page.locator(s);
  const click = (s) => at(s).click();
  const snap = async (name) => {
    if (process.argv.includes('--preview') && name === 'graph') {
      mkdirSync('docs', { recursive: true });
      await page.screenshot({ path: 'docs/dashboard.png' });
    }
  };
  const size = async (width, height = 780) => {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          'main, body,.layout, #monitor, #compose, #sidebar,.task-head,#plan,#inspector, .selectors, #graph, #review,#actions,.approval,#swarm-note,#scene, header, #monitor .monitor-body'
        ),
      ]
        .filter((x) => x.clientWidth > 0 && x.scrollWidth > x.clientWidth + 1)
        .map((x) => [x.id || x.className, x.clientWidth, x.scrollWidth])
    );
    assert.deepEqual(overflow, [], 'horizontal overflow width ' + width + ' ' + JSON.stringify(overflow));
  };
  await page.goto(site.url, { waitUntil: 'domcontentloaded' });
  await at('#launch').waitFor();
  await snap('empty');
  await page.emulateMedia({ colorScheme: 'dark' });
  await size(390);
  await snap('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  for (const width of [290, 320, 375, 410, 560, 760, 1010, 1280]) await size(width);
  await click('[data-mode=parallel]');
  await click('#summarize');
  await at('#name').fill('发布准备');
  const first = at('#workers .agent-form').nth(0);
  const second = at('#workers .agent-form').nth(1);
  const workspace = (form) => form.locator('[name=workspace]');
  const permissions = (form) => form.locator('[name=permission]');
  assert.ok(await permissions(first).isDisabled());
  await first.locator('[name=provider]').selectOption('antigravity');
  await workspace(first).selectOption('worktree');
  assert.equal(await permissions(first).inputValue(), 'default');
  await permissions(first).selectOption('accept-edits');
  await workspace(first).selectOption('project');
  assert.ok(await permissions(first).isDisabled());
  await workspace(first).selectOption('worktree');
  assert.equal(await permissions(first).inputValue(), 'default');
  await permissions(first).selectOption('edit-test');
  await second.locator('[name=provider]').selectOption('codex');
  await workspace(second).selectOption('worktree');
  await permissions(second).selectOption('read-only');
  assert.equal(await permissions(first).inputValue(), 'edit-test');
  await size(320);
  const prompts = at('#workers textarea');
  await at('#workers input[name=label]').nth(0).fill('多端布局检查');
  await at('#workers input[name=label]').nth(1).fill('导出数据复核');
  await prompts.nth(0).fill('多端布局检查');
  await prompts.nth(1).fill('challenge');
  await at('#collector textarea').fill('检查并汇总子任务结果');
  await click('[data-mode=swarm]');
  await at('#single .agent-form:not([hidden]) textarea').fill('/swarm test');
  await click('#launch');
  await at('#form-error').waitFor();
  assert.equal(engine.tasks.size, 0);
  await click('[data-mode=parallel]');
  await snap('parallel');
  await size(391, 720);
  await snap('parallel-small');
  await size(1280, 780);
  await click('#launch');
  await at('.node').first().waitFor();
  const submitted = [...engine.tasks.values()].filter((task) => task.parentId);
  assert.deepEqual(submitted.map((task) => [task.provider, task.permission]), [
    ['antigravity', 'edit-test'], ['codex', 'read-only'],
  ]);

  await at('.node').nth(2).click();
  await at('[data-approve=yes]').waitFor();
  await at('.approval').getByText(/预览已截断/).waitFor();
  assert.ok(await at('[data-approve=yes]').isDisabled());
  await click('[data-approve=no]');
  await at('.approval').getByText(/授权测试/).waitFor();
  await snap('approval');
  await size(375);
  await click('#mobile-attention');
  await at('[data-approve=yes]').waitFor();
  await size(1280);
  assert.equal(await at('img').count(), 0);
  await click('[data-approve=yes]');
  await page.waitForFunction(() => document.querySelector('#root-title .succeeded'));
  await at('.node').first().click();
  await page.waitForFunction(() => document.querySelector('#root-title .succeeded'));
  await page.waitForTimeout(2700);
  await snap('graph');
  for (const width of [290, 320, 375, 410, 560, 760, 1010, 1100, 1280, 1670, 2070]) {
    await size(width);
    if (width === 375 || width === 1010) await snap('graph-' + width);
  }
  await click('[data-display=timeline]');
  await snap('timeline');
  await click('#new');
  await click('[data-mode=swarm]');
  await at('#single .agent-form:not([hidden]) textarea').fill('让两个代理检查不同问题');
  await click('#launch');
  await at('#review').waitFor();
  await at('#reply').fill('现在如何？');
  engine.changed();
  await sleep(500);
  assert.equal(await at('#reply').inputValue(), '现在如何？');
  await click('#followup button[type=submit]');
  await page
    .getByText(/收到追问/)
    .first()
    .waitFor();
  await click('#finish');
  await click('#confirm-ok');
  await page.waitForFunction(() => document.querySelector('#root-title .succeeded'));
  await click('#new');
  await at('#name').fill('保持输入');
  await at('#single .agent-form:not([hidden]) textarea').fill('这是一段尚未提交的描述');
  engine.changed();
  await sleep(400);
  assert.equal(await at('#name').inputValue(), '保持输入');
  await click('#return');
  const title = '任务'.repeat(40);
  const unit = { title, provider: 'codex', model: 'z'.repeat(120), prompt: 'pause' };
  const deep = await engine.start({
    title,
    children: [{ title, children: [{ title, children: [unit, unit] }] }],
  });
  await page.waitForFunction(() => document.querySelectorAll('.root').length === 3);
  await at('.root').first().click();
  for (const width of [290, 320, 375, 410, 560, 760, 1010, 1100, 1280, 1670, 2070]) {
    await size(width);
    if (width === 375 || width === 1280) await snap('deep-' + width);
  }
  await click('[data-do=cancel]');
  await click('#confirm-ok');
  await at('[data-do=retry]').waitFor();
  await click('[data-do=retry]');
  await click('#confirm-ok');
  await at('[data-do=cancel]').waitFor();
  assert.equal(engine.get(deep).status, 'waiting');
  await click('[data-do=cancel]');
  await click('#confirm-ok');
  await at('[data-do=retry]').waitFor();
  await click('#new');
  assert.equal(await at('#name').inputValue(), '保持输入');
  if (site.panel.available) {
    const panel = page.waitForEvent('popup');
    await click('#panel');
    const popup = await panel;
    await popup.locator('#connection').waitFor();
    assert.equal(await popup.evaluate(() => window.opener === null), true);
    await popup.locator('#connection').getByText('已连接').waitFor();
    await popup.locator('#board').waitFor();
    popup.on('pageerror', (e) => issues.push(e.message));
    await engine.start({
      title: '成员层级',
      children: [
        { title: '协调器', provider: 'antigravity', swarm: true, prompt: 'native-test' },
        { title: '检查', provider: 'codex', prompt: 'check' },
      ],
    });
    await popup.locator('#refresh').click();
    await popup.locator('.sw-member').getByText('handoff', { exact: true }).waitFor();
    assert.equal(await popup.locator('.sw-member').count(), 2);
    await popup.locator('.sw-member').getByText('已关闭').waitFor();
    await popup.locator('.sw-member').getByText('已加入').waitFor();
    await popup.locator('#refresh').click();
    for (const width of [320, 540, 1280]) {
      await popup.setViewportSize({ width, height: 820 });
      await popup.locator('#graph').getByText('privacy', { exact: true }).click();
      assert.equal(await popup.locator('#graph').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
      assert.match(await popup.locator('#count').innerText(), /3 个任务节点 · 2 名原生成员/);
      const leads = await popup.locator('.sw-member').evaluateAll((nodes) =>
        nodes.map((node) => node.parentElement.parentElement.querySelector(':scope > .node .node-name').textContent)
      );
      assert.deepEqual(leads, ['协调器', '协调器']);
    }
    await popup.locator('#prev').click();
    await popup.locator('#latest').click();
    await popup.locator('.sw-member').getByText('已关闭').waitFor();
  }
  assert.deepEqual(issues, []);
  console.log('Browser checks passed. Workstation: ' + site.panel.available);
} finally {
  await browser?.close();
  await engine.stop();
  await site.close();
}
