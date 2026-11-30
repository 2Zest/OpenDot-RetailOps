import { expect, test } from 'vitest';
import {
  executeRetailOpsReadWithAuthorization,
  hasActiveRetailOpsAdminAuthority,
} from '../src/personal-agent/retailops-tool-authorization.js';

test('only an active admin has global RetailOps entity-read authority', () => {
  expect(
    hasActiveRetailOpsAdminAuthority({ role: 'admin', status: 'active' }),
  ).toBe(true);
  expect(
    hasActiveRetailOpsAdminAuthority({ role: 'member', status: 'active' }),
  ).toBe(false);
  expect(
    hasActiveRetailOpsAdminAuthority({ role: 'admin', status: 'disabled' }),
  ).toBe(false);
  expect(hasActiveRetailOpsAdminAuthority(undefined)).toBe(false);
});

test('RetailOps read authority is rechecked after an in-flight tool loses permission', async () => {
  let authorized = true;
  let finish!: (value: string) => void;
  const pending = new Promise<string>((resolve) => {
    finish = resolve;
  });

  const execution = executeRetailOpsReadWithAuthorization(
    () => {
      if (!authorized) throw new Error('RETAILOPS_READ_AUTHORITY_REVOKED');
    },
    () => pending,
  );
  authorized = false;
  finish('tool result');

  await expect(execution).rejects.toThrow('RETAILOPS_READ_AUTHORITY_REVOKED');
});
