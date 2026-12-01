function epubTypes(element: Element) {
  return (
    element.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ??
    element.getAttribute('epub:type') ??
    ''
  ).split(/\s+/);
}

/** Some EPUB 2 publishers use CSS on a span instead of a semantic sup element. */
function isCssSuperscript(link: Element) {
  const view = link.ownerDocument.defaultView;
  if (!view) return false;
  for (let element: Element | null = link; element; element = element.parentElement) {
    if (
      element !== link &&
      (!element.matches('span,small') ||
        element.children.length !== 1 ||
        element.textContent?.trim() !== link.textContent?.trim())
    )
      break;
    if (view.getComputedStyle(element).verticalAlign === 'super') return true;
  }
  return false;
}

/** Recognize explicit EPUB notes and compact legacy superscript references. */
export function isNoteReference(link: Element) {
  const types = epubTypes(link);
  if (
    types.includes('backlink') ||
    link.getAttribute('role')?.split(/\s+/).includes('doc-backlink')
  )
    return false;
  if (
    types.some((value) => ['noteref', 'biblioref', 'glossref'].includes(value)) ||
    (link.getAttribute('role') ?? '')
      .split(/\s+/)
      .some((value) => ['doc-noteref', 'doc-biblioref', 'doc-glossref'].includes(value))
  )
    return true;
  const href = link.getAttribute('href') ?? '';
  if (!href.includes('#') || /^[a-z][a-z\d+.-]*:/i.test(href)) return false;
  const label = link.textContent?.trim() ?? '';
  const compact = /^[\s\d０-９①-⑳一二三四五六七八九十百[\]［］()（）*†‡注]+$/u.test(label);
  return (
    compact &&
    label.length <= 12 &&
    Boolean(
      link.closest('sup') ||
      link.querySelector('sup') ||
      /#(?:footnote|fn|note|ftn)[-_\d]/i.test(href) ||
      // Marker styling neutralizes the publisher's superscript; retain recognition on clicks.
      link.hasAttribute('data-reader-noteref') ||
      isCssSuperscript(link),
    )
  );
}

/** Resolve legacy empty anchors to the same block used by the note popover. */
export function noteBody(element: Element) {
  return element.matches('a,span,sup,small') || !element.textContent?.trim()
    ? element.closest('p,li,aside,div')
    : element;
}

/** Hide presentation only; keep publisher nodes and CFIs available for note extraction. */
export function hideNoteBodies(doc: Document, targets: Iterable<Element> = []) {
  const bodies = new Set<Element>();
  for (const element of doc.querySelectorAll('[role], [epub\\:type], [*|type]')) {
    if (
      epubTypes(element).some((value) =>
        ['footnote', 'footnotes', 'endnote', 'endnotes', 'rearnote', 'rearnotes'].includes(value),
      ) ||
      (element.getAttribute('role') ?? '')
        .split(/\s+/)
        .some((value) => ['doc-footnote', 'doc-endnote', 'doc-endnotes'].includes(value))
    )
      bodies.add(element);
  }
  for (const target of targets) {
    const body = noteBody(target);
    if (
      body &&
      body !== doc.body &&
      body !== doc.documentElement &&
      !body.matches('[data-reader-noteref]') &&
      !body.querySelector('[data-reader-noteref]')
    )
      bodies.add(body);
  }
  for (const body of bodies) {
    body.setAttribute('data-reader-note', '');
    // Plain-text bubbles cannot preserve a diagram, formula, table, or media.
    // Those notes stay in the book and use ordinary, visible navigation.
    if (noteText(body)) body.setAttribute('data-reader-note-body', '');
  }
  // Hide note-only wrappers, including their heading and separator, without hiding mixed prose.
  for (const body of bodies) {
    let parent = body.parentElement;
    while (
      parent &&
      parent !== doc.body &&
      parent !== doc.documentElement &&
      [...parent.childNodes].every((node) => node.nodeType !== 3 || !node.textContent?.trim()) &&
      [...parent.children].every((child) =>
        child.matches(
          '[data-reader-note-body]:not([data-reader-note-revealed]), h1, h2, h3, h4, h5, h6, hr',
        ),
      )
    ) {
      parent.setAttribute('data-reader-note-body', '');
      parent = parent.parentElement;
    }
  }
}

export function installNoteMarkers(doc: Document, targets: Iterable<Element> = []) {
  for (const link of doc.querySelectorAll('a[href]')) {
    if (!isNoteReference(link)) continue;
    link.setAttribute('data-reader-noteref', '');
    link.setAttribute(
      'aria-label',
      `注释${link.textContent?.trim() ? ` ${link.textContent.trim()}` : ''}`,
    );
    link.setAttribute('aria-haspopup', 'dialog');
    // Neutralize wrappers that only exist to raise or lower the publisher's note number.
    for (
      let parent = link.parentElement;
      parent?.matches('sup,sub,span,small') &&
      parent.children.length === 1 &&
      parent.textContent?.trim() === link.textContent?.trim();
      parent = parent.parentElement
    ) {
      parent.setAttribute('data-reader-noteref-wrapper', '');
    }
  }
  hideNoteBodies(doc, targets);
  if (doc.head.querySelector('style[data-reader-note-markers]')) return;
  const style = doc.createElement('style');
  style.dataset.readerNoteMarkers = '';
  // Keep the publisher's text nodes and element order intact so saved CFIs remain valid.
  style.textContent = `
    [data-reader-note-body]:not([data-reader-note-revealed]) { display: none !important; }
    [data-reader-noteref-wrapper] {
      display: contents !important; font-size: inherit !important;
      font-family: inherit !important; line-height: inherit !important;
      vertical-align: baseline !important;
    }
    a[data-reader-noteref] {
      position: relative !important; display: inline-block !important;
      inset: auto !important; transform: none !important; float: none !important;
      width: 18px !important; height: 18px !important; margin: 0 2px !important;
      padding: 0 !important; border: 0 !important; border-radius: 50% !important;
      background: #a96a29 !important; color: transparent !important;
      font-size: 0 !important; line-height: 18px !important;
      text-indent: 0 !important; text-decoration: none !important;
      vertical-align: middle !important; cursor: pointer !important;
    }
    a[data-reader-noteref] * { opacity: 0 !important; font-size: 0 !important; }
    a[data-reader-noteref]::before { content: none !important; }
    a[data-reader-noteref]::after {
      content: '注' !important; position: absolute !important; inset: 0 !important;
      color: #fff !important; font: 12px/18px sans-serif !important;
      text-align: center !important; text-indent: 0 !important;
      letter-spacing: 0 !important;
    }
    a[data-reader-noteref]:focus-visible { outline: 2px solid #a96a29 !important; outline-offset: 3px !important; }
    a[data-reader-noteref]:active { opacity: .7 !important; }
  `;
  doc.head.append(style);
}

/** Unhide a navigated note without moving publisher nodes or rewriting saved CFIs. */
export function revealNoteTarget(target: Range | Element | number | null | undefined) {
  if (!target || typeof target === 'number') return false;
  const node = 'startContainer' in target ? target.startContainer : target;
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!element?.closest('[data-reader-note], [data-reader-note-body]')) return false;
  let changed = false;
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (current.matches('[data-reader-note], [data-reader-note-body]')) {
      changed ||= !current.hasAttribute('data-reader-note-revealed');
      current.setAttribute('data-reader-note-revealed', '');
    }
    if (current.hasAttribute('hidden')) {
      current.removeAttribute('hidden');
      changed = true;
    }
    const style = (current as HTMLElement | SVGElement).style;
    const computed = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (style && computed?.display === 'none') {
      style.setProperty('display', 'revert', 'important');
      changed = true;
    }
    if (style && ['hidden', 'collapse'].includes(computed?.visibility ?? '')) {
      style.setProperty('visibility', 'visible', 'important');
      changed = true;
    }
    if (current === current.ownerDocument.body) break;
  }
  return changed;
}

/** Note documents are untrusted. Only return text, never publisher HTML. */
export function noteText(target: Element) {
  const visualContent = 'img,picture,svg,math,table,video,audio,canvas,object,iframe,embed';
  if (target.matches(visualContent) || target.querySelector(visualContent)) return '';
  const clone = target.cloneNode(true) as Element;
  clone
    .querySelectorAll('script,style,noscript,iframe,object,svg,[role="doc-backlink"]')
    .forEach((node) => node.remove());
  for (const link of clone.querySelectorAll('a')) {
    const type =
      link.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? link.getAttribute('epub:type');
    if (
      type?.split(/\s+/).includes('backlink') ||
      /^[↩↵↑⇧]+$/u.test(link.textContent?.trim() ?? '')
    )
      link.remove();
  }
  for (const block of clone.querySelectorAll('p,div,li,br')) block.append('\n');
  return (clone.textContent ?? '')
    .replace(/[\t\r ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
