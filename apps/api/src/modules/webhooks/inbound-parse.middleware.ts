import { BadRequestException, Injectable, NestMiddleware, UnauthorizedException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import type { InboundResponseWebhookDto } from '@fleetpulse/shared';

const TOKEN_PATTERN = /action token[^:\n]*:\s*(?:>\s*)?([A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})/i;
const MAX_FIELD_BYTES = 256 * 1024;
const parseForm = multer({ limits: { fields: 40, fieldSize: MAX_FIELD_BYTES, files: 0 } }).none();

/**
 * Accepts SendGrid Inbound Parse posts (multipart form, spec 5) on the reply webhook and rewrites them into
 * the JSON reply DTO before WebhookSignatureGuard runs. JSON posts pass through unchanged.
 */
@Injectable()
export class InboundParseMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    if (!request.is('multipart/form-data')) {
      next();
      return;
    }
    parseForm(request, response, (error?: unknown) => {
      if (error) {
        next(new BadRequestException('Inbound email form could not be read.'));
        return;
      }
      try {
        request.body = normalizeInboundParse(request.body as Record<string, unknown>);
        next();
      } catch (normalizeError) {
        next(normalizeError);
      }
    });
  }
}

/** Maps SendGrid Inbound Parse fields to the reply DTO. Exported for tests. */
export function normalizeInboundParse(fields: Record<string, unknown>, now = new Date()): InboundResponseWebhookDto {
  const text = field(fields, 'text');
  const subject = field(fields, 'subject');
  // SendGrid reports sender authentication; an unauthenticated From header could be spoofed.
  const spfPass = field(fields, 'SPF').toLowerCase() === 'pass';
  const dkimPass = /:\s*pass\b/i.test(field(fields, 'dkim'));
  if (!spfPass && !dkimPass) throw new UnauthorizedException('Inbound email failed SPF and DKIM checks.');
  const senderEmail = /<([^<>\s]+@[^<>\s]+)>/.exec(field(fields, 'from'))?.[1] ?? field(fields, 'from').trim();
  if (!senderEmail.includes('@')) throw new BadRequestException('Inbound email has no sender address.');
  const actionToken = TOKEN_PATTERN.exec(text)?.[1] ?? TOKEN_PATTERN.exec(stripHtml(field(fields, 'html')))?.[1];
  if (!actionToken) throw new UnauthorizedException('Inbound email does not contain a FleetPulse action token.');
  const bodyText = newReplyText(text) || 'No reply text.';
  return {
    actionToken,
    senderEmail,
    subject: subject.slice(0, 300) || '(no subject)',
    bodyText: bodyText.slice(0, 4000),
    receivedAtIso: now.toISOString(),
  };
}

function field(fields: Record<string, unknown>, name: string): string {
  const value = fields[name];
  return typeof value === 'string' ? value : '';
}

/** Keeps only what the sender wrote: drops quoted lines and everything after the "On … wrote:" marker. */
function newReplyText(text: string): string {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^On .+wrote:\s*$/.test(line.trim()) || /^-{2,}\s*Original Message/i.test(line.trim())) break;
    if (line.trimStart().startsWith('>')) continue;
    lines.push(line);
  }
  return lines.join('\n').trim();
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}
