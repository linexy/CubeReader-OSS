export type OverlayDraw = (
  rects: DOMRectList,
  options: { color: string; writingMode: string },
) => SVGElement;
export interface FoliateOverlayer {
  element: SVGElement;
  add(
    key: string,
    range: Range,
    draw: OverlayDraw,
    options: { color: string; writingMode: string },
  ): void;
  remove(key: string): void;
  redraw(): void;
  hitTest(event: { x: number; y: number }): [string, Range] | [];
}
export interface FoliateSection {
  id: string;
  size: number;
  linear?: string;
  createDocument(): Promise<Document>;
  load(): Promise<string>;
  unload(): void;
}
export interface FoliateBook {
  sections: FoliateSection[];
  toc?: { label: string; href: string; subitems?: FoliateBook['toc'] }[];
  rendition?: { layout?: string };
  transformTarget: EventTarget;
  /** EPUB archive reads, never an HTTP fetch. Optional for non-EPUB adapters and test engines. */
  loadText?(href: string): Promise<string | null | undefined>;
  resources?: { navPath?: string };
  destroy(): void;
}
export interface FoliateView extends HTMLElement {
  book: FoliateBook;
  renderer: HTMLElement & {
    readonly page?: number;
    readonly pages?: number;
    readonly scrolled?: boolean;
    readonly atEnd?: boolean;
    readonly end?: number;
    readonly viewSize?: number;
    setStyles(styles: string): void;
    getContents(): { doc: Document; index: number; overlayer?: FoliateOverlayer }[];
    goTo(target: {
      index: number;
      anchor?: (doc: Document) => Range | Element | number;
      prepare?: (doc: Document) => boolean;
    }): Promise<void>;
  };
  open(book: FoliateBook): Promise<void>;
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  close(): void;
  next(): Promise<void>;
  prev(): Promise<void>;
  getCFI(index: number, range?: Range): string;
  getProgressOf(index: number, range: Range): { tocItem?: { href: string } | null };
  resolveNavigation(
    target: string,
  ): { index: number; anchor?: (doc: Document) => Range | Element | number } | undefined;
  goToFraction(fraction: number): Promise<void>;
  deselect(): void;
}
