import { expect, type Page } from '@playwright/test';
import { test } from '../helpers/isolatedTest';
import {
  localActions,
  login,
  nextPage,
  open,
  saved,
  showReaderControls,
  upload,
} from '../helpers/reader';
import type { LocalRecovery, ReaderPreferenceRecord } from '../../apps/web/src/db/schema';

type PreparationWindow = typeof window & { readerUpdateAcknowledgements: Record<string, boolean> };
type StoredReaderData = {
  preferences: ReaderPreferenceRecord | undefined;
  drafts: LocalRecovery[];
  readingTimeCount: number;
};

async function storedReaderData(page: Page): Promise<StoredReaderData> {
  return page.evaluate(
    () =>
      new Promise<StoredReaderData>((resolve, reject) => {
        const request = indexedDB.open('ReaderLocalDB');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction(['preferences', 'localRecoveries', 'readingTime']);
          const preferences = transaction.objectStore('preferences').get('reader');
          const drafts = transaction.objectStore('localRecoveries').getAll();
          const readingTime = transaction.objectStore('readingTime').count();
          transaction.oncomplete = () => {
            db.close();
            resolve({
              preferences: preferences.result,
              drafts: drafts.result,
              readingTimeCount: readingTime.result,
            });
          };
          transaction.onerror = () => {
            db.close();
            reject(transaction.error);
          };
        };
      }),
  );
}

async function observeAcknowledgements(page: Page) {
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state))
    .toBe('activated');
  await page.evaluate(() => {
    const worker = navigator.serviceWorker.controller!;
    const postMessage = worker.postMessage.bind(worker);
    const acknowledgements: Record<string, boolean> = {};
    (window as PreparationWindow).readerUpdateAcknowledgements = acknowledgements;
    Object.defineProperty(worker, 'postMessage', {
      configurable: true,
      value: (
        message: Record<string, unknown>,
        options: Transferable[] | StructuredSerializeOptions = [],
      ) => {
        if (
          message.type === 'UPDATE_ACK' &&
          typeof message.requestId === 'string' &&
          typeof message.ok === 'boolean'
        )
          acknowledgements[message.requestId] = message.ok;
        if (Array.isArray(options)) postMessage(message, options);
        else postMessage(message, options);
      },
    });
  });
}

async function prepareWithInput(
  page: Page,
  requestId: string,
  input: { kind: 'next' } | { kind: 'font' | 'note'; value: string },
) {
  // The real controlling worker receives the real page ACK. Only delivery of the
  // preparation message is synthetic, so input can race it in the same JS task.
  // downloads.spec.ts separately exercises the actual waiting-worker handshake.
  const beforeRender = await page.evaluate(
    ({ requestId, input }) => {
      const main = document.querySelector<HTMLElement>('#main-content.reader-main')!;
      const selector =
        input.kind === 'next'
          ? 'button[aria-label="下一页"]'
          : input.kind === 'font'
            ? 'select[aria-label="字号"]'
            : 'textarea[aria-label="想法"]';
      const control = main.querySelector<
        HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement
      >(selector)!;
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'PREPARE_UPDATE', requestId },
          source: navigator.serviceWorker.controller,
        }),
      );
      const snapshot = {
        inert: main.inert,
        notice: Boolean(document.querySelector('dialog[aria-label="准备应用更新"]')),
        disabled: control.disabled,
      };
      if (input.kind === 'next') control.click();
      else if (input.kind === 'font') {
        control.value = input.value;
        control.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        // Use the native setter so React observes this as an actual input change.
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          control,
          input.value,
        );
        control.dispatchEvent(new Event('input', { bubbles: true }));
        main.querySelector<HTMLButtonElement>('button[aria-label="保存笔记"]')!.click();
      }
      window.dispatchEvent(new Event('pagehide'));
      return snapshot;
    },
    { requestId, input },
  );
  // Disabled controls or an already committed inert render would miss the race.
  expect(beforeRender).toEqual({ inert: false, notice: false, disabled: false });
  await expect
    .poll(() =>
      page.evaluate(
        (id) => (window as PreparationWindow).readerUpdateAcknowledgements[id],
        requestId,
      ),
    )
    .toBe(true);
  const notice = page.getByRole('dialog', { name: '准备应用更新', exact: true });
  await expect(notice).toBeVisible();
  await expect(notice).toBeFocused();
  await expect(page.locator('#main-content.reader-main')).toHaveAttribute('inert', '');
  await expect.poll(() => notice.evaluate((dialog) => dialog.matches(':modal'))).toBe(true);
}

async function blockUpdate(page: Page, requestId: string) {
  await page.evaluate((requestId) => {
    navigator.serviceWorker.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'UPDATE_BLOCKED', requestId },
        source: navigator.serviceWorker.controller,
      }),
    );
  }, requestId);
  await expect(page.getByRole('dialog', { name: '准备应用更新' })).toHaveCount(0);
  await expect(page.locator('#main-content.reader-main')).not.toHaveAttribute('inert');
}

test('reader update preparation blocks same-task navigation and preferences, then resumes saving', async ({
  page,
}) => {
  await login(page);
  await upload(page, {
    body: Array.from(
      { length: 40 },
      (_, index) =>
        `<p>第 ${index + 1} 段。清晨的山路很安静，我们停在树下，记下风经过纸页的声音。翻过这一页，还能继续阅读下一段。</p>`,
    ).join(''),
  });
  await open(page);
  await observeAcknowledgements(page);
  await nextPage(page);
  await showReaderControls(page);
  await saved(page);
  const actionsBefore = await localActions(page);
  expect(actionsBefore.some((action) => action.entityType === 'reading_state')).toBe(true);
  const dataBefore = await storedReaderData(page);
  const progressBefore = await page.getByTestId('reading-page-progress').textContent();

  await prepareWithInput(page, 'reader-navigation', { kind: 'next' });
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '准备应用更新' })).toBeVisible();
  expect(await localActions(page)).toEqual(actionsBefore);
  expect(await storedReaderData(page)).toEqual(dataBefore);
  await expect(page.getByTestId('reading-page-progress')).toHaveText(progressBefore!);

  await blockUpdate(page, 'reader-navigation');
  // Exercise the same mounted click handler after the gate opens, including on
  // mobile where the pagination button is visually hidden.
  await page
    .locator('button[aria-label="下一页"]')
    .evaluate((button) => (button as HTMLButtonElement).click());
  await expect.poll(() => localActions(page)).not.toEqual(actionsBefore);
  await showReaderControls(page);
  await saved(page);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  const fontSize = page.getByLabel('字号', { exact: true });
  await expect(fontSize).toBeEnabled();
  const wantedFontSize = (await fontSize.inputValue()) === '24' ? '22' : '24';
  const preferencesBefore = await storedReaderData(page);
  const actionsBeforePreferences = await localActions(page);

  await prepareWithInput(page, 'reader-preferences', { kind: 'font', value: wantedFontSize });
  expect(await storedReaderData(page)).toEqual(preferencesBefore);
  expect(await localActions(page)).toEqual(actionsBeforePreferences);
  await blockUpdate(page, 'reader-preferences');
  await fontSize.selectOption(wantedFontSize);
  await expect
    .poll(async () => (await storedReaderData(page)).preferences?.value.fontSize)
    .toBe(Number(wantedFontSize));

  // Reading time intentionally pauses while a settings panel covers the book.
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '排版设置' })).toHaveCount(0);
  const timeBeforeResume = (await storedReaderData(page)).readingTimeCount;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        // Let the resumed foreground timer accumulate a non-zero segment.
        requestAnimationFrame(() => {
          window.dispatchEvent(new Event('pagehide'));
          resolve();
        });
      }),
  );
  await expect
    .poll(async () => (await storedReaderData(page)).readingTimeCount)
    .toBeGreaterThan(timeBeforeResume);
});

test('reader update preparation preserves an open thought dialog and its draft until editing resumes', async ({
  page,
}) => {
  await login(page);
  await upload(page, {
    body: '<p id="note-target">山路上的风翻过纸页，记下这一刻的想法。你好 世界 😀</p>',
  });
  await open(page);
  await observeAcknowledgements(page);
  const frame = page.frames().find((frame) => frame.url().startsWith('blob:'))!;
  await frame.locator('#note-target').evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    // This regression concerns native selection and an already open dialog;
    // mobile-reader.spec.ts covers the touch selection gesture separately.
    document.documentElement.removeAttribute('data-touch-selection');
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page
    .getByRole('toolbar', { name: '选文操作' })
    .getByRole('button', { name: '写想法', exact: true })
    .click();
  const thought = page.locator('dialog[aria-label="写想法"]');
  const input = thought.getByLabel('想法', { exact: true });
  await expect(thought).toHaveAttribute('open', '');
  await expect(input).toBeFocused();
  const originalDraft = '更新前已落盘、但尚未发表的想法 😀';
  await input.fill(originalDraft);
  await expect(thought.getByText(/草稿已保存在此设备/)).toBeVisible();
  const dataBefore = await storedReaderData(page);
  const actionsBefore = await localActions(page);
  expect(dataBefore.drafts).toHaveLength(1);
  expect(dataBefore.drafts[0]?.draft).toMatchObject({ value: { note: originalDraft } });

  await prepareWithInput(page, 'reader-thought', {
    kind: 'note',
    value: '这次同任务编辑和提交必须被更新门禁拦住',
  });
  await page.keyboard.type('更新遮罩期间的键盘输入');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '准备应用更新' })).toBeVisible();
  await expect(thought).toHaveAttribute('open', '');
  await expect(input).toHaveValue(originalDraft);
  expect(await storedReaderData(page)).toEqual(dataBefore);
  expect(await localActions(page)).toEqual(actionsBefore);

  await blockUpdate(page, 'reader-thought');
  await expect(thought).toBeVisible();
  await expect(input).toHaveValue(originalDraft);
  const resumedDraft = originalDraft + '，取消更新后继续补充。';
  await input.fill(resumedDraft);
  await expect(thought.getByText(/草稿已保存在此设备/)).toBeVisible();
  await thought.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(thought).toHaveCount(0);
  await expect
    .poll(async () =>
      (await localActions(page)).filter((action) => action.entityType === 'annotation'),
    )
    .toMatchObject([{ desired: { value: { note: resumedDraft } } }]);
  await expect.poll(async () => (await storedReaderData(page)).drafts).toEqual([]);
});
