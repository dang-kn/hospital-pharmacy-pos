import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { CatalogueService, ControlClass } from './catalogue.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/catalogue')
export class CatalogueController {
  constructor(private readonly catalogue: CatalogueService) {}

  @Get('metadata')
  @RequirePermission(PERMISSIONS.CATALOGUE_VIEW)
  async getMetadata() {
    return this.catalogue.listMetadata();
  }

  @Post('generics')
  @RequirePermission(PERMISSIONS.CATALOGUE_MANAGE)
  async createGeneric(
    @Body() body: { code: string; name: string; therapeuticClass?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.catalogue.createGeneric({
      ...body,
      actor: { userId: u.userId, username: u.username, roles: u.roles, ipAddress: req.ip },
    });
  }

  @Get('products')
  @RequirePermission(PERMISSIONS.CATALOGUE_VIEW)
  async searchProducts(@Query('q') q?: string, @Query('limit') limit?: string) {
    return { items: await this.catalogue.searchProducts(q, limit ? Number(limit) : 50) };
  }

  @Get('products/barcode/:barcode')
  @RequirePermission(PERMISSIONS.CATALOGUE_VIEW)
  async lookupBarcode(@Param('barcode') barcode: string) {
    const found = await this.catalogue.lookupBarcode(barcode);
    if (!found) throw new NotFoundException(`No product found for barcode '${barcode}'.`);
    return found;
  }

  @Get('products/:id')
  @RequirePermission(PERMISSIONS.CATALOGUE_VIEW)
  async getProduct(@Param('id') id: string) {
    const product = await this.catalogue.getProductById(id);
    if (!product) throw new NotFoundException('Product not found.');
    return product;
  }

  @Post('products')
  @RequirePermission(PERMISSIONS.CATALOGUE_MANAGE)
  async createProduct(
    @Body()
    body: {
      sku: string;
      genericId: string;
      brandName: string;
      strength?: string;
      dosageFormId: string;
      categoryId: string;
      baseUnit?: string;
      controlClass: ControlClass;
      requiresBatch?: boolean | null;
      requiresExpiry?: boolean | null;
      manufacturer?: string;
      initialPack?: { packName: string; unitsPerPack: number | string; barcode?: string };
      baseBarcode?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.catalogue.createProduct({
      ...body,
      actor: { userId: u.userId, username: u.username, roles: u.roles, ipAddress: req.ip },
    });
  }

  @Post('products/:id/packs')
  @RequirePermission(PERMISSIONS.CATALOGUE_MANAGE)
  async addPack(
    @Param('id') id: string,
    @Body() body: { packName: string; unitsPerPack: number | string; isDefault?: boolean; barcode?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.catalogue.addPackVersion({
      productId: id,
      ...body,
      actor: { userId: u.userId, username: u.username, roles: u.roles, ipAddress: req.ip },
    });
  }

  @Post('products/:id/barcodes')
  @RequirePermission(PERMISSIONS.CATALOGUE_MANAGE)
  async addBarcode(
    @Param('id') id: string,
    @Body() body: { barcode: string; packId?: string | null; isPrimary?: boolean },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.catalogue.addBarcode({
      productId: id,
      ...body,
      actor: { userId: u.userId, username: u.username, roles: u.roles, ipAddress: req.ip },
    });
  }

  @Put('products/:id/levels')
  @RequirePermission(PERMISSIONS.CATALOGUE_MANAGE)
  async setLevels(
    @Param('id') id: string,
    @Body()
    body: {
      locationId: string;
      minQtyBase: number | string;
      maxQtyBase: number | string;
      parQtyBase: number | string;
      reorderPointBase: number | string;
      leadTimeDays?: number;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.catalogue.setLocationLevels({
      productId: id,
      ...body,
      actor: { userId: u.userId, username: u.username, roles: u.roles, ipAddress: req.ip },
    });
  }
}
