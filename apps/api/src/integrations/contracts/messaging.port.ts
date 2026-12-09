import type { EtaNoticeDto, SagaStepResult } from '@fleetpulse/shared';

export interface MessagingPort {
  dispatchStakeholderNotice(
    idempotencyKey: string,
    recipient: string,
    notice: EtaNoticeDto,
  ): Promise<SagaStepResult>;

  sendSupersedingCorrectionNotice(noticeId: string, reason: string): Promise<void>;
}
