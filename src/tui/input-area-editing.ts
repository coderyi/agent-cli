const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function previousCharacterIndex(value: string, cursorIndex: number): number {
  let previousIndex = 0;
  for (const segment of graphemeSegmenter.segment(value)) {
    if (segment.index >= cursorIndex) {
      break;
    }
    previousIndex = segment.index;
  }
  return previousIndex;
}

export function nextCharacterIndex(value: string, cursorIndex: number): number {
  for (const segment of graphemeSegmenter.segment(value)) {
    if (segment.index > cursorIndex) {
      return segment.index;
    }
  }
  return value.length;
}

export function characterAt(value: string, cursorIndex: number): string | undefined {
  if (cursorIndex >= value.length) {
    return undefined;
  }
  return value.slice(cursorIndex, nextCharacterIndex(value, cursorIndex));
}

export function textDisplayWidth(value: string): number {
  let width = 0;
  for (const { segment } of graphemeSegmenter.segment(value)) {
    width += graphemeDisplayWidth(segment);
  }
  return width;
}

export function indexAtDisplayColumn(value: string, targetColumn: number): number {
  let width = 0;
  for (const segment of graphemeSegmenter.segment(value)) {
    const nextWidth = width + graphemeDisplayWidth(segment.segment);
    if (nextWidth > targetColumn) {
      return segment.index;
    }
    width = nextWidth;
  }
  return value.length;
}

function graphemeDisplayWidth(grapheme: string): number {
  if (/\p{Extended_Pictographic}/u.test(grapheme)) {
    return 2;
  }

  let width = 0;
  for (const character of grapheme) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || isZeroWidth(character, codePoint)) {
      continue;
    }
    width += isFullWidth(codePoint) ? 2 : 1;
  }
  return width;
}

function isZeroWidth(character: string, codePoint: number): boolean {
  return codePoint === 0x200d
    || (codePoint >= 0xfe00 && codePoint <= 0xfe0f)
    || (codePoint >= 0xe0100 && codePoint <= 0xe01ef)
    || /\p{Mark}/u.test(character)
    || /\p{Control}/u.test(character);
}

function isFullWidth(codePoint: number): boolean {
  return codePoint >= 0x1100 && (
    codePoint <= 0x115f
    || codePoint === 0x2329
    || codePoint === 0x232a
    || (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f)
    || (codePoint >= 0xac00 && codePoint <= 0xd7a3)
    || (codePoint >= 0xf900 && codePoint <= 0xfaff)
    || (codePoint >= 0xfe10 && codePoint <= 0xfe19)
    || (codePoint >= 0xfe30 && codePoint <= 0xfe6f)
    || (codePoint >= 0xff00 && codePoint <= 0xff60)
    || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
    || (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}
