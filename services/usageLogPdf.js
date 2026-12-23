import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { taipeiUsageDay, usageDateToIso } from '../shared/usageDates.js';

/** Sample-aligned A4 geometry (points). */
const PAGE = { width: 595.32, height: 841.92 };
const MARGIN_X = 85;
const TABLE_RIGHT = 517.2;
/** Distance from page top (PDF points). */
const ASSET_BOX_TOP = 72;
const ASSET_BOX_BOTTOM = 171.9;
const TABLE_TOP = 172.5;
const COL = {
  seqLeft: 85,
  seqRight: 129.1,
  borrowRight: 205.2,
  returnRight: 271,
  purposeRight: 391.4,
  personRight: 517.2
};
const HEADER_ROW_H = 36;
const DATA_ROW_H = 50.2;
const ROWS_PER_PAGE = 11;
const FONT_SIZE = 12;
const LINE_HEIGHT = 16;
const BODY_TOP = PAGE.height - TABLE_TOP - HEADER_ROW_H;
const BODY_BOTTOM = BODY_TOP - ROWS_PER_PAGE * DATA_ROW_H;
const MAX_ROW_LINES = Math.floor((BODY_TOP - BODY_BOTTOM - DATA_ROW_H) / LINE_HEIGHT) + 2;
const LINE = rgb(0, 0, 0);
/** Sample header fill ≈ #FBE4D5 */
const HEADER_FILL = rgb(0.984, 0.894, 0.835);

const TITLE_PREF_KEY = 'hkp-borrower-title';

export function loadPreferredTitle() {
  try {
    return String(localStorage.getItem(TITLE_PREF_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function savePreferredTitle(title) {
  try {
    const value = String(title || '').trim();
    if (value) localStorage.setItem(TITLE_PREF_KEY, value);
  } catch {
    /* ignore */
  }
}

export function toRocDate(value) {
  if (!value) return '';
  const text = String(value).trim();
  const match = text.match(/^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/);
  if (match) return `${match[1].padStart(3, '0')}/${match[2].padStart(2, '0')}/${match[3].padStart(2, '0')}`;
  const date = value instanceof Date || typeof value === 'number' ? value : usageDateToIso(text);
  if (!Number.isFinite(new Date(date).getTime())) return text;
  const [year, month, day] = taipeiUsageDay(date).split('-');
  const rocYear = Number(year) - 1911;
  return `${String(rocYear).padStart(3, '0')}/${month}/${day}`;
}

export function rocYearRange(rocYear) {
  const year = Number(rocYear);
  if (!Number.isFinite(year) || year < 1) throw new Error('請選擇有效的民國年度');
  const start = new Date(year + 1911, 0, 1, 0, 0, 0, 0);
  const end = new Date(year + 1911, 11, 31, 23, 59, 59, 999);
  return { start, end, label: `${year}` };
}

function wrapByWidth(font, text, size, maxWidth) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [''];
  const lines = [];
  let current = '';
  for (const ch of raw) {
    const next = current + ch;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      current = next;
    } else {
      if (current) lines.push(current);
      current = ch;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function drawLine(page, startX, startY, endX, endY) {
  page.drawLine({ start: { x: startX, y: startY }, end: { x: endX, y: endY }, thickness: 0.8, color: LINE });
}

function drawRect(page, left, bottom, width, height, { fill = null, border = true } = {}) {
  page.drawRectangle({
    x: left,
    y: bottom,
    width,
    height,
    borderWidth: border ? 0.8 : 0,
    borderColor: border ? LINE : undefined,
    color: fill || undefined,
    borderOpacity: border ? 1 : 0
  });
}

function drawCentered(page, font, text, left, width, baseline, size = FONT_SIZE) {
  const textWidth = font.widthOfTextAtSize(text, size);
  page.drawText(text, {
    x: left + Math.max(0, (width - textWidth) / 2),
    y: baseline,
    size,
    font,
    color: LINE
  });
}

function drawLeft(page, font, text, left, baseline, size = FONT_SIZE) {
  page.drawText(String(text || ''), { x: left, y: baseline, size, font, color: LINE });
}

function personLabel(row) {
  const unit = String(row.borrowerDepartment || row.unit || '').trim();
  const title = String(row.borrowerTitle || row.title || '').trim();
  const name = String(row.borrowerName || row.name || '').trim();
  return [unit, title, name].filter(Boolean).join('/');
}

function drawAssetHeader(page, font, asset) {
  // Outer box matching sample: same width as table, sits above the peach header row.
  const boxBottom = PAGE.height - ASSET_BOX_BOTTOM;
  const boxHeight = ASSET_BOX_BOTTOM - ASSET_BOX_TOP;
  drawRect(page, COL.seqLeft, boxBottom, TABLE_RIGHT - COL.seqLeft, boxHeight, { border: true });

  const lines = [
    `財產名稱：${asset.name || ''}`,
    `購買日期：${toRocDate(asset.purchaseDate || asset.purchase_date || '')}`,
    `購置社團：${asset.department || asset.club || ''}`,
    `財產編號：${asset.propertyId || asset.property_id || ''}`
  ];
  // Baselines measured from sample (page-top y → pdf-lib y).
  const baselines = [88.9, 109.8, 130.7, 159.5];
  lines.forEach((line, lineIndex) => {
    drawLeft(page, font, line, MARGIN_X + 5.6, PAGE.height - baselines[lineIndex]);
  });
}

function drawTableHeader(page, font) {
  const top = PAGE.height - TABLE_TOP;
  const bottom = top - HEADER_ROW_H;
  // Peach header fill first, then black grid (matches sample Excel-style sheet).
  drawRect(page, COL.seqLeft, bottom, TABLE_RIGHT - COL.seqLeft, HEADER_ROW_H, {
    fill: HEADER_FILL,
    border: true
  });
  [COL.seqRight, COL.borrowRight, COL.returnRight, COL.purposeRight].forEach((columnX) => {
    drawLine(page, columnX, bottom, columnX, top);
  });
  drawCentered(page, font, '序', COL.seqLeft, COL.seqRight - COL.seqLeft, bottom + 12);
  drawCentered(page, font, '借用日期', COL.seqRight, COL.borrowRight - COL.seqRight, bottom + 12);
  drawCentered(page, font, '歸還日期', COL.borrowRight, COL.returnRight - COL.borrowRight, bottom + 12);
  drawCentered(page, font, '借用之實際', COL.returnRight, COL.purposeRight - COL.returnRight, bottom + 18);
  drawCentered(page, font, '用途', COL.returnRight, COL.purposeRight - COL.returnRight, bottom + 4);
  drawCentered(page, font, '借用人單位職稱/', COL.purposeRight, COL.personRight - COL.purposeRight, bottom + 18);
  drawCentered(page, font, '借用人姓名', COL.purposeRight, COL.personRight - COL.purposeRight, bottom + 4);
}

function drawRowGrid(page, top, height) {
  const bottom = top - height;
  drawRect(page, COL.seqLeft, bottom, TABLE_RIGHT - COL.seqLeft, height);
  [COL.seqRight, COL.borrowRight, COL.returnRight, COL.purposeRight].forEach((columnX) => {
    drawLine(page, columnX, bottom, columnX, top);
  });
}

function drawDataRow(page, font, row, top, height, seq, purposeLines, personLines) {
  drawRowGrid(page, top, height);
  const centerY = top - height / 2 - 5.1;
  drawCentered(page, font, seq, COL.seqLeft, COL.seqRight - COL.seqLeft, centerY);
  drawCentered(page, font, toRocDate(row.borrowedAt || row.checkedOutAt), COL.seqRight, COL.borrowRight - COL.seqRight, centerY);
  drawCentered(page, font, toRocDate(row.returnedAt), COL.borrowRight, COL.returnRight - COL.borrowRight, centerY);

  const firstLineY = top - (DATA_ROW_H - 28);
  purposeLines.forEach((line, lineIndex) => {
    drawLeft(page, font, line, COL.returnRight + 5, firstLineY - lineIndex * LINE_HEIGHT);
  });
  personLines.forEach((line, lineIndex) => {
    drawLeft(page, font, line, COL.purposeRight + 5, firstLineY - lineIndex * LINE_HEIGHT);
  });
}

function addLogbookPage(pdf, font, title, asset) {
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  if (title) drawCentered(page, font, title, MARGIN_X, TABLE_RIGHT - MARGIN_X, PAGE.height - 52, 16);
  if (asset) drawAssetHeader(page, font, asset);
  drawTableHeader(page, font);
  return page;
}

async function embedKaiFont(pdf, fontBytes) {
  if (fontBytes) {
    pdf.registerFontkit(fontkit);
    return pdf.embedFont(fontBytes, { subset: true });
  }
  return pdf.embedFont(StandardFonts.Helvetica);
}

/**
 * @param {object} options
 * @param {Array<{asset: object, rows: object[]}>} options.groups
 * @param {Uint8Array|ArrayBuffer} [options.fontBytes]
 * @param {string} [options.rocYear]
 * @param {string} [options.periodLabel]
 */
export async function buildUsageLogPdf({ groups, fontBytes, rocYear, periodLabel }) {
  const pdf = await PDFDocument.create();
  const font = await embedKaiFont(pdf, fontBytes ? new Uint8Array(fontBytes) : null);
  const list = Array.isArray(groups) ? groups.filter((group) => group?.asset && Array.isArray(group.rows)) : [];
  const title = periodLabel ? `${periodLabel} 器材使用紀錄` : '';

  if (!list.length) {
    const page = pdf.addPage([PAGE.width, PAGE.height]);
    drawLeft(page, font, `${title || `民國${rocYear || ''}年度器材使用紀錄`}（無符合資料）`, MARGIN_X, PAGE.height - 80);
  }

  for (const group of list) {
    let page = addLogbookPage(pdf, font, title, group.asset);
    let top = BODY_TOP;
    for (const [index, row] of group.rows.entries()) {
      const purpose = wrapByWidth(font, row.purpose, FONT_SIZE, COL.purposeRight - COL.returnRight - 10);
      const person = wrapByWidth(font, personLabel(row), FONT_SIZE, COL.personRight - COL.purposeRight - 10);
      const lines = Math.max(purpose.length, person.length);
      for (let offset = 0; offset < lines; offset += MAX_ROW_LINES) {
        const end = offset + MAX_ROW_LINES;
        const height = DATA_ROW_H + Math.max(0, Math.min(lines - offset, MAX_ROW_LINES) - 2) * LINE_HEIGHT;
        if (top - height < BODY_BOTTOM - 0.01) {
          page = addLogbookPage(pdf, font, title);
          top = BODY_TOP;
        }
        const seq = offset ? `${index + 1}續` : String(index + 1);
        drawDataRow(page, font, row, top, height, seq, purpose.slice(offset, end), person.slice(offset, end));
        top -= height;
      }
    }
    while (group.rows.length && top - DATA_ROW_H >= BODY_BOTTOM - 0.01) {
      drawRowGrid(page, top, DATA_ROW_H);
      top -= DATA_ROW_H;
    }
  }

  return pdf.save();
}

export async function fetchKaiFontBytes(baseUrl = '') {
  const url = `${String(baseUrl || '').replace(/\/$/, '')}/fonts/kaiu.ttf`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('找不到標楷體字型，請確認 public/fonts/kaiu.ttf');
  return new Uint8Array(await res.arrayBuffer());
}

export function downloadPdfBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const downloadLink = document.createElement('a');
  downloadLink.href = url;
  downloadLink.download = filename;
  downloadLink.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
