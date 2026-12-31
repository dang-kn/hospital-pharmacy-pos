import { Body, Controller, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import { Response } from 'express';
import { PERMISSIONS } from '@pharmacy/shared';
import { ReportsService } from './reports.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  private actorFrom(req: AuthenticatedRequest) {
    const u = req.user!;
    return {
      userId: u.userId,
      username: u.username,
      roles: u.roles,
      permissions: u.effectivePermissions,
      deviceId: u.deviceId,
      ipAddress: req.ip,
    };
  }

  @Post('unit-reconciliation')
  @RequirePermission(PERMISSIONS.TRANSFER_RECON_PREPARE)
  async generateRecon(
    @Body() body: { unitAId: string; unitBId: string; periodStart: string; periodEnd: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.reports.generateUnitReconciliation({ ...body, actor: this.actorFrom(req) });
  }

  @Post('unit-reconciliation/:id/confirm')
  @RequirePermission(PERMISSIONS.TRANSFER_RECON_CONFIRM)
  async confirmRecon(
    @Param('id') id: string,
    @Body() body: { side: 'A' | 'B' },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.reports.confirmUnitReconciliation(id, body.side, this.actorFrom(req));
  }

  @Get('monthly-stock')
  @RequirePermission(PERMISSIONS.REPORTS_VIEW)
  async monthlyStock(
    @Query('periodKey') periodKey: string,
    @Query('locationId') locationId?: string,
    @Query('consolidated') consolidated?: string,
  ) {
    return this.reports.getMonthlyStockReport({
      periodKey,
      locationId: locationId || null,
      consolidated: consolidated === 'true',
    });
  }

  @Post('month-close')
  @RequirePermission(PERMISSIONS.MONTH_CLOSE_APPROVE)
  async closeMonth(
    @Body() body: { periodKey: string; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.reports.closeStockPeriod(body.periodKey, body.notes || '', this.actorFrom(req));
  }

  @Get('library/:reportType')
  @RequirePermission(PERMISSIONS.REPORTS_VIEW)
  async previewReport(
    @Param('reportType') reportType: string,
    @Query('locationId') locationId?: string,
    @Query('periodKey') periodKey?: string,
    @Query('date') date?: string,
  ) {
    return this.reports.buildReport(reportType, {
      locationId: locationId || undefined,
      periodKey: periodKey || undefined,
      date: date || undefined,
    });
  }

  @Get('library/:reportType/export')
  @RequirePermission(PERMISSIONS.REPORTS_EXPORT)
  async exportReport(
    @Param('reportType') reportType: string,
    @Query('format') format: 'pdf' | 'xlsx' = 'pdf',
    @Query('locationId') locationId: string | undefined,
    @Query('periodKey') periodKey: string | undefined,
    @Query('date') date: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const report = await this.reports.buildReport(reportType, {
      locationId: locationId || undefined,
      periodKey: periodKey || undefined,
      date: date || undefined,
    });
    const printedBy = req.user!.fullName;

    if (format === 'xlsx') {
      const buf = await this.reports.exportReportExcel(report, printedBy);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${reportType}.xlsx"`);
      res.send(buf);
      return;
    }

    const buf = await this.reports.exportReportPdf(report, printedBy);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${reportType}.pdf"`);
    res.send(buf);
  }
}
