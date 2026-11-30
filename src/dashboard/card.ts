import { createCanvas } from '@napi-rs/canvas';
import type { SKRSContext2D } from '@napi-rs/canvas';

import { formatRecordedTime } from '../activity.ts';
import type { SessionSummary } from '../activity.ts';

export const statsPngWidth = 540;
export const statsPngHeight = 960;

const centerX = statsPngWidth / 2;
const maxTextWidth = 444;
const ink = '#f8faff';
const mono = 'Consolas, "Liberation Mono", monospace';
const sans = '"Segoe UI", "DejaVu Sans", sans-serif';
const numberFormat = new Intl.NumberFormat('en-US');
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function requiredCenteredWidth(metrics: TextMetrics): number {
  return Math.max(metrics.width, 2 * metrics.actualBoundingBoxLeft, 2 * metrics.actualBoundingBoxRight);
}

function wrap(context: SKRSContext2D, text: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const { segment } of graphemes.segment(text)) {
    if (line && requiredCenteredWidth(context.measureText(line + segment)) > maxTextWidth) {
      const boundary = Math.max(line.lastIndexOf('-'), line.lastIndexOf('_'), line.lastIndexOf('.'), line.lastIndexOf(' ')) + 1;
      const remainder = line.slice(boundary);
      if (boundary && requiredCenteredWidth(context.measureText(remainder + segment)) <= maxTextWidth) {
        lines.push(line.slice(0, boundary));
        line = remainder;
      } else {
        lines.push(line);
        line = '';
      }
    }
    line += segment;
  }
  lines.push(line);
  return lines;
}

function outlinedText(
  context: SKRSContext2D, text: string, x: number, baseline: number, color: string, strokeWidth: number,
): void {
  context.lineWidth = strokeWidth;
  context.strokeText(text, x, baseline);
  context.fillStyle = color;
  context.fillText(text, x, baseline);
}

function centeredBaseline(metrics: TextMetrics, centerY: number): number {
  return centerY + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
}

function repositoryName(context: SKRSContext2D, name: string): void {
  for (let fontSize = 46; fontSize >= 1; fontSize--) {
    context.font = `700 ${fontSize}px ${mono}`;
    const lines = wrap(context, name);
    const metrics = lines.map((line) => context.measureText(line));
    const lineHeight = Math.ceil(Math.max(
      fontSize * 1.22,
      ...metrics.map((line) => line.actualBoundingBoxAscent + line.actualBoundingBoxDescent + 4),
    ));
    if (lines.length * lineHeight <= 144 && metrics.every((line) => requiredCenteredWidth(line) <= maxTextWidth)) {
      const firstLineCenter = 122 - (lines.length - 1) * lineHeight / 2;
      lines.forEach((line, index) => {
        const baseline = centeredBaseline(metrics[index], firstLineCenter + index * lineHeight);
        outlinedText(context, line, centerX, baseline, ink, Math.min(3.5, fontSize / 7));
      });
      return;
    }
  }
}

function metric(
  context: SKRSContext2D, label: string, value: string,
  { labelBaseline, valueCenter, color, maxFontSize }: {
    labelBaseline: number;
    valueCenter: number;
    color: string;
    maxFontSize: number;
  },
): void {
  context.font = `700 24px ${sans}`;
  context.letterSpacing = '1px';
  outlinedText(context, label, centerX, labelBaseline, ink, 2.5);
  context.letterSpacing = '0px';

  for (let fontSize = maxFontSize; fontSize >= 1; fontSize--) {
    context.font = `700 ${fontSize}px ${sans}`;
    const metrics = context.measureText(value);
    if (requiredCenteredWidth(metrics) <= maxTextWidth) {
      const baseline = centeredBaseline(metrics, valueCenter);
      outlinedText(context, value, centerX, baseline, color, 4);
      return;
    }
  }
}

function wordmark(context: SKRSContext2D): void {
  const name = 'CodeLap';
  const mark = '›_';
  const markFont = `700 37px ${mono}`;
  const nameFont = `700 47px ${sans}`;
  const gap = 10;
  context.textAlign = 'left';
  context.font = nameFont;
  const nameWidth = context.measureText(name).width;
  context.font = markFont;
  const markWidth = context.measureText(mark).width;
  const left = (statsPngWidth - markWidth - gap - nameWidth) / 2;
  outlinedText(context, mark, left, 853, '#adb8ff', 3);
  context.font = nameFont;
  outlinedText(context, name, left + markWidth + gap, 853, ink, 3.5);
}

export async function renderStatsPng(session: SessionSummary): Promise<Buffer> {
  const canvas = createCanvas(statsPngWidth, statsPngHeight);
  const context = canvas.getContext('2d');
  context.textAlign = 'center';
  context.strokeStyle = '#171d2d';
  context.lineJoin = 'round';

  repositoryName(context, session.repositoryName);
  metric(context, 'LINES ADDED', `+${numberFormat.format(session.linesAdded)}`, {
    labelBaseline: 250, valueCenter: 307, color: '#59e390', maxFontSize: 88,
  });
  metric(context, 'LINES REMOVED', `−${numberFormat.format(session.linesRemoved)}`, {
    labelBaseline: 424, valueCenter: 476, color: '#ff6478', maxFontSize: 88,
  });
  const duration = formatRecordedTime(session.startedAt, session.stoppedAt);
  metric(context, 'TOTAL TIME', duration, {
    labelBaseline: 598, valueCenter: 646, color: ink, maxFontSize: 71,
  });
  wordmark(context);

  return canvas.encode('png');
}
