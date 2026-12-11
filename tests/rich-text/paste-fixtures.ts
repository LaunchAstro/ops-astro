// SPDX-License-Identifier: AGPL-3.0-only
// Clipboard structures from published reproductions, with all prose replaced.
// https://github.com/ProseMirror/prosemirror/issues/459
// https://forum.obsidian.md/t/copy-pasting-from-google-docs-looses-formatting-and-wraps-text-in/105199/6
export const GOOGLE_DOCS =
  '<meta charset="utf-8"><b style="font-weight:normal" id="docs-internal-guid-123"><h2 style="color:red">Plan</h2><p><span style="font-family:Arial;font-weight:400">Normal </span><span style="font-weight:700;font-style:italic">bold italic</span><span style="text-decoration:underline"> underline</span></p><ul><li>First<ul><li>Nested</li></ul></li></ul><img src="https://example.com/photo.png"></b>';

// The mso-list levels/marker spans follow the actual Word clipboard attachment.
// https://dev.ckeditor.com/attachment/ticket/9456/pasted.txt
export const WORD =
  '<h1 style="font-family:Calibri">Plan</h1><p class="MsoNormal"><b>Bold</b> <i>italic</i></p><p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">1.<span>&nbsp;&nbsp;</span></span>First</p><p class="MsoListParagraphCxSpMiddle" style="mso-list:l0 level2 lfo1"><span style="mso-list:Ignore">a.<span>&nbsp;&nbsp;</span></span>Nested</p><p class="MsoListParagraphCxSpLast" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">2.<span>&nbsp;&nbsp;</span></span>Second</p>';
