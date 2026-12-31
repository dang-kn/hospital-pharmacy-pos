import { Injectable, BadRequestException, ForbiddenException, NotFoundException, OnModuleInit } from '@nestjs/common';
import {
  SETTING_DEFINITIONS,
  SettingDefinitionSpec,
  SettingScope,
  validateSettingValue,
  PERMISSIONS,
} from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { DbClient } from '../database/db.interface';
import { AuditService } from '../audit/audit.service';
import { uuid } from '../common/crypto';

export interface EffectiveSettingResult<T = unknown> {
  id: string;
  value: T;
  source: 'LOCATION' | 'PARENT_UNIT' | 'SYSTEM' | 'DEFAULT';
  sourceLocationId: string | null;
  version: number;
}

export interface SettingDefinitionRow {
  id: string;
  setting_group: string;
  label: string;
  description: string;
  data_type: SettingDefinitionSpec['dataType'];
  allowed_scopes: SettingScope[];
  allowed_values: string[] | null;
  default_value: unknown;
  view_permission: string;
  edit_permission: string;
  security_sensitive: boolean;
  locked_after_go_live: boolean;
  [column: string]: unknown;
}

export interface SettingValueRow {
  id: string;
  setting_id: string;
  scope: SettingScope;
  location_id: string | null;
  value: unknown;
  version: number;
  effective_from: string;
  updated_by: string | null;
  updated_at: string;
  [column: string]: unknown;
}

export interface SettingActorContext {
  userId: string;
  username: string;
  roles: string[];
  permissions: Set<string>;
  ipAddress?: string;
}

@Injectable()
export class ConfigService implements OnModuleInit {
  private cache = new Map<string, EffectiveSettingResult>();
  private configVersion = 1;

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.db.init();
    await this.syncDefinitions();
  }

  getConfigVersion(): number {
    return this.configVersion;
  }

  invalidateCache(): void {
    this.cache.clear();
    this.configVersion += 1;
  }

  /**
   * Upgrade-safe sync of setting definitions.
   * Adds new definitions and updates descriptive metadata without EVER overwriting saved setting_value rows.
   */
  async syncDefinitions(extraDefinitions: readonly SettingDefinitionSpec[] = []): Promise<number> {
    const all = [...SETTING_DEFINITIONS, ...extraDefinitions];
    for (const def of all) {
      await this.db.query(
        `INSERT INTO setting_definition (
          id, setting_group, label, description, data_type, allowed_scopes, allowed_values,
          default_value, view_permission, edit_permission, security_sensitive, locked_after_go_live
        ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$12)
        ON CONFLICT (id) DO UPDATE SET
          setting_group = EXCLUDED.setting_group,
          label = EXCLUDED.label,
          description = EXCLUDED.description,
          data_type = EXCLUDED.data_type,
          allowed_scopes = EXCLUDED.allowed_scopes,
          allowed_values = EXCLUDED.allowed_values,
          default_value = EXCLUDED.default_value,
          view_permission = EXCLUDED.view_permission,
          edit_permission = EXCLUDED.edit_permission,
          security_sensitive = EXCLUDED.security_sensitive,
          locked_after_go_live = EXCLUDED.locked_after_go_live,
          updated_at = NOW()`,
        [
          def.id,
          def.group,
          def.label,
          def.description,
          def.dataType,
          JSON.stringify(def.allowedScopes),
          def.allowedValues ? JSON.stringify(def.allowedValues) : null,
          JSON.stringify(def.defaultValue),
          def.viewPermission,
          def.editPermission,
          def.securitySensitive,
          def.lockedAfterGoLive ?? false,
        ],
      );
    }
    this.invalidateCache();
    return all.length;
  }

  async getDefinition(settingId: string, tx?: DbClient): Promise<SettingDefinitionRow | null> {
    const client = tx ?? this.db;
    const res = await client.query<SettingDefinitionRow>(
      'SELECT * FROM setting_definition WHERE id = $1',
      [settingId],
    );
    return res.rows[0] ?? null;
  }

  /**
   * Resolves setting value using strict spec inheritance order:
   * Location value -> Parent Unit value -> System value -> Definition default.
   */
  async getEffective<T = unknown>(
    settingId: string,
    locationId?: string | null,
    tx?: DbClient,
  ): Promise<EffectiveSettingResult<T>> {
    const cacheKey = `${settingId}::${locationId ?? 'SYSTEM'}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return cached as EffectiveSettingResult<T>;
    }

    const client = tx ?? this.db;
    const def = await this.getDefinition(settingId, tx);
    if (!def) {
      throw new NotFoundException(`Unknown setting ID: ${settingId}`);
    }

    let parentLocationId: string | null = null;
    if (locationId) {
      const locRes = await client.query<{ parent_id: string | null }>(
        'SELECT parent_id FROM locations WHERE id = $1',
        [locationId],
      );
      parentLocationId = locRes.rows[0]?.parent_id ?? null;
    }

    const valRes = await client.query<SettingValueRow>(
      `SELECT * FROM setting_value
       WHERE setting_id = $1
         AND (
           (scope = 'SYSTEM' AND location_id IS NULL)
           OR (scope = 'LOCATION' AND location_id = $2)
           OR (scope = 'LOCATION' AND location_id = $3)
         )`,
      [settingId, locationId ?? null, parentLocationId],
    );

    const byLoc = locationId
      ? valRes.rows.find((r) => r.scope === 'LOCATION' && r.location_id === locationId)
      : undefined;
    const byParent = parentLocationId
      ? valRes.rows.find((r) => r.scope === 'LOCATION' && r.location_id === parentLocationId)
      : undefined;
    const bySystem = valRes.rows.find((r) => r.scope === 'SYSTEM');

    let result: EffectiveSettingResult<T>;
    if (byLoc) {
      result = {
        id: settingId,
        value: byLoc.value as T,
        source: 'LOCATION',
        sourceLocationId: byLoc.location_id,
        version: byLoc.version,
      };
    } else if (byParent) {
      result = {
        id: settingId,
        value: byParent.value as T,
        source: 'PARENT_UNIT',
        sourceLocationId: byParent.location_id,
        version: byParent.version,
      };
    } else if (bySystem) {
      result = {
        id: settingId,
        value: bySystem.value as T,
        source: 'SYSTEM',
        sourceLocationId: null,
        version: bySystem.version,
      };
    } else {
      result = {
        id: settingId,
        value: def.default_value as T,
        source: 'DEFAULT',
        sourceLocationId: null,
        version: 0,
      };
    }

    this.cache.set(cacheKey, result);
    return result;
  }

  async getValue<T = unknown>(settingId: string, locationId?: string | null, tx?: DbClient): Promise<T> {
    const res = await this.getEffective<T>(settingId, locationId, tx);
    return res.value;
  }

  async capturePolicySnapshot(
    locationId: string | null,
    settingIds: readonly string[],
    tx?: DbClient,
  ): Promise<Record<string, EffectiveSettingResult>> {
    const snapshot: Record<string, EffectiveSettingResult> = {};
    for (const id of settingIds) {
      snapshot[id] = await this.getEffective(id, locationId, tx);
    }
    return snapshot;
  }

  async listSettings(options: {
    locationId?: string | null;
    group?: string;
    actorPermissions?: Set<string>;
  }): Promise<
    Array<{
      definition: SettingDefinitionRow;
      effective: EffectiveSettingResult;
      hasLocationOverride: boolean;
      canEdit: boolean;
    }>
  > {
    const params: unknown[] = [];
    const where = options.group ? (params.push(options.group), 'WHERE setting_group = $1') : '';
    const defsRes = await this.db.query<SettingDefinitionRow>(
      `SELECT * FROM setting_definition ${where} ORDER BY setting_group ASC, id ASC`,
      params,
    );

    const out = [];
    for (const def of defsRes.rows) {
      const effective = await this.getEffective(def.id, options.locationId ?? null);
      const canEdit = options.actorPermissions
        ? options.actorPermissions.has(def.edit_permission) ||
          options.actorPermissions.has(PERMISSIONS.SETTINGS_APPROVE)
        : false;
      out.push({
        definition: def,
        effective,
        hasLocationOverride:
          Boolean(options.locationId) &&
          effective.source === 'LOCATION' &&
          effective.sourceLocationId === options.locationId,
        canEdit,
      });
    }
    return out;
  }

  async updateSetting(input: {
    settingId: string;
    scope: SettingScope;
    locationId?: string | null;
    value: unknown;
    reason: string;
    actor: SettingActorContext;
  }): Promise<EffectiveSettingResult> {
    const def = await this.getDefinition(input.settingId);
    if (!def) {
      throw new NotFoundException(`Setting ${input.settingId} does not exist.`);
    }

    // Enforce permission server-side
    const hasEditPermission =
      input.actor.permissions.has(def.edit_permission) ||
      input.actor.permissions.has(PERMISSIONS.SETTINGS_APPROVE);

    if (!hasEditPermission) {
      await this.audit.record({
        actorUserId: input.actor.userId,
        actorUsername: input.actor.username,
        actorRoles: input.actor.roles,
        locationId: input.locationId ?? null,
        action: 'SETTING_UPDATE_DENIED',
        entityType: 'setting_value',
        entityId: input.settingId,
        outcome: 'DENIED',
        ipAddress: input.actor.ipAddress,
        metadata: {
          requiredPermission: def.edit_permission,
          scope: input.scope,
        },
      });
      throw new ForbiddenException(
        `You do not have permission (${def.edit_permission}) to modify setting ${input.settingId}.`,
      );
    }

    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException('A clear reason (at least 3 characters) is required when changing a setting.');
    }

    const allowedScopes = def.allowed_scopes ?? ['SYSTEM'];
    if (!allowedScopes.includes(input.scope)) {
      throw new BadRequestException(
        `Setting ${input.settingId} does not allow scope ${input.scope}. Allowed: ${allowedScopes.join(', ')}.`,
      );
    }

    if (input.scope === 'LOCATION') {
      if (!input.locationId) {
        throw new BadRequestException('locationId is required for LOCATION-scoped setting updates.');
      }
      const locCheck = await this.db.query<{ id: string }>(
        'SELECT id FROM locations WHERE id = $1 AND is_virtual = FALSE',
        [input.locationId],
      );
      if (locCheck.rows.length === 0) {
        throw new BadRequestException('Target location does not exist or is a virtual ledger location.');
      }
    }

    const validation = validateSettingValue(
      {
        id: def.id,
        dataType: def.data_type,
        allowedValues: def.allowed_values ?? undefined,
      },
      input.value,
    );
    if (!validation.ok) {
      throw new BadRequestException(validation.error);
    }

    const targetLocationId = input.scope === 'LOCATION' ? input.locationId! : null;

    await this.db.transaction(async (tx) => {
      const existingRes = await tx.query<SettingValueRow>(
        `SELECT * FROM setting_value
         WHERE setting_id = $1 AND scope = $2
           AND (($3::uuid IS NULL AND location_id IS NULL) OR location_id = $3::uuid)`,
        [input.settingId, input.scope, targetLocationId],
      );
      const existing = existingRes.rows[0];
      const nextVersion = existing ? existing.version + 1 : 1;
      const oldValue = existing ? existing.value : def.default_value;

      if (existing) {
        await tx.query(
          `UPDATE setting_value
           SET value = $1::jsonb, version = $2, updated_by = $3, updated_at = NOW(), effective_from = NOW()
           WHERE id = $4`,
          [JSON.stringify(validation.value), nextVersion, input.actor.userId, existing.id],
        );
      } else {
        await tx.query(
          `INSERT INTO setting_value (id, setting_id, scope, location_id, value, version, updated_by)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
          [
            uuid(),
            input.settingId,
            input.scope,
            targetLocationId,
            JSON.stringify(validation.value),
            nextVersion,
            input.actor.userId,
          ],
        );
      }

      await tx.query(
        `INSERT INTO setting_history (id, setting_id, scope, location_id, old_value, new_value, version, changed_by, reason)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9)`,
        [
          uuid(),
          input.settingId,
          input.scope,
          targetLocationId,
          JSON.stringify(oldValue),
          JSON.stringify(validation.value),
          nextVersion,
          input.actor.userId,
          input.reason.trim(),
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: targetLocationId,
          action: 'SETTING_UPDATED',
          entityType: 'setting_value',
          entityId: input.settingId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            scope: input.scope,
            locationId: targetLocationId,
            oldValue,
            newValue: validation.value,
            version: nextVersion,
            reason: input.reason.trim(),
          },
        },
        tx,
      );
    });

    this.invalidateCache();
    return this.getEffective(input.settingId, targetLocationId);
  }

  async clearLocationOverride(input: {
    settingId: string;
    locationId: string;
    reason: string;
    actor: SettingActorContext;
  }): Promise<EffectiveSettingResult> {
    const def = await this.getDefinition(input.settingId);
    if (!def) throw new NotFoundException(`Setting ${input.settingId} does not exist.`);

    const hasEditPermission =
      input.actor.permissions.has(def.edit_permission) ||
      input.actor.permissions.has(PERMISSIONS.SETTINGS_APPROVE);
    if (!hasEditPermission) {
      throw new ForbiddenException(`Permission ${def.edit_permission} required.`);
    }
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException('Reason is required to remove a location override.');
    }

    await this.db.transaction(async (tx) => {
      const existingRes = await tx.query<SettingValueRow>(
        `SELECT * FROM setting_value WHERE setting_id = $1 AND scope = 'LOCATION' AND location_id = $2`,
        [input.settingId, input.locationId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new NotFoundException('No location override exists for this setting.');
      }

      await tx.query('DELETE FROM setting_value WHERE id = $1', [existing.id]);

      await tx.query(
        `INSERT INTO setting_history (id, setting_id, scope, location_id, old_value, new_value, version, changed_by, reason)
         VALUES ($1, $2, 'LOCATION', $3, $4::jsonb, $5::jsonb, $6, $7, $8)`,
        [
          uuid(),
          input.settingId,
          input.locationId,
          JSON.stringify(existing.value),
          JSON.stringify({ __revertedToInherited: true }),
          existing.version + 1,
          input.actor.userId,
          input.reason.trim(),
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: 'SETTING_OVERRIDE_CLEARED',
          entityType: 'setting_value',
          entityId: input.settingId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { oldValue: existing.value, reason: input.reason.trim() },
        },
        tx,
      );
    });

    this.invalidateCache();
    return this.getEffective(input.settingId, input.locationId);
  }

  async getHistory(settingId: string, locationId?: string | null) {
    const params: unknown[] = [settingId];
    let filter = '';
    if (locationId) {
      params.push(locationId);
      filter = 'AND (h.location_id = $2 OR h.location_id IS NULL)';
    }
    const res = await this.db.query(
      `SELECT h.*, u.username AS changed_by_username, u.full_name AS changed_by_name, l.name AS location_name
       FROM setting_history h
       LEFT JOIN users u ON u.id = h.changed_by
       LEFT JOIN locations l ON l.id = h.location_id
       WHERE h.setting_id = $1 ${filter}
       ORDER BY h.changed_at DESC
       LIMIT 100`,
      params,
    );
    return res.rows;
  }
}
