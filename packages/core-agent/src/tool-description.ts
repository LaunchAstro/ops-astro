// SPDX-License-Identifier: AGPL-3.0-only

/** Writing hints describe the shared grammar; the command remains the authority. */
export function toolDescription(name: string): string {
  const operation = `The ${name} operation`;
  if (name !== 'task.create' && name !== 'task.update') return operation;
  return `${operation}\nAstro Markdown v1: paragraphs, headings 1 to 3, bold, italic, ++underline++, quotes, lists, links and inline code.\nDescription limit 50,000 characters, list depth 3; links use HTTPS, mailto or in-product paths; unsupported markup stays literal text.`;
}
