import type { RecoveryDraft } from '@cubereader/shared';
import type { NotebookView } from '../../db/repositories/NotebookRepository';

const escapeText = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#+.!|~-]/g, '\\$&');

export function draftText(draft: RecoveryDraft): string {
  return draft.entityType === 'annotation'
    ? [draft.value.quoteExact, draft.value.note ?? ''].filter(Boolean).join('\n\n')
    : `阅读位置：${Math.round(draft.value.progress * 100)}%\n${draft.value.cfi}`;
}
export function exportNotebook(
  view: NotebookView,
  format: 'json' | 'markdown',
  bookId?: string,
  exportedAt = Date.now(),
): string {
  const entries = view.entries.filter((entry) => !bookId || entry.value.bookId === bookId);
  const drafts = view.drafts.filter((item) => !bookId || item.bookId === bookId);
  const ids = new Set([
    ...entries.map((entry) => entry.value.bookId),
    ...drafts.map((item) => item.bookId),
  ]);
  if (bookId) ids.add(bookId);
  const books = view.books.filter((book) => ids.has(book.id));
  if (format === 'json')
    return JSON.stringify(
      {
        format: 'cubereader-notebook',
        version: 2,
        exportedAt,
        books,
        annotations: entries.map((entry) => ({
          ...entry.value,
          bookSha256: entry.book?.sha256 ?? null,
          anchorResolution: entry.anchor,
          pending: entry.pending,
        })),
        drafts,
      },
      null,
      2,
    );
  const lines = [
    '# CubeReader 笔记',
    '',
    `导出时间：${new Date(exportedAt).toISOString()}`,
    '',
    '本文件包含笔记与此设备的未提交草稿。原始定位与本机重新定位的结果分别保留。',
    '',
  ];
  const metadata = (draft: RecoveryDraft) => {
    const value = draft.value;
    lines.push(
      `书籍 ID：${escapeText(value.bookId)}`,
      '',
      `原始 CFI：${escapeText(value.cfi)}`,
      '',
      `章节：${escapeText(value.chapterHref ?? '未记录')}`,
      '',
    );
    if (draft.entityType === 'annotation') {
      const annotation = draft.value;
      lines.push(
        `标注 ID：${escapeText(annotation.id)}`,
        '',
        `样式：${annotation.kind}，颜色：${annotation.color}`,
        '',
        `前文：${escapeText(annotation.quotePrefix ?? '')}`,
        '',
        `后文：${escapeText(annotation.quoteSuffix ?? '')}`,
        '',
        `创建时间：${new Date(annotation.createdAt).toISOString()}`,
        '',
        `删除时间：${annotation.deletedAt === null ? '未删除' : new Date(annotation.deletedAt).toISOString()}`,
        '',
      );
    }
  };
  for (const id of ids) {
    const book = books.find((book) => book.id === id);
    lines.push(
      `## ${escapeText(book?.title ?? '已移除的书籍')}`,
      '',
      `作者：${escapeText(book?.author ?? '未提供')}`,
      '',
      `书籍 SHA256：${book?.sha256 ?? '未记录'}`,
      '',
    );
    for (const entry of entries.filter((entry) => entry.value.bookId === id)) {
      lines.push(
        `### ${entry.value.deletedAt === null ? '笔记' : '已删除的笔记'}`,
        '',
        ...escapeText(entry.value.quoteExact)
          .split('\n')
          .map((line) => `> ${line}`),
        '',
      );
      if (entry.value.note !== null) lines.push('想法：', '', escapeText(entry.value.note), '');
      const anchor = entry.anchor?.result;
      lines.push(`本机定位状态：${anchor?.status ?? '未核验'}`, '');
      if (anchor && (anchor.status === 'resolved' || anchor.status === 'reanchored'))
        lines.push(`本机定位 CFI：${escapeText(anchor.resolvedCfi)}`, '');
      metadata({ entityType: 'annotation', operation: 'create', value: entry.value });
    }
    for (const item of drafts.filter((item) => item.bookId === id)) {
      lines.push(
        '### 未提交草稿',
        '',
        escapeText(draftText(item.draft)),
        '',
        `草稿 ID：${escapeText(item.id)}`,
        '',
      );
      metadata(item.draft);
    }
  }
  return lines.join('\n');
}

export function downloadNotebook(text: string, format: 'json' | 'markdown') {
  const url = URL.createObjectURL(
    new Blob([text], {
      type: format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `CubeReader-notes-${new Date().toISOString().slice(0, 10)}.${format === 'json' ? 'json' : 'md'}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
