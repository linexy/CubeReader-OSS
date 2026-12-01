/** Keep the page canvas and the real top-edge element in sync with browser chrome. */
export function setChromeColor(color: string, dark: boolean, paintBody = false) {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  document.documentElement.style.setProperty('--app-chrome', color);
  document.documentElement.style.backgroundColor = color;
  if (paintBody) document.body.style.backgroundColor = color;
  else {
    // Let the shelf body keep using the CSS theme variables. An inline color
    // here would become stale when WebKit changes prefers-color-scheme without
    // dispatching the media-query change event synchronously.
    document.body.style.removeProperty('background-color');
  }
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  // index.html keeps black-translucent stable so iOS exposes this themed canvas
  // behind the status bar. Theme changes only repaint it, never change the viewport mode.
}

export function restoreAppChrome() {
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  setChromeColor(dark ? '#000000' : '#ffffff', dark);
}
