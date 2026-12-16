#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Deterministic, zero-dependency Node.js SVG generator and verifier for SoftwareFactory
// documentation diagrams (#191). Produces opaque, high-contrast SVGs that render natively
// on GitHub Mobile (iOS/Android), mobile browsers, desktop github.com, and IDE previews.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');
export const DIAGRAM_OUTPUT_SUBDIR = 'docs/images/diagrams';

const FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', sans-serif";

const PALETTE = Object.freeze({
  canvasBg: '#f4f7fa',
  canvasStroke: '#cfdbe6',
  ink: '#183047',
  subInk: '#344e66',
  mutedInk: '#4c647c',
  arrow: '#4f667d',
  arrowDashed: '#607589',
  dangerArrow: '#b84a42',
  themes: Object.freeze({
    blue: Object.freeze({ fill: '#e1eaf7', header: '#d0e0f5', stroke: '#6e8eb0', text: '#183047' }),
    teal: Object.freeze({ fill: '#e2f1ea', header: '#cfe8dd', stroke: '#5c947c', text: '#183047' }),
    amber: Object.freeze({ fill: '#f5e8cb', header: '#eed9ad', stroke: '#b5893a', text: '#183047' }),
    warn: Object.freeze({ fill: '#fff0d9', header: '#fae2be', stroke: '#bf8a3d', text: '#183047' }),
    red: Object.freeze({ fill: '#fbeaea', header: '#f5d5d5', stroke: '#c46862', text: '#6e1c17' }),
    purple: Object.freeze({ fill: '#ece8f8', header: '#ddd6f3', stroke: '#8273b0', text: '#183047' }),
    white: Object.freeze({ fill: '#ffffff', header: '#eef3f8', stroke: '#8fa3b8', text: '#183047' }),
    band: Object.freeze({ fill: '#ffffff', header: '#e8eff6', stroke: '#9ab0c4', text: '#183047' })
  })
});

export function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function wrapText(text, maxPixelWidth, fontSize) {
  const normalized = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!normalized) return [];
  const avgCharPx = fontSize * 0.56;
  const maxChars = Math.max(12, Math.floor(maxPixelWidth / avgCharPx));
  const words = normalized.split(' ');
  const lines = [];
  let current = '';

  const pushChunkedWord = (word) => {
    if (word.length <= maxChars) {
      current = word;
      return;
    }
    let rest = word;
    while (rest.length > maxChars) {
      let splitIdx = -1;
      for (const sep of ['/', '+', '-', '.', '_', ':']) {
        const candidate = rest.lastIndexOf(sep, maxChars - 1);
        if (candidate > Math.floor(maxChars * 0.45)) {
          splitIdx = Math.max(splitIdx, candidate + 1);
        }
      }
      if (splitIdx <= 0) splitIdx = maxChars;
      lines.push(rest.slice(0, splitIdx));
      rest = rest.slice(splitIdx);
    }
    current = rest;
  };

  for (const word of words) {
    if (!current) {
      pushChunkedWord(word);
    } else if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = '';
      pushChunkedWord(word);
    }
  }
  if (current) lines.push(current);
  return lines;
}

export const RAW_MERMAID_FENCE_RE =
  /^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t][> \t]*)*(?:`{3,}|~{3,})[ \t]*mermaid(?:\b|\{|$)/im;
export const MIN_PHONE_VIEWPORT_PX = 375;
export const MIN_EFFECTIVE_MOBILE_CSS_PX = 8.0;

function svgDefs() {
  return [
    '<defs>',
    `  <marker id="arrow" markerWidth="9" markerHeight="9" refX="7.5" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0 0 L8.5 3 L0 6 Z" fill="${PALETTE.arrow}"/></marker>`,
    `  <marker id="arrow-rev" markerWidth="9" markerHeight="9" refX="1" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M8.5 0 L0 3 L8.5 6 Z" fill="${PALETTE.arrow}"/></marker>`,
    `  <marker id="arrow-dashed" markerWidth="9" markerHeight="9" refX="7.5" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0 0 L8.5 3 L0 6 Z" fill="${PALETTE.arrowDashed}"/></marker>`,
    `  <marker id="arrow-danger" markerWidth="9" markerHeight="9" refX="7.5" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0 0 L8.5 3 L0 6 Z" fill="${PALETTE.dangerArrow}"/></marker>`,
    `  <marker id="cross-danger" markerWidth="9" markerHeight="9" refX="5" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M1 1 L9 9 M9 1 L1 9" stroke="${PALETTE.dangerArrow}" stroke-width="2" fill="none"/></marker>`,
    '</defs>'
  ].join('\n');
}

function measureHeaderAndFooter({ width, title, subtitle, footer }) {
  const innerW = width - 36;
  const titleLines = wrapText(title, innerW, 18.5);
  const subtitleLines = subtitle ? wrapText(subtitle, innerW, 13.5) : [];
  const footerLines = footer ? wrapText(footer, innerW, 12.5) : [];
  const headerHeight =
    18 + titleLines.length * 22.5 + (subtitleLines.length > 0 ? 4 + subtitleLines.length * 17.5 : 0) + 12;
  const footerHeight = footerLines.length > 0 ? footerLines.length * 16.5 + 22 : 18;
  return { titleLines, subtitleLines, footerLines, headerHeight, footerHeight };
}

function wrapSvgDocument({ width, bodyBottomY, title, desc, subtitle, bodyElements, footer, meta }) {
  const { titleLines, subtitleLines, footerLines, footerHeight } =
    meta ?? measureHeaderAndFooter({ width, title, subtitle, footer });
  const height = Math.ceil(bodyBottomY + footerHeight);
  const headerElements = [
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="14" fill="${PALETTE.canvasBg}" stroke="${PALETTE.canvasStroke}" stroke-width="1"/>`
  ];
  let hy = 31;
  for (const line of titleLines) {
    headerElements.push(
      `<text x="${width / 2}" y="${hy}" text-anchor="middle" font-size="18.5" font-weight="700" fill="${PALETTE.ink}">${escapeXml(line)}</text>`
    );
    hy += 22.5;
  }
  if (subtitleLines.length > 0) {
    hy += 1;
    for (const line of subtitleLines) {
      headerElements.push(
        `<text x="${width / 2}" y="${hy}" text-anchor="middle" font-size="13.5" font-weight="400" fill="${PALETTE.subInk}">${escapeXml(line)}</text>`
      );
      hy += 17.5;
    }
  }
  const footerElements = [];
  if (footerLines.length > 0) {
    let fy = bodyBottomY + 20;
    for (const line of footerLines) {
      footerElements.push(
        `<text x="${width / 2}" y="${fy.toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="500" fill="${PALETTE.mutedInk}">${escapeXml(line)}</text>`
      );
      fy += 16.5;
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">${escapeXml(title)}</title>`,
    `<desc id="desc">${escapeXml(desc)}</desc>`,
    svgDefs(),
    `<g font-family="${FONT_FAMILY}">`,
    ...headerElements,
    ...bodyElements,
    ...footerElements,
    '</g>',
    '</svg>',
    ''
  ].join('\n');
}

function renderCard({ x, y, w, h, titleLines, detailLines, themeName = 'white', badge = null, dashed = false }) {
  const theme = PALETTE.themes[themeName] ?? PALETTE.themes.white;
  const out = [];
  const dashAttr = dashed ? ' stroke-dasharray="6 4"' : '';
  out.push(
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="10" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.5"${dashAttr}/>`
  );
  let textY = y + 23;
  if (badge) {
    const badgeW = Math.min(w - 20, badge.length * 8 + 18);
    out.push(
      `<rect x="${(x + 10).toFixed(1)}" y="${(y + 8).toFixed(1)}" width="${badgeW.toFixed(1)}" height="20" rx="10" fill="${theme.header}" stroke="${theme.stroke}" stroke-width="1"/>`,
      `<text x="${(x + 19).toFixed(1)}" y="${(y + 22.2).toFixed(1)}" font-size="12.5" font-weight="700" fill="${theme.text}">${escapeXml(badge)}</text>`
    );
    textY += 20;
  }
  for (const line of titleLines) {
    out.push(
      `<text x="${(x + w / 2).toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="middle" font-size="14.5" font-weight="700" fill="${theme.text}">${escapeXml(line)}</text>`
    );
    textY += 19;
  }
  if (detailLines.length > 0) {
    textY += 2;
    for (const line of detailLines) {
      out.push(
        `<text x="${(x + w / 2).toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="middle" font-size="13" font-weight="400" fill="${PALETTE.subInk}">${escapeXml(line)}</text>`
      );
      textY += 17.5;
    }
  }
  return out;
}

function measureCard(item, cardWidth) {
  const innerWidth = cardWidth - 22;
  const titleLines = wrapText(item.title, innerWidth, 14.5);
  const detailLines = item.detail ? wrapText(item.detail, innerWidth, 13) : [];
  const badgeExtra = item.badge ? 20 : 0;
  const detailHeight = detailLines.length > 0 ? 4 + detailLines.length * 17.5 : 0;
  const height = Math.max(54, 16 + badgeExtra + titleLines.length * 19 + detailHeight + 10);
  return { titleLines, detailLines, height };
}

function renderPillLabel({ cx, cy, text, maxW = 440, dashed = false, danger = false }) {
  const fontSize = 12.5;
  const lines = wrapText(text, maxW - 24, fontSize);
  const maxLen = Math.max(...lines.map((l) => l.length), 4);
  const pillW = Math.min(maxW, Math.max(96, Math.ceil(maxLen * 7.2) + 24));
  const pillH = lines.length * 16.5 + 10;
  const x = cx - pillW / 2;
  const y = cy - pillH / 2;
  const stroke = danger ? PALETTE.dangerArrow : dashed ? PALETTE.arrowDashed : '#8fa3b8';
  const fill = danger ? '#fbeaea' : '#ffffff';
  const ink = danger ? '#6e1c17' : PALETTE.ink;
  const out = [
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pillW}" height="${pillH}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>`
  ];
  let ty = y + 16.5;
  for (const line of lines) {
    out.push(
      `<text x="${cx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" font-size="${fontSize}" font-weight="600" fill="${ink}">${escapeXml(line)}</text>`
    );
    ty += 16.5;
  }
  return { elements: out, pillH };
}

export function renderLayeredDiagram(spec) {
  const hasLeftRail = Boolean(spec.leftRail);
  const rightRails = spec.rightRails ?? (spec.feedbackRail ? [spec.feedbackRail] : []);
  const leftReserve = hasLeftRail ? 38 : 0;
  const rightReserve = rightRails.length > 0 ? rightRails.length * 32 + 6 : 0;
  const width = 516 + (hasLeftRail ? 20 : 0) + rightRails.length * 22;
  const marginX = 16;
  const bandLeftX = marginX + leftReserve;
  const contentWidth = width - marginX * 2 - leftReserve - rightReserve;
  const meta = measureHeaderAndFooter({
    width,
    title: spec.title,
    subtitle: spec.subtitle,
    footer: spec.footer
  });
  const body = [];
  let cursorY = meta.headerHeight;
  const bandBounds = [];

  for (let bIdx = 0; bIdx < spec.bands.length; bIdx++) {
    const band = spec.bands[bIdx];
    const incomingBranches = bIdx > 0 ? spec.connectors?.[bIdx - 1]?.branches ?? null : null;
    const hasIncomingBranches = Array.isArray(incomingBranches) && incomingBranches.length > 0;
    const isContainer = Boolean(band.title);
    const padX = isContainer ? 12 : 0;
    const busIndent = hasIncomingBranches ? 30 : 0;
    const innerBandW = contentWidth - padX * 2 - busIndent;
    const hasDenseItem = band.items.some(
      (it) => (it.title?.length ?? 0) + (it.detail?.length ?? 0) > 76
    );
    // Keep ordered 'lr' flows and multi-branch outcome targets in 1 column so no sequential or branched edge is ever dropped
    const maxCols = band.rowFlow === 'lr' || hasIncomingBranches || hasDenseItem ? 1 : 2;
    const cols = Math.min(band.columns ?? maxCols, maxCols, band.items.length);
    const gapX = 10;
    const gapY = hasIncomingBranches ? 34 : band.rowFlow === 'lr' ? 22 : 10;
    const cardW = (innerBandW - gapX * (cols - 1)) / cols;

    const rows = [];
    for (let i = 0; i < band.items.length; i += cols) {
      const slice = band.items.slice(i, i + cols);
      const measured = slice.map((item) => ({ item, ...measureCard(item, cardW) }));
      const rowH = Math.max(...measured.map((m) => m.height));
      rows.push({ measured, rowH });
    }

    const headerLines = isContainer ? wrapText(band.title, contentWidth - 24, 14) : [];
    const headerBarH = isContainer ? headerLines.length * 18 + 12 : 0;
    const topBranchLabelLead = hasIncomingBranches ? 26 : 0;
    const headerH = (isContainer ? headerBarH + 10 : 0) + topBranchLabelLead;
    const padBottom = isContainer ? 12 : 0;
    const rowsTotalH = rows.reduce((acc, r) => acc + r.rowH, 0) + Math.max(0, rows.length - 1) * gapY;
    const bandH = headerH + rowsTotalH + padBottom;
    const bandStartY = cursorY;

    if (isContainer) {
      const bTheme = PALETTE.themes[band.theme ?? 'band'] ?? PALETTE.themes.band;
      body.push(
        `<rect x="${bandLeftX}" y="${bandStartY}" width="${contentWidth}" height="${bandH}" rx="12" fill="${bTheme.fill}" fill-opacity="0.48" stroke="${bTheme.stroke}" stroke-width="1.5"/>`,
        `<rect x="${bandLeftX}" y="${bandStartY}" width="${contentWidth}" height="${headerBarH}" rx="12" fill="${bTheme.header}" stroke="${bTheme.stroke}" stroke-width="1"/>`
      );
      let hty = bandStartY + 19.5;
      for (const hLine of headerLines) {
        body.push(
          `<text x="${bandLeftX + contentWidth / 2}" y="${hty.toFixed(1)}" text-anchor="middle" font-size="14" font-weight="700" fill="${PALETTE.ink}">${escapeXml(hLine)}</text>`
        );
        hty += 18;
      }
    }

    const busX = bandLeftX + padX + 10;
    const outcomeMidYs = [];
    let rowY = bandStartY + headerH;
    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const rowCount = row.measured.length;
      const rowTotalW = rowCount * cardW + (rowCount - 1) * gapX;
      const startX = bandLeftX + padX + busIndent + (innerBandW - rowTotalW) / 2;
      for (let c = 0; c < rowCount; c++) {
        const { item, titleLines, detailLines } = row.measured[c];
        const cardX = startX + c * (cardW + gapX);
        body.push(
          ...renderCard({
            x: cardX,
            y: rowY,
            w: cardW,
            h: row.rowH,
            titleLines,
            detailLines,
            themeName: item.theme ?? band.cardTheme ?? 'white',
            badge: item.badge ?? null,
            dashed: Boolean(item.dashed)
          })
        );
        if (hasIncomingBranches && c === 0) {
          const bSpec = incomingBranches[Math.min(rIdx, incomingBranches.length - 1)] ?? {};
          const midCardY = rowY + row.rowH / 2;
          outcomeMidYs.push(midCardY);
          const stroke = bSpec.danger ? PALETTE.dangerArrow : bSpec.dashed ? PALETTE.arrowDashed : PALETTE.arrow;
          const marker = bSpec.danger ? 'arrow-danger' : bSpec.dashed ? 'arrow-dashed' : 'arrow';
          const dash = bSpec.dashed ? ' stroke-dasharray="6 4"' : '';
          body.push(
            `<path d="M${busX.toFixed(1)} ${midCardY.toFixed(1)} H${(cardX - 3).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="2"${dash} marker-end="url(#${marker})"/>`
          );
          if (bSpec.label) {
            const condText = bSpec.danger ? `Reject: ${bSpec.label}` : `Route: ${bSpec.label}`;
            const pillW = Math.min(cardW, Math.max(124, Math.ceil(condText.length * 7.2) + 22));
            const pillY = rowY - 23;
            body.push(
              `<rect x="${cardX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${pillW}" height="20" rx="10" fill="${bSpec.danger ? '#fbeaea' : '#ffffff'}" stroke="${stroke}" stroke-width="1.1"/>`,
              `<text x="${(cardX + pillW / 2).toFixed(1)}" y="${(pillY + 14.2).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="${bSpec.danger ? '#6e1c17' : PALETTE.ink}">${escapeXml(condText)}</text>`
            );
          }
        }
      }
      if (band.rowFlow === 'lr' && cols === 1 && rIdx < rows.length - 1) {
        const cx = bandLeftX + padX + busIndent + innerBandW / 2;
        body.push(
          `<path d="M${cx.toFixed(1)} ${(rowY + row.rowH + 2).toFixed(1)} V${(rowY + row.rowH + gapY - 3).toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="2" marker-end="url(#arrow)"/>`
        );
      }
      rowY += row.rowH + gapY;
    }

    if (hasIncomingBranches && outcomeMidYs.length > 0) {
      const prevBottom = bandBounds[bIdx - 1].bottom;
      const lastMidY = outcomeMidYs[outcomeMidYs.length - 1];
      body.push(
        `<path d="M${busX.toFixed(1)} ${(prevBottom + 1).toFixed(1)} V${lastMidY.toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="2"/>`
      );
    }

    bandBounds.push({ top: bandStartY, bottom: bandStartY + bandH, midY: bandStartY + bandH / 2 });
    cursorY = bandStartY + bandH;

    if (bIdx < spec.bands.length - 1) {
      const conn = spec.connectors?.[bIdx] ?? {};
      const centerX = bandLeftX + contentWidth / 2;
      if (conn.none) {
        cursorY += 14;
      } else if (conn.branches && conn.branches.length > 0) {
        // Individual condition-to-destination branches are drawn directly from busX into each outcome card in bIdx + 1
        cursorY += 16;
      } else {
        const hasLabel = Boolean(conn.label);
        const pillProbe = hasLabel
          ? renderPillLabel({
              cx: centerX,
              cy: cursorY + 26,
              text: conn.label,
              maxW: contentWidth - 16,
              dashed: Boolean(conn.dashed),
              danger: Boolean(conn.danger)
            })
          : null;
        const connH = hasLabel ? Math.max(46, pillProbe.pillH + 20) : 26;
        const y1 = cursorY + (conn.bidirectional ? 6 : 2);
        const y2 = cursorY + connH - 4;
        const stroke = conn.dashed ? PALETTE.arrowDashed : PALETTE.arrow;
        const markerEnd = conn.dashed ? 'arrow-dashed' : 'arrow';
        const markerStart = conn.bidirectional ? ' marker-start="url(#arrow-rev)"' : '';
        const dash = conn.dashed ? ' stroke-dasharray="6 4"' : '';
        body.push(
          `<path d="M${centerX.toFixed(1)} ${y1.toFixed(1)} V${y2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="2"${dash}${markerStart} marker-end="url(#${markerEnd})"/>`
        );
        if (hasLabel) {
          const centeredPill = renderPillLabel({
            cx: centerX,
            cy: cursorY + connH / 2,
            text: conn.label,
            maxW: contentWidth - 16,
            dashed: Boolean(conn.dashed),
            danger: Boolean(conn.danger)
          });
          body.push(...centeredPill.elements);
        }
        cursorY += connH;
      }
    }
  }

  if (hasLeftRail) {
    const { fromBand, toBand, label, dashed = false } = spec.leftRail;
    const src = bandBounds[fromBand];
    const dst = bandBounds[toBand];
    if (src && dst) {
      const xEdge = bandLeftX;
      const railX = 19;
      const stroke = dashed ? PALETTE.arrowDashed : PALETTE.arrow;
      const marker = dashed ? 'arrow-dashed' : 'arrow';
      const dash = dashed ? ' stroke-dasharray="6 4"' : '';
      body.push(
        `<path d="M${(xEdge - 2).toFixed(1)} ${src.midY.toFixed(1)} H${railX} V${dst.midY.toFixed(1)} H${(xEdge - 4).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="2"${dash} marker-end="url(#${marker})"/>`
      );
      if (label) {
        const midRailY = (src.midY + dst.midY) / 2;
        const spanH = Math.max(120, Math.abs(src.midY - dst.midY) - 24);
        const pillLen = Math.min(spanH, Math.max(130, label.length * 7.4 + 24));
        body.push(
          `<g transform="translate(${railX}, ${midRailY.toFixed(1)}) rotate(-90)">`,
          `<rect x="${(-pillLen / 2).toFixed(1)}" y="-11" width="${pillLen.toFixed(1)}" height="22" rx="11" fill="#ffffff" stroke="${stroke}" stroke-width="1.1"/>`,
          `<text x="0" y="4.2" text-anchor="middle" font-size="12.5" font-weight="600" fill="${PALETTE.ink}">${escapeXml(label)}</text>`,
          '</g>'
        );
      }
    }
  }

  for (let rrIdx = 0; rrIdx < rightRails.length; rrIdx++) {
    const { fromBand, toBand, label, dashed = true } = rightRails[rrIdx];
    const src = bandBounds[fromBand];
    const dst = bandBounds[toBand];
    if (src && dst) {
      const xEdge = bandLeftX + contentWidth;
      const railX = width - 19 - rrIdx * 30;
      const stroke = dashed ? PALETTE.arrowDashed : PALETTE.arrow;
      const marker = dashed ? 'arrow-dashed' : 'arrow';
      const dash = dashed ? ' stroke-dasharray="6 4"' : '';
      body.push(
        `<path d="M${xEdge.toFixed(1)} ${src.midY.toFixed(1)} H${railX} V${dst.midY.toFixed(1)} H${(xEdge + 4).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="2"${dash} marker-end="url(#${marker})"/>`
      );
      if (label) {
        const midRailY = (src.midY + dst.midY) / 2;
        const spanH = Math.max(120, Math.abs(src.midY - dst.midY) - 24);
        const pillLen = Math.min(spanH, Math.max(130, label.length * 7.4 + 24));
        body.push(
          `<g transform="translate(${railX}, ${midRailY.toFixed(1)}) rotate(-90)">`,
          `<rect x="${(-pillLen / 2).toFixed(1)}" y="-11" width="${pillLen.toFixed(1)}" height="22" rx="11" fill="#ffffff" stroke="${stroke}" stroke-width="1.1"/>`,
          `<text x="0" y="4.2" text-anchor="middle" font-size="12.5" font-weight="600" fill="${PALETTE.ink}">${escapeXml(label)}</text>`,
          '</g>'
        );
      }
    }
  }

  if (spec.notes && spec.notes.length > 0) {
    cursorY += 12;
    for (const note of spec.notes) {
      const noteLines = wrapText(note.text, contentWidth - 24, 13);
      const noteH = noteLines.length * 17.5 + 16;
      const nTheme = PALETTE.themes[note.theme ?? 'warn'] ?? PALETTE.themes.warn;
      body.push(
        `<rect x="${bandLeftX}" y="${cursorY}" width="${contentWidth}" height="${noteH}" rx="9" fill="${nTheme.fill}" stroke="${nTheme.stroke}" stroke-width="1.3" stroke-dasharray="5 3"/>`
      );
      let ny = cursorY + 21;
      for (const line of noteLines) {
        body.push(
          `<text x="${bandLeftX + contentWidth / 2}" y="${ny.toFixed(1)}" text-anchor="middle" font-size="13" font-weight="600" fill="${nTheme.text}">${escapeXml(line)}</text>`
        );
        ny += 17.5;
      }
      cursorY += noteH + 10;
    }
  }

  return wrapSvgDocument({
    width,
    bodyBottomY: cursorY,
    title: spec.title,
    desc: spec.desc,
    subtitle: spec.subtitle,
    bodyElements: body,
    footer: spec.footer,
    meta
  });
}

export function renderGateCascadeDiagram(spec) {
  const width = 516;
  const marginX = 16;
  const fullW = width - marginX * 2;
  const spineX = marginX + 20;
  const denyX = marginX + 42;
  const denyW = fullW - 42;
  const meta = measureHeaderAndFooter({
    width,
    title: spec.title,
    subtitle: spec.subtitle,
    footer: spec.footer
  });
  const body = [];
  let cursorY = meta.headerHeight;

  const entryM = measureCard(spec.entry, fullW);
  body.push(
    ...renderCard({
      x: marginX,
      y: cursorY,
      w: fullW,
      h: entryM.height,
      titleLines: entryM.titleLines,
      detailLines: entryM.detailLines,
      themeName: spec.entry.theme ?? 'blue'
    }),
    `<path d="M${(marginX + fullW / 2).toFixed(1)} ${(cursorY + entryM.height + 2).toFixed(1)} V${(cursorY + entryM.height + 24).toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="2" marker-end="url(#arrow)"/>`
  );
  cursorY += entryM.height + 28;

  for (const gate of spec.gates) {
    const gateM = measureCard({ title: gate.check, detail: gate.detail, badge: gate.badge }, fullW);
    body.push(
      ...renderCard({
        x: marginX,
        y: cursorY,
        w: fullW,
        h: gateM.height,
        titleLines: gateM.titleLines,
        detailLines: gateM.detailLines,
        themeName: 'white',
        badge: gate.badge ?? 'GATE'
      })
    );
    const gateBottomY = cursorY + gateM.height;

    const denyM = measureCard(
      { title: gate.denyCode, detail: gate.denyWhen, badge: 'REJECT (FAIL-CLOSED)' },
      denyW
    );
    const denyTopY = gateBottomY + 10;
    const denyMidY = denyTopY + denyM.height / 2;

    body.push(
      `<path d="M${(denyX - 14).toFixed(1)} ${gateBottomY.toFixed(1)} V${denyMidY.toFixed(1)} H${(denyX - 3).toFixed(1)}" fill="none" stroke="${PALETTE.dangerArrow}" stroke-width="2" marker-end="url(#arrow-danger)"/>`,
      ...renderCard({
        x: denyX,
        y: denyTopY,
        w: denyW,
        h: denyM.height,
        titleLines: denyM.titleLines,
        detailLines: denyM.detailLines,
        themeName: 'red',
        badge: 'REJECT (FAIL-CLOSED)'
      })
    );

    const passEndY = denyTopY + denyM.height + 34;
    const passPillW = Math.min(260, gate.passLabel.length * 7.6 + 22);
    body.push(
      `<path d="M${spineX} ${(gateBottomY + 2).toFixed(1)} V${(passEndY - 3).toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="2.2" marker-end="url(#arrow)"/>`,
      `<rect x="${spineX + 10}" y="${(denyTopY + denyM.height + 7).toFixed(1)}" width="${passPillW.toFixed(1)}" height="21" rx="10.5" fill="#e2f1ea" stroke="#5c947c" stroke-width="1.1"/>`,
      `<text x="${spineX + 21}" y="${(denyTopY + denyM.height + 21.5).toFixed(1)}" font-size="12.5" font-weight="700" fill="${PALETTE.ink}">Pass: ${escapeXml(gate.passLabel)}</text>`
    );

    cursorY = passEndY;
  }

  const outM = measureCard(spec.terminal, fullW);
  body.push(
    ...renderCard({
      x: marginX,
      y: cursorY,
      w: fullW,
      h: outM.height,
      titleLines: outM.titleLines,
      detailLines: outM.detailLines,
      themeName: spec.terminal.theme ?? 'teal'
    })
  );
  cursorY += outM.height;

  return wrapSvgDocument({
    width,
    bodyBottomY: cursorY,
    title: spec.title,
    desc: spec.desc,
    subtitle: spec.subtitle,
    bodyElements: body,
    footer: spec.footer,
    meta
  });
}

export function renderStateMachineDiagram(spec) {
  const width = 540;
  const spineX = 76;
  const spineW = width - spineX - 16;
  const spineCenterX = spineX + spineW / 2;
  const meta = measureHeaderAndFooter({
    width,
    title: spec.title,
    subtitle: spec.subtitle,
    footer: spec.footer
  });
  const body = [];
  let cursorY = meta.headerHeight;

  const startLines = wrapText(spec.startLabel, spineW - 36, 13);
  body.push(`<circle cx="${spineX + 14}" cy="${cursorY + 12}" r="9" fill="${PALETTE.ink}"/>`);
  let sty = cursorY + 16.5;
  for (const sLine of startLines) {
    body.push(
      `<text x="${spineX + 32}" y="${sty.toFixed(1)}" font-size="13" font-weight="700" fill="${PALETTE.ink}">${escapeXml(sLine)}</text>`
    );
    sty += 17;
  }
  cursorY = Math.max(cursorY + 26, sty + 2);
  body.push(
    `<path d="M${spineCenterX.toFixed(1)} ${cursorY.toFixed(1)} V${(cursorY + 20).toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="2" marker-end="url(#arrow)"/>`
  );
  cursorY += 24;

  const stateCenters = new Map();
  const progX = spineX + 18;
  const haltTapX = spineX + 34;

  for (let i = 0; i < spec.states.length; i++) {
    const st = spec.states[i];
    const stM = measureCard({ title: st.name, detail: st.entry, badge: `STATE ${i + 1}` }, spineW);
    body.push(
      ...renderCard({
        x: spineX,
        y: cursorY,
        w: spineW,
        h: stM.height,
        titleLines: stM.titleLines,
        detailLines: stM.detailLines,
        themeName: st.theme ?? 'white',
        badge: `STATE ${i + 1}`
      })
    );
    const stateBottomY = cursorY + stM.height;
    stateCenters.set(st.id, { y: cursorY + stM.height / 2, top: cursorY, bottom: stateBottomY });
    let blockBottomY = stateBottomY;

    if (st.halt) {
      const isKill = st.halt.target.includes('KillSwitch');
      const haltX = spineX + 52;
      const haltW = spineW - 52;
      const haltLines = wrapText(`${st.halt.target} (Terminal Halt): ${st.halt.when}`, haltW - 22, 12.5);
      const haltH = haltLines.length * 16.5 + 14;
      const haltTopY = stateBottomY + 8;
      const haltTheme = isKill ? PALETTE.themes.red : PALETTE.themes.warn;
      body.push(
        `<path d="M${haltTapX.toFixed(1)} ${stateBottomY.toFixed(1)} V${(haltTopY + haltH / 2).toFixed(1)} H${(haltX - 3).toFixed(1)}" fill="none" stroke="${isKill ? PALETTE.dangerArrow : '#bf8a3d'}" stroke-width="1.8" stroke-dasharray="5 3" marker-end="url(#${isKill ? 'arrow-danger' : 'arrow-dashed'})"/>`,
        `<rect x="${haltX.toFixed(1)}" y="${haltTopY.toFixed(1)}" width="${haltW.toFixed(1)}" height="${haltH.toFixed(1)}" rx="8" fill="${haltTheme.fill}" stroke="${haltTheme.stroke}" stroke-width="1.3"/>`
      );
      let hty = haltTopY + 18;
      for (const hl of haltLines) {
        body.push(
          `<text x="${(haltX + haltW / 2).toFixed(1)}" y="${hty.toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="600" fill="${haltTheme.text}">${escapeXml(hl)}</text>`
        );
        hty += 16.5;
      }
      blockBottomY = haltTopY + haltH;
    }

    if (i < spec.states.length - 1) {
      const nextStateTopY = blockBottomY + 26;
      const arrowX = st.halt ? progX : spineCenterX;
      // Progression arrow leaves stateBottomY directly (bypassing any halt sink card) into nextStateTopY
      body.push(
        `<path d="M${arrowX.toFixed(1)} ${(stateBottomY + 2).toFixed(1)} V${(nextStateTopY - 3).toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="2" marker-end="url(#arrow)"/>`
      );
      cursorY = nextStateTopY;
    } else {
      const finalStateHasHalt = Boolean(st.halt);
      const endArrowX = finalStateHasHalt ? progX : spineCenterX;
      const endStartY = stateBottomY + 2;
      const endTargetY = blockBottomY + 22;
      body.push(
        `<path d="M${endArrowX.toFixed(1)} ${endStartY.toFixed(1)} V${endTargetY.toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="2" marker-end="url(#arrow)"/>`
      );
      cursorY = endTargetY + 10;
    }
  }

  for (let rIdx = 0; rIdx < (spec.repairLoops ?? []).length; rIdx++) {
    const loop = spec.repairLoops[rIdx];
    const fromPos = stateCenters.get(loop.from);
    const toPos = stateCenters.get(loop.to);
    if (fromPos && toPos) {
      const railX = 22 + rIdx * 28;
      const midY = (fromPos.y + toPos.y) / 2;
      const spanH = Math.max(120, Math.abs(fromPos.y - toPos.y) - 18);
      const pillLen = Math.min(spanH, Math.max(140, loop.label.length * 7.2 + 20));
      body.push(
        `<path d="M${spineX - 2} ${fromPos.y.toFixed(1)} H${railX} V${(toPos.y + rIdx * 12).toFixed(1)} H${spineX - 4}" fill="none" stroke="${PALETTE.arrowDashed}" stroke-width="1.8" stroke-dasharray="6 4" marker-end="url(#arrow-dashed)"/>`,
        `<g transform="translate(${railX}, ${midY.toFixed(1)}) rotate(-90)">`,
        `<rect x="${(-pillLen / 2).toFixed(1)}" y="-10.5" width="${pillLen.toFixed(1)}" height="21" rx="10.5" fill="#ffffff" stroke="${PALETTE.arrowDashed}" stroke-width="1.1"/>`,
        `<text x="0" y="4" text-anchor="middle" font-size="12" font-weight="600" fill="${PALETTE.ink}">${escapeXml(loop.label)}</text>`,
        '</g>'
      );
    }
  }

  const endLines = wrapText(spec.endLabel, spineW - 40, 13);
  body.push(
    `<circle cx="${spineX + 14}" cy="${cursorY + 4}" r="11" fill="none" stroke="${PALETTE.ink}" stroke-width="2"/>`,
    `<circle cx="${spineX + 14}" cy="${cursorY + 4}" r="5.5" fill="${PALETTE.ink}"/>`
  );
  let ety = cursorY + 8.5;
  for (const eLine of endLines) {
    body.push(
      `<text x="${spineX + 34}" y="${ety.toFixed(1)}" font-size="13" font-weight="700" fill="${PALETTE.ink}">${escapeXml(eLine)}</text>`
    );
    ety += 17;
  }
  cursorY = Math.max(cursorY + 18, ety + 4);

  return wrapSvgDocument({
    width,
    bodyBottomY: cursorY,
    title: spec.title,
    desc: spec.desc,
    subtitle: spec.subtitle,
    bodyElements: body,
    footer: spec.footer,
    meta
  });
}

export function renderSequenceDiagram(spec) {
  const width = 516;
  const marginX = 16;
  const contentWidth = width - marginX * 2;
  const meta = measureHeaderAndFooter({
    width,
    title: spec.title,
    subtitle: spec.subtitle,
    footer: spec.footer
  });
  const body = [];
  let cursorY = meta.headerHeight;

  const participantLabels = new Map();
  for (const p of spec.participants) {
    participantLabels.set(p.id, p.label);
  }

  // Mobile-legible 2-column Participants Roster at top
  const rosterPadX = 12;
  const rosterInnerW = contentWidth - rosterPadX * 2;
  const rosterCols = 2;
  const rosterGapX = 10;
  const rosterGapY = 8;
  const rosterCardW = (rosterInnerW - rosterGapX) / rosterCols;
  const rosterRows = [];
  for (let i = 0; i < spec.participants.length; i += rosterCols) {
    const slice = spec.participants.slice(i, i + rosterCols).map((p, idx) => {
      const prefix = p.actor ? 'Actor: ' : '';
      const lines = wrapText(`${i + idx + 1}. ${prefix}${p.label}`, rosterCardW - 18, 13);
      const h = Math.max(40, lines.length * 17 + 14);
      return { p, lines, h };
    });
    const rowH = Math.max(...slice.map((s) => s.h));
    rosterRows.push({ slice, rowH });
  }
  const rosterHeaderH = 30;
  const rosterBodyH =
    rosterRows.reduce((acc, r) => acc + r.rowH, 0) + Math.max(0, rosterRows.length - 1) * rosterGapY;
  const rosterTotalH = rosterHeaderH + 8 + rosterBodyH + 10;
  body.push(
    `<rect x="${marginX}" y="${cursorY}" width="${contentWidth}" height="${rosterTotalH}" rx="11" fill="#ffffff" fill-opacity="0.6" stroke="#9ab0c4" stroke-width="1.4"/>`,
    `<rect x="${marginX}" y="${cursorY}" width="${contentWidth}" height="${rosterHeaderH}" rx="11" fill="#d0e0f5" stroke="#6e8eb0" stroke-width="1"/>`,
    `<text x="${width / 2}" y="${cursorY + 20}" text-anchor="middle" font-size="13.5" font-weight="700" fill="${PALETTE.ink}">Sequence Participants (${spec.participants.length})</text>`
  );
  let rY = cursorY + rosterHeaderH + 8;
  for (const row of rosterRows) {
    const rowW = row.slice.length * rosterCardW + (row.slice.length - 1) * rosterGapX;
    const startX = marginX + rosterPadX + (rosterInnerW - rowW) / 2;
    for (let c = 0; c < row.slice.length; c++) {
      const { p, lines } = row.slice[c];
      const cx = startX + c * (rosterCardW + rosterGapX);
      const pTheme = p.actor ? PALETTE.themes.amber : PALETTE.themes.blue;
      body.push(
        `<rect x="${cx.toFixed(1)}" y="${rY.toFixed(1)}" width="${rosterCardW.toFixed(1)}" height="${row.rowH}" rx="8" fill="${pTheme.fill}" stroke="${pTheme.stroke}" stroke-width="1.3"/>`
      );
      const tBlockH = lines.length * 17;
      let ty = rY + (row.rowH - tBlockH) / 2 + 13;
      for (const line of lines) {
        body.push(
          `<text x="${(cx + rosterCardW / 2).toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="${PALETTE.ink}">${escapeXml(line)}</text>`
        );
        ty += 17;
      }
    }
    rY += row.rowH + rosterGapY;
  }
  cursorY += rosterTotalH + 14;

  let stepNum = 1;
  const stepElements = [];
  const spineBaseX = marginX + 18;
  const stepsTopY = cursorY;

  const emitSteps = (steps, indentDepth = 0) => {
    const stepLeftInset = indentDepth * 8;
    const stepRightEdge = width - marginX - indentDepth * 8;
    const numCx = spineBaseX + stepLeftInset;
    const cardX = numCx + 22;
    const cardW = stepRightEdge - cardX;

    for (const step of steps) {
      if (step.type === 'note') {
        const overNames = step.over.map((id) => participantLabels.get(id) ?? id).join(' <-> ');
        const headerLines = wrapText(`Note (${overNames})`, cardW - 22, 12.5);
        const bodyLines = wrapText(step.text, cardW - 22, 13);
        const noteH = 12 + headerLines.length * 16.5 + 4 + bodyLines.length * 17.5 + 10;
        stepElements.push(
          `<rect x="${cardX.toFixed(1)}" y="${cursorY.toFixed(1)}" width="${cardW.toFixed(1)}" height="${noteH.toFixed(1)}" rx="9" fill="#fff4db" stroke="#c8963e" stroke-width="1.4"/>`
        );
        let ty = cursorY + 19;
        for (const hl of headerLines) {
          stepElements.push(
            `<text x="${(cardX + 12).toFixed(1)}" y="${ty.toFixed(1)}" font-size="12.5" font-weight="700" fill="#7a4b12">${escapeXml(hl)}</text>`
          );
          ty += 16.5;
        }
        ty += 3;
        for (const bl of bodyLines) {
          stepElements.push(
            `<text x="${(cardX + 12).toFixed(1)}" y="${ty.toFixed(1)}" font-size="13" font-weight="500" fill="#5b3a08">${escapeXml(bl)}</text>`
          );
          ty += 17.5;
        }
        cursorY += noteH + 10;
      } else if (step.type === 'group') {
        const groupStartY = cursorY;
        const gx = marginX + indentDepth * 8;
        const gw = width - marginX * 2 - indentDepth * 16;
        const kindTag = (step.kind ?? 'alt').toUpperCase();
        const firstHeader = `[${kindTag}] ${step.branches[0]?.label ?? step.label ?? ''}`.trim();
        const gHeaderLines = wrapText(firstHeader, gw - 24, 13);
        const gHeaderH = gHeaderLines.length * 17 + 10;
        cursorY += gHeaderH + 8;

        const branchDividers = [];
        for (let b = 0; b < step.branches.length; b++) {
          const branch = step.branches[b];
          if (b > 0) {
            const divLabel = `[${branch.label ?? 'else'}]`;
            const divLines = wrapText(divLabel, gw - 24, 12.5);
            const divH = divLines.length * 16.5 + 8;
            branchDividers.push({ y: cursorY, lines: divLines, divH });
            cursorY += divH + 6;
          }
          emitSteps(branch.steps, indentDepth + 1);
        }

        const groupH = cursorY - groupStartY + 4;
        const frameElements = [
          `<rect x="${gx.toFixed(1)}" y="${groupStartY.toFixed(1)}" width="${gw.toFixed(1)}" height="${groupH.toFixed(1)}" rx="10" fill="#e8eff7" fill-opacity="0.4" stroke="#6c859e" stroke-width="1.5" stroke-dasharray="6 4"/>`,
          `<rect x="${gx.toFixed(1)}" y="${groupStartY.toFixed(1)}" width="${gw.toFixed(1)}" height="${gHeaderH.toFixed(1)}" rx="10" fill="#d0e0f5" stroke="#6c859e" stroke-width="1.1"/>`
        ];
        let ghy = groupStartY + 18;
        for (const ghl of gHeaderLines) {
          frameElements.push(
            `<text x="${(gx + 12).toFixed(1)}" y="${ghy.toFixed(1)}" font-size="13" font-weight="700" fill="${PALETTE.ink}">${escapeXml(ghl)}</text>`
          );
          ghy += 17;
        }
        for (const div of branchDividers) {
          frameElements.push(
            `<rect x="${(gx + 4).toFixed(1)}" y="${div.y.toFixed(1)}" width="${(gw - 8).toFixed(1)}" height="${div.divH.toFixed(1)}" rx="6" fill="#eef3f8" stroke="#6c859e" stroke-width="1" stroke-dasharray="4 3"/>`
          );
          let dty = div.y + 16.5;
          for (const dl of div.lines) {
            frameElements.push(
              `<text x="${(gx + 14).toFixed(1)}" y="${dty.toFixed(1)}" font-size="12.5" font-weight="700" fill="${PALETTE.ink}">${escapeXml(dl)}</text>`
            );
            dty += 16.5;
          }
        }
        stepElements.unshift(...frameElements);
        cursorY += 12;
      } else {
        const num = stepNum++;
        const fromLabel = participantLabels.get(step.from) ?? step.from;
        const toLabel = participantLabels.get(step.to) ?? step.to;
        const isSelf = step.from === step.to;
        const isReply = step.style === 'dashed';
        const isRejected = step.style === 'cross';

        const routeArrow = isSelf ? '(self-check)' : isRejected ? '-x->' : isReply ? '-->' : '->';
        const routeText = isSelf ? `${fromLabel} ${routeArrow}` : `${fromLabel} ${routeArrow} ${toLabel}`;
        // Reserve right-hand 44px in header strip on self-messages for non-overlapping self-loop icon
        const headerMaxW = isSelf ? cardW - 64 : cardW - 24;
        const routeLines = wrapText(routeText, headerMaxW, 13);
        const msgLines = wrapText(step.text, cardW - 24, 14);
        const routeStripH = Math.max(isSelf ? 28 : 24, routeLines.length * 17 + 8);
        const cardH = routeStripH + 6 + msgLines.length * 18.5 + 10;
        const cardFill = isRejected ? '#fbeaea' : '#ffffff';
        const cardHeaderFill = isRejected ? '#f5d5d5' : isReply ? '#eef3f8' : '#e4edf7';
        const cardStroke = isRejected ? PALETTE.dangerArrow : isReply ? PALETTE.arrowDashed : '#8fa3b8';
        const cardInk = isRejected ? '#6e1c17' : PALETTE.ink;

        const badgeCy = cursorY + routeStripH / 2 + 2;
        stepElements.push(
          `<circle cx="${numCx.toFixed(1)}" cy="${badgeCy.toFixed(1)}" r="12" fill="${isRejected ? PALETTE.dangerArrow : PALETTE.ink}"/>`,
          `<text x="${numCx.toFixed(1)}" y="${(badgeCy + 4.2).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="#ffffff">${num}</text>`,
          `<rect x="${cardX.toFixed(1)}" y="${cursorY.toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="9" fill="${cardFill}" stroke="${cardStroke}" stroke-width="1.4"/>`,
          `<rect x="${cardX.toFixed(1)}" y="${cursorY.toFixed(1)}" width="${cardW.toFixed(1)}" height="${routeStripH.toFixed(1)}" rx="9" fill="${cardHeaderFill}" stroke="${cardStroke}" stroke-width="1"/>`
        );

        if (isSelf) {
          const loopLeft = cardX + cardW - 38;
          const loopRight = cardX + cardW - 14;
          const loopTop = cursorY + 7;
          const loopBot = cursorY + routeStripH - 6;
          stepElements.push(
            `<path d="M${loopLeft.toFixed(1)} ${loopTop.toFixed(1)} H${loopRight.toFixed(1)} V${loopBot.toFixed(1)} H${(loopLeft + 3).toFixed(1)}" fill="none" stroke="${PALETTE.arrow}" stroke-width="1.8" marker-end="url(#arrow)"/>`
          );
        }

        let rty = cursorY + 17.5;
        for (const rl of routeLines) {
          stepElements.push(
            `<text x="${(cardX + 12).toFixed(1)}" y="${rty.toFixed(1)}" font-size="13" font-weight="700" fill="${cardInk}">${escapeXml(rl)}</text>`
          );
          rty += 17;
        }

        let mty = cursorY + routeStripH + 18;
        for (const ml of msgLines) {
          stepElements.push(
            `<text x="${(cardX + 12).toFixed(1)}" y="${mty.toFixed(1)}" font-size="14" font-weight="500" fill="${cardInk}">${escapeXml(ml)}</text>`
          );
          mty += 18.5;
        }

        cursorY += cardH + 10;
      }
    }
  };

  emitSteps(spec.steps);

  if (cursorY > stepsTopY + 24) {
    body.push(
      `<path d="M${spineBaseX.toFixed(1)} ${(stepsTopY + 8).toFixed(1)} V${(cursorY - 14).toFixed(1)}" fill="none" stroke="#9fb1c3" stroke-width="2" stroke-dasharray="5 4"/>`
    );
  }
  body.push(...stepElements);

  return wrapSvgDocument({
    width,
    bodyBottomY: cursorY,
    title: spec.title,
    desc: spec.desc,
    subtitle: spec.subtitle,
    bodyElements: body,
    footer: spec.footer,
    meta
  });
}

// ============================================================================
// Complete 32-diagram catalog across all 16 SoftwareFactory Markdown files
// ============================================================================
export const DOC_DIAGRAM_SPECS = Object.freeze([
  // 1. README.md #1
  {
    id: 'readme-architecture',
    sourceDoc: 'README.md',
    kind: 'layered',
    alt: 'SoftwareFactory v2 GitHub-orchestrated system architecture across GitHub control plane, Node 26 moat, workers, protected integration, and SHA-pinned consumers',
    spec: {
      title: 'SoftwareFactory v2 • GitHub-Orchestrated Engine',
      subtitle: 'Authoritative GitHub control plane, deterministic Node 26 moat, workers, Squash Merge Queue, and SHA-pinned consumers',
      desc: 'Five-layer architecture showing GitHub Issues and gh-aw v1.2.2+ flowing through the Node.js 26.13.1 deterministic control plane into Copilot Cloud Agent and target .NET 11 MAF execution, protected Squash Merge Queue integration, and M03-M05 consumers.',
      bands: [
        {
          title: '1. GitHub Control Plane (Authoritative Backlog & Events)',
          theme: 'blue',
          columns: 2,
          items: [
            { title: 'GitHub Issues & Trusted Events', detail: 'Authoritative backlog, deliveryId, protected main events', theme: 'white' },
            { title: 'github/gh-aw v1.2.2+ (.lock.yml)', detail: 'SHA-256 frontmatter/body lock verifier', theme: 'white' },
            { title: 'safe-outputs Privilege Separation', detail: 'Read-only agent sandbox -> threat scan -> staged write jobs', theme: 'white' },
            { title: 'refs/heads/work-queue (Git-Ref CAS)', detail: 'Ruleset-protected non-force Compare-and-Swap lease store', theme: 'teal' }
          ]
        },
        {
          title: '2. Deterministic Node.js 26.13.1 Control Plane (71 .mjs Modules, >=98% Line / >=95% Branch)',
          theme: 'teal',
          columns: 2,
          items: [
            { title: 'planner.mjs + coordinator.mjs', detail: 'Disjoint path lanes, acyclic DAG & bounded lease TTL', theme: 'white' },
            { title: 'billing-hardstop-smoke.mjs + cloud-agent-admission.mjs', detail: '#105 $0 overage hard-stops & verified non-estimated quota', theme: 'white' },
            { title: 'core.mjs + coverage-evidence.mjs + review-history.mjs', detail: 'Exact-head 98%/95% coverage, summary review & protected-squash.mjs', theme: 'white' },
            { title: 'anti-rogue-audit.mjs + optimistic-improver.mjs', detail: '9-link W3C traceparent circuit breaker & >=5-outcome Kaizen loop', theme: 'white' }
          ]
        },
        {
          title: '3. Worker & Inner Specialist Execution',
          theme: 'amber',
          columns: 2,
          items: [
            { title: 'GitHub Copilot Cloud Agent & Automations', detail: 'copilot-swe-agent[bot] (public/private) & private Cloud Automations', theme: 'white' },
            { title: '.NET 11.0.101 + Microsoft Agent Framework 1.28.0 GA', detail: 'Target M02 inner specialist handoff: Pregel supersteps + SHA-256 checkpoints', theme: 'white', dashed: true }
          ]
        },
        {
          title: '4. Protected Integration & Loopback Observability',
          theme: 'warn',
          columns: 3,
          items: [
            { title: 'Exact-Head CI & CodeQL', detail: 'validate.yml + dotnet-agents.yml + windows-aspire.yml + CodeQL', theme: 'white' },
            { title: 'Squash Merge Queue', detail: 'Default-Branch-Ruleset 28054442 + ALLGREEN atomic squash', theme: 'blue' },
            { title: 'Aspire 17.0.0 + Live Canvas', detail: 'Authenticated loopback OTLP + factory-board read-only Canvas', theme: 'white' }
          ]
        },
        {
          title: '5. Independently SHA-Pinned Consumers (Disabled at Rest, 1-Commit Rollback)',
          theme: 'teal',
          columns: 3,
          rowFlow: 'lr',
          items: [
            { title: 'M03 Consumer #1: Spellbook', detail: '#11 P0 • >=97%/90% • WebKit/iOS • 2-agent cap', theme: 'white' },
            { title: 'M04 Consumer #2: FamilyTree', detail: '#36 P1 • >=95%/90% • Genealogy data isolation', theme: 'white' },
            { title: 'M05 Consumer #3: FamilyHub', detail: '#12 P1 • Migration-freeze gate • Strict trunk', theme: 'white' }
          ]
        }
      ],
      connectors: [
        { label: 'Trusted events + bidirectional non-force Git-Ref CAS lease fencing', bidirectional: true },
        { label: '$0 overage admission + bounded lane dispatch (Target M02 inner handoff)' },
        { label: 'Ready-for-review PR -> exact-head 98%/95% CI, review & 9-link audit' },
        { label: 'Immutable dual 40-hex SHA pin (shadow: true, independent repository authority)', dashed: true }
      ],
      footer: 'All repository evaluators remain deterministic and fail-closed ($0 unapproved incremental spend).'
    }
  },

  // 2. README.md #2
  {
    id: 'readme-sequence',
    sourceDoc: 'README.md',
    kind: 'sequence',
    alt: 'Target unattended issue-to-Squash-Merge-Queue sequence diagram from trusted GitHub event through CAS lease, Copilot worker, exact-head CI, and atomic squash merge',
    spec: {
      title: 'Target Unattended Issue-to-Squash-Merge-Queue Sequence',
      subtitle: 'Outer gh-aw orchestration, non-force Git-Ref CAS lease, exact-head review, and ALLGREEN Squash Merge Queue',
      desc: 'Thirteen-step sequence diagram tracing an approved GitHub event through gh-aw lock verification, work-queue CAS lease claim, Copilot worker execution, exact-head CI and review, Squash Merge Queue verification, and post-merge traceparent receipt.',
      participants: [
        { id: 'GH', label: 'GitHub Issues / Events' },
        { id: 'AW', label: 'gh-aw Orchestrator (.lock.yml)' },
        { id: 'WQ', label: 'refs/heads/work-queue (CAS)' },
        { id: 'AD', label: 'Admission & Anti-Rogue Moat' },
        { id: 'WK', label: 'Native @copilot Worker' },
        { id: 'CI', label: 'Exact-Head CI + Review' },
        { id: 'MQ', label: 'Squash Merge Queue (ALLGREEN)' }
      ],
      steps: [
        { type: 'msg', from: 'GH', to: 'AW', text: 'Trusted event on protected main' },
        { type: 'msg', from: 'AW', to: 'AD', text: 'Verify .lock.yml SHA-256 + $0 billing hard-stops (#105)' },
        { type: 'msg', from: 'AD', to: 'WQ', text: 'Non-force CAS claim (disjoint ownedPaths + TTL <= 3600s)' },
        { type: 'msg', from: 'WQ', to: 'AD', style: 'dashed', text: 'Fenced lease generation granted' },
        { type: 'msg', from: 'AD', to: 'WK', text: 'Dispatch bounded @copilot lane with W3C traceparent' },
        { type: 'note', over: ['AD', 'WK'], text: 'Target M02 inner integration: .NET 11 MAF Pregel supersteps + SHA-256 JSON checkpoints (standalone synthetic CLI/AppHost today)' },
        { type: 'msg', from: 'WK', to: 'CI', text: 'Open ready-for-review PR (review_on_push: false)' },
        { type: 'msg', from: 'CI', to: 'AD', style: 'dashed', text: '>=98%/95% coverage + CodeQL + exact-head review clear' },
        { type: 'msg', from: 'AD', to: 'MQ', text: 'enqueuePullRequest(expectedHeadOid, jump: false)' },
        { type: 'msg', from: 'MQ', to: 'CI', text: 'Run merge_group (checks_requested) on exact queue SHA' },
        { type: 'msg', from: 'CI', to: 'MQ', style: 'dashed', text: 'All required checks green (ALLGREEN)' },
        { type: 'msg', from: 'MQ', to: 'GH', text: 'Atomic squash merge to protected main' },
        { type: 'msg', from: 'GH', to: 'AD', text: 'Verify healthy main + record 9-link traceparent receipt + release CAS lease' }
      ],
      footer: 'Node-to-MAF inner specialist handoff is target M02 integration; live M01 workers run native copilot-swe-agent[bot].'
    }
  },

  // 3. README.md #3
  {
    id: 'readme-dataflow',
    sourceDoc: 'README.md',
    kind: 'layered',
    alt: 'Trust-boundary data flow diagram showing untrusted and trusted inputs normalized fail-closed before pure deterministic evaluation and sanitized read-only outputs',
    spec: {
      title: 'Trust Boundaries, Sanitization & Receipt Data Flow',
      subtitle: 'Untrusted prose and candidate code never execute as instructions inside privileged evaluators',
      desc: 'Data flow from untrusted external inputs and trusted default-branch facts into a fail-closed normalization boundary, pure deterministic evaluators, and sanitized read-only shadow decisions, OTLP signals, and JSON receipts.',
      bands: [
        {
          title: '1A. Untrusted Inputs (Metadata IDs & SHAs Extracted Only — Never Executed as Instructions)',
          theme: 'warn',
          columns: 3,
          items: [
            { title: 'Issue / PR Prose & Comments', detail: 'Raw user text stripped at adapter boundary', theme: 'white' },
            { title: 'Candidate PR Branch Code', detail: 'Never checked out in privileged workflows', theme: 'white' },
            { title: 'Model / Agent Output', detail: 'Validated as untrusted plain JSON data only', theme: 'white' }
          ]
        },
        {
          title: '1B. Trusted Default-Branch & Authoritative API Inputs',
          theme: 'blue',
          columns: 3,
          items: [
            { title: 'Reviewed Policy & Config (main)', detail: 'policySource: trusted-default-branch', theme: 'white' },
            { title: 'Pinned .lock.yml & Package Locks', detail: 'SHA-256 verified workflow & dependency locks', theme: 'white' },
            { title: 'Verified Billing & Ruleset Facts', detail: '$0 overage meters & rulesets 28054442 / 16162572', theme: 'white' }
          ]
        },
        {
          title: '2. Fail-Closed Normalization Boundary',
          theme: 'amber',
          columns: 1,
          items: [
            {
              title: 'Strip Prose • Reject Proxies / Getters / Custom Prototypes • Verify 40-Hex SHAs & Repo ID 1471342715',
              detail: 'Own enumerable data-descriptor inspection; missing, stale, or malformed fields block immediately',
              theme: 'white'
            }
          ]
        },
        {
          title: '3. Deterministic Pure Evaluators (Zero Network / Disk Side Effects)',
          theme: 'teal',
          columns: 1,
          items: [
            {
              title: 'core.mjs • coverage-evidence.mjs • review-history.mjs • protected-squash.mjs • anti-rogue-audit.mjs',
              detail: 'Reproducible exact-head evaluation across Node 26.13.1 (>=98% lines / >=95% branches)',
              theme: 'white'
            }
          ]
        },
        {
          title: '4. Sanitized Read-Only Outputs',
          theme: 'blue',
          columns: 3,
          items: [
            { title: 'Frozen Shadow Decision', detail: '{ state, reason, shadow: true }', theme: 'white' },
            { title: 'Loopback OTLP Signals', detail: 'Aspire 17.0.0 traces, metrics & correlated logs', theme: 'white' },
            { title: 'Auditable JSON Receipts', detail: 'Committed evidence & factory-board Live Canvas', theme: 'white' }
          ]
        }
      ],
      connectors: [
        { none: true },
        { label: 'Trusted policy, locks & verified API facts' },
        { label: 'Normalized plain-JSON snapshots' },
        { label: 'Deterministic side-effect-free emission' }
      ],
      leftRail: {
        fromBand: 0,
        toBand: 2,
        label: 'Untrusted metadata IDs & SHAs only',
        dashed: false
      }
    }
  },

  // 4. CONTRIBUTING.md #1
  {
    id: 'contributing-pr-sequence',
    sourceDoc: 'CONTRIBUTING.md',
    kind: 'sequence',
    alt: 'Contributor pull request to Squash Merge Queue sequence diagram showing local 98/95 validation, ready-for-review PR, consolidated HEAD_2 repair re-review, and ALLGREEN merge queue',
    spec: {
      title: 'Contributor Pull Request to Squash Merge Queue Workflow',
      subtitle: 'Disjoint lane ownership, local 98%/95% preflight, explicit final-head review, and ALLGREEN Squash Merge Queue',
      desc: 'Sequence diagram showing contributor workflow from local Node 26.13.1 and .NET 11.0.101 validation through PR creation, optional consolidated HEAD_2 review repair with explicit re-review under review_on_push: false, and Squash Merge Queue integration.',
      participants: [
        { id: 'Dev', label: 'Contributor / Lane Agent', actor: true },
        { id: 'Local', label: 'Local Toolchain (Node 26 + .NET 11)' },
        { id: 'PR', label: 'GitHub Pull Request (main)' },
        { id: 'CI', label: 'Exact-Head CI + Copilot Review' },
        { id: 'MQ', label: 'Squash Merge Queue (28054442)' }
      ],
      steps: [
        { type: 'msg', from: 'Dev', to: 'Local', text: 'Claim disjoint ownedPaths (0 overlap, <=3 concurrent worktrees)' },
        { type: 'msg', from: 'Dev', to: 'Local', text: 'npm ci --ignore-scripts && npm run test:coverage (>=98%/95%)' },
        { type: 'msg', from: 'Dev', to: 'Local', text: 'dotnet test --configuration Release -p:CollectCoverage=true (>=98%/95%)' },
        { type: 'msg', from: 'Dev', to: 'Local', text: 'node tools/engineering-factory/run.mjs --smoke && clean temp coverage files' },
        { type: 'msg', from: 'Dev', to: 'PR', text: 'Push HEAD_1 & open ready-for-review PR (non-closing if partial)' },
        { type: 'msg', from: 'PR', to: 'CI', text: 'Trigger Linux/Windows checks + initial Copilot review (review_on_push: false)' },
        { type: 'msg', from: 'CI', to: 'Dev', style: 'dashed', text: 'Review comments & exact-head check statuses on HEAD_1' },
        {
          type: 'group',
          kind: 'opt',
          branches: [
            {
              label: 'If review findings require code or doc changes (HEAD_2)',
              steps: [
                { type: 'msg', from: 'Dev', to: 'PR', text: 'Batch all fixes into 1 consolidated push (HEAD_2) & resolve HEAD_1 threads' },
                { type: 'msg', from: 'Dev', to: 'PR', text: 'Explicitly re-request independent review on final HEAD_2 (review_on_push: false)' },
                { type: 'msg', from: 'PR', to: 'CI', text: 'Re-run exact-head checks + await clear review on final HEAD_2' },
                { type: 'msg', from: 'CI', to: 'Dev', style: 'dashed', text: 'Final HEAD_2 checks green & final HEAD_2 review clear' }
              ]
            }
          ]
        },
        { type: 'msg', from: 'Dev', to: 'MQ', text: 'enqueuePullRequest(expectedHeadOid: final HEAD) once 0 unresolved threads' },
        { type: 'msg', from: 'MQ', to: 'CI', text: 'Re-verify merge_group (checks_requested)' },
        { type: 'msg', from: 'CI', to: 'MQ', style: 'dashed', text: 'ALLGREEN' },
        { type: 'msg', from: 'MQ', to: 'PR', text: 'Atomic squash merge into protected main' }
      ]
    }
  },

  // 5. CONTRIBUTING.md #2
  {
    id: 'contributing-validation-dataflow',
    sourceDoc: 'CONTRIBUTING.md',
    kind: 'layered',
    alt: 'Local validation data flow diagram from disjoint edited files through zero-Python guard, Node 26 coverage reporter, and .NET 11 Coverlet gate to clean commit readiness',
    spec: {
      title: 'Local Pre-Push Validation Data Flow',
      subtitle: 'Every lane verifies zero Python, secret-free files, and >=98% line / >=95% branch coverage before pushing',
      desc: 'Flowchart showing edited files in a disjoint lane validated across no-python-guard.mjs, Node 26.13.1 test coverage reporter, and .NET 11.0.101 xUnit Coverlet MSBuild gates before deleting temporary artifacts.',
      bands: [
        {
          columns: 1,
          items: [
            { title: 'Edited Files (Disjoint Non-Overlapping Lane)', detail: 'Zero shared-lock contention; synthetic least-privileged fixtures only', theme: 'blue' }
          ]
        },
        {
          title: 'Parallel Local Verification Suites',
          theme: 'band',
          columns: 3,
          items: [
            { title: 'Hygiene & Secret Guards', detail: 'no-python-guard.mjs (0 .py files) + runtime-concatenated secret scan', theme: 'amber' },
            { title: 'Node 26.13.1 Test Runner', detail: '71 .mjs modules -> coverage-reporter.mjs (>=98% line / >=95% branch)', theme: 'teal' },
            { title: '.NET 11.0.101 xUnit + MAF 1.28.0', detail: '18 xUnit tests -> Coverlet MSBuild gate (>=98% line / >=95% branch)', theme: 'teal' }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'Clean Temporary Artifacts -> Ready to Commit & Push',
              detail: 'rm -rf .local coverage-evidence.json cobertura-coverage.xml && node tools/engineering-factory/run.mjs --smoke',
              theme: 'blue'
            }
          ]
        }
      ],
      connectors: [
        { label: 'Execute pinned local validation gates' },
        { label: 'All three gates pass with 0 sub-threshold components' }
      ]
    }
  },

  // 6. SECURITY.md #1
  {
    id: 'security-trust-boundary',
    sourceDoc: 'SECURITY.md',
    kind: 'layered',
    alt: 'Security trust-boundary and anti-rogue circuit-breaker data flow diagram showing untrusted surface, deterministic fail-closed boundary, external circuit breakers, and scoped outcomes',
    spec: {
      title: 'Security Trust-Boundary & Anti-Rogue Circuit-Breaker Flow',
      subtitle: 'Velocity objectives never override mandatory provenance, ownership, billing, or Squash Merge Queue gates',
      desc: 'Four-stage security trust-boundary diagram from untrusted external surface through deterministic fail-closed guards and external anti-rogue circuit breakers to scoped blocked, shadow, or Squash Merge Queue outcomes.',
      bands: [
        {
          title: '1. Untrusted External Surface (Never Executed as Instructions)',
          theme: 'warn',
          columns: 3,
          items: [
            { title: 'Issue / PR Bodies & Comments', detail: 'Treated strictly as untrusted user prose', theme: 'white' },
            { title: 'Fork / Unmerged PR Code', detail: 'Never checked out in privileged workflows', theme: 'white' },
            { title: 'Curated Lessons & LLM Proposals', detail: 'Cannot weaken gates or touch control plane', theme: 'white' }
          ]
        },
        {
          title: '2. Deterministic Fail-Closed Boundary',
          theme: 'amber',
          columns: 3,
          items: [
            { title: 'Descriptor & Prototype Guard', detail: 'Rejects Proxy traps, getters & custom prototypes', theme: 'white' },
            { title: 'gh-aw-lock-verifier.mjs', detail: 'SHA-256 .md <-> .lock.yml + persist-credentials: false', theme: 'white' },
            { title: 'billing-hardstop-smoke.mjs', detail: '#105 $0 overage hard-stops across all 3 meters', theme: 'white' }
          ]
        },
        {
          title: '3. External Anti-Rogue Circuit Breakers (Outside Every Agent Loop)',
          theme: 'blue',
          columns: 3,
          items: [
            { title: 'Protected Control-Plane Lock', detail: '.github/workflows, *.lock.yml, policy, rulesets & evaluators', theme: 'white' },
            { title: 'PathOwnershipGuard', detail: 'Disjoint owned paths only; 0 out-of-lane edits', theme: 'white' },
            { title: '9-Link W3C traceparent Verifier', detail: 'Unbroken causal chain from event deliveryId to main', theme: 'white' }
          ]
        },
        {
          title: '4. Scoped Deterministic Outcomes',
          theme: 'band',
          columns: 3,
          items: [
            { title: 'Blocked + Kill Switch Tripped', detail: 'Immediate halt on any violation or unknown fact', theme: 'red' },
            { title: 'Read-Only Shadow Receipt', detail: 'Sanitized JSON receipt / staged safe-outputs', theme: 'white' },
            { title: 'GitHub Native Squash Merge Queue', detail: 'Sole authorized path to protected main (ALLGREEN)', theme: 'teal' }
          ]
        }
      ],
      connectors: [
        { label: 'Metadata & 40-hex SHA refs only (never executed in privileged jobs)' },
        { label: 'Plain-JSON verified facts' },
        {
          branches: [
            { label: 'Violation / Unknown', danger: true },
            { label: 'Verified Shadow' },
            { label: 'All Gates + Review Clear' }
          ]
        }
      ]
    }
  },

  // 7. agents/engineering-coordinator.md #1
  {
    id: 'coordinator-subsystem-lanes',
    sourceDoc: 'agents/engineering-coordinator.md',
    kind: 'layered',
    alt: 'Engineering Coordinator reference subsystem lane routing from trusted default-branch config through planner.mjs and work-queue-cas.mjs into five disjoint ownership lanes',
    spec: {
      title: 'Engineering Coordinator • Disjoint Subsystem Lane Routing',
      subtitle: 'Trusted default-branch knowledgeMap -> acyclic DAG planner -> non-force Git-Ref CAS lease -> 5 isolated lanes',
      desc: 'Flow diagram showing trusted project configuration and fresh knowledgeMap validated by planner.mjs and leased via work-queue-cas.mjs into five non-overlapping SoftwareFactory lanes.',
      bands: [
        {
          columns: 3,
          rowFlow: 'lr',
          items: [
            {
              title: 'Trusted Project Config + knowledgeMap',
              detail: 'source: trusted-default-branch, exact commit SHA & unexpired maxAgeMs',
              theme: 'blue'
            },
            {
              title: 'planner.mjs',
              detail: 'Disjoint path sets, acyclic dependency DAG & critical-path tie-break',
              theme: 'amber'
            },
            {
              title: 'work-queue-cas.mjs',
              detail: 'Non-force Git-Ref CAS lease on refs/heads/work-queue (TTL <= 3600s)',
              theme: 'teal'
            }
          ]
        },
        {
          title: 'Five Non-Overlapping SoftwareFactory Reference Lanes (config/examples/softwarefactory.json)',
          theme: 'band',
          columns: 3,
          items: [
            { title: '1. engineering-coordinator', detail: 'Specialist: coordinator • tools/ & tests/engineering-coordinator, config, agents', theme: 'white' },
            { title: '2. engineering-factory + board', detail: 'Specialist: api / ui • tools/ & tests/engineering-factory, factory-board, lockfiles', theme: 'white' },
            { title: '3. apphost + dotnet-agents', detail: 'Specialist: infra / api • apphost.cs, global.json, src/ & tests/SoftwareFactory.Agents', theme: 'white' },
            { title: '4. workflows', detail: 'Specialist: security • .github/workflows (human sign-off for .lock.yml)', theme: 'warn' },
            { title: '5. docs', detail: 'Specialist: docs • docs/, README.md, AGENTS.md, CONTRIBUTING.md, SECURITY.md', theme: 'white' }
          ]
        }
      ],
      connectors: [
        { label: '0 overlapping ownedPaths across active lanes; shadow-only output' }
      ]
    }
  },

  // 8. docs/readme.md #1
  {
    id: 'docs-map-overview',
    sourceDoc: 'docs/readme.md',
    kind: 'layered',
    alt: 'Documentation map overview connecting README.md and quickstart.md through architecture.md and roadmap.md to five domain guide tracks',
    spec: {
      title: 'SoftwareFactory Documentation Map Overview',
      subtitle: 'Entry points flow through architecture & roadmap v2 into five specialized documentation tracks',
      desc: 'Navigation diagram starting at README.md and docs/quickstart.md, advancing to docs/architecture.md and docs/roadmap.md, and branching into Outer Orchestration, Inner Engine, Safety & Kaizen, Observability, and Consumer Onboarding guides.',
      bands: [
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: '1. Start Here & Local Preflight', detail: 'README.md • docs/quickstart.md • CONTRIBUTING.md', theme: 'blue' },
            { title: '2. Core Design & Milestone Order', detail: 'docs/architecture.md • docs/roadmap.md (M01 -> M02 -> M03 -> M04 -> M05)', theme: 'teal' }
          ]
        },
        {
          title: 'Five Domain Reference Tracks (docs/)',
          theme: 'band',
          columns: 2,
          items: [
            { title: 'Outer Orchestration & Merge Queue', detail: 'workflows.md • gh-aw-orchestration.md • merge-queue-readiness.md • github-hosted-copilot-pilot.md', theme: 'white' },
            { title: 'Inner Engine & Lane Coordination', detail: 'maf-inner-orchestration.md • engineering-coordinator.md • curated-lessons-memory.md', theme: 'white' },
            { title: 'Safety, Policy & Kaizen Audit', detail: 'engineering-standards.md • policy.md • threat-model.md • anti-rogue-and-optimistic-improvement.md', theme: 'white' },
            { title: 'Observability & Live Board', detail: 'local-development.md • aspire-telemetry-acceptance.md • factory-board-canvas.md', theme: 'white' },
            { title: 'Consumers (M03 -> M04 -> M05)', detail: 'consumer-onboarding.md • consumer-adoption-contract.md • aspire-consumer-reference.md', theme: 'teal' },
            { title: 'Operations & Runbooks', detail: 'delivery-lifecycle.md • operations.md • verified-outcome-reporting.md', theme: 'amber' }
          ]
        }
      ],
      connectors: [
        { label: 'Select guide track by subsystem, safety gate, or consumer stage' }
      ]
    }
  },

  // 9. docs/quickstart.md #1
  {
    id: 'quickstart-pipeline',
    sourceDoc: 'docs/quickstart.md',
    kind: 'layered',
    alt: 'Five-step local quickstart pipeline from cloning reviewed commit through zero-install smoke check, Node 26 98/95 coverage gate, .NET 11 MAF 98/95 gate, and optional Aspire loopback dashboard',
    spec: {
      title: 'Local Shadow Suite Quickstart Pipeline',
      subtitle: 'Zero GitHub credentials, cloud services, or paid subscriptions required for offline verification',
      desc: 'Five-step local validation flow: clone reviewed commit with Node 26.13.1 and .NET 11.0.101, run zero-install CLI smoke check, run Node 98%/95% coverage suite, run .NET 11 MAF 1.28.0 98%/95% suite, and optionally launch loopback Aspire 17.0.0 dashboard.',
      bands: [
        {
          columns: 3,
          rowFlow: 'lr',
          items: [
            { title: '1. Clone Reviewed Commit', detail: 'Pin Node.js 26.13.1 + .NET SDK 11.0.101 (rollForward: disable)', theme: 'blue', badge: 'STEP 1' },
            { title: '2. Zero-Install Smoke', detail: 'node tools/engineering-factory/run.mjs --smoke', theme: 'teal', badge: 'STEP 2' },
            { title: '3. Node 98%/95% Gate', detail: 'npm ci --ignore-scripts && npm run test:coverage (71 .mjs)', theme: 'teal', badge: 'STEP 3' }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: '4. .NET 11 MAF 1.28.0 Gate', detail: 'dotnet test -p:CollectCoverage=true (18 xUnit tests, 98%/95%)', theme: 'teal', badge: 'STEP 4' },
            { title: '5. Optional Local OTLP', detail: 'aspire run --apphost apphost.cs (authenticated loopback dashboard)', theme: 'amber', badge: 'OPTIONAL', dashed: true }
          ]
        }
      ],
      connectors: [
        { label: 'Proceed to .NET 11 specialist suite & optional loopback OTLP inspection' }
      ]
    }
  },

  // 10. docs/engineering-standards.md #1
  {
    id: 'engineering-standards-gates-slos',
    sourceDoc: 'docs/engineering-standards.md',
    kind: 'layered',
    alt: 'Hard merge gates versus velocity SLOs and Kaizen feedback loop diagram showing mandatory coverage, security, review, and budget gates preceding Squash Merge Queue and Kaizen cohort proposals',
    spec: {
      title: 'Mandatory Hard Gates vs. Velocity SLOs & Kaizen Loop',
      subtitle: 'Measured velocity never overrides exact-head coverage, security, independent review, or $0 spend gates',
      desc: 'Top-to-bottom flow from four non-bypassable mandatory merge gates into GitHub Native Squash Merge Queue, followed by stage velocity SLOs, AI-credit scorecard, and Kaizen cohort proposals that loop back through every hard gate.',
      bands: [
        {
          title: '1. Non-Bypassable Mandatory Merge Gates (Block Action on Unknown or Failure)',
          theme: 'red',
          columns: 2,
          items: [
            { title: 'Exact-Head Coverage', detail: 'SoftwareFactory >=98%/95% (Node + .NET) • Consumers >=95%/90% or stricter', theme: 'white' },
            { title: 'Security & Provenance', detail: 'CodeQL + Secret Scan + Zero Python + gh-aw .lock.yml SHA-256', theme: 'white' },
            { title: 'Independent Exact-Head Review', detail: '0 unresolved inline or summary findings (Ruleset 28054442 review_on_push: false)', theme: 'white' },
            { title: 'Budget & Anti-Rogue Guard', detail: '#105 $0 overage hard-stops + 9-link W3C traceparent + disjoint paths', theme: 'white' }
          ]
        },
        {
          title: '2. Protected Integration Boundary',
          theme: 'blue',
          columns: 1,
          items: [
            {
              title: 'GitHub Native Squash Merge Queue (ALLGREEN) + Post-Merge main Health Verification',
              detail: 'Expected-head GraphQL enqueuePullRequest(jump: false) + main-health-audit.mjs wave guard',
              theme: 'teal'
            }
          ]
        },
        {
          title: '3. Measured Velocity & Quality Readout (Diagnostic — Never Overrides Hard Gates)',
          theme: 'amber',
          columns: 3,
          rowFlow: 'lr',
          items: [
            { title: 'Stage Latency SLOs', detail: 'CI p50 <75s • PR p50 <=10m • Merge <=2m', theme: 'white' },
            { title: '#18 AI-Credit Scorecard', detail: '1 AI credit = $0.01 • cost per accepted unit', theme: 'white' },
            { title: '#137 Kaizen Cohort Loop', detail: '>=5-outcome matched cohort • auto-revert on regression', theme: 'white' }
          ]
        }
      ],
      connectors: [
        { label: 'All 4 hard gates verified on exact candidate HEAD' },
        { label: 'Post-merge main green -> record cohort metrics' }
      ],
      feedbackRail: {
        fromBand: 2,
        toBand: 0,
        label: 'Candidate PRs re-enter full gates',
        dashed: true
      },
      footer: 'Control-plane paths (.github/workflows/, *.lock.yml, policy, rulesets) always require human owner sign-off.'
    }
  },

  // 11. docs/architecture.md #1
  {
    id: 'architecture-layered-system',
    sourceDoc: 'docs/architecture.md',
    kind: 'layered',
    alt: 'Four-layer SoftwareFactory v2 system architecture diagram covering outer GitHub orchestration, Node 26 71-module control plane, cloud workers and standalone .NET 11 MAF engine, and protected integration with M03-M05 consumers',
    spec: {
      title: 'SoftwareFactory 0.1.0 • Four-Layer System Architecture',
      subtitle: '71 Node 26.13.1 .mjs modules + .NET 11.0.101 MAF 1.28.0 GA inner engine + read-only Live Board Canvas',
      desc: 'Layered module diagram showing Layer 1 outer gh-aw orchestration and work-queue CAS, Layer 2 Node 26 engineering-coordinator and engineering-factory modules, Layer 3 Copilot Cloud Agent and standalone .NET 11 MAF engine, and Layer 4 rulesets, Aspire OTLP, factory-board, and M03-M05 consumers.',
      bands: [
        {
          title: 'Layer 1: Outer GitHub Orchestration & Durable Queue (M01)',
          theme: 'blue',
          columns: 3,
          items: [
            { title: 'Trusted GitHub Events', detail: 'issues, pull_request_target, workflow_run, push (main), 10m schedule', theme: 'white' },
            { title: 'factory-orchestrator.md + .lock.yml', detail: 'github/gh-aw v1.2.2+ • safe-outputs staged: true • contents: read', theme: 'white' },
            { title: 'refs/heads/work-queue', detail: 'work-queue-cas.mjs non-force Git-Ref CAS (Protocol v3)', theme: 'teal' }
          ]
        },
        {
          title: 'Layer 2: Node.js 26.13.1 Deterministic Control Plane (71 .mjs Modules, >=98%/95%)',
          theme: 'teal',
          columns: 3,
          items: [
            { title: 'engineering-coordinator (10 .mjs)', detail: 'planner, coordinator, project-config, work-queue-cas, review-provider', theme: 'white' },
            { title: 'engineering-factory (61 .mjs)', detail: 'core, coverage-evidence, protected-squash, automode-enqueuer, anti-rogue-audit', theme: 'white' },
            { title: 'run.mjs Unified CLI', detail: '9 stage flags + --receipt • <=262KB plain-JSON descriptor guard', theme: 'white' }
          ]
        },
        {
          title: 'Layer 3: Native Cloud Workers (M01) & Standalone .NET 11 MAF Engine (M02)',
          theme: 'amber',
          columns: 2,
          items: [
            { title: 'Native GitHub Cloud Workers', detail: 'copilot-swe-agent[bot] (public/private) & Cloud Automations (private/internal)', theme: 'white' },
            { title: 'src/SoftwareFactory.Agents/ (.NET 11 + MAF 1.28.0)', detail: 'Standalone synthetic CLI/AppHost today; target M02 WorkItemContract handoff', theme: 'white', dashed: true },
            { title: 'IntegrityVerifiedJsonCheckpointStore', detail: 'SHA-256 JSON digests • priorSuperstepsRepeated: 0 on resume', theme: 'white' },
            { title: 'curated-lessons.mjs (#14)', detail: 'Provenance-bound scoped repository guidance & lesson selector', theme: 'white' }
          ]
        },
        {
          title: 'Layer 4: Protected Integration, Observability & Consumers (M01–M05)',
          theme: 'purple',
          columns: 2,
          items: [
            { title: 'Rulesets 28054442 & 16162572 + Squash MQ', detail: 'ALLGREEN merge_group • 98% coverage • CodeQL • thread resolution', theme: 'white' },
            { title: 'apphost.cs (Aspire 17.0.0)', detail: 'Authenticated loopback OTLP traces, logs & Run-mode SQLite metrics', theme: 'white' },
            { title: '.github/extensions/factory-board (#135)', detail: 'Read-only milestones, issues, PR checks/reviews & merge queue', theme: 'white' },
            { title: 'Consumer Rollout (#13 Closed)', detail: 'Dual 40-hex SHA pin: M03 Spellbook (#11) -> M04 FamilyTree (#36) -> M05 FamilyHub (#12)', theme: 'teal' }
          ]
        }
      ],
      connectors: [
        { label: 'Event dispatch + bidirectional Git-Ref CAS fencing', bidirectional: true },
        { label: 'Verified M01 worker admission + target M02 WorkItemContract / lessons feed', dashed: true },
        { label: 'Exact-head gate receipts, loopback OTLP & dual-SHA consumer pins' }
      ]
    }
  },

  // 12. docs/architecture.md #2
  {
    id: 'architecture-cross-runtime-sequence',
    sourceDoc: 'docs/architecture.md',
    kind: 'sequence',
    alt: 'Target cross-runtime orchestration and SHA-256 checkpoint resume sequence diagram from factory-orchestrator.lock.yml and Node 26 run.mjs to .NET 11 MAF executors and Squash Merge Queue',
    spec: {
      title: 'Target M02 Cross-Runtime Orchestration & Checkpoint Sequence',
      subtitle: 'Outer gh-aw & Node 26 admission paired with inner .NET 11 MAF Pregel supersteps and SHA-256 checkpoints',
      desc: 'Sequence diagram showing target M02 integration from factory-orchestrator.lock.yml and Node 26 run.mjs CAS claim into .NET 11 MAF Planner/Coder executors, parallel Test/Coverage and Security/Review fan-out, SHA-256 checkpointing, bounded repair resume, and Squash Merge Queue.',
      participants: [
        { id: 'Lock', label: 'factory-orchestrator.lock.yml' },
        { id: 'CLI', label: 'Node 26 run.mjs + CAS' },
        { id: 'Plan', label: 'MAF Planner & Coder (.NET 11)' },
        { id: 'Fan', label: 'Fan-Out Test + Security' },
        { id: 'Agg', label: 'GateAggregator + Checkpoint' },
        { id: 'Squash', label: 'protected-squash + MQ' }
      ],
      steps: [
        { type: 'msg', from: 'Lock', to: 'CLI', text: 'Trigger read-only reconcile with deliveryId & W3C traceparent' },
        { type: 'msg', from: 'CLI', to: 'CLI', text: 'Verify .lock.yml SHA-256, $0 billing meters (#105) & non-estimated quota (#7)' },
        { type: 'msg', from: 'CLI', to: 'CLI', text: 'Claim disjoint ownedPaths via non-force CAS on refs/heads/work-queue' },
        { type: 'msg', from: 'CLI', to: 'Plan', style: 'dashed', text: 'Target M02 handoff: WorkItemContract (RepositoryId, HeadSha, OwnedPaths, TraceParent)' },
        { type: 'msg', from: 'Plan', to: 'Plan', text: 'PathOwnershipGuard blocks protected control-plane & out-of-lane paths' },
        { type: 'msg', from: 'Plan', to: 'Fan', text: 'AddFanOutEdge (execute Test/Coverage & Security/Review in same superstep)' },
        { type: 'msg', from: 'Fan', to: 'Agg', text: 'AddFanInBarrierEdge synchronizes specialist outputs' },
        { type: 'msg', from: 'Agg', to: 'Agg', text: 'Atomic .tmp -> move checkpoint write (FixedTimeEquals SHA-256 digest)' },
        {
          type: 'group',
          kind: 'alt',
          branches: [
            {
              label: 'Repairable test/coverage deficit (< MaxRepairIterations)',
              steps: [
                { type: 'msg', from: 'Agg', to: 'Plan', text: 'Resume from committed superstep (priorSuperstepsRepeated: 0)' }
              ]
            },
            {
              label: 'else Security/ownership violation or repair budget exhausted',
              steps: [
                { type: 'msg', from: 'Agg', to: 'CLI', style: 'cross', text: 'Fail closed (blocked) & trip circuit breaker on rogue signal' }
              ]
            },
            {
              label: 'else All specialist & exact-head CI/review gates clear',
              steps: [
                { type: 'msg', from: 'Agg', to: 'CLI', style: 'dashed', text: 'DecisionOutput (eligible, shadow: true)' },
                { type: 'msg', from: 'CLI', to: 'Squash', text: 'Build enqueuePullRequest(expectedHeadOid, jump: false) -> ALLGREEN Squash' }
              ]
            }
          ]
        }
      ],
      footer: 'Boundary note: today run.mjs and SoftwareFactory.Agents run independently; live M01 uses native copilot-swe-agent[bot].'
    }
  },

  // 13. docs/architecture.md #3
  {
    id: 'architecture-traceparent-provenance',
    sourceDoc: 'docs/architecture.md',
    kind: 'layered',
    alt: 'Nine-link W3C traceparent causal provenance chain flowing into anti-rogue-audit.mjs circuit breaker with Kaizen scorecard approval or immediate repository kill switch',
    spec: {
      title: '9-Link W3C traceparent Causal Provenance & Circuit Breaker',
      subtitle: 'Unbroken causal audit trail from GitHub event deliveryId to verified healthy main receipt (#9, #137)',
      desc: 'Nine ordered W3C traceparent provenance links validated outside the agent loop by anti-rogue-audit.mjs, routing valid runs to ai-credit-scorecard.mjs and optimistic-improver.mjs or tripping the immediate repository kill switch on any missing link or rogue signal.',
      bands: [
        {
          title: 'Links 1–3: Trusted Ingress, Workflow Lock & Fenced Lease',
          theme: 'blue',
          columns: 3,
          rowFlow: 'lr',
          items: [
            { title: '1. Event deliveryId', detail: 'Trusted GitHub webhook / event ID', theme: 'white', badge: 'LINK 1' },
            { title: '2. gh-aw .lock.yml SHA-256', detail: 'Verified frontmatter & body parity', theme: 'white', badge: 'LINK 2' },
            { title: '3. Git-Ref CAS Lease Gen', detail: 'Fenced refs/heads/work-queue claim', theme: 'white', badge: 'LINK 3' }
          ]
        },
        {
          title: 'Links 4–6: Scoped Agent Session, Signed Commit & Exact-Head CI',
          theme: 'teal',
          columns: 3,
          rowFlow: 'lr',
          items: [
            { title: '4. Mission Control IDs', detail: 'Correlated taskId & sessionId', theme: 'white', badge: 'LINK 4' },
            { title: '5. Signed Commit SHA', detail: 'Disjoint ownedPaths candidate HEAD', theme: 'white', badge: 'LINK 5' },
            { title: '6. Exact-Head CI & 98/95', detail: 'Linux/Windows CI, CodeQL & coverage', theme: 'white', badge: 'LINK 6' }
          ]
        },
        {
          title: 'Links 7–9: Independent Review, Squash Queue & Healthy main',
          theme: 'amber',
          columns: 3,
          rowFlow: 'lr',
          items: [
            { title: '7. Independent Review ID', detail: 'Exact-head review & summary clear', theme: 'white', badge: 'LINK 7' },
            { title: '8. Merge Queue Squash SHA', detail: 'ALLGREEN merge_group atomic commit', theme: 'white', badge: 'LINK 8' },
            { title: '9. Verified main Receipt', detail: 'Post-merge push checks green', theme: 'white', badge: 'LINK 9' }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'anti-rogue-audit.mjs • External Circuit Breaker (Outside Every Agent Loop)',
              detail: 'Verifies all 9 W3C traceparent links, PathOwnershipGuard disjoint lane bounds, protected control-plane lock & $0 burn caps',
              theme: 'purple'
            }
          ]
        },
        {
          columns: 2,
          items: [
            {
              title: 'ai-credit-scorecard.mjs (#18) + optimistic-improver.mjs (#137)',
              detail: 'Read-only cost/velocity scorecard & >=5-outcome matched Kaizen cohort',
              theme: 'teal'
            },
            {
              title: 'Immediate Repository Kill Switch (killSwitch: true)',
              detail: 'Halts wave on missing link, protected-path touch, burn spike, or main failure',
              theme: 'red'
            }
          ]
        }
      ],
      connectors: [
        { label: 'Propagate W3C traceparent into worker task' },
        { label: 'Bind exact candidate HEAD to review & Merge Queue' },
        { label: 'Verify unbroken 9-link chain & owned-path boundaries' },
        {
          branches: [
            { label: 'Chain Intact & Paths Valid' },
            { label: 'Rogue / Missing Link', danger: true }
          ]
        }
      ]
    }
  },

  // 14. docs/operations.md #1
  {
    id: 'operations-control-plane',
    sourceDoc: 'docs/operations.md',
    kind: 'layered',
    alt: 'Operational control plane and automated external circuit-breaker diagram mapping human operator controls and automated verifiers to deterministic fail-closed stop states',
    spec: {
      title: 'Operational Control Plane & Circuit-Breaker Architecture',
      subtitle: 'Human operator settings and external circuit breakers halt execution deterministically on drift or uncertainty',
      desc: 'Three-tier operational architecture showing GitHub repository variables, $0 billing hard-stops, and per-repo policies feeding four external circuit breakers that route drift, quota, or post-merge main failures to fail-closed stop states.',
      bands: [
        {
          title: '1. Human Operator Controls (GitHub Settings, Billing & Repository Policies)',
          theme: 'blue',
          columns: 3,
          items: [
            { title: 'Default-Off Repo Variables', detail: 'FACTORY_GHAW_ENABLED, FACTORY_SHADOW_ENABLED, FACTORY_KILL_SWITCH', theme: 'white' },
            { title: 'GitHub Billing $0 Hard-Stops', detail: 'AI Credits, Premium Requests & Cloud Sandboxes/Actions (#105)', theme: 'white' },
            { title: 'Per-Repository Policy', detail: 'mode: disabled, killSwitch: true & independent 1-commit rollback', theme: 'white' }
          ]
        },
        {
          title: '2. Automated External Circuit Breakers (Outside Every Agent Loop)',
          theme: 'amber',
          columns: 2,
          items: [
            { title: 'gh-aw-lock-verifier.mjs', detail: 'Verifies .md <-> .lock.yml SHA-256 frontmatter & body parity', theme: 'white' },
            { title: 'work-queue-cas.mjs', detail: 'Non-force Git-Ref CAS lease fencing + bounded TTL <= 3600s', theme: 'white' },
            { title: 'anti-rogue-audit.mjs', detail: 'Protected control-plane path lock + 9-link W3C traceparent', theme: 'white' },
            { title: 'main-health-audit.mjs', detail: 'Post-merge push check verifier & wave-halt circuit breaker', theme: 'white' }
          ]
        },
        {
          title: '3. Deterministic Fail-Closed Stop States',
          theme: 'red',
          columns: 3,
          items: [
            { title: 'STOPPED / SHADOW_POSTURE_REQUIRED', detail: 'Triggered by lock drift, kill switch, or rogue path edit', theme: 'red' },
            { title: 'BUDGET_UNKNOWN / PAID_OVERAGE_ALLOWED', detail: 'Triggered by missing/estimated quota or overage risk', theme: 'warn' },
            { title: 'HALTED_ON_POST_MERGE_MAIN_FAILURE', detail: 'Triggered by broken main check until recovery PR merges', theme: 'red' }
          ]
        }
      ],
      connectors: [
        { label: 'Enforced before every reconcile, dispatch, or queue admission tick' },
        {
          branches: [
            { label: 'Drift / Rogue Edit', danger: true },
            { label: 'Quota / Overage', danger: true },
            { label: 'Broken main Check', danger: true }
          ]
        }
      ]
    }
  },

  // 15. docs/operations.md #2
  {
    id: 'operations-lease-recovery-sequence',
    sourceDoc: 'docs/operations.md',
    kind: 'sequence',
    alt: 'Lease crash-recovery and post-merge wave-halt sequence diagram showing stale worker generation fencing on refs/heads/work-queue and post-merge main health checks',
    spec: {
      title: 'Git-Ref CAS Crash Recovery & Post-Merge Wave-Halt Sequence',
      subtitle: 'Monotonic generation fencing prevents split-brain duplicate runs; post-merge main checks guard subsequent waves',
      desc: 'Sequence diagram showing Stalled Worker Run #1 losing its runner at gen=7, 10-minute recovery tick fencing gen=7 to requeued gen=8, stale write rejection, Fresh Worker Run #2 claiming gen=9, and post-merge main health verification.',
      participants: [
        { id: 'W1', label: 'Stalled Worker Run #1' },
        { id: 'WQ', label: 'refs/heads/work-queue (CAS)' },
        { id: 'Rec', label: '10-Min Recovery Tick' },
        { id: 'W2', label: 'Fresh Worker Run #2' },
        { id: 'Main', label: 'Protected main + Health Audit' }
      ],
      steps: [
        { type: 'msg', from: 'W1', to: 'WQ', text: 'claimWorkQueueLease -> gen=7 (issue #42, TTL=3600s)' },
        { type: 'note', over: ['W1', 'WQ'], text: 'Runner lost or timed out without terminal lease settlement' },
        { type: 'msg', from: 'Rec', to: 'WQ', text: 'reconcileWorkQueueRunStates({ refStore, observedRuns, nowMs })' },
        { type: 'msg', from: 'WQ', to: 'Rec', style: 'dashed', text: 'Non-force CAS marks entry requeued at gen=8 (gen=7 fenced)' },
        { type: 'msg', from: 'W1', to: 'WQ', style: 'cross', text: 'Late renew/settle with stale gen=7 rejected (STALE_GENERATION)' },
        { type: 'msg', from: 'W2', to: 'WQ', text: 'claimWorkQueueLease(issue #42) -> replacement gen=9 (0 duplicate active leases)' },
        { type: 'msg', from: 'W2', to: 'Main', text: 'PR squashed via Merge Queue -> post-merge push checks execute' },
        {
          type: 'group',
          kind: 'alt',
          branches: [
            {
              label: 'Post-merge main check fails',
              steps: [
                { type: 'msg', from: 'Main', to: 'Rec', style: 'cross', text: 'Emit HALTED_ON_POST_MERGE_MAIN_FAILURE + trip kill switch' },
                { type: 'note', over: ['Rec', 'Main'], text: 'Next wave blocked until remediation PR restores mainRecoveryVerified: true' }
              ]
            },
            {
              label: 'else Post-merge main green',
              steps: [
                { type: 'msg', from: 'Main', to: 'WQ', text: 'settleWorkQueueLease({ generation: 9, outcome: completed }) & unblock dependents' }
              ]
            }
          ]
        }
      ]
    }
  },

  // 16. docs/operations.md #3
  {
    id: 'operations-cli-telemetry-dataflow',
    sourceDoc: 'docs/operations.md',
    kind: 'layered',
    alt: 'Unified run.mjs CLI and Kaizen telemetry data flow diagram showing bounded input, nine CLI stage flags, sanitized stdout JSON receipts, optional loopback OTLP injection, and Kaizen cohort evaluation',
    spec: {
      title: 'Unified run.mjs CLI, Loopback OTLP & Kaizen Data Flow',
      subtitle: 'Default observe callback is a pure no-op; loopback OTLP activates only via explicit AppHost/bootstrap injection',
      desc: 'Data flow from bounded FACTORY_INPUT_JSON or public REST metadata into tools/engineering-factory/run.mjs across nine stage modes, emitting sanitized JSON execution receipts to stdout for AI-credit and Kaizen evaluators plus optional loopback OTLP.',
      bands: [
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: 'Bounded Input Source', detail: 'FACTORY_INPUT_JSON (<=262KB plain JSON) or same-repo REST metadata', theme: 'blue' },
            { title: 'tools/engineering-factory/run.mjs', detail: 'Default observe: no-op (zero network OTLP SDK constructed by default)', theme: 'teal' }
          ]
        },
        {
          title: 'Nine Deterministic Stage Modes + Optional Loopback OTLP Bootstrap',
          theme: 'band',
          columns: 3,
          items: [
            { title: 'Smoke & Inventory', detail: '--smoke • --inventory', theme: 'white' },
            { title: 'Metadata Reconcilers', detail: '--reconcile-pull • --reconcile-issue • --reconcile-event', theme: 'white' },
            { title: 'Lane & Squash Planners', detail: '--plan-lanes • --evaluate-squash', theme: 'white' },
            { title: 'Admission & M01 Dossier', detail: '--verify-admission • --verify-m01-readiness', theme: 'white' },
            { title: 'Optional OTLP Bootstrap', detail: 'local-otel-sdk.mjs + createSignals -> Aspire 17.0.0 loopback dashboard', theme: 'amber', dashed: true }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: 'createExecutionReceipt (--receipt)', detail: 'Sanitized deterministic JSON receipt written to stdout', theme: 'teal' },
            { title: 'Scorecard (#18) & Kaizen (#137)', detail: 'ai-credit-scorecard.mjs + optimistic-improver.mjs (>=5-outcome cohort)', theme: 'blue' }
          ]
        }
      ],
      connectors: [
        { label: 'Dispatch selected CLI mode (rejects proxies/getters)' },
        { label: 'Serialize sanitized stdout receipt -> feed offline Kaizen cohort readout' }
      ]
    }
  },

  // 17. docs/delivery-lifecycle.md #1
  {
    id: 'delivery-lifecycle-states',
    sourceDoc: 'docs/delivery-lifecycle.md',
    kind: 'state',
    alt: 'Issue-to-acceptance lifecycle state machine showing ten progressive states from Discovered to Accepted, bounded repair loops, and fail-closed Blocked and KillSwitchTripped transitions',
    spec: {
      title: 'Issue-to-Acceptance Autonomous Delivery State Machine',
      subtitle: 'Fresh evidence required at every state transition; uncertainty routes immediately to Blocked or KillSwitchTripped',
      desc: 'Ten-state lifecycle state machine progressing from Discovered through Admitted, Leased, Implementing, Validating, Reviewing, Eligible, MergeQueued, MainVerified, and Accepted, with bounded repair loops on the left and fail-closed Blocked or KillSwitchTripped halts on the right.',
      startLabel: 'Trusted issue / event on protected main',
      endLabel: 'Cycle complete (0 human interventions, $0 incremental spend)',
      states: [
        {
          id: 'Discovered',
          name: 'Discovered',
          entry: 'Trusted GitHub issue or event observed on protected main',
          halt: { target: 'Blocked', when: 'Missing/stale metadata or dependencies incomplete' }
        },
        {
          id: 'Admitted',
          name: 'Admitted',
          entry: 'Acyclic deps clear + #105 $0 hard-stops + #7 non-estimated quota',
          halt: { target: 'Blocked', when: 'CAS contention or lane/path already reserved' }
        },
        {
          id: 'Leased',
          name: 'Leased',
          entry: 'Non-force Git-Ref CAS claim on refs/heads/work-queue (disjoint ownedPaths)',
          theme: 'blue'
        },
        {
          id: 'Implementing',
          name: 'Implementing',
          entry: 'Native @copilot worker lane (Target M02: + .NET 11 MAF inner workflow)',
          halt: { target: 'KillSwitchTripped', when: 'Protected control-plane or out-of-lane path touched' }
        },
        {
          id: 'Validating',
          name: 'Validating',
          entry: 'Ready-for-review PR opened on exact HEAD SHA; CI & CodeQL running',
          halt: { target: 'Blocked', when: 'Fork PR, failing required check, or repair cap exhausted' }
        },
        {
          id: 'Reviewing',
          name: 'Reviewing',
          entry: 'Linux/Windows CI (>=98%/95%), Aspire OTLP & CodeQL green; awaiting review',
          halt: { target: 'Blocked', when: 'Stale, dismissed, or CHANGES_REQUESTED review' }
        },
        {
          id: 'Eligible',
          name: 'Eligible',
          entry: 'Exact-head independent review clear (0 inline or summary findings)',
          theme: 'teal'
        },
        {
          id: 'MergeQueued',
          name: 'MergeQueued',
          entry: 'enqueuePullRequest(expectedHeadOid, jump: false) in Squash Merge Queue',
          halt: { target: 'Blocked', when: 'Base incompatible or merge_group check failure' }
        },
        {
          id: 'MainVerified',
          name: 'MainVerified',
          entry: 'merge_group ALLGREEN -> atomic squash + main push checks green',
          halt: { target: 'KillSwitchTripped', when: 'Post-merge main regression detected' }
        },
        {
          id: 'Accepted',
          name: 'Accepted',
          entry: '9-link W3C traceparent receipt + CAS lease settled + dependents unblocked',
          theme: 'teal'
        }
      ],
      repairLoops: [
        { from: 'Validating', to: 'Implementing', label: 'Bounded CI repair (<= Max)' },
        { from: 'Reviewing', to: 'Implementing', label: 'Consolidated HEAD_2 + re-review' }
      ]
    }
  },

  // 18. docs/delivery-lifecycle.md #2
  {
    id: 'delivery-lifecycle-review-sequence',
    sourceDoc: 'docs/delivery-lifecycle.md',
    kind: 'sequence',
    alt: 'Review-repair and Squash Merge Queue sequence diagram showing HEAD_1 review findings, consolidated HEAD_2 repair push, explicit final-head re-review, and ALLGREEN squash integration',
    spec: {
      title: 'Review-Repair & Squash Merge Queue Integration Sequence',
      subtitle: 'Ruleset 28054442 sets review_on_push: false — any repair commit requires explicit final-head re-review',
      desc: 'Sequence diagram showing candidate HEAD_1 parallel checks and initial review, Gate blocking on HEAD_1 findings, Worker pushing consolidated HEAD_2 fix and explicitly re-requesting review, parallel HEAD_2 verification, and ALLGREEN Squash Merge Queue landing on main.',
      participants: [
        { id: 'Worker', label: 'Native @copilot Lane' },
        { id: 'PR', label: 'Candidate PR' },
        { id: 'Checks', label: 'Linux/Win CI + CodeQL' },
        { id: 'Rev', label: 'Independent Reviewer' },
        { id: 'Gate', label: 'core + protected-squash' },
        { id: 'MQ', label: 'Squash Merge Queue' },
        { id: 'Main', label: 'Protected main' }
      ],
      steps: [
        { type: 'msg', from: 'Worker', to: 'PR', text: 'Push candidate HEAD_1 & mark ready for review' },
        {
          type: 'group',
          kind: 'par',
          branches: [
            {
              label: 'Parallel Automated Checks & Initial Review Trigger',
              steps: [
                { type: 'msg', from: 'PR', to: 'Checks', text: 'Run exact-head Linux/Windows 98%/95% + CodeQL' },
                { type: 'msg', from: 'PR', to: 'Rev', text: 'Trigger initial review (review_on_push: false)' }
              ]
            }
          ]
        },
        { type: 'msg', from: 'Rev', to: 'PR', style: 'dashed', text: 'Inline comment or summary finding on HEAD_1' },
        { type: 'msg', from: 'Gate', to: 'PR', style: 'cross', text: 'Block eligibility (REVIEW_MISSING / unresolved thread)' },
        { type: 'msg', from: 'Worker', to: 'PR', text: 'Batch all fixes into HEAD_2 + reply & resolve HEAD_1 threads' },
        { type: 'msg', from: 'Worker', to: 'Rev', text: 'Explicitly request fresh review on HEAD_2 (review_on_push: false)' },
        {
          type: 'group',
          kind: 'par',
          branches: [
            {
              label: 'Re-Verify Final HEAD_2 Checks & Final HEAD_2 Review',
              steps: [
                { type: 'msg', from: 'PR', to: 'Checks', text: 'Re-run exact-head checks on HEAD_2' },
                { type: 'msg', from: 'Rev', to: 'Gate', style: 'dashed', text: 'Submit clear review on exact HEAD_2 (summaryDisposition: clear)' }
              ]
            }
          ]
        },
        { type: 'msg', from: 'Checks', to: 'Gate', style: 'dashed', text: 'All checks green + coverage >=98%/95% on HEAD_2' },
        { type: 'msg', from: 'Gate', to: 'MQ', text: 'enqueuePullRequest(expectedHeadOid: HEAD_2, jump: false)' },
        { type: 'msg', from: 'MQ', to: 'Checks', text: 'Trigger merge_group (checks_requested)' },
        { type: 'msg', from: 'Checks', to: 'MQ', style: 'dashed', text: 'ALLGREEN' },
        { type: 'msg', from: 'MQ', to: 'Main', text: 'Squash commit landed on refs/heads/main' },
        { type: 'msg', from: 'Main', to: 'Gate', text: 'Verify main-health-audit.mjs + emit 9-link W3C traceparent receipt' }
      ]
    }
  },

  // 19. docs/delivery-lifecycle.md #3
  {
    id: 'delivery-lifecycle-stage-dataflow',
    sourceDoc: 'docs/delivery-lifecycle.md',
    kind: 'layered',
    alt: 'Seven-stage delivery lifecycle evidence data flow diagram from raw GitHub payloads through prose stripping, CAS lease, $0 billing admission, worker execution, exact-head gates, 9-link audit, and Kaizen readout',
    spec: {
      title: 'Stage-Gate Evidence Pipeline (Ingress to Kaizen Readout)',
      subtitle: 'Seven deterministic evidence transformations including target M02 inner specialist handoff',
      desc: 'Vertical stage-gate data flow showing GitHub REST/event payloads stripped of prose, planned with work-queue-cas.mjs, admitted under $0 billing hard-stops, executed by @copilot, verified for exact-head 98%/95% coverage and review, audited across 9 traceparent links, and scored by Kaizen evaluators.',
      bands: [
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: '1. GitHub REST / Event Payloads', detail: 'Raw webhook & REST responses', theme: 'warn', badge: 'INGRESS' },
            { title: '2. Metadata Normalization', detail: 'event-envelope.mjs + issue-event.mjs + pull-signals.mjs (strip prose, verify repo ID & SHA)', theme: 'amber', badge: 'SANITIZE' }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: '3. Disjoint Lane & CAS Lease', detail: 'planner.mjs + work-queue-cas.mjs (0 path overlap, TTL <= 3600s)', theme: 'blue', badge: 'LEASE' },
            { title: '4. $0 Hard-Stop Admission', detail: 'billing-hardstop-smoke.mjs + cloud-agent-admission.mjs (verified included quota)', theme: 'blue', badge: 'ADMIT' }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: '5. Scoped Worker Execution', detail: 'Native @copilot worker (Target M02: curated-lessons.mjs + SpecialistWorkflowEngine)', theme: 'amber', badge: 'EXECUTE' },
            { title: '6. Exact-Head Merge Gates', detail: 'coverage-evidence.mjs + review-history.mjs + protected-squash.mjs (98%/95% + rulesets)', theme: 'teal', badge: 'VERIFY' }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            { title: '7. Post-Merge & 9-Link Audit', detail: 'anti-rogue-audit.mjs + main-health-audit.mjs (W3C traceparent receipt)', theme: 'purple', badge: 'AUDIT' },
            { title: '8. Scorecard & Kaizen Cohort', detail: 'ai-credit-scorecard.mjs (#18) + optimistic-improver.mjs (#137 auto-revert guard)', theme: 'teal', badge: 'KAIZEN' }
          ]
        }
      ],
      connectors: [
        { label: 'Normalized IDs & 40-hex SHAs' },
        { label: 'Fenced lease generation + verified $0 overage hard-stops' },
        { label: 'Squash-merged main SHA + exact-head gate receipts' }
      ]
    }
  },

  // 20. docs/workflows.md #1
  {
    id: 'workflows-privilege-separation',
    sourceDoc: 'docs/workflows.md',
    kind: 'layered',
    alt: 'Workflow privilege-separation architecture diagram across ten SoftwareFactory GitHub Actions workflows, Organization Ruleset 16162572, Default-Branch-Ruleset 28054442, and Native Squash Merge Queue',
    spec: {
      title: 'GitHub Actions Workflow Privilege-Separation Architecture',
      subtitle: 'Read-only evaluation jobs separated from scoped queue actions, pinned reusable workflows, and Squash Merge Queue',
      desc: 'Workflow topology grouping ten SoftwareFactory workflows into Exact-Head Candidate/main Gates, Protected main Orchestrators & Zero-Trust Gatekeepers, Consumer Contract/Setup/Provenance workflows, and GitHub Native Squash Merge Queue.',
      bands: [
        {
          title: '1. Exact-Head Candidate, merge_group & Protected main Gates (contents: read)',
          theme: 'teal',
          columns: 2,
          items: [
            { title: 'validate.yml', detail: 'Node 26.13.1 98%/95% + Linux Aspire OTLP/SQLite + build-test + upload-coverage', theme: 'white' },
            { title: 'dotnet-agents.yml', detail: 'Linux & Windows .NET 11.0.101 MAF 1.28.0 Coverlet 98%/95% + --smoke/--benchmark', theme: 'white' },
            { title: 'windows-aspire.yml', detail: 'Windows Server Aspire 17.0.0 HTTPS OTLP API + SQLite metrics', theme: 'white' },
            { title: 'Organization Ruleset 16162572', detail: 'CodeQL code scanning + secret scanning alert resolution', theme: 'amber' }
          ]
        },
        {
          title: '2. Protected main Orchestrators & Zero-Trust Queue Gatekeepers',
          theme: 'blue',
          columns: 3,
          items: [
            { title: 'factory-orchestrator (.md + .lock.yml)', detail: 'gh-aw v1.2.2 • safe-outputs staged: true • contents: read', theme: 'white' },
            { title: 'factory-automode-enqueue.yml', detail: 'evaluate (read-only) -> apply-queue-actions (sole queue enqueue/dequeue mutator)', theme: 'teal', badge: 'QUEUE GATEKEEPER' },
            { title: 'shadow-reconcile.yml', detail: 'Default-off manual workflow_dispatch fallback (contents: read)', theme: 'white' }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'GitHub Native Squash Merge Queue (ALLGREEN • Default-Branch-Ruleset 28054442)',
              detail: 'Mutated solely via factory-automode-enqueue.yml (apply-queue-actions) • enforces build-test, upload-coverage-javascript, windows-aspire-runtime, CodeQL & >=98% coverage',
              theme: 'teal'
            }
          ]
        },
        {
          title: '3. Separate Non-Queue Workflows: Consumer Replay, @copilot Setup & SRI Provenance',
          theme: 'purple',
          columns: 2,
          items: [
            { title: 'reusable-replay-smoke.yml -> shadow-tests.yml', detail: 'Immutable 40-hex SHA workflow_call synthetic replay (persist-credentials: false; zero queue mutation)', theme: 'white' },
            { title: 'copilot-setup-steps.yml + otel-sdk-lock-evidence.yml', detail: 'Pre-firewall Node 26.13.1 + .NET 11.0.101 setup for @copilot & @opentelemetry SRI audit (zero queue mutation)', theme: 'white' }
          ]
        }
      ],
      connectors: [
        { label: 'workflow_run completed signals trigger read-only evaluation' },
        { label: 'factory-automode-enqueue.yml (apply-queue-actions): enqueuePullRequest / dequeuePullRequest' },
        { none: true }
      ],
      leftRail: {
        fromBand: 0,
        toBand: 2,
        label: 'Required ruleset checks & CodeQL',
        dashed: false
      }
    }
  },

  // 21. docs/workflows.md #2
  {
    id: 'workflows-pr-merge-queue-sequence',
    sourceDoc: 'docs/workflows.md',
    kind: 'sequence',
    alt: 'Candidate PR, merge_group, and protected-main cache isolation sequence diagram showing read-only cache restore on PR and merge_group and cache save strictly on protected main',
    spec: {
      title: 'Candidate PR, merge_group & Protected-main Cache Sequence',
      subtitle: 'PRs and merge_group runs restore caches read-only; cache writes occur strictly on protected refs/heads/main',
      desc: 'Ten-step sequence diagram showing actions/cache/restore read-only usage on pull_request and merge_group, exact-head runtime verification, ALLGREEN Squash Merge Queue integration, and actions/cache save strictly on protected main.',
      participants: [
        { id: 'PR', label: 'Pull Request (Same-Repo)' },
        { id: 'Cache', label: 'Actions Cache (Lockfile Key)' },
        { id: 'CI', label: 'Linux + Windows CI Suites' },
        { id: 'MQ', label: 'Squash Merge Queue (28054442)' },
        { id: 'Main', label: 'Protected refs/heads/main' }
      ],
      steps: [
        { type: 'msg', from: 'PR', to: 'Cache', text: 'actions/cache/restore ONLY (read-only; never writes cache on PR)' },
        { type: 'msg', from: 'Cache', to: 'CI', style: 'dashed', text: 'Restore ~/.npm, NuGet & Aspire.Cli 17.0.0 on exact lockfile hash hit' },
        { type: 'msg', from: 'CI', to: 'CI', text: 'Verify git rev-parse HEAD == EXPECTED_HEAD + Node 26.13.1 + .NET 11.0.101' },
        { type: 'msg', from: 'CI', to: 'PR', style: 'dashed', text: 'build-test + upload-coverage-javascript + windows-aspire-runtime green' },
        { type: 'msg', from: 'PR', to: 'MQ', text: 'Enqueue after independent exact-head review & 0 unresolved threads' },
        { type: 'msg', from: 'MQ', to: 'Cache', text: 'actions/cache/restore ONLY on merge_group (checks_requested)' },
        { type: 'msg', from: 'MQ', to: 'CI', text: 'Re-execute required Linux & Windows runtime/coverage checks on queue SHA' },
        { type: 'msg', from: 'CI', to: 'MQ', style: 'dashed', text: 'ALLGREEN' },
        { type: 'msg', from: 'MQ', to: 'Main', text: 'Atomic squash commit pushed to refs/heads/main' },
        { type: 'msg', from: 'Main', to: 'Cache', text: 'actions/cache save (ONLY when ref == refs/heads/main & ref_protected == true)' }
      ]
    }
  },

  // 22. docs/workflows.md #3
  {
    id: 'workflows-poison-safe-cache',
    sourceDoc: 'docs/workflows.md',
    kind: 'layered',
    alt: 'Poison-safe CI cache data flow diagram showing exact SHA-256 lockfile keys, protected main cache writes, read-only PR and merge_group restores, and fail-closed fork PR rejection',
    spec: {
      title: 'Poison-Safe CI Cache & Fork-PR Isolation Flow (#15, #174)',
      subtitle: 'Unmerged branches never write shared cache keys; fork PRs fail build-test closed before queue admission',
      desc: 'Data flow from exact lockfile inputs into SHA-256 OS/arch/runtime cache keys, showing protected main writing to GitHub Actions Cache Store while pull_request and merge_group restore read-only and fork PRs fail closed.',
      bands: [
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            {
              title: 'Exact Lockfile & Build Inputs',
              detail: 'package.json + package-lock.json • global.json + apphost.cs + *.csproj + packages.lock.json',
              theme: 'blue'
            },
            {
              title: 'Deterministic SHA-256 Cache Key',
              detail: 'OS + Arch + Node 26.13.1 / .NET 11.0.101 / Aspire 17.0.0 + Exact Lockfile Hash',
              theme: 'teal'
            }
          ]
        },
        {
          title: 'Write/Read Privilege Separation Across Workflow Events',
          theme: 'band',
          columns: 2,
          items: [
            {
              title: 'push on Protected refs/heads/main (Repo ID 1471342715)',
              detail: 'actions/cache Restore + Save -> populates ~/.npm, NuGet & Aspire.Cli 17.0.0 store',
              theme: 'teal',
              badge: 'AUTHORIZED WRITER'
            },
            {
              title: 'Same-Repo pull_request & merge_group',
              detail: 'actions/cache/restore ONLY (strictly read-only; zero cache-poisoning surface)',
              theme: 'blue',
              badge: 'READ-ONLY RESTORE'
            }
          ]
        },
        {
          title: 'Untrusted Fork Pull Request Guard (head.repo.full_name != github.repository)',
          theme: 'red',
          columns: 2,
          rowFlow: 'lr',
          items: [
            {
              title: 'Fork PR Candidate',
              detail: 'Skips linux-aspire-runtime, upload-coverage-javascript & windows-aspire-runtime',
              theme: 'warn'
            },
            {
              title: 'FORK_PR_PLATFORM_GATES_UNTRUSTED',
              detail: 'build-test requires linux-aspire-runtime == success -> fails closed before queue',
              theme: 'red'
            }
          ]
        }
      ],
      connectors: [
        { label: 'Bind cache key to immutable runtime & lockfile hashes' },
        { none: true }
      ]
    }
  },

  // 23. docs/local-development.md #1
  {
    id: 'local-dev-aspire-topology',
    sourceDoc: 'docs/local-development.md',
    kind: 'layered',
    alt: 'Shipped local and hosted synthetic Aspire 17.0.0 topology showing apphost.cs orchestrating Node 26 synthetic-shadow and .NET 11 maf-specialist-shadow over authenticated loopback OTLP',
    spec: {
      title: 'Aspire 17.0.0 Local & Hosted Synthetic Topology',
      subtitle: 'Two explicit-start shadow resources exporting sanitized HTTP/protobuf OTLP strictly to numeric loopback',
      desc: 'Topology diagram showing apphost.cs registering synthetic-shadow (Node 26.13.1) and maf-specialist-shadow (.NET 11.0.101 + MAF 1.28.0 GA) with WithExplicitStart(), keeping pure evaluators side-effect-free while exporting authenticated loopback OTLP to Aspire Dashboard and Run-mode SQLite.',
      bands: [
        {
          columns: 1,
          items: [
            {
              title: 'Aspire 17.0.0 AppHost (apphost.cs on .NET SDK 11.0.101)',
              detail: 'Registers both resources with WithExplicitStart() • zero Docker or external collector required',
              theme: 'blue'
            }
          ]
        },
        {
          title: 'Explicit-Start Shadow Resources & Pure Evaluation Cores',
          theme: 'band',
          columns: 2,
          items: [
            {
              title: 'synthetic-shadow (AddNodeApp • Node 26.13.1)',
              detail: 'Pure Node evaluators (0 telemetry I/O) wrapped by local-otel-sdk.mjs + telemetry.mjs',
              theme: 'teal'
            },
            {
              title: 'maf-specialist-shadow (AddDotnetProject • .NET 11)',
              detail: 'MAF 1.28.0 Pregel supersteps + SHA-256 checkpoints wrapped by LocalOtlpBootstrap',
              theme: 'amber'
            }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            {
              title: 'Sanitized OTLP HTTP/protobuf Exporter',
              detail: 'x-otlp-api-key header • 3-second deadline • scoped NODE_EXTRA_CA_CERTS PEM trust',
              theme: 'purple'
            },
            {
              title: 'Aspire Dashboard + Run-Mode SQLite',
              detail: 'Authenticated numeric loopback (127.0.0.1 / [::1]) • traces, metrics & correlated logs',
              theme: 'teal'
            }
          ]
        }
      ],
      connectors: [
        { label: 'AddNodeApp & AddDotnetProject (WithExplicitStart)' },
        { label: 'Allowlisted spans, cumulative metrics & W3C traceId/spanId logs' }
      ]
    }
  },

  // 24. docs/local-development.md #2
  {
    id: 'local-dev-hosted-otlp-sequence',
    sourceDoc: 'docs/local-development.md',
    kind: 'sequence',
    alt: 'Hosted Linux and Windows OTLP verification sequence diagram showing ephemeral PEM TLS generation, apphost.cs launch, synthetic-shadow drain, OS-specific trace readback, and SQLite metric verification',
    spec: {
      title: 'Hosted Linux & Windows Aspire OTLP Verification (#17, #118)',
      subtitle: 'Zero Python, zero OS root-store mutation on Windows, and zero raw telemetry uploaded as CI artifacts',
      desc: 'Nine-step sequence diagram tracing GitHub-hosted Linux and Windows runners generating ephemeral loopback TLS certs, starting apphost.cs and synthetic-shadow, verifying STOPPED and LOCAL_SDK_SHUTDOWN_COMPLETE markers, running ZIP or HTTPS API trace correlation, and checking Run-mode SQLite metrics.',
      participants: [
        { id: 'CI', label: 'GitHub Runner (Linux / Win)' },
        { id: 'TLS', label: 'Ephemeral PEM CA' },
        { id: 'Host', label: 'Aspire 17.0.0 AppHost' },
        { id: 'App', label: 'synthetic-shadow (Node 26)' },
        { id: 'Ver', label: 'Node-Only Verifiers' }
      ],
      steps: [
        { type: 'msg', from: 'CI', to: 'TLS', text: 'Generate scoped loopback cert (NODE_EXTRA_CA_CERTS; never touch OS root store)' },
        { type: 'msg', from: 'CI', to: 'Host', text: 'Launch apphost.cs (ASPIRE_ALLOW_UNSECURED_TRANSPORT=false, login required)' },
        { type: 'msg', from: 'CI', to: 'App', text: 'Explicit start synthetic-shadow -> emit span, counter, histogram & log -> 3s drain' },
        { type: 'msg', from: 'App', to: 'CI', style: 'dashed', text: 'Emit STOPPED + LOCAL_SDK_SHUTDOWN_COMPLETE markers' },
        {
          type: 'group',
          kind: 'alt',
          branches: [
            {
              label: 'Linux Runner (validate.yml)',
              steps: [
                { type: 'msg', from: 'CI', to: 'Ver', text: 'verify-dashboard-export.mjs <archive.zip> (W3C traceId/spanId correlation)' }
              ]
            },
            {
              label: 'else Windows Runner (windows-aspire.yml)',
              steps: [
                { type: 'msg', from: 'CI', to: 'Ver', text: 'verify-dashboard-api.mjs (authenticated loopback HTTPS API readback)' }
              ]
            }
          ]
        },
        { type: 'msg', from: 'CI', to: 'Host', text: 'Bounded clean AppHost shutdown' },
        { type: 'msg', from: 'CI', to: 'Ver', text: 'verify-dashboard-metric-receipt.mjs <aspire-data-root> (Run-mode SQLite metrics)' },
        { type: 'msg', from: 'CI', to: 'CI', text: 'Delete runner-temp exports & SQLite DB (zero raw telemetry uploaded)' }
      ]
    }
  },

  // 25. docs/local-development.md #3
  {
    id: 'local-dev-sanitized-telemetry',
    sourceDoc: 'docs/local-development.md',
    kind: 'layered',
    alt: 'Sanitized telemetry data flow diagram showing allowlist attribute filtering blocking prompts, issue prose, tokens, and PII at the source before loopback HTTP/protobuf export',
    spec: {
      title: 'Sanitized Loopback Telemetry & Privacy Filter Flow',
      subtitle: 'Sensitive payloads are blocked at source; only low-cardinality allowlisted dimensions reach loopback OTLP',
      desc: 'Privacy boundary data flow showing adapter/workflow events passing through telemetry.mjs and LocalOtlpBootstrap allowlist filters while prompts, issue prose, tokens, exception text, and raw user/repo IDs are dropped at source.',
      bands: [
        {
          columns: 1,
          items: [
            {
              title: 'Dropped Never-Exported Data (Blocked at Source)',
              detail: 'Prompts, issue/PR prose, tokens, exception text, genealogy/private records & raw IDs',
              theme: 'red',
              badge: 'NEVER EXPORTED',
              dashed: true
            }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'Adapter / Workflow Boundary Event',
              detail: 'Stage transition, superstep, latency & gate decision',
              theme: 'blue',
              badge: 'CANDIDATE SIGNAL'
            }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'telemetry.mjs + LocalOtlpBootstrap • Strict Low-Cardinality Allowlist Filter',
              detail: 'Permits bounded stage, outcome, reason, lane & superstep attributes + non-zero W3C traceId / spanId only',
              theme: 'amber'
            }
          ]
        },
        {
          columns: 1,
          rowFlow: 'lr',
          items: [
            { title: 'HTTP/protobuf Loopback Exporter', detail: '127.0.0.1 / [::1] only • x-otlp-api-key • 3-second deadline', theme: 'purple' },
            { title: 'Authenticated Aspire Dashboard', detail: 'Loopback UI + isolated ephemeral Run-mode SQLite store', theme: 'teal' }
          ]
        }
      ],
      connectors: [
        { none: true },
        { label: 'Adapter / workflow boundary event enters allowlist filter' },
        { label: 'Export allowlisted attributes over authenticated local loopback only' }
      ],
      leftRail: {
        fromBand: 0,
        toBand: 2,
        label: 'Blocked at source (never exported)',
        dashed: true
      }
    }
  },

  // 26. docs/consumer-adoption-contract.md #1
  {
    id: 'consumer-contract-verification',
    sourceDoc: 'docs/consumer-adoption-contract.md',
    kind: 'cascade',
    alt: 'Onboarding contract verification pipeline showing five sequential fail-closed gates and their exact denial codes from envelope guard through dual 40-hex SHA pin, gate floor, credential isolation, and 6 shadow denials',
    spec: {
      title: 'Consumer Onboarding Contract Verification Pipeline (#13)',
      subtitle: 'Every gate fails closed immediately with a deterministic reason code; eligible output remains shadow-only',
      desc: 'Five-gate fail-closed verification cascade for Consumer Onboarding Package v1 checking plain-object envelope, dual 40-hex workflow and checkout SHAs, local gate preservation, per-repo credential isolation, and all 6 single-mutation shadow denials.',
      entry: {
        title: 'Consumer Onboarding Package (contractVersion: 1)',
        detail: 'Supplied to verifyConsumerOnboardingPackage(pkg, peerPackages)',
        theme: 'blue'
      },
      gates: [
        {
          badge: 'GATE 1',
          check: 'Plain-Object Envelope & Migration-Freeze Guard',
          detail: 'Rejects Proxy/getter descriptors, unknown versions & active migration freezes',
          passLabel: 'Valid envelope',
          denyCode: 'PACKAGE_INVALID / ENROLLMENT_NOT_AUTHORIZED',
          denyWhen: 'Proxy/getter trap, bad schema, or migrationFreezeClear != true'
        },
        {
          badge: 'GATE 2',
          check: 'verifyWorkflowPin: Dual 40-Hex SHAs + Least Privilege',
          detail: 'Requires immutable 40-hex workflow SHA & checkoutRef SHA, contents: read, persistCredentials: false',
          passLabel: 'PIN_VERIFIED',
          denyCode: 'PIN_REF_NOT_IMMUTABLE_SHA / PIN_SHA_MISMATCH',
          denyWhen: 'Branch/tag ref, untrusted repo, or workflow vs checkout SHA mismatch'
        },
        {
          badge: 'GATE 3',
          check: 'Policy & Stronger Local Gate Floor',
          detail: 'mode: disabled, killSwitch: true, coverage >= max(95/90, existingGates), maxActive <= maxConcurrency',
          passLabel: 'Gates preserved',
          denyCode: 'LOCAL_GATE_WEAKENED / SHADOW_POSTURE_REQUIRED',
          denyWhen: 'Lowered coverage/check producer, active mode, or commented-bot approval'
        },
        {
          badge: 'GATE 4',
          check: 'Per-Repository Credential Isolation',
          detail: 'scope: repo-read-only-shadow, sharedAdminToken: false, unique credentialId across peers',
          passLabel: 'Credential isolated',
          denyCode: 'CREDENTIAL_ISOLATION_VIOLATION',
          denyWhen: 'Shared admin token, multi-repo scope, or reused peer credentialId'
        },
        {
          badge: 'GATE 5',
          check: '6 Single-Mutation Shadow Denials + 1-Commit Rollback Spec',
          detail: 'Stale/dismissed/commented-bot review, wrong repo, 0 quota, killSwitch + commitsToRevert === 1',
          passLabel: 'All 6 denials proven',
          denyCode: 'SHADOW_REPLAY_INCOMPLETE / ROLLBACK_INVALID',
          denyWhen: 'Mutated baseline, missing denial proof, or >1 rollback commit'
        }
      ],
      terminal: {
        title: 'ONBOARDING_CONTRACT_VERIFIED (shadow: true, liveActivation: false)',
        detail: 'Ready for disabled-at-rest Stage 1 PR; Stage 2 requires separate owner auth & real unattended @copilot merge',
        theme: 'teal'
      }
    }
  },

  // 27. docs/consumer-adoption-contract.md #2
  {
    id: 'consumer-contract-rollback-sequence',
    sourceDoc: 'docs/consumer-adoption-contract.md',
    kind: 'sequence',
    alt: 'Single-consumer rollback isolation sequence diagram proving stopping and reverting one consumer leaves SoftwareFactory and peer consumers completely unaffected',
    spec: {
      title: 'Single-Consumer Independent Rollback Sequence',
      subtitle: 'Stopping and reverting one consumer never revokes credentials or alters policy in peer repositories',
      desc: 'Eight-step sequence diagram showing a target consumer owner disabling mode, tripping killSwitch, revoking only the target credentialId, merging a 1-commit revert PR, and verifyIndependentRollback confirming zero impact on SoftwareFactory, FamilyTree, and FamilyHub.',
      participants: [
        { id: 'Owner', label: 'Target Repo Owner (Spellbook)', actor: true },
        { id: 'Target', label: 'Target Consumer Repo' },
        { id: 'Ver', label: 'verifyIndependentRollback' },
        { id: 'Peers', label: 'SoftwareFactory + Peer Repos' }
      ],
      steps: [
        { type: 'msg', from: 'Owner', to: 'Target', text: 'Set mode: "disabled" & killSwitch: true' },
        { type: 'msg', from: 'Owner', to: 'Target', text: 'Revoke only target repo credentialId (cred-shadow-spellbook)' },
        { type: 'msg', from: 'Owner', to: 'Target', text: 'Merge reviewed 1-commit revert of 2-file onboarding pin' },
        { type: 'msg', from: 'Target', to: 'Ver', text: 'Supply rollback receipt (queuedLiveMutations: 0)' },
        { type: 'msg', from: 'Ver', to: 'Target', text: 'Confirm evaluate() === STOPPED & target credential revoked' },
        { type: 'msg', from: 'Ver', to: 'Peers', text: 'Re-verify peer packages & unique credentialIds unchanged' },
        { type: 'msg', from: 'Peers', to: 'Ver', style: 'dashed', text: 'ONBOARDING_CONTRACT_VERIFIED (0 cross-repo impact)' },
        { type: 'msg', from: 'Ver', to: 'Owner', style: 'dashed', text: 'SINGLE_REPO_ROLLBACK_VERIFIED' }
      ]
    }
  },

  // 28. docs/maf-inner-orchestration.md #1
  {
    id: 'maf-specialist-supersteps',
    sourceDoc: 'docs/maf-inner-orchestration.md',
    kind: 'layered',
    alt: 'Microsoft Agent Framework .NET 11 specialist Pregel superstep topology showing PlannerExecutor, CoderExecutor, parallel TestAndCoverage and SecurityAndReview fan-out, GateAggregator barrier, bounded repair bridge, and DecisionOutput',
    spec: {
      title: '.NET 11 MAF 1.28.0 GA • Specialist Pregel Superstep Topology (#14)',
      subtitle: 'Parallel fan-out/fan-in verification with SHA-256 JSON checkpoints and bounded repair iterations (<=5)',
      desc: 'Pregel workflow graph in src/SoftwareFactory.Agents showing PlannerExecutor routing blocked contracts via BlockedOrderToDecisionExecutor to DecisionOutputExecutor or advancing !IsBlocked to CoderExecutor, parallel AddFanOutEdge to TestAndCoverageExecutor and SecurityAndReviewExecutor, AddFanInBarrierEdge at GateAggregatorExecutor, bounded RepairLoopBridgeExecutor looping back to CoderExecutor, and terminal DecisionOutputExecutor.',
      bands: [
        {
          columns: 1,
          items: [
            {
              title: 'PlannerExecutor (Superstep 1)',
              detail: 'Validates WorkItemContract, RepoId, OwnedPaths & offline shadow client',
              theme: 'blue',
              badge: 'ENTRY'
            }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'CoderExecutor (Superstep 2)',
              detail: 'Executes !IsBlocked lane within disjoint OwnedPaths (protected control-plane paths blocked)',
              theme: 'amber'
            }
          ]
        },
        {
          title: 'Superstep 3: Parallel Verification (AddFanOutEdge — Same Pregel Superstep)',
          theme: 'teal',
          columns: 2,
          items: [
            { title: 'TestAndCoverageExecutor', detail: 'Verifies tests + exact line/branch floors (SF >=98%/95%)', theme: 'white', badge: 'FAN-OUT A' },
            { title: 'SecurityAndReviewExecutor', detail: 'Verifies security clear + independent exact-head review', theme: 'white', badge: 'FAN-OUT B' }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'GateAggregatorExecutor (Superstep 4 • AddFanInBarrierEdge)',
              detail: 'Synchronizes fan-in results & writes atomic SHA-256 JSON checkpoint',
              theme: 'purple'
            }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'RepairLoopBridgeExecutor (Bounded Repair Bridge)',
              detail: 'Repairable test/coverage deficit only (Iteration < MaxRepairIterations <= 5)',
              theme: 'warn',
              dashed: true
            }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'BlockedOrderToDecisionExecutor (Fail-Closed Short-Circuit)',
              detail: 'Receives IsBlocked == true contracts from PlannerExecutor (0 repair retries)',
              theme: 'red',
              badge: 'ISBLOCKED'
            }
          ]
        },
        {
          columns: 1,
          items: [
            {
              title: 'DecisionOutputExecutor (Terminal Frozen Decision)',
              detail: 'Emits eligible or blocked shadow receipt with W3C traceparent spans (priorSuperstepsRepeated: 0 on resume)',
              theme: 'teal'
            }
          ]
        }
      ],
      connectors: [
        { label: '!IsBlocked advances to CoderExecutor' },
        { label: 'AddFanOutEdge dispatches both verification specialists concurrently' },
        { label: 'AddFanInBarrierEdge synchronizes both specialist outcomes' },
        { label: 'NeedsRepair <= MaxRepairIterations -> RepairLoopBridgeExecutor', dashed: true },
        { none: true },
        { label: 'BlockedOrderToDecisionExecutor -> DecisionOutputExecutor' }
      ],
      leftRail: {
        fromBand: 0,
        toBand: 5,
        label: 'IsBlocked -> BlockedOrderToDecision',
        dashed: true
      },
      rightRails: [
        {
          fromBand: 4,
          toBand: 1,
          label: 'RepairLoopBridge -> CoderExecutor',
          dashed: true
        },
        {
          fromBand: 3,
          toBand: 6,
          label: 'GateAggregator Terminal -> DecisionOutput',
          dashed: false
        }
      ]
    }
  },

  // 29. docs/consumer-onboarding.md #1
  {
    id: 'consumer-onboarding-rollout',
    sourceDoc: 'docs/consumer-onboarding.md',
    kind: 'layered',
    alt: 'Consumer isolation and M03 Spellbook to M04 FamilyTree to M05 FamilyHub rollout architecture diagram with dual 40-hex SHA pins and per-repository gates',
    spec: {
      title: 'Consumer Isolation & M03 -> M04 -> M05 Rollout Architecture',
      subtitle: 'Shared versioned SoftwareFactory core with repository-local disabled policies, unique credentials & stricter gates',
      desc: 'Rollout architecture from Customer One Jamula/SoftwareFactory (Repo ID 1471342715) via dual 40-hex SHA pins to M03.02 Consumer #1 Jamula/Spellbook (#11 P0), followed by M04.01 Consumer #2 Jamula/FamilyTree (#36 P1) and M05.01 Consumer #3 FamilyHub (#12 P1).',
      bands: [
        {
          title: 'Customer One: Jamula/SoftwareFactory (M01 + M02 • Repo ID 1471342715)',
          theme: 'blue',
          columns: 3,
          items: [
            { title: 'evaluator-core (core.mjs v1)', detail: 'Pure deterministic evaluator (>=98% line / >=95% branch)', theme: 'white' },
            { title: 'shadow-tests.yml (workflow_call)', detail: 'Pinned 40-hex workflow SHA + internal checkoutRef SHA', theme: 'white' },
            { title: 'consumer-onboarding.mjs (#13)', detail: 'Stage 0 plan, Stage 1 shadow & Stage 2 acceptance verifier', theme: 'white' }
          ]
        },
        {
          title: 'M03.02 P0 — Consumer #1: Jamula/Spellbook (#11 • First External Pilot)',
          theme: 'teal',
          columns: 2,
          items: [
            { title: '.github/softwarefactory-policy.json', detail: 'mode: disabled, killSwitch: true, 1-commit rollback', theme: 'white' },
            { title: 'Stricter Local Gates Preserved', detail: '>=97%/90% app coverage + WebKit/iOS/release checks + formal APPROVED + maxActive: 2', theme: 'white' }
          ]
        },
        {
          title: 'Subsequent Independent Consumers (After M01 #10 + #13 + #11 Spellbook Acceptance)',
          theme: 'amber',
          columns: 2,
          items: [
            {
              title: 'M04.01 P1 — Consumer #2: Jamula/FamilyTree (#36)',
              detail: 'mode: disabled, killSwitch: true • >=95%/90% coverage • genealogy private-data isolation • maxActive: 1',
              theme: 'white'
            },
            {
              title: 'M05.01 P1 — Consumer #3: FamilyHub (#12)',
              detail: 'migrationFreezeClear: true hard gate • strict trunk base freshness • formal exact-head APPROVED • prod isolation',
              theme: 'white'
            }
          ]
        }
      ],
      connectors: [
        { label: 'Dual 40-hex SHA pin after M01 (#10) acceptance + owner authorization' },
        { label: 'Independent per-repo credentials & rollout gates (#36 FamilyTree, #12 FamilyHub + freeze lift)' }
      ]
    }
  },

  // 30. docs/consumer-onboarding.md #2
  {
    id: 'consumer-onboarding-3stage-sequence',
    sourceDoc: 'docs/consumer-onboarding.md',
    kind: 'sequence',
    alt: 'Three-stage consumer onboarding and independent 1-commit rollback sequence diagram from <=5-minute read-only plan through <=15-minute Stage 1 shadow PR and Stage 2 unattended Copilot acceptance',
    spec: {
      title: '3-Stage Consumer Onboarding & 1-Commit Rollback Sequence',
      subtitle: 'Stage 0 dry-run (<=5m) -> Stage 1 disabled shadow PR (<=15m) -> Stage 2 real @copilot merge ($0 spend)',
      desc: 'Sequence diagram tracing Repository Owner requesting a read-only plan from <=5 settings, verifying 6 shadow denials, merging a disabled-at-rest 2-file PR for STAGE_1_SHADOW_ONBOARDED, separately authorizing real @copilot delivery for STAGE_2_AUTONOMOUS_ACCEPTED, and optional 1-commit independent rollback.',
      participants: [
        { id: 'Owner', label: 'Repository Owner', actor: true },
        { id: 'Plan', label: 'buildReadOnlyOnboardingPlan' },
        { id: 'PR', label: 'Consumer Repo (Default Branch)' },
        { id: 'Ver', label: 'Onboarding Verifier + Scorecard' },
        { id: 'Bot', label: '@copilot (copilot-swe-agent)' }
      ],
      steps: [
        { type: 'msg', from: 'Owner', to: 'Plan', text: '1 natural-language request + <=5 settings (0 mutations, $0 spend)' },
        { type: 'msg', from: 'Plan', to: 'Owner', style: 'dashed', text: '2 files (softwarefactory-shadow-replay.yml + softwarefactory-policy.json) in <=5 min' },
        { type: 'msg', from: 'Owner', to: 'Ver', text: 'Run 6 single-mutation shadow denials + dual 40-hex SHA pin check' },
        { type: 'msg', from: 'Ver', to: 'Owner', style: 'dashed', text: 'ONBOARDING_CONTRACT_VERIFIED (0 overwritten files, 0 external services)' },
        { type: 'msg', from: 'Owner', to: 'PR', text: 'Merge disabled-at-rest 2-file PR in <=15 min (mode: disabled, killSwitch: true)' },
        { type: 'msg', from: 'PR', to: 'Ver', text: 'evaluateConsumerOnboardingSuccess -> STAGE_1_SHADOW_ONBOARDED (accepted: false)' },
        { type: 'note', over: ['Owner', 'Bot'], text: 'Separate owner authorization + GitHub Billing $0 overage hard-stops verified' },
        { type: 'msg', from: 'Bot', to: 'PR', text: 'Land >=1 real bounded unattended issue on healthy protected defaultBranch' },
        { type: 'msg', from: 'PR', to: 'Ver', text: 'evaluateConsumerOnboardingSuccess(synthetic: false) -> STAGE_2_AUTONOMOUS_ACCEPTED' },
        {
          type: 'group',
          kind: 'opt',
          branches: [
            {
              label: 'Independent Single-Repository Rollback',
              steps: [
                { type: 'msg', from: 'Owner', to: 'PR', text: 'Revert 1 onboarding commit + revoke only target credentialId' },
                { type: 'msg', from: 'PR', to: 'Ver', style: 'dashed', text: 'verifyIndependentRollback -> STOPPED (SoftwareFactory & peers unaffected)' }
              ]
            }
          ]
        }
      ]
    }
  },

  // 31. docs/consumer-onboarding.md #3
  {
    id: 'consumer-onboarding-discovery-dataflow',
    sourceDoc: 'docs/consumer-onboarding.md',
    kind: 'layered',
    alt: 'Discovery-to-scorecard onboarding data flow diagram from <=5 mandatory user settings and read-only discovered repository metadata into 2 generated files, contract verifier, and Stage 1/2 scorecard',
    spec: {
      title: 'Consumer Discovery-to-Scorecard Data Flow (#13)',
      subtitle: 'Supports both greenfield and existing repositories without overwriting files or creating competing backlogs',
      desc: 'Flow diagram combining <=5 mandatory user settings and optional read-only discoveredRepository metadata in buildReadOnlyOnboardingPlan to produce 2 repository-local files verified by verifyWorkflowPin, verifyConsumerOnboardingPackage, and evaluateConsumerOnboardingSuccess.',
      bands: [
        {
          title: 'Stage 0 Inputs (Read-Only, $0 Spend, <=5 Mandatory User Settings)',
          theme: 'blue',
          columns: 2,
          items: [
            {
              title: '<=5 Mandatory User Settings',
              detail: 'repository, repositoryId, pinnedFactorySha, stackProfile (+ optional stricterCoverageThresholds)',
              theme: 'white'
            },
            {
              title: 'Read-Only discoveredRepository (Existing-Repo Mode)',
              detail: 'Existing required checks, coverage floors, concurrency cap, reviewers & file list',
              theme: 'white'
            }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            {
              title: 'buildReadOnlyOnboardingPlan',
              detail: 'Greenfield or existing-repo mode • <=5 min • overwriteExistingFiles: false',
              theme: 'amber'
            },
            {
              title: '2 Generated Repository-Local Files',
              detail: '.github/workflows/softwarefactory-shadow-replay.yml + .github/softwarefactory-policy.json',
              theme: 'teal'
            }
          ]
        },
        {
          columns: 2,
          rowFlow: 'lr',
          items: [
            {
              title: 'verifyWorkflowPin + verifyConsumerOnboardingPackage',
              detail: 'Dual 40-hex SHAs, stronger gate floor, isolated credentialId & 6 shadow denials',
              theme: 'purple'
            },
            {
              title: 'evaluateConsumerOnboardingSuccess',
              detail: 'Separates STAGE_1_SHADOW_ONBOARDED from STAGE_2_AUTONOMOUS_ACCEPTED',
              theme: 'teal'
            }
          ]
        }
      ],
      connectors: [
        { label: 'Preserve max(95%/90%, discovered local coverage & check gates)' },
        { label: 'Verify deterministic shadow replay + 1-commit rollback before Stage 2' }
      ]
    }
  },

  // 32. docs/aspire-consumer-reference.md #1
  {
    id: 'aspire-consumer-telemetry-sequence',
    sourceDoc: 'docs/aspire-consumer-reference.md',
    kind: 'sequence',
    alt: 'Consumer AppHost telemetry and Node-only verification sequence diagram showing isolated loopback TLS startup, explicit-start synthetic evaluation, trace/log correlation, and SQLite cumulative metric checks',
    spec: {
      title: 'Consumer AppHost Loopback Telemetry & Verification Sequence',
      subtitle: 'Reference synthetic pattern (#17, #118) — zero live provider calls, zero Python, and zero uploaded raw DBs',
      desc: 'Eight-step sequence diagram showing Consumer CI or developer starting an isolated loopback AppHost with scoped NODE_EXTRA_CA_CERTS, triggering a single explicit-start synthetic evaluation, verifying STOPPED and LOCAL_SDK_SHUTDOWN_COMPLETE, correlating traces and logs, checking SQLite metrics after bounded shutdown, and deleting temp files.',
      participants: [
        { id: 'Owner', label: 'Consumer CI / Developer' },
        { id: 'Host', label: 'Isolated AppHost (Loopback TLS)' },
        { id: 'Shadow', label: 'Explicit-Start Synthetic Resource' },
        { id: 'Store', label: 'Loopback OTLP + SQLite' },
        { id: 'Ver', label: 'Node 26 Read-Only Verifiers' }
      ],
      steps: [
        { type: 'msg', from: 'Owner', to: 'Host', text: 'Start with pinned runtime & scoped NODE_EXTRA_CA_CERTS (login required)' },
        { type: 'msg', from: 'Owner', to: 'Shadow', text: 'Trigger single synthetic evaluation (0 live GitHub or provider calls)' },
        { type: 'msg', from: 'Shadow', to: 'Store', text: 'Export factory.evaluate span + stage.count + stage.duration + correlated log' },
        { type: 'msg', from: 'Shadow', to: 'Owner', style: 'dashed', text: 'Emit STOPPED + LOCAL_SDK_SHUTDOWN_COMPLETE' },
        { type: 'msg', from: 'Owner', to: 'Ver', text: 'Verify trace/log correlation (verify-dashboard-export.mjs or verify-dashboard-api.mjs)' },
        { type: 'msg', from: 'Owner', to: 'Host', text: 'Bounded clean AppHost stop' },
        { type: 'msg', from: 'Owner', to: 'Ver', text: 'Verify cumulative SQLite metrics (verify-dashboard-metric-receipt.mjs <aspire-data-root>)' },
        { type: 'msg', from: 'Owner', to: 'Owner', text: 'Delete temporary files (never upload raw SQLite DB or dashboard exports)' }
      ]
    }
  }
]);

export function renderDiagramEntry(entry) {
  switch (entry.kind) {
    case 'layered':
      return renderLayeredDiagram(entry.spec);
    case 'cascade':
      return renderGateCascadeDiagram(entry.spec);
    case 'state':
      return renderStateMachineDiagram(entry.spec);
    case 'sequence':
      return renderSequenceDiagram(entry.spec);
    default:
      throw new Error(`UNKNOWN_DIAGRAM_KIND:${entry.kind}`);
  }
}

const ALLOWED_SVG_ELEMENTS = new Set([
  'svg',
  'title',
  'desc',
  'defs',
  'marker',
  'path',
  'g',
  'rect',
  'text',
  'circle'
]);
const OPEN_OR_SELF_TAG_RE = /^<([a-z]+)((?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*="[^<>"]*")*)\s*(\/?)>/;
const CLOSE_TAG_RE = /^<\/([a-z]+)>/;
const VALID_ENTITY_RE = /^&(?:amp|lt|gt|quot|apos);/;

function hasUnescapedEntity(segment) {
  for (let i = 0; i < segment.length; i++) {
    if (segment[i] === '&' && !VALID_ENTITY_RE.test(segment.slice(i))) {
      return true;
    }
  }
  return false;
}

function strictParseSupportedSvgXml(svgContent, expectedId) {
  const stack = [];
  let cursor = 0;
  let sawRoot = false;

  while (cursor < svgContent.length) {
    if (stack.length === 0 && sawRoot) {
      if (svgContent.slice(cursor).trim() !== '') {
        return { valid: false, reason: `TRAILING_CONTENT_AFTER_ROOT:${expectedId}` };
      }
      break;
    }

    if (svgContent[cursor] === '<') {
      const rest = svgContent.slice(cursor);
      if (rest.startsWith('</')) {
        const closeMatch = CLOSE_TAG_RE.exec(rest);
        if (!closeMatch) {
          return { valid: false, reason: `MALFORMED_XML_CLOSE_TAG:${expectedId}` };
        }
        const tagName = closeMatch[1];
        const top = stack.pop();
        if (top !== tagName) {
          return { valid: false, reason: `MISMATCHED_CLOSING_TAG:${expectedId}:${top}!=${tagName}` };
        }
        cursor += closeMatch[0].length;
        continue;
      }

      const openMatch = OPEN_OR_SELF_TAG_RE.exec(rest);
      if (!openMatch) {
        return { valid: false, reason: `MALFORMED_XML_TAG_OR_UNESCAPED_LT:${expectedId}` };
      }
      const [fullTag, tagName, attrChunk, selfClosing] = openMatch;
      if (!ALLOWED_SVG_ELEMENTS.has(tagName)) {
        return { valid: false, reason: `DISALLOWED_SVG_ELEMENT:${expectedId}:${tagName}` };
      }
      if (stack.length === 0) {
        if (tagName !== 'svg') {
          return { valid: false, reason: `INVALID_SVG_ROOT:${expectedId}` };
        }
        sawRoot = true;
      }
      if (hasUnescapedEntity(attrChunk)) {
        return { valid: false, reason: `UNESCAPED_AMPERSAND:${expectedId}` };
      }
      const seenAttrs = new Set();
      const attrPairRe = /\s+([a-zA-Z_:][a-zA-Z0-9_.:-]*)="([^<>"]*)"/g;
      let attrMatch;
      while ((attrMatch = attrPairRe.exec(attrChunk)) !== null) {
        const attrName = attrMatch[1];
        if (seenAttrs.has(attrName)) {
          return {
            valid: false,
            reason: `DUPLICATE_XML_ATTRIBUTE:${expectedId}:${tagName}:${attrName}`
          };
        }
        seenAttrs.add(attrName);
      }
      if (selfClosing !== '/') {
        stack.push(tagName);
      }
      cursor += fullTag.length;
    } else {
      if (stack.length === 0) {
        return { valid: false, reason: `CONTENT_OUTSIDE_ROOT:${expectedId}` };
      }
      const nextLt = svgContent.indexOf('<', cursor);
      if (nextLt === -1) {
        return { valid: false, reason: `UNCLOSED_XML_TAGS:${expectedId}:${stack.join(',')}` };
      }
      const textChunk = svgContent.slice(cursor, nextLt);
      if (textChunk.includes('>')) {
        return { valid: false, reason: `UNESCAPED_GT_IN_TEXT:${expectedId}` };
      }
      if (hasUnescapedEntity(textChunk)) {
        return { valid: false, reason: `UNESCAPED_AMPERSAND:${expectedId}` };
      }
      cursor = nextLt;
    }
  }

  if (!sawRoot || stack.length !== 0) {
    return { valid: false, reason: `UNCLOSED_XML_TAGS:${expectedId}:${stack.join(',')}` };
  }
  return { valid: true };
}

export function validateRenderedSvg(svgContent, expectedId = 'diagram') {
  if (typeof svgContent !== 'string' || svgContent.length === 0) {
    return { valid: false, reason: `EMPTY_SVG:${expectedId}` };
  }
  const rootMatch = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="(\d+)" height="(\d+)" viewBox="0 0 (\d+) (\d+)" role="img" aria-labelledby="title desc">/.exec(
    svgContent
  );
  if (!rootMatch) {
    return { valid: false, reason: `INVALID_SVG_ROOT:${expectedId}` };
  }
  const [, wAttr, hAttr, vbW, vbH] = rootMatch;
  const width = Number(wAttr);
  const height = Number(hAttr);
  if (width !== Number(vbW) || height !== Number(vbH) || width < 360 || width > 584 || height < 180 || height > 3600) {
    return { valid: false, reason: `INVALID_SVG_DIMENSIONS:${expectedId}:${wAttr}x${hAttr}` };
  }
  if (!svgContent.includes('<title id="title">') || !svgContent.includes('<desc id="desc">')) {
    return { valid: false, reason: `MISSING_ACCESSIBLE_TITLE_DESC:${expectedId}` };
  }
  if (!svgContent.includes(`fill="${PALETTE.canvasBg}"`)) {
    return { valid: false, reason: `MISSING_OPAQUE_BACKGROUND:${expectedId}` };
  }
  const withoutSvgXmlns = svgContent.replace('xmlns="http://www.w3.org/2000/svg"', '');
  if (/<script\b|<foreignObject\b|https?:\/\//i.test(withoutSvgXmlns)) {
    return { valid: false, reason: `UNSAFE_EXTERNAL_OR_SCRIPT_CONTENT:${expectedId}` };
  }

  const xmlResult = strictParseSupportedSvgXml(svgContent, expectedId);
  if (!xmlResult.valid) {
    return xmlResult;
  }

  // Enforce phone-viewport legibility: every <text font-size="N"> must scale to >= 8.0 CSS px on a 375px phone
  const fontSizeRegex = /\bfont-size="(\d+(?:\.\d+)?)"/g;
  let fontMatch;
  let checkedFontCount = 0;
  while ((fontMatch = fontSizeRegex.exec(svgContent)) !== null) {
    checkedFontCount++;
    const fontSize = Number(fontMatch[1]);
    const effectivePhonePx = (fontSize * MIN_PHONE_VIEWPORT_PX) / width;
    if (effectivePhonePx < MIN_EFFECTIVE_MOBILE_CSS_PX) {
      return {
        valid: false,
        reason: `TEXT_TOO_SMALL_ON_MOBILE:${expectedId}:${effectivePhonePx.toFixed(2)}px`
      };
    }
  }
  if (checkedFontCount === 0) {
    return { valid: false, reason: `MISSING_TEXT_ELEMENTS:${expectedId}` };
  }

  // Verify every <rect> stays horizontally and vertically inside the viewBox
  const rectRegex = /<rect\b([^>]*?)\/>/g;
  let rectMatch;
  while ((rectMatch = rectRegex.exec(svgContent)) !== null) {
    const attrs = rectMatch[1];
    // Skip rotated vertical rail labels whose local coords are relative to translate(...)
    const xM = /\bx="(-?\d+(?:\.\d+)?)"/.exec(attrs);
    const yM = /\by="(-?\d+(?:\.\d+)?)"/.exec(attrs);
    const wM = /\bwidth="(\d+(?:\.\d+)?)"/.exec(attrs);
    const hM = /\bheight="(\d+(?:\.\d+)?)"/.exec(attrs);
    if (xM && yM && wM && hM) {
      const rx = Number(xM[1]);
      const ry = Number(yM[1]);
      const rw = Number(wM[1]);
      const rh = Number(hM[1]);
      if (rx >= 0 && ry >= 0 && (rx + rw > width + 1 || ry + rh > height + 1)) {
        return { valid: false, reason: `RECT_OUTSIDE_VIEWBOX:${expectedId}:${rx}+${rw}>${width}` };
      }
    }
  }

  return { valid: true, width, height };
}

export function generateAllDocDiagrams({ repoRoot = DEFAULT_REPO_ROOT, write = true } = {}) {
  const outDir = join(repoRoot, DIAGRAM_OUTPUT_SUBDIR);
  if (write) {
    mkdirSync(outDir, { recursive: true });
  }
  const generated = [];
  for (const entry of DOC_DIAGRAM_SPECS) {
    const svg = renderDiagramEntry(entry);
    const check = validateRenderedSvg(svg, entry.id);
    if (!check.valid) {
      throw new Error(check.reason);
    }
    const relPath = `${DIAGRAM_OUTPUT_SUBDIR}/${entry.id}.svg`;
    const absPath = join(repoRoot, relPath);
    if (write) {
      writeFileSync(absPath, svg, 'utf8');
    }
    generated.push({
      id: entry.id,
      sourceDoc: entry.sourceDoc,
      alt: entry.alt,
      relPath,
      width: check.width,
      height: check.height,
      svg
    });
  }
  return generated;
}

export function verifyDocDiagramsAndMarkdown({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const expected = generateAllDocDiagrams({ repoRoot, write: false });
  const expectedIds = new Set(expected.map((item) => `${item.id}.svg`));
  const outDir = join(repoRoot, DIAGRAM_OUTPUT_SUBDIR);
  if (!existsSync(outDir)) {
    return { valid: false, reason: 'DIAGRAM_DIR_MISSING' };
  }

  for (const item of expected) {
    const absPath = join(repoRoot, item.relPath);
    if (!existsSync(absPath)) {
      return { valid: false, reason: `MISSING_DIAGRAM_FILE:${item.relPath}` };
    }
    const diskSvg = readFileSync(absPath, 'utf8').replaceAll('\r\n', '\n').replaceAll('\r', '\n');
    const generatedSvg = item.svg.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
    if (diskSvg !== generatedSvg) {
      return { valid: false, reason: `STALE_DIAGRAM_FILE:${item.relPath}` };
    }
  }

  const diskFiles = readdirSync(outDir).filter((name) => name.endsWith('.svg'));
  for (const file of diskFiles) {
    if (!expectedIds.has(file)) {
      return { valid: false, reason: `UNEXPECTED_DIAGRAM_FILE:${file}` };
    }
  }

  // Scan all Markdown docs (root, agents/, docs/) for raw ```mermaid fences and broken SVG links
  const markdownFiles = [];
  for (const rootMd of ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md']) {
    if (existsSync(join(repoRoot, rootMd))) markdownFiles.push(rootMd);
  }
  for (const subDir of ['agents', 'docs']) {
    const absSub = join(repoRoot, subDir);
    if (!existsSync(absSub)) continue;
    for (const entry of readdirSync(absSub, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        markdownFiles.push(`${subDir}/${entry.name}`);
      }
    }
  }

  const referencedDiagramIds = new Set();
  const imageLinkRe =
    /!\[([^\]]*)\]\(\s*(?:<([^>\r\n]+)>|([^\s)"']+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;

  for (const relMd of markdownFiles) {
    const absMd = join(repoRoot, relMd);
    const content = readFileSync(absMd, 'utf8');
    if (RAW_MERMAID_FENCE_RE.test(content)) {
      return { valid: false, reason: `RAW_MERMAID_FENCE_PRESENT:${relMd}` };
    }
    let m;
    while ((m = imageLinkRe.exec(content)) !== null) {
      const altText = m[1];
      const targetHref = m[2] ?? m[3];
      if (/^https?:\/\//i.test(targetHref)) continue;
      if (!altText.trim()) {
        return { valid: false, reason: `EMPTY_IMAGE_ALT:${relMd}:${targetHref}` };
      }
      const resolvedImg = resolve(dirname(absMd), targetHref);
      if (!existsSync(resolvedImg)) {
        return { valid: false, reason: `BROKEN_IMAGE_PATH:${relMd}:${targetHref}` };
      }
      if (resolvedImg.endsWith('.svg')) {
        const svgText = readFileSync(resolvedImg, 'utf8');
        if (!svgText.includes('viewBox="')) {
          return { valid: false, reason: `SVG_MISSING_VIEWBOX:${targetHref}` };
        }
        const relToOut = resolve(outDir);
        if (dirname(resolvedImg) === relToOut) {
          referencedDiagramIds.add(resolvedImg.slice(relToOut.length + 1));
        }
      }
    }
  }

  for (const idFile of expectedIds) {
    if (!referencedDiagramIds.has(idFile)) {
      return { valid: false, reason: `UNREFERENCED_GENERATED_DIAGRAM:${idFile}` };
    }
  }

  return {
    valid: true,
    reason: 'DOC_DIAGRAMS_VERIFIED',
    diagramCount: expected.length,
    markdownFilesChecked: markdownFiles.length
  };
}

const isCliEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCliEntry) {
  const checkOnly = process.argv.includes('--check');
  if (checkOnly) {
    const res = verifyDocDiagramsAndMarkdown();
    if (!res.valid) {
      process.stderr.write(`Doc diagram check failed: ${res.reason}\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(
        `Verified ${res.diagramCount} SVG diagrams across ${res.markdownFilesChecked} Markdown files.\n`
      );
    }
  } else {
    const generated = generateAllDocDiagrams({ write: true });
    process.stderr.write(`Generated ${generated.length} mobile-ready SVG diagrams in ${DIAGRAM_OUTPUT_SUBDIR}/\n`);
  }
}
