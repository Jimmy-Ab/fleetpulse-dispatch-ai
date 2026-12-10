import { Inject, Injectable } from '@nestjs/common';
import { GoogleAuth } from 'google-auth-library';
import type { CorrectionNoticeDto, EtaNoticeDto, SagaStepResult } from '@fleetpulse/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app.config';
import { ExternalIntegrationError } from '../../common/errors/domain.exception';
import { StructuredLoggerService } from '../../common/logging/structured-logger.service';
import type { MessagingPort } from '../contracts/messaging.port';

@Injectable()
export class MessagingAdapter implements MessagingPort {
  private readonly gmailAuth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/gmail.send'] });

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly logger: StructuredLoggerService,
  ) {}

  async dispatchStakeholderNotice(
    idempotencyKey: string,
    recipient: string,
    notice: EtaNoticeDto,
  ): Promise<SagaStepResult> {
    const body = [
      `Shipment ${notice.shipmentId} update`,
      `Proposed ETA: ${notice.proposedEtaIso}`,
      notice.assignedBayId ? `Assigned bay: ${notice.assignedBayId}` : undefined,
      ...(notice.driverInstructions?.length ? ['', 'Route instructions:', ...notice.driverInstructions] : []),
      notice.actionToken ? `Reply with this action token to update the plan: ${notice.actionToken}` : undefined,
    ].filter((line) => line !== undefined).join('\n');
    const reference = await this.send(recipient, notice.subject, body, idempotencyKey, notice.shipmentId);
    return {
      stepOrder: 0, toolName: 'dispatchStakeholderNotice', idempotencyKey, status: 'SUCCEEDED',
      externalReferenceId: reference, executedAtIso: new Date().toISOString(),
    };
  }

  async sendSupersedingCorrectionNotice(notice: CorrectionNoticeDto): Promise<void> {
    await this.send(
      notice.recipient,
      `Correction: shipment ${notice.shipmentId}`,
      `The previous notice ${notice.noticeId} was superseded. Reason: ${notice.reason}`,
      `correction-${notice.noticeId}`,
      notice.shipmentId,
    );
  }

  private async send(
    recipient: string,
    subject: string,
    body: string,
    idempotencyKey: string,
    shipmentId: string,
  ): Promise<string> {
    if (this.config.messaging.provider === 'console') {
      const reference = `console-${idempotencyKey.slice(0, 16)}`;
      this.logger.log('Console stakeholder notice accepted', { shipmentId, reference });
      return reference;
    }
    if (this.config.messaging.provider === 'sendgrid') {
      return this.sendWithSendGrid(recipient, subject, body, idempotencyKey, shipmentId);
    }
    return this.sendWithGmail(recipient, subject, body, shipmentId);
  }

  private async sendWithSendGrid(
    recipient: string, subject: string, body: string, idempotencyKey: string, shipmentId: string,
  ): Promise<string> {
    const apiKey = this.config.messaging.sendgridApiKey;
    if (!apiKey) throw new ExternalIntegrationError('SENDGRID_API_KEY is required to dispatch notices');
    let response: Response;
    try {
      response = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: recipient }], custom_args: { fleetpulse_idempotency_key: idempotencyKey } }],
          from: { email: this.config.messaging.fromAddress },
          subject,
          content: [{ type: 'text/plain', value: body }],
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new ExternalIntegrationError('SendGrid notice request failed; delivery outcome may require reconciliation', {
        provider: 'sendgrid', shipmentId, cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (response.status !== 202) {
      throw new ExternalIntegrationError('SendGrid rejected the stakeholder notice', {
        provider: 'sendgrid', shipmentId, status: response.status, retryable: isDefiniteRefusal(response.status),
      });
    }
    return response.headers.get('x-message-id') ?? idempotencyKey;
  }

  private async sendWithGmail(recipient: string, subject: string, body: string, shipmentId: string): Promise<string> {
    let token: string;
    try {
      const client = await this.gmailAuth.getClient();
      const tokenResult = await client.getAccessToken();
      token = typeof tokenResult === 'string' ? tokenResult : tokenResult.token ?? '';
      if (!token) throw new Error('empty access token');
    } catch (error) {
      throw new ExternalIntegrationError('Gmail send credentials are unavailable', {
        provider: 'gmail', shipmentId, cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    const mime = [
      `To: ${recipient}`, `From: ${this.config.messaging.fromAddress}`, `Subject: ${subject}`,
      'Content-Type: text/plain; charset=UTF-8', '', body,
    ].join('\r\n');
    let response: Response;
    try {
      response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ raw: Buffer.from(mime).toString('base64url') }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new ExternalIntegrationError('Gmail notice request failed; delivery outcome may require reconciliation', {
        provider: 'gmail', shipmentId, cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (!response.ok) {
      throw new ExternalIntegrationError('Gmail rejected the stakeholder notice', {
        provider: 'gmail', shipmentId, status: response.status, retryable: isDefiniteRefusal(response.status),
      });
    }
    const result = await response.json() as { id?: unknown };
    return typeof result.id === 'string' ? result.id : `gmail-${shipmentId}`;
  }
}

/** A 429 or 5xx response means the provider did not accept the message, so resending cannot duplicate it. */
function isDefiniteRefusal(status: number): boolean {
  return status === 429 || status >= 500;
}
