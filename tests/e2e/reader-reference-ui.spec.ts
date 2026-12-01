import { test, expect } from '@playwright/test';
import type { FoliateView } from '../../apps/web/src/reader/engine/foliate/vendorTypes';
import {
  login,
  upload,
  open,
  localActions,
  saved,
  showReaderControls,
  setReaderTheme,
  nextPage,
} from '../helpers/reader';

test('plain-text numbered notes use markers without rewriting publisher text or saving progress', async ({
  page,
}, info) => {
  await login(page);
  await upload(page, {
    body: `<p id="prose">引用诗句。（注1）继续阅读，同一条注释再次引用（注1）。</p>
      <p>另一个编号(注２)，缺少内容的引用（注3），普通数字（1），重复定义的编号（注5）。</p>
      <p>注1：这是一条诗句来源说明。</p><p>注2：这是另一条解释。</p>
      <p>注4：这条注释没有正文引用，另提及（注6）。</p><p>注5：第一条定义。</p><p>注5：同编号的另一条定义。</p>
      <p>注6：只在注释段内被引用。</p>`,
  });
  await open(page);
  const frame = page.frames().find((item) => item.url().startsWith('blob:'))!;
  const original = await localActions(page);
  const progress = await page.getByTestId('reading-page-progress').textContent();
  // Foliate uses closed shadow roots; retrieve its public overlay and click in viewport coordinates.
  const markers = (number: string) =>
    page.evaluate((number) => {
      const view = document.querySelector('foliate-view') as FoliateView;
      return view.renderer.getContents().flatMap(({ overlayer }) =>
        [
          ...(overlayer?.element.querySelectorAll(`[data-reader-plain-noteref="${number}"]`) ?? []),
        ].map((node) => {
          const rect = node.querySelector('circle')!.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }),
      );
    }, number);
  await expect.poll(async () => (await markers('1')).length).toBe(2);
  const prose = frame.locator('#prose');
  await expect(prose).toHaveText('引用诗句。（注1）继续阅读，同一条注释再次引用（注1）。');
  expect(await prose.evaluate((node) => node.childNodes.length)).toBe(1);
  const restoredQuote = await page.evaluate(async () => {
    const view = document.querySelector('foliate-view') as FoliateView;
    const { doc, index } = view.renderer.getContents()[0]!;
    const text = doc.querySelector('#prose')!.firstChild as Text;
    const start = text.data.indexOf('继续阅读');
    const range = doc.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 4);
    const cfi = view.getCFI(index, range);
    const originalDoc = await view.book.sections[index]!.createDocument();
    return (view.resolveNavigation(cfi)!.anchor!(originalDoc) as Range).toString();
  });
  expect(restoredQuote).toBe('继续阅读');
  await expect(frame.locator('[data-reader-note-body]')).toHaveCount(2);
  await expect(frame.getByText('注1：这是一条诗句来源说明。', { exact: true })).toBeHidden();
  expect(await markers('3')).toHaveLength(0);
  expect(await markers('5')).toHaveLength(0);
  expect(await markers('6')).toHaveLength(0);
  await expect(
    frame.getByText('注4：这条注释没有正文引用，另提及（注6）。', { exact: true }),
  ).toBeVisible();
  await expect(frame.getByText('注5：第一条定义。', { exact: true })).toBeVisible();
  const bubble = page.getByRole('dialog', { name: '书籍注释' });
  let marker = (await markers('1'))[0]!;
  await page.mouse.click(marker.x, marker.y);
  await expect(bubble).toContainText('这是一条诗句来源说明。');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const view = document.querySelector('foliate-view') as FoliateView;
    const marker = view.renderer
      .getContents()
      .flatMap(({ overlayer }) => [
        ...(overlayer?.element.querySelectorAll<SVGElement>('[data-reader-plain-noteref="2"]') ??
          []),
      ])[0]!;
    marker.focus();
  });
  await page.keyboard.press('Enter');
  await expect(bubble).toContainText('这是另一条解释。');
  await page.keyboard.press('Escape');
  await setReaderTheme(page, 'dark');
  marker = (await markers('1'))[0]!;
  await page.mouse.click(marker.x, marker.y);
  await expect(bubble).toContainText('这是一条诗句来源说明。');
  expect(await localActions(page)).toEqual(original);
  expect(await page.getByTestId('reading-page-progress').textContent()).toBe(progress);
  await page.screenshot({ path: `output/playwright/plain-text-footnote-${info.project.name}.png` });
});

test('CSS superscript footnotes retain recognition after marker styling', async ({
  page,
}, info) => {
  await login(page);
  await upload(page, {
    body: `<style>span.math-super { font-size: .7em; vertical-align: super; }</style>
      <p>序言作者<span class="math-super"><a id="z1" href="#bz1">1</a></span></p>
      <p>跨章注释<span class="math-super"><a href="second.xhtml#footnote">2</a></span></p>
      <p>普通数字<a id="ordinary" href="#section">3</a>，数学上标<span class="math-super">2</span>。</p>
      <p><span class="math-super"><a id="external" href="https://example.com/#bz1">4</a></span>
      <span class="math-super"><a id="backlink" role="doc-backlink" href="#z1">5</a></span>
      <span class="math-super"><a id="text-link" href="#section">阅读章节</a></span></p>
      <p class="zhusi"><a id="bz1" href="#z1">[1]</a>这是一条作者介绍的译者注。</p>
      <p id="section">普通章节内容。</p>`,
  });
  await open(page);
  const frame = page.frames().find((item) => item.url().startsWith('blob:'))!;
  await expect(frame.locator('[data-reader-noteref]')).toHaveCount(2);
  for (const id of ['ordinary', 'external', 'backlink', 'text-link', 'bz1'])
    await expect(frame.locator(`#${id}`)).not.toHaveAttribute('data-reader-noteref');
  const ref = frame.getByRole('link', { name: '注释 1', exact: true });
  await expect(ref).toHaveCSS('background-color', 'rgb(169, 106, 41)');
  await expect(frame.locator('#bz1')).toBeHidden();
  const progress = await page.getByTestId('reading-page-progress').textContent();
  const original = await localActions(page);
  const bubble = page.getByRole('dialog', { name: '书籍注释' });
  // Opening twice proves the CSS normalization does not erase recognition at click time.
  for (let i = 0; i < 2; i++) {
    await ref.click();
    await expect(bubble).toContainText('这是一条作者介绍的译者注。');
    await page.keyboard.press('Escape');
    await expect(bubble).toBeHidden();
  }
  await frame.getByRole('link', { name: '注释 2', exact: true }).click();
  await expect(bubble).toContainText('脚注内容。冬日的河岸很安静。');
  expect(await page.getByTestId('reading-page-progress').textContent()).toBe(progress);
  expect(await localActions(page)).toEqual(original);
  await page.screenshot({ path: `output/playwright/css-footnote-${info.project.name}.png` });
});

test('book footnotes open anchored bubbles without navigating or saving a reading position', async ({
  page,
}, info) => {
  await login(page);
  await upload(page, {
    body: `<p>河岸的清晨很安静。牛奶以加仑<a xmlns:epub="http://www.idpf.org/2007/ops" epub:type="noteref" href="#note-1">[1]</a>计量，人们记下了纸页上的故事。</p>
      <p>窗外的树影随着风轻轻摇动，河水缓缓流过石桥。我们翻过一页书，继续读那些关于日常生活的段落。</p>
      <p>冬天的河岸也别有风景，另有一条跨章节注释<sup><a role="doc-noteref" href="second.xhtml#footnote"><sup>2</sup></a></sup>。</p>
      <p>这是旧版书籍中的引用<sup><a href="#note-1">[3]</a></sup>。</p>
      <p>长注释也可以完整阅读<span style="position:relative;top:5px;font-size:75%"><a role="doc-noteref" href="#note-long">4</a></span>。</p>
      <aside id="note-1" role="doc-footnote" hidden="hidden"><p>英美制容积单位。1 英加仑约 4.546 升。译者注。</p><a role="doc-backlink" href="#ref-1">返回引用</a><script>window.noteScriptRan=true</script></aside>
      <aside id="note-long" role="doc-footnote" hidden="hidden">${'<p>这是一段较长的注释。内容在气泡内滚动阅读，正文保持原来的位置。</p>'.repeat(24)}</aside>`,
  });
  await open(page);
  const original = await localActions(page);
  const progress = await page.getByTestId('reading-page-progress').textContent();
  const frame = page.frames().find((item) => item.url().startsWith('blob:'))!;
  await expect(frame.locator('[data-reader-noteref]')).toHaveCount(4);
  const offsets = await frame.locator('[data-reader-noteref]').evaluateAll((links) =>
    links.map((link) => {
      const paragraph = link.closest('p')!;
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      let preceding: Text | null = null;
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (
          node.textContent?.trim() &&
          link.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING
        )
          preceding = node;
      }
      const range = document.createRange();
      range.setStart(preceding!, preceding!.length - 1);
      range.setEnd(preceding!, preceding!.length);
      const text = range.getBoundingClientRect(),
        marker = link.getBoundingClientRect();
      return marker.y + marker.height / 2 - text.y - text.height / 2;
    }),
  );
  expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(1);
  const ref = frame.getByRole('link', { name: '注释 [1]', exact: true });
  await ref.click();
  const bubble = page.getByRole('dialog', { name: '书籍注释' });
  await expect(bubble).toContainText('1 英加仑约 4.546 升');
  await expect(bubble).not.toContainText('返回引用');
  await expect(bubble).not.toContainText('noteScriptRan');
  expect(await page.evaluate(() => Object.hasOwn(window, 'noteScriptRan'))).toBe(false);
  expect(await localActions(page)).toEqual(original);
  expect(await page.getByTestId('reading-page-progress').textContent()).toBe(progress);
  const anchor = (await ref.boundingBox())!;
  const box = (await bubble.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box.y > anchor.y + anchor.height || box.y + box.height < anchor.y).toBe(true);
  await page.screenshot({ path: `output/playwright/footnote-${info.project.name}.png` });
  await page.keyboard.press('Escape');
  await expect(bubble).toBeHidden();
  await frame.getByLabel('注释 2', { exact: true }).click();
  await expect(bubble).toContainText('脚注内容。冬日的河岸很安静。');
  expect(await localActions(page)).toEqual(original);
  await page
    .getByRole('button', { name: '关闭注释', exact: true })
    .click({ position: { x: 4, y: 4 } });
  await frame.getByRole('link', { name: '注释 [3]', exact: true }).click();
  await expect(bubble).toContainText('英美制容积单位');
  await page.keyboard.press('Escape');
  await frame.getByLabel('注释 4', { exact: true }).click();
  await expect(bubble).toContainText('较长的注释');
  await expect(page.locator('.reader-footnote-text')).toBeFocused();
  const long = (await bubble.boundingBox())!;
  expect(long.y).toBeGreaterThanOrEqual(0);
  expect(long.y + long.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  expect(
    await page
      .locator('.reader-footnote-text')
      .evaluate((node) => node.scrollHeight > node.clientHeight),
  ).toBe(true);
  await page.keyboard.press('End');
  await expect
    .poll(() => page.locator('.reader-footnote-text').evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  expect(await localActions(page)).toEqual(original);
});

test('reader search groups excerpts by chapter, clears, cancels and navigates to results', async ({
  page,
}, info) => {
  await login(page);
  await upload(page, {
    body: '<p>清晨的河岸很安静。我们沿着小路散步，看到远处石桥上的行人，听见风经过树梢的声音。</p><p>傍晚回到河岸，天空已经暗了下来。灯火在水面上轻轻摇动，书里的故事仍然没有结束。</p>',
  });
  await open(page);
  await nextPage(page);
  await saved(page);
  await showReaderControls(page);
  const original = await localActions(page);
  expect(original).toHaveLength(1);
  const originPage = await page.getByTestId('reading-page-progress').textContent();
  await page.getByRole('button', { name: '全文搜索', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '书内搜索', exact: true });
  const input = panel.getByLabel('书内搜索词');
  await expect(input).toBeFocused();
  await input.fill('河岸');
  await input.press('Enter');
  await expect(panel.getByRole('status')).toHaveText('3 条结果');
  await expect(panel.getByRole('heading', { name: '第一章', exact: true })).toBeVisible();
  await expect(panel.getByRole('heading', { name: '第二章', exact: true })).toBeVisible();
  await expect(panel.locator('mark')).toHaveCount(3);
  await expect(panel.locator('mark').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(await localActions(page)).toEqual(original);
  await page.screenshot({ path: `output/playwright/search-${info.project.name}.png` });
  await input.fill('没有这个词');
  await expect(panel.getByRole('status')).toHaveText('未找到相关内容');
  await panel.getByRole('button', { name: '清空搜索' }).click();
  await expect(input).toHaveValue('');
  await expect(panel.locator('.reader-search-result')).toHaveCount(0);
  await input.fill('河岸');
  await expect(panel.getByRole('status')).toHaveText('3 条结果');
  await panel.locator('.reader-search-result').first().click();
  await expect(panel).toBeHidden();
  const navigation = page.getByRole('navigation', { name: '搜索结果导航' });
  const header = page.getByLabel('搜索查看', { exact: true });
  await expect(header.getByRole('status')).toHaveText('1 / 3');
  await expect(navigation.getByRole('button', { name: '上一个', exact: true })).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const view = document.querySelector(
          'foliate-view',
        ) as unknown as import('../../apps/web/src/reader/engine/foliate/vendorTypes').FoliateView;
        return view.renderer
          .getContents()
          .flatMap(({ overlayer }) => [
            ...(overlayer?.element.querySelectorAll('g[fill="#83bfff"] rect') ?? []),
          ])
          .filter((rect) => Number(rect.getAttribute('width')) > 0).length;
      }),
    )
    .toBeGreaterThan(0);
  expect(await localActions(page)).toEqual(original);
  await page.screenshot({ path: `output/playwright/search-preview-${info.project.name}.png` });
  await navigation.getByRole('button', { name: '搜索结果', exact: true }).click();
  await expect(input).toHaveValue('河岸');
  await expect(panel.getByRole('status')).toHaveText('3 条结果');
  await expect(panel.locator('[aria-current="location"]')).toHaveCount(1);
  await panel.locator('.reader-search-result').nth(1).click();
  await expect(header.getByRole('status')).toHaveText('2 / 3');
  await navigation.getByRole('button', { name: '下一个结果', exact: true }).click();
  await expect(header.getByRole('status')).toHaveText('3 / 3');
  await expect(navigation.getByRole('button', { name: '下一个结果', exact: true })).toBeDisabled();
  await navigation.getByRole('button', { name: '上一个', exact: true }).click();
  await expect(header.getByRole('status')).toHaveText('2 / 3');
  // Reading around a search hit must not turn temporary lookup into saved progress.
  await page.keyboard.press('PageDown');
  await expect
    .poll(async () => {
      const frame = page.frames().find((item) => item.url().startsWith('blob:'));
      return frame
        ?.locator('body')
        .textContent()
        .catch(() => '');
    })
    .toContain('跨节点搜索');
  expect(await localActions(page)).toEqual(original);
  await page.getByRole('button', { name: '关闭搜索并返回原阅读位置' }).click();
  await expect(navigation).toBeHidden();
  await expect(page.getByTestId('reading-page-progress')).toHaveText(originPage!);
  expect(await localActions(page)).toEqual(original);
  await showReaderControls(page);
  await setReaderTheme(page, 'dark');
  await page.getByRole('button', { name: '全文搜索', exact: true }).click();
  await input.fill('河岸');
  await expect(panel.getByRole('status')).toHaveText('3 条结果');
  await expect(panel).toHaveCSS('background-color', 'rgb(24, 26, 28)');
  await expect(input).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.screenshot({ path: `output/playwright/search-dark-${info.project.name}.png` });
  await page.setViewportSize({ width: 320, height: 568 });
  const field = (await panel.locator('.reader-search-field').boundingBox())!;
  expect(field.x).toBeGreaterThanOrEqual(0);
  expect(field.x + field.width).toBeLessThanOrEqual(320);
  await panel.getByRole('button', { name: '取消', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole('button', { name: '全文搜索', exact: true })).toBeFocused();
});

test('search preserves a scrolled result list and the saved position across a book reopen', async ({
  page,
}, info) => {
  await login(page);
  const title = await upload(page, {
    body: Array.from(
      { length: 32 },
      (_, index) =>
        `<p>第 ${index + 1} 次经过河岸。清晨的风吹过石桥，我们沿着小路走向远方，记下沿途看见的风景。</p>`,
    ).join(''),
  });
  await open(page);
  await nextPage(page);
  await saved(page);
  const original = await localActions(page);
  await showReaderControls(page);
  await page.getByRole('button', { name: '全文搜索', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '书内搜索', exact: true });
  await panel.getByLabel('书内搜索词').fill('河岸');
  await expect(panel.getByRole('status')).toHaveText('33 条结果');
  const result = panel.locator('.reader-search-result').nth(18);
  await result.scrollIntoViewIfNeeded();
  const scroll = await panel
    .locator('.reader-search-results')
    .evaluate((element) => element.scrollTop);
  expect(scroll).toBeGreaterThan(0);
  await result.click();
  const header = page.getByLabel('搜索查看', { exact: true });
  await expect(header.getByRole('status')).toHaveText('19 / 33');
  await page
    .getByRole('navigation', { name: '搜索结果导航' })
    .getByRole('button', { name: '搜索结果', exact: true })
    .click();
  await expect(panel.getByLabel('书内搜索词')).toHaveValue('河岸');
  expect(
    await panel.locator('.reader-search-results').evaluate((element) => element.scrollTop),
  ).toBe(scroll);
  await result.click();
  await expect(header.getByRole('status')).toHaveText('19 / 33');
  await page.screenshot({ path: `output/playwright/search-long-preview-${info.project.name}.png` });
  expect(await localActions(page)).toEqual(original);
  // Leaving the route during lookup must not flush the temporary location into progress.
  await page.goto('/');
  await page.getByRole('link', { name: `查看《${title}》`, exact: true }).click();
  await expect(page.locator('.reader-screen')).toHaveAttribute('data-reader-ready', 'true');
  expect(await localActions(page)).toEqual(original);
  await expect(page.getByRole('navigation', { name: '搜索结果导航' })).toBeHidden();
  await showReaderControls(page);
  await nextPage(page);
  await expect.poll(() => localActions(page)).not.toEqual(original);
});
