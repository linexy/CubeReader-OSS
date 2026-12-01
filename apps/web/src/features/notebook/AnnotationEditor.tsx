import { useEffect, useRef, useState } from 'react';
import { Copy, Trash2, LockKeyhole, MessageCircle, X } from 'lucide-react';
import type { AnnotationPatch, AnnotationValue, RecoveryDraft } from '@cubereader/shared';
import { database } from '../../app/services';
import { Button, errorMessage, Notice } from '../../components/ui';
import {
  LocalAnnotationService,
  type AnnotationCommitResult,
  type AnnotationSource,
} from '../../local/LocalAnnotationService';
import { isAppUpdatePreparing, setPendingWork } from '../../pwa/pendingWork';
import { AnnotationStylePicker } from './AnnotationStylePicker';
import type { ReaderSelection } from '../../reader/engine/types';
import { useReadingViewport } from '../reader/useReadingViewport';

const annotationService = new LocalAnnotationService(database);

export interface AnnotationEditorTarget {
  value: AnnotationValue;
  source: AnnotationSource;
  isNew: boolean;
  initial?: AnnotationValue;
  draftId?: string;
}
export function AnnotationEditor({
  target,
  onSaved,
  onClose,
  onProtectionChange,
  presentation = 'notebook',
  anchor,
}: {
  target: AnnotationEditorTarget;
  onSaved: (result: AnnotationCommitResult) => void;
  onClose: () => void;
  onProtectionChange: (protectedWork: boolean) => void;
  presentation?: 'notebook' | 'composer';
  anchor?: ReaderSelection['viewportRect'];
}) {
  const { value, source, isNew } = target;
  const [draftId] = useState(() => target.draftId ?? crypto.randomUUID());
  const [form, setForm] = useState(() => ({
    kind: (target.initial ?? value).kind,
    color: (target.initial ?? value).color,
    note: (target.initial ?? value).note ?? '',
  }));
  const [draftStatus, setDraftStatus] = useState<'idle' | 'saving' | 'stored' | 'failed'>(
    target.draftId ? 'stored' : 'idle',
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copied, setCopied] = useState(false);
  const writes = useRef(Promise.resolve());
  const sequence = useRef(0),
    alive = useRef(true),
    submitting = useRef(false);
  const latestDraftStatus = useRef(draftStatus);
  const service = annotationService;
  const key = `annotation-editor:${draftId}`;
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useReadingViewport();
  useEffect(() => {
    const element = dialog.current;
    if (presentation !== 'composer' || !element) return;
    element.showModal();
    element.querySelector('textarea')?.focus({ preventScroll: true });
    return () => element.close();
  }, [presentation]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      setPendingWork(key, false);
      onProtectionChange(false);
    };
  }, [key, onProtectionChange]);

  function diff(next: typeof form): AnnotationPatch {
    const patch: AnnotationPatch = {};
    if (next.kind !== value.kind) patch.kind = next.kind;
    if (next.color !== value.color) patch.color = next.color;
    if ((next.note || null) !== value.note) patch.note = next.note || null;
    return patch;
  }
  function persist(next: typeof form) {
    const request = ++sequence.current;
    const snapshot = { ...value, ...next, note: next.note || null };
    const patch = diff(next);
    // A draft retains a complete value even when the edit returns to the original text.
    const draft: RecoveryDraft = isNew
      ? { entityType: 'annotation', operation: 'create', value: snapshot }
      : {
          entityType: 'annotation',
          operation: 'patch',
          value: snapshot,
          patch: Object.keys(patch).length ? patch : { note: snapshot.note },
        };
    setDraftStatus('saving');
    latestDraftStatus.current = 'saving';
    setError(null);
    setCopied(false);
    setPendingWork(key, true);
    onProtectionChange(true);
    const task = writes.current.then(() => service.saveEditorDraft(draftId, draft, source, value));
    writes.current = task.catch(() => {});
    void task.then(
      () => {
        if (request !== sequence.current) return;
        latestDraftStatus.current = 'stored';
        setPendingWork(key, submitting.current);
        if (alive.current) {
          setDraftStatus('stored');
          onProtectionChange(submitting.current);
        }
      },
      (error) => {
        if (request === sequence.current && alive.current) {
          latestDraftStatus.current = 'failed';
          setDraftStatus('failed');
          setError(`草稿尚未保存：${errorMessage(error)}`);
        }
      },
    );
  }
  function change(patch: Partial<typeof form>) {
    if (isAppUpdatePreparing() || submitting.current) return;
    const next = { ...form, ...patch };
    setForm(next);
    persist(next);
  }
  async function commit(remove = false) {
    if (submitting.current || isAppUpdatePreparing()) return;
    submitting.current = true;
    setSaving(true);
    setError(null);
    onProtectionChange(true);
    setPendingWork(key, true);
    await writes.current;
    try {
      const options = { source, draftId, ...(isNew ? {} : { expected: value }) };
      let result: AnnotationCommitResult;
      if (remove) result = await service.delete(value.id, options);
      else if (isNew)
        result = await service.create(
          {
            bookId: value.bookId,
            cfi: value.cfi,
            chapterHref: value.chapterHref,
            quoteExact: value.quoteExact,
            quotePrefix: value.quotePrefix,
            quoteSuffix: value.quoteSuffix,
            kind: form.kind,
            color: form.color,
            note: form.note || null,
          },
          options,
        );
      else {
        const patch = diff(form);
        result = await service.patch(
          value.id,
          Object.keys(patch).length ? patch : { note: value.note },
          options,
        );
      }
      setPendingWork(key, false);
      if (alive.current) {
        onProtectionChange(false);
        onSaved(result);
      }
    } catch (error) {
      if (alive.current) {
        setError(`笔记尚未保存：${errorMessage(error)}`);
        setSaving(false);
        const unprotected =
          latestDraftStatus.current === 'failed' || latestDraftStatus.current === 'saving';
        setPendingWork(key, unprotected);
        onProtectionChange(unprotected);
      } else {
        setPendingWork(key, false);
      }
    } finally {
      submitting.current = false;
    }
  }
  const canClose = !saving && draftStatus !== 'saving' && (draftStatus !== 'failed' || copied);
  function close() {
    if (!canClose) return;
    setPendingWork(key, false);
    onProtectionChange(false);
    onClose();
  }
  const draftMessage =
    draftStatus === 'saving'
      ? '正在保存草稿…'
      : draftStatus === 'stored'
        ? '草稿已保存在此设备，可在笔记本的“草稿”中继续编辑。'
        : draftStatus === 'failed'
          ? '草稿未保存，请重试或复制文字。'
          : '想法仅保存在自己的笔记中。';
  if (presentation === 'composer') {
    const width = Math.min(440, viewport.width - 32);
    const height = Math.min(380, viewport.height - 32);
    const beside = anchor && viewport.width >= 900;
    const left =
      beside && anchor.x >= width + 28
        ? anchor.x - width - 16
        : beside && viewport.width - (anchor.x + anchor.width) >= width + 28
          ? anchor.x + anchor.width + 16
          : (viewport.width - width) / 2;
    const top = Math.max(
      16,
      Math.min(
        viewport.height - height - 16,
        beside ? anchor.y + anchor.height / 2 - height / 2 : (viewport.height - height) / 2,
      ),
    );
    return (
      <dialog
        ref={dialog}
        className="reader-thought-dialog"
        aria-label="写想法"
        style={{
          left: left + viewport.x,
          top: top + viewport.y,
          width,
          maxHeight: viewport.height - 32,
        }}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <form
          aria-label={isNew ? '新建笔记' : '编辑笔记'}
          className="reader-thought-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (form.note.trim()) void commit();
          }}
        >
          <header className="reader-thought-header">
            <h2>写想法</h2>
            <button type="button" aria-label="关闭想法" disabled={!canClose} onClick={close}>
              <X size={19} />
            </button>
          </header>
          <div className="reader-thought-input">
            <MessageCircle size={19} strokeWidth={1.6} aria-hidden="true" />
            <textarea
              id={`note-${draftId}`}
              aria-label="想法"
              autoFocus
              placeholder="写下这一刻的想法..."
              value={form.note}
              maxLength={1_048_576}
              disabled={saving}
              onChange={(event) => change({ note: event.target.value })}
            />
          </div>
          <p role="status" className="sr-only">
            {draftMessage}
          </p>
          {error && <Notice tone="error">{error}</Notice>}
          {error && (
            <div className="reader-thought-recovery">
              <a
                href="/downloads"
                target="_blank"
                rel="noopener"
                className="inline-flex min-h-11 items-center text-accent"
              >
                管理下载（新页面）
              </a>
              <button
                type="button"
                onClick={() =>
                  void navigator.clipboard
                    .writeText([value.quoteExact, form.note].filter(Boolean).join('\n\n'))
                    .then(
                      () => setCopied(true),
                      (error) => setError(errorMessage(error)),
                    )
                }
              >
                {copied ? '已复制' : '复制摘录与想法'}
              </button>
              {draftStatus === 'failed' && (
                <button type="button" disabled={saving} onClick={() => persist(form)}>
                  重试保存草稿
                </button>
              )}
            </div>
          )}
          <footer className="reader-thought-footer">
            <span className="reader-thought-private">
              <LockKeyhole size={14} />
              仅自己
            </span>
            <button
              type="submit"
              className="reader-thought-submit"
              aria-label="保存笔记"
              disabled={saving || !form.note.trim()}
            >
              {saving ? '保存中…' : '发表'}
            </button>
          </footer>
        </form>
      </dialog>
    );
  }
  return (
    <form
      aria-label={isNew ? '新建笔记' : '编辑笔记'}
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void commit();
      }}
    >
      <blockquote className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-shelf p-4 text-sm leading-7">
        {value.quoteExact}
      </blockquote>
      <AnnotationStylePicker
        kind={form.kind}
        color={form.color}
        disabled={saving}
        onChange={change}
      />
      <div>
        <label className="field-label" htmlFor={`note-${draftId}`}>
          想法
        </label>
        <textarea
          id={`note-${draftId}`}
          className="input min-h-36 w-full resize-y leading-7"
          placeholder="记下此刻的想法，也可以只保留划线"
          value={form.note}
          maxLength={1_048_576}
          disabled={saving}
          onChange={(event) => change({ note: event.target.value })}
        />
        <p role="status" className="mt-1 text-xs text-muted">
          {draftStatus === 'saving'
            ? '正在保存草稿…'
            : draftStatus === 'stored'
              ? '草稿已保存在此设备，可在笔记本的“草稿”中继续编辑。'
              : draftStatus === 'failed'
                ? '草稿未保存，请重试或复制文字。'
                : '想法仅保存在自己的笔记中。'}
        </p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {confirmDelete ? (
        <Notice>
          删除这条划线及想法？
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="danger"
              disabled={saving}
              onClick={() => void commit(true)}
            >
              确认删除笔记
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              onClick={() => setConfirmDelete(false)}
            >
              取消
            </Button>
          </div>
        </Notice>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving}>
            {saving ? '正在保存…' : '保存笔记'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={saving || draftStatus === 'saving' || (draftStatus === 'failed' && !copied)}
            onClick={() => {
              setPendingWork(key, false);
              onProtectionChange(false);
              onClose();
            }}
          >
            {copied && draftStatus === 'failed' ? '已复制，关闭' : '返回笔记'}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-2 text-sm text-accent"
          onClick={() =>
            void navigator.clipboard
              .writeText([value.quoteExact, form.note].filter(Boolean).join('\n\n'))
              .then(
                () => setCopied(true),
                (error) => setError(errorMessage(error)),
              )
          }
        >
          <Copy size={15} />
          {copied ? '已复制' : '复制摘录与想法'}
        </button>
        {!isNew && (
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-2 text-sm text-danger"
            disabled={saving}
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 size={15} />
            删除
          </button>
        )}
        {draftStatus === 'failed' && (
          <button
            type="button"
            className="min-h-11 text-sm text-accent"
            disabled={saving}
            onClick={() => persist(form)}
          >
            重试保存草稿
          </button>
        )}
        {error && (
          <a
            href="/downloads"
            target="_blank"
            rel="noopener"
            className="inline-flex min-h-11 items-center text-sm text-accent"
          >
            管理下载（新页面）
          </a>
        )}
      </div>
    </form>
  );
}
