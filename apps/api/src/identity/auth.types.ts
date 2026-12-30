import { SetMetadata } from '@nestjs/common';
import { PermissionCode } from '@pharmacy/shared';

export const IS_PUBLIC_KEY = 'isPublic';
export const REQUIRED_PERMISSION_KEY = 'requiredPermission';
export const LOCATION_PARAM_KEY = 'locationParam';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const RequirePermission = (permission: PermissionCode, locationField?: string) => {
  return (target: object, propertyKey?: string | symbol, descriptor?: PropertyDescriptor) => {
    SetMetadata(REQUIRED_PERMISSION_KEY, permission)(target, propertyKey as string, descriptor as PropertyDescriptor);
    if (locationField) {
      SetMetadata(LOCATION_PARAM_KEY, locationField)(target, propertyKey as string, descriptor as PropertyDescriptor);
    }
  };
};

export interface UserRoleAssignment {
  roleCode: string;
  roleName: string;
  locationId: string | null;
  locationName: string | null;
  permissions: string[];
}

export interface AuthenticatedUser {
  userId: string;
  username: string;
  fullName: string;
  textScale: 100 | 115 | 130;
  sessionId: string;
  csrfToken: string;
  activeLocationId: string | null;
  deviceId: string | null;
  roles: string[];
  assignments: UserRoleAssignment[];
  /** Union of global permissions + permissions scoped to activeLocationId */
  effectivePermissions: Set<string>;
  /** Helper to check if user holds a permission globally or at a specific location */
  hasPermission(permission: string, locationId?: string | null): boolean;
}
