import type { ApiScope, Member } from './config'

export const roleScopes = (role: Member['role']): ApiScope[] =>
  role === 'owner'
    ? ['admin']
    : role === 'editor'
      ? [
          'guides:read',
          'guides:write',
          'capture:write',
          'publish:write',
          'replay:write',
        ]
      : ['guides:read']
export function constrain(scopes: ApiScope[], role: Member['role']) {
  const allowed = roleScopes(role)
  return allowed.includes('admin')
    ? scopes
    : scopes.includes('admin')
      ? allowed
      : scopes.filter((scope) => allowed.includes(scope))
}
