declare module '*vendor/foliate-js/view.js' {
  export function makeBook(file: File): Promise<import('./vendorTypes').FoliateBook>;
}
declare module '*vendor/foliate-js/overlayer.js' {
  export const Overlayer: {
    highlight: import('./vendorTypes').OverlayDraw;
    underline: import('./vendorTypes').OverlayDraw;
    squiggly: import('./vendorTypes').OverlayDraw;
  };
}
declare module '*vendor/foliate-js/epubcfi.js' {
  export function compare(a: string, b: string): number;
  export function collapse(cfi: string, toEnd?: boolean): string;
}
