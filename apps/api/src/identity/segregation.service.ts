import { Injectable, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class SegregationOfDutiesService {
  constructor(
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  async assertDistinctActor(params: {
    action: string;
    entityType: string;
    entityId: string;
    creatorUserId: string | null;
    approverUserId: string;
    approverUsername: string;
    approverRoles: string[];
    locationId?: string | null;
    ipAddress?: string;
  }): Promise<void> {
    const enabled = await this.config.getValue<boolean>('WF.SEGREGATION', params.locationId ?? null);
    if (!enabled) return;

    if (params.creatorUserId && params.creatorUserId === params.approverUserId) {
      await this.audit.record({
        actorUserId: params.approverUserId,
        actorUsername: params.approverUsername,
        actorRoles: params.approverRoles,
        locationId: params.locationId ?? null,
        action: `SOD_VIOLATION_${params.action}`,
        entityType: params.entityType,
        entityId: params.entityId,
        outcome: 'DENIED',
        ipAddress: params.ipAddress,
        metadata: { reason: 'Self-approval blocked by WF.SEGREGATION' },
      });
      throw new ForbiddenException(
        'Segregation of duties policy (WF.SEGREGATION) prevents approving or verifying your own record.',
      );
    }
  }
}
