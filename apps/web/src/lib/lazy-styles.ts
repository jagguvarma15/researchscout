// Styles that arrive with code loaded on demand, put on the page by that code.
//
// A stylesheet imported the plain way from a lazily loaded module is not lazy at all: the
// build walks every import it can reach from a page, dynamic ones included, and writes the
// sheet into the HTML of each page that could ever load the module - which for anything
// the layout's script reaches is every page, for every reader. Importing the text instead
// (`sheet.css?inline`) keeps it inside the module's own chunk, and this hands it to the
// document when the module runs.
//
// Adopted, where the browser can: an adopted sheet belongs to the document rather than to
// its head, so the client router's swap of the head on a navigation leaves it alone. The
// fallback is a style element put back after each swap.

const adopted = new Set<string>();

/** Apply a stylesheet's text to the document, once per name. */
export function adoptStyles(name: string, css: string): void {
  if (adopted.has(name)) return;
  adopted.add(name);
  if (
    typeof CSSStyleSheet === 'function' &&
    'replaceSync' in CSSStyleSheet.prototype &&
    'adoptedStyleSheets' in document
  ) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return;
  }
  const put = (): void => {
    if (document.head.querySelector(`style[data-styles="${name}"]`)) return;
    const element = document.createElement('style');
    element.dataset.styles = name;
    element.textContent = css;
    document.head.append(element);
  };
  put();
  document.addEventListener('astro:after-swap', put);
}

/** Forget what was applied. For tests, which share one module. */
export function resetAdoptedStyles(): void {
  adopted.clear();
}
