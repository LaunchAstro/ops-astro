// SPDX-License-Identifier: AGPL-3.0-only
import { allowedHref } from '../../../core-wire/src/index.ts';

const DROP = new Set([
  'SCRIPT',
  'STYLE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'IMG',
  'SVG',
  'MATH',
  'TEMPLATE',
  'META',
  'LINK',
  'BASE',
]);
const KEEP = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'BLOCKQUOTE',
  'UL',
  'OL',
  'LI',
  'BR',
  'STRONG',
  'EM',
  'U',
  'A',
]);

function wordLists(parent: Element | DocumentFragment): void {
  let run: { id: string; lists: Element[] } | undefined;
  // Snapshot because Word paragraphs are moved out of this live collection.
  // eslint-disable-next-line unicorn/no-useless-spread -- moving a paragraph must not skip its sibling.
  for (const child of [...parent.children]) {
    const info =
      child.tagName === 'P'
        ? /mso-list:\s*(l\d+)\s+level(\d+)\s+lfo\d+/iu.exec(child.getAttribute('style') ?? '')
        : null;
    if (info === null) {
      run = undefined;
      wordLists(child);
      continue;
    }
    const level = Number(info[2]);
    if (level < 1 || level > 3) throw new RangeError('Lists can nest up to three levels.');
    const marker = [...child.querySelectorAll('span')].find((span) =>
      /mso-list:\s*Ignore/iu.test(span.getAttribute('style') ?? ''),
    );
    const numbered = /^[\dA-Za-z]+[.)]/u.test(marker?.textContent?.trim() ?? '');
    marker?.remove();
    const tag = numbered ? 'OL' : 'UL';
    if (run === undefined || run.id !== info[1]) run = { id: info[1] ?? '', lists: [] };
    run.lists.length = Math.min(run.lists.length, level);
    if (run.lists[level - 1]?.tagName !== tag) run.lists.length = level - 1;
    while (run.lists.length < level) {
      const list = parent.ownerDocument.createElement(tag);
      const previous = run.lists.at(-1);
      if (previous === undefined) child.before(list);
      else {
        let item = previous.lastElementChild;
        if (item === null) {
          item = parent.ownerDocument.createElement('li');
          previous.append(item);
        }
        item.append(list);
      }
      run.lists.push(list);
    }
    const item = parent.ownerDocument.createElement('li');
    item.append(...child.childNodes);
    run.lists.at(-1)?.append(item);
    child.remove();
  }
}

function cleanNode(node: Node, target: Document, depth: number): Node[] {
  if (depth > 64) throw new RangeError('The pasted text is too deeply nested.');
  if (node.nodeType === 3) return [target.createTextNode(node.textContent ?? '')];
  if (node.nodeType !== 1) return [];
  const source = node as HTMLElement;
  if (DROP.has(source.tagName)) return [];
  const children = [...source.childNodes].flatMap((child) => cleanNode(child, target, depth + 1));
  let tag = source.tagName;
  if (/^H[1-6]$/u.test(tag)) {
    const ownLevel = Number(source.dataset['richTextLevel']);
    tag = `H${ownLevel >= 1 && ownLevel <= 3 ? ownLevel : Math.min(3, Number(tag.slice(1)))}`;
  }
  if (tag === 'B')
    tag =
      source.style.fontWeight === 'normal' || source.style.fontWeight === '400' ? 'SPAN' : 'STRONG';
  if (tag === 'I') tag = 'EM';
  if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') tag = 'P';
  if (tag === 'A' && !allowedHref(source.getAttribute('href') ?? '', 'team')) tag = 'SPAN';
  let result: Node[] = children;
  if (KEEP.has(tag)) {
    const clean = target.createElement(tag.toLowerCase());
    if (tag === 'A') clean.setAttribute('href', source.getAttribute('href') ?? '');
    if (tag === 'OL' && /^\d{1,9}$/u.test(source.getAttribute('start') ?? ''))
      clean.setAttribute('start', source.getAttribute('start') ?? '1');
    clean.append(...children);
    result = [clean];
  }
  const styles = source.style;
  const marks = [
    ...(tag !== 'STRONG' && (styles.fontWeight === 'bold' || Number(styles.fontWeight) >= 600)
      ? ['strong']
      : []),
    ...(tag !== 'EM' && styles.fontStyle === 'italic' ? ['em'] : []),
    ...(tag !== 'U' && /underline/u.test(styles.textDecoration + styles.textDecorationLine)
      ? ['u']
      : []),
  ];
  for (const mark of marks) {
    const wrapper = target.createElement(mark);
    wrapper.append(...result);
    result = [wrapper];
  }
  return result;
}

export function cleanPastedHTML(html: string): string {
  if (html.length > 5_000_000) throw new RangeError('The pasted text is too long.');
  // Template contents stay inert, including resources, until inserted. Only the
  // separately constructed allow-listed tree below ever reaches the editor.
  const template = document.createElement('template');
  template.innerHTML = html;
  const container = template.content;
  wordLists(container);
  const result = document.createElement('div');
  for (const node of container.childNodes) result.append(...cleanNode(node, document, 0));
  return result.innerHTML;
}
