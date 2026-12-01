# Local patches

- view.js makeBook: accept named EPUB ZIP files only. Remove the multi-format dispatch from this function so Vite does not bundle PDF.js, PDF worker assets, MOBI, comic-book or FB2 paths. CubeReader V1 explicitly excludes these formats. The full upstream files remain for provenance. ZIP loader and EPUB parser behavior are unchanged; ZIP workers stay disabled as upstream configures them. Regression: EPUB 2/3 opening under production CSP.

All content security, events, selection, search and application behavior live in the application adapter.
