import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { DocumentTypeCode, LocationType, PERMISSIONS } from '@pharmacy/shared';
import { OrganisationService } from './organisation.service';
import { NumberingService } from './numbering.service';
import { Public, RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';
import { DatabaseService } from '../database/database.service';
import { ConfigService } from '../config/config.service';

@Controller('api')
export class OrganisationController {
  constructor(
    private readonly org: OrganisationService,
    private readonly numbering: NumberingService,
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Get('health')
  async health() {
    const hospital = await this.org.getHospital();
    return {
      status: 'ok',
      dbDriver: this.db.driver,
      configVersion: this.config.getConfigVersion(),
      hospitalName: hospital?.name ?? 'Hospital Pharmacy System',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('locations')
  @RequirePermission(PERMISSIONS.LOCATIONS_VIEW)
  async listLocations(@Query('includeVirtual') includeVirtual?: string) {
    return { items: await this.org.listLocations(includeVirtual === 'true') };
  }

  @Post('locations')
  @RequirePermission(PERMISSIONS.LOCATIONS_MANAGE)
  async createLocation(
    @Body()
    body: {
      code: string;
      name: string;
      type: LocationType;
      parentId?: string | null;
      building?: string;
      phone?: string;
      licenceNumber?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const actor = req.user!;
    return this.org.createLocation({
      ...body,
      actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
    });
  }

  @Patch('locations/:id')
  @RequirePermission(PERMISSIONS.LOCATIONS_MANAGE)
  async updateLocation(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      isActive?: boolean;
      building?: string;
      phone?: string;
      licenceNumber?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const actor = req.user!;
    return this.org.updateLocation({
      id,
      ...body,
      actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
    });
  }

  @Get('locations/:id/supply-sources')
  @RequirePermission(PERMISSIONS.LOCATIONS_VIEW)
  async getSupplySources(@Param('id') id: string) {
    return this.org.getAllowedSupplySources(id);
  }

  @Get('numbering/sequences')
  @RequirePermission(PERMISSIONS.NUMBERING_MANAGE)
  async listSequences() {
    return { items: await this.numbering.listSequences() };
  }

  @Get('numbering/preview')
  @RequirePermission(PERMISSIONS.LOCATIONS_VIEW)
  async previewNumber(
    @Query('docType') docType: DocumentTypeCode,
    @Query('locationId') locationId?: string,
  ) {
    const nextNumber = await this.numbering.previewNext(docType, locationId || null);
    return { docType, locationId: locationId || null, nextNumber };
  }

  @Post('numbering/allocate')
  @RequirePermission(PERMISSIONS.NUMBERING_MANAGE)
  async allocateNumber(
    @Body() body: { docType: DocumentTypeCode; locationId?: string | null },
  ) {
    const documentNumber = await this.numbering.nextNumber(body.docType, body.locationId ?? null);
    return { documentNumber };
  }
}
