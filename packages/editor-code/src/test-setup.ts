// jsdom does not lay out text, so CodeMirror's measuring needs these Range methods.
const emptyRects = (): DOMRectList => [] as unknown as DOMRectList;
if (!Range.prototype.getClientRects) Range.prototype.getClientRects = emptyRects;
if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}
