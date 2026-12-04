// index.html as the browser assembles it: each linked stylesheet under
// src/styles/ is inlined where its <link> stands, so layout tests can read the
// page's markup and its CSS as one document, the way they did when the CSS
// lived in a <style> block.
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

export async function readPageSource() {
  let html = await readFile(new URL('index.html', root), 'utf8');
  const links = [...html.matchAll(/<link rel="stylesheet" href="\.\/(src\/styles\/[\w-]+\.css)">/g)];
  for (const [tag, href] of links) {
    const css = await readFile(new URL(href, root), 'utf8');
    html = html.replace(tag, `<style>\n${css}</style>`);
  }
  return html;
}
