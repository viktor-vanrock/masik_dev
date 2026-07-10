export const EXTERNAL_API_KEY_SCOPES_KEY =
  'external-api-key-required-scopes';

export const DEFAULT_EXTERNAL_API_KEY_SCOPES = [
  'benchmark-tests:read',
];

export const EXTERNAL_API_KEY_STATUS = {
  ACTIVE: 'ACTIVE',
  REVOKED: 'REVOKED',
} as const;
