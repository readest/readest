import { getPublicOrigin, getResourceUrl, MCP_SCOPE } from '@/libs/mcpOAuth';

// GET /.well-known/oauth-protected-resource/api/mcp: where to sign in for the
// MCP server (RFC 9728). Its 401 answers link here.
export function GET(request: Request) {
  const origin = getPublicOrigin(request);
  return Response.json({
    resource: getResourceUrl(origin),
    resource_name: 'Readest',
    authorization_servers: [origin],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
  });
}
