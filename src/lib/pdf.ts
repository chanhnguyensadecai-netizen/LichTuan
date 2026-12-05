import { jsPDF } from 'jspdf';
import { format, isSameDay, parseISO, startOfToday } from 'date-fns';
import { vi } from 'date-fns/locale';
import { Schedule } from '../types';
import { ColoredSegment, breakSegmentsAfterSemicolon, breakTextAfterSemicolon, parseColorSegments } from './textColor';

interface ExportWeeklyPdfOptions {
  weekDays: Date[];
  schedules: Schedule[];
  orgName?: string;
}

interface TextRun {
  text: string;
  color: string;
}

type WrappedLine = TextRun[];

interface MeasuredRow {
  schedule: Schedule;
  titleLines: WrappedLine[];
  timeLocLines: WrappedLine[];
  hostLines: WrappedLine[];
  partLines: WrappedLine[];
  noteLines: WrappedLine[];
  height: number;
  isToday: boolean;
}

interface DayBlock {
  dayName: string;
  dateStr: string;
  isToday: boolean;
  rows: MeasuredRow[];
}

// A4 Landscape: 297mm x 210mm, with 10mm margins => 277mm x 190mm printable area
const LOGICAL_WIDTH = 1108;
const LOGICAL_HEIGHT = 760;
const SCALE = 2;

// 6 columns: THỨ NGÀY THÁNG | NỘI DUNG | THỜI GIAN ĐỊA ĐIỂM | THƯỜNG TRỰC ĐẢNG UỶ | THÀNH PHẦN | GHI CHÚ
const COL_WIDTHS = [105, 315, 185, 195, 178, 130]; // Total = 1108
const COL_HEADERS = [
  'THỨ, NGÀY, THÁNG',
  'NỘI DUNG',
  'THỜI GIAN, ĐỊA ĐIỂM',
  'THƯỜNG TRỰC ĐẢNG UỶ',
  'THÀNH PHẦN',
  'GHI CHÚ',
];

const FONT_FAMILY = '"Inter", "Segoe UI", Roboto, Arial, sans-serif';
const CELL_PAD_X = 8;
const CELL_PAD_Y = 7;
const LINE_HEIGHT = 16;
const EMPTY_ROW_HEIGHT = 38;
const PAGE_TOP_META_HEIGHT = 24;
const PAGE_BOTTOM_RESERVE = 24;

function capitalizeFirst(str: string): string {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function wrapSegments(
  ctx: CanvasRenderingContext2D,
  segments: ColoredSegment[],
  maxWidth: number,
  font: string,
  defaultColor = '#000000'
): WrappedLine[] {
  ctx.font = font;
  const lines: WrappedLine[] = [];
  let currentLine: WrappedLine = [];
  let currentWidth = 0;

  const pushLine = () => {
    lines.push(currentLine);
    currentLine = [];
    currentWidth = 0;
  };

  const appendRun = (text: string, color: string) => {
    if (!text) return;
    const last = currentLine[currentLine.length - 1];
    if (last && last.color === color) {
      last.text += text;
    } else {
      currentLine.push({ text, color });
    }
  };

  for (const seg of segments) {
    const color = seg.color || defaultColor;
    const rawParts = seg.text.split(/(\n)/);

    for (const part of rawParts) {
      if (part === '\n') {
        pushLine();
        continue;
      }
      if (!part) continue;

      const tokens = part.split(/(\s+)/);
      for (const token of tokens) {
        if (!token) continue;
        const isSpace = /^\s+$/.test(token);
        const tokenWidth = ctx.measureText(token).width;

        if (isSpace) {
          if (currentLine.length > 0 && currentWidth + tokenWidth <= maxWidth) {
            appendRun(token, color);
            currentWidth += tokenWidth;
          }
          continue;
        }

        if (currentWidth + tokenWidth <= maxWidth) {
          appendRun(token, color);
          currentWidth += tokenWidth;
        } else if (tokenWidth <= maxWidth) {
          if (currentLine.length > 0) {
            pushLine();
          }
          appendRun(token, color);
          currentWidth = tokenWidth;
        } else {
          for (const ch of token) {
            const chWidth = ctx.measureText(ch).width;
            if (currentWidth + chWidth > maxWidth && currentLine.length > 0) {
              pushLine();
            }
            appendRun(ch, color);
            currentWidth += chWidth;
          }
        }
      }
    }
  }

  if (currentLine.length > 0 || lines.length === 0) {
    lines.push(currentLine);
  }

  return lines;
}

function wrapBulletLines(
  ctx: CanvasRenderingContext2D,
  items: string[],
  maxWidth: number,
  font: string,
  defaultColor = '#000000'
): WrappedLine[] {
  const allLines: WrappedLine[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const textWithBullet = trimmed.startsWith('-') ? trimmed : `- ${trimmed}`;
    const wrapped = wrapSegments(ctx, [{ text: textWithBullet }], maxWidth, font, defaultColor);
    allLines.push(...wrapped);
  }
  return allLines;
}

function createCanvasPage(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = LOGICAL_WIDTH * SCALE;
  canvas.height = LOGICAL_HEIGHT * SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Không thể khởi tạo khung vẽ PDF.');
  }
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
  return { canvas, ctx };
}

function drawWrappedLines(
  ctx: CanvasRenderingContext2D,
  lines: WrappedLine[],
  startX: number,
  startY: number,
  font: string,
  lineHeight: number
) {
  ctx.font = font;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  lines.forEach((line, idx) => {
    let x = startX;
    const y = startY + idx * lineHeight;
    for (const run of line) {
      ctx.fillStyle = run.color;
      ctx.fillText(run.text, x, y);
      x += ctx.measureText(run.text).width;
    }
  });
}

function drawPageHeader(
  ctx: CanvasRenderingContext2D,
  orgName: string,
  weekDays: Date[]
): number {
  let y = PAGE_TOP_META_HEIGHT;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  ctx.fillStyle = '#374151';
  ctx.font = `700 11px ${FONT_FAMILY}`;
  ctx.fillText('ĐẢNG BỘ TỈNH ĐỒNG THÁP', LOGICAL_WIDTH / 2, y);
  y += 16;

  ctx.fillStyle = '#da251d';
  ctx.font = `700 13px ${FONT_FAMILY}`;
  ctx.fillText(orgName.toUpperCase(), LOGICAL_WIDTH / 2, y);
  y += 20;

  ctx.fillStyle = '#111827';
  ctx.font = `800 20px ${FONT_FAMILY}`;
  ctx.fillText('LỊCH CÔNG TÁC TUẦN', LOGICAL_WIDTH / 2, y);
  y += 26;

  ctx.fillStyle = '#4b5563';
  ctx.font = `500 11.5px ${FONT_FAMILY}`;
  const rangeText = `(TỪ NGÀY ${format(weekDays[0], 'dd/MM/yyyy')} ĐẾN NGÀY ${format(
    weekDays[6],
    'dd/MM/yyyy'
  )})`;
  ctx.fillText(rangeText, LOGICAL_WIDTH / 2, y);
  y += 20;

  return y;
}

function drawTableHeader(ctx: CanvasRenderingContext2D, startY: number): number {
  const headerFont = `700 11.5px ${FONT_FAMILY}`;
  ctx.font = headerFont;

  const wrappedHeaders = COL_HEADERS.map((title, colIdx) =>
    wrapSegments(ctx, [{ text: title }], COL_WIDTHS[colIdx] - CELL_PAD_X * 2, headerFont, '#000000')
  );
  const maxLines = Math.max(...wrappedHeaders.map((h) => h.length), 1);
  const headerHeight = Math.max(38, maxLines * 15 + CELL_PAD_Y * 2);

  let x = 0;
  for (let i = 0; i < COL_WIDTHS.length; i++) {
    const w = COL_WIDTHS[i];
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, startY, w, headerHeight);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, startY, w, headerHeight);

    const lines = wrappedHeaders[i];
    const totalTextH = lines.length * 15;
    let textY = startY + (headerHeight - totalTextH) / 2;

    ctx.fillStyle = '#000000';
    ctx.font = headerFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const line of lines) {
      const lineStr = line.map((r) => r.text).join('');
      ctx.fillText(lineStr, x + w / 2, textY);
      textY += 15;
    }

    x += w;
  }

  return startY + headerHeight;
}

function drawDayCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  dayName: string,
  dateStr: string,
  isToday: boolean,
  isEmptyDay = false
) {
  if (isToday) {
    ctx.fillStyle = '#fefce8';
    ctx.fillRect(x, y, width, height);
  }
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, width, height);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const blockH = 30;
  const textY = y + Math.max(4, (height - blockH) / 2);

  ctx.fillStyle = '#000000';
  ctx.font = isEmptyDay ? `italic 700 12px ${FONT_FAMILY}` : `700 12px ${FONT_FAMILY}`;
  ctx.fillText(capitalizeFirst(dayName), x + width / 2, textY);

  ctx.fillStyle = '#000000';
  ctx.font = isEmptyDay ? `italic 700 12px ${FONT_FAMILY}` : `700 12px ${FONT_FAMILY}`;
  ctx.fillText(dateStr, x + width / 2, textY + 16);
}

export async function exportWeeklyScheduleToPdf({
  weekDays,
  schedules,
  orgName,
}: ExportWeeklyPdfOptions): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    throw new Error('Trình duyệt không hỗ trợ xuất PDF.');
  }

  const bodyFont = `500 12px ${FONT_FAMILY}`;
  const today = startOfToday();

  const dayBlocks: DayBlock[] = weekDays.map((day) => {
    const daySchedules = schedules
      .filter((s) => {
        if (!s.date || s.status !== 'approved') return false;
        try {
          return isSameDay(parseISO(s.date), day);
        } catch {
          return false;
        }
      })
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));

    const dayName = format(day, 'EEEE', { locale: vi });
    const dateStr = format(day, 'd.M.yyyy');
    const isToday = isSameDay(day, today);

    const rows: MeasuredRow[] = daySchedules.map((s) => {
      const titleSegments: ColoredSegment[] = [
        { text: '- ' },
        ...breakSegmentsAfterSemicolon(parseColorSegments(s.title)),
      ];
      const titleLines = wrapSegments(
        measureCtx,
        titleSegments,
        COL_WIDTHS[1] - CELL_PAD_X * 2,
        bodyFont,
        '#000000'
      );

      const timeStr = (s.startTime || '').replace(':', 'h');
      const formattedLocation = breakTextAfterSemicolon(s.location || '');
      const timeLocText = formattedLocation ? `${timeStr}, ${formattedLocation}` : timeStr;
      const timeLocLines = wrapBulletLines(
        measureCtx,
        [timeLocText],
        COL_WIDTHS[2] - CELL_PAD_X * 2,
        bodyFont,
        '#000000'
      );

      const hostItems = (s.host || '')
        .split(/[,;\n]/)
        .map((h) => h.trim())
        .filter(Boolean);
      const hostLines = wrapBulletLines(
        measureCtx,
        hostItems,
        COL_WIDTHS[3] - CELL_PAD_X * 2,
        bodyFont,
        '#000000'
      );

      const partItems = (s.participants || '')
        .split(/[;\n]/)
        .map((p) => p.trim().replace(/^-\s*/, ''))
        .filter(Boolean);
      const partLines =
        partItems.length > 0
          ? wrapBulletLines(
              measureCtx,
              partItems,
              COL_WIDTHS[4] - CELL_PAD_X * 2,
              bodyFont,
              '#000000'
            )
          : [];

      const noteText = breakTextAfterSemicolon((s.notes || '').trim());
      const noteLines = noteText
        ? wrapSegments(
            measureCtx,
            [{ text: noteText }],
            COL_WIDTHS[5] - CELL_PAD_X * 2,
            bodyFont,
            '#000000'
          )
        : [];

      const maxLineCount = Math.max(
        titleLines.length,
        timeLocLines.length,
        hostLines.length,
        partLines.length,
        noteLines.length,
        1
      );
      const rowHeight = Math.max(32, maxLineCount * LINE_HEIGHT + CELL_PAD_Y * 2);

      return {
        schedule: s,
        titleLines,
        timeLocLines,
        hostLines,
        partLines,
        noteLines,
        height: rowHeight,
        isToday,
      };
    });

    return { dayName, dateStr, isToday, rows };
  });

  const pages: Array<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }> = [];
  const resolvedOrg = orgName || 'Đảng uỷ xã Tân Dương';

  let currentPage = createCanvasPage();
  pages.push(currentPage);

  let cursorY = drawPageHeader(currentPage.ctx, resolvedOrg, weekDays);
  cursorY = drawTableHeader(currentPage.ctx, cursorY);

  const maxTableY = LOGICAL_HEIGHT - PAGE_BOTTOM_RESERVE;

  const startNewPage = () => {
    currentPage = createCanvasPage();
    pages.push(currentPage);
    cursorY = PAGE_TOP_META_HEIGHT;
    cursorY = drawTableHeader(currentPage.ctx, cursorY);
  };

  for (const block of dayBlocks) {
    if (block.rows.length === 0) {
      if (cursorY + EMPTY_ROW_HEIGHT > maxTableY) {
        startNewPage();
      }
      const ctx = currentPage.ctx;
      drawDayCell(
        ctx,
        0,
        cursorY,
        COL_WIDTHS[0],
        EMPTY_ROW_HEIGHT,
        block.dayName,
        block.dateStr,
        block.isToday,
        true
      );

      const mergedX = COL_WIDTHS[0];
      const mergedW = LOGICAL_WIDTH - mergedX;
      if (block.isToday) {
        ctx.fillStyle = '#fefce8';
        ctx.fillRect(mergedX, cursorY, mergedW, EMPTY_ROW_HEIGHT);
      }
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(mergedX, cursorY, mergedW, EMPTY_ROW_HEIGHT);

      ctx.fillStyle = '#9ca3af';
      ctx.font = `italic 700 11.5px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('--- NGHỈ ---', mergedX + mergedW / 2, cursorY + EMPTY_ROW_HEIGHT / 2);

      cursorY += EMPTY_ROW_HEIGHT;
      continue;
    }

    let rowIdx = 0;
    while (rowIdx < block.rows.length) {
      const chunkRows: MeasuredRow[] = [];
      let chunkHeight = 0;

      while (rowIdx < block.rows.length) {
        const nextRow = block.rows[rowIdx];
        if (cursorY + chunkHeight + nextRow.height <= maxTableY) {
          chunkRows.push(nextRow);
          chunkHeight += nextRow.height;
          rowIdx++;
        } else {
          break;
        }
      }

      if (chunkRows.length === 0) {
        startNewPage();
        const forcedRow = block.rows[rowIdx];
        chunkRows.push(forcedRow);
        chunkHeight = forcedRow.height;
        rowIdx++;
      }

      const ctx = currentPage.ctx;
      const chunkStartY = cursorY;

      drawDayCell(
        ctx,
        0,
        chunkStartY,
        COL_WIDTHS[0],
        chunkHeight,
        block.dayName,
        block.dateStr,
        block.isToday
      );

      let rowY = chunkStartY;
      for (const r of chunkRows) {
        let colX = COL_WIDTHS[0];
        const cellLines = [
          r.titleLines,
          r.timeLocLines,
          r.hostLines,
          r.partLines,
          r.noteLines,
        ];

        for (let c = 0; c < 5; c++) {
          const w = COL_WIDTHS[c + 1];
          if (r.isToday) {
            ctx.fillStyle = '#fefce8';
            ctx.fillRect(colX, rowY, w, r.height);
          }
          ctx.strokeStyle = '#000000';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(colX, rowY, w, r.height);

          if (cellLines[c].length > 0) {
            drawWrappedLines(
              ctx,
              cellLines[c],
              colX + CELL_PAD_X,
              rowY + CELL_PAD_Y,
              bodyFont,
              LINE_HEIGHT
            );
          }

          colX += w;
        }

        rowY += r.height;
      }

      cursorY = chunkStartY + chunkHeight;
    }
  }

  const totalPages = pages.length;
  const generatedStamp = format(new Date(), 'HH:mm dd/MM/yy');
  pages.forEach((p, idx) => {
    p.ctx.fillStyle = '#6b7280';
    p.ctx.font = `500 9.5px ${FONT_FAMILY}`;
    p.ctx.textBaseline = 'top';

    p.ctx.textAlign = 'left';
    p.ctx.fillText(generatedStamp, 0, 2);

    p.ctx.textAlign = 'center';
    p.ctx.fillText('Lịch Công Tác Tuần', LOGICAL_WIDTH / 2, 2);

    p.ctx.textBaseline = 'bottom';
    p.ctx.textAlign = 'right';
    p.ctx.fillText(`${idx + 1}/${totalPages}`, LOGICAL_WIDTH, LOGICAL_HEIGHT - 2);
  });

  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  pages.forEach((p, idx) => {
    if (idx > 0) pdf.addPage();
    const imgData = p.canvas.toDataURL('image/png');
    pdf.addImage(imgData, 'PNG', 10, 10, 277, 190);
  });

  const weekNum = format(weekDays[0], 'ww');
  const dateRangeSlug = `${format(weekDays[0], 'ddMMyyyy')}_${format(weekDays[6], 'ddMMyyyy')}`;
  pdf.save(`Lich_cong_tac_tuan_${weekNum}_${dateRangeSlug}.pdf`);
}
