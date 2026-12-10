import type { CorrectionNoticeDto, EtaNoticeDto, SagaStepResult } from '@fleetpulse/shared';

export interface MessagingPort {
  dispatchStakeholderNotice(
    idempotencyKey: string,
    recipient: string,
    notice: EtaNoticeDto,
  ): Promise<SagaStepResult>;

  sendSupersedingCorrectionNotice(notice: CorrectionNoticeDto): Promise<void>;
}
