import React from 'react';

const SAFE_NAMED_COLORS = new Set([
  'red',
  'blue',
  'green',
  'orange',
  'purple',
  'black',
  'gray',
  'grey',
  'yellow',
  'amber',
  'emerald',
  'crimson',
  'navy',
  'teal',
  'indigo',
]);

export function isValidCssColor(color: string): boolean {
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return true;
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(trimmed)) {
    return true;
  }
  return SAFE_NAMED_COLORS.has(trimmed.toLowerCase());
}

export function stripColorTags(text: string): string {
  if (!text) return '';
  return text.replace(/<\/?span\b[^>]*>/gi, '');
}

export interface ColoredSegment {
  text: string;
  color?: string;
}

export function parseColorSegments(text: string): ColoredSegment[] {
  if (!text) return [];

  const spanRegex = /<span\s+style\s*=\s*["']([^"']*)["']\s*>([\s\S]*?)<\/span>/gi;
  const parts: ColoredSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = spanRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const plain = stripColorTags(text.slice(lastIndex, match.index));
      if (plain) parts.push({ text: plain });
    }

    const styleAttr = match[1];
    const innerText = stripColorTags(match[2]);
    const colorMatch = styleAttr.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
    const extractedColor = colorMatch?.[1]?.trim();

    if (innerText) {
      if (extractedColor && isValidCssColor(extractedColor)) {
        parts.push({ text: innerText, color: extractedColor });
      } else {
        parts.push({ text: innerText });
      }
    }

    lastIndex = spanRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    const tail = stripColorTags(text.slice(lastIndex));
    if (tail) parts.push({ text: tail });
  }

  if (parts.length === 0) {
    const cleaned = stripColorTags(text);
    return cleaned ? [{ text: cleaned }] : [];
  }

  return parts;
}

export function breakTextAfterSemicolon(text: string): string {
  if (!text) return '';
  return text.replace(/;[ \t]*(?:\r?\n)?[ \t]*(?=\S)/g, ';\n');
}

export function breakSegmentsAfterSemicolon(segments: ColoredSegment[]): ColoredSegment[] {
  const result: ColoredSegment[] = [];
  let pendingNewlineAfterSemicolon = false;

  for (const seg of segments) {
    let text = seg.text;

    if (pendingNewlineAfterSemicolon) {
      const trimmedStart = text.replace(/^[ \t]*(?:\r?\n)?[ \t]*/, '');
      if (!trimmedStart) {
        continue;
      }
      text = `\n${trimmedStart}`;
      pendingNewlineAfterSemicolon = false;
    }

    text = breakTextAfterSemicolon(text);

    if (/;[ \t]*$/.test(text)) {
      text = text.replace(/;[ \t]*$/, ';');
      pendingNewlineAfterSemicolon = true;
    }

    if (text) {
      result.push(seg.color ? { text, color: seg.color } : { text });
    }
  }

  return result;
}

export function ColoredText({
  text,
  className,
  breakAfterSemicolon = false,
}: {
  text: string;
  className?: string;
  breakAfterSemicolon?: boolean;
}) {
  if (!text) return null;

  const parsed = parseColorSegments(text);
  const segments = breakAfterSemicolon ? breakSegmentsAfterSemicolon(parsed) : parsed;
  if (segments.length === 0) {
    const clean = stripColorTags(text);
    return <span className={className}>{breakAfterSemicolon ? breakTextAfterSemicolon(clean) : clean}</span>;
  }

  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.color ? (
          <span key={`ct-${idx}`} style={{ color: seg.color }}>
            {seg.text}
          </span>
        ) : (
          <React.Fragment key={`ct-${idx}`}>{seg.text}</React.Fragment>
        )
      )}
    </span>
  );
}
