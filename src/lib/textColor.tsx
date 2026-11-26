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

export function ColoredText({ text, className }: { text: string; className?: string }) {
  if (!text) return null;

  const spanRegex = /<span\s+style\s*=\s*["']([^"']*)["']\s*>([\s\S]*?)<\/span>/gi;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = spanRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(stripColorTags(text.slice(lastIndex, match.index)));
    }

    const styleAttr = match[1];
    const innerText = stripColorTags(match[2]);
    const colorMatch = styleAttr.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
    const extractedColor = colorMatch?.[1]?.trim();

    if (extractedColor && isValidCssColor(extractedColor)) {
      parts.push(
        <span key={`ct-${keyIdx++}`} style={{ color: extractedColor }}>
          {innerText}
        </span>
      );
    } else {
      parts.push(innerText);
    }

    lastIndex = spanRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(stripColorTags(text.slice(lastIndex)));
  }

  if (parts.length === 0) {
    return <span className={className}>{stripColorTags(text)}</span>;
  }

  return <span className={className}>{parts}</span>;
}
