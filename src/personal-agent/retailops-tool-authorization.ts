export function hasActiveRetailOpsAdminAuthority(
  user: { readonly role?: string; readonly status?: string } | null | undefined,
): boolean {
  return user?.status === 'active' && user.role === 'admin';
}

/**
 * Revalidates the host's RetailOps permission immediately before and after
 * every asynchronous business-tool execution.
 */
export async function executeRetailOpsReadWithAuthorization<T>(
  verify: () => void,
  execute: () => Promise<T>,
): Promise<T> {
  verify();
  const result = await execute();
  verify();
  return result;
}
