import { getPublicOrigin, MCP_SCOPE } from '@/libs/mcpOAuth';

const CLIENT_AUTH = ['none', 'client_secret_post', 'client_secret_basic'];

// GET /.well-known/oauth-authorization-server: the endpoints an AI app signs in
// to the MCP server with (RFC 8414).
export function GET(request: Request) {
  const origin = getPublicOrigin(request);
  return Response.json({
    issuer: origin,
    authorization_endpoint: `${origin}/authorize`,
    token_endpoint: `${origin}/api/mcp/token`,
    registration_endpoint: `${origin}/api/mcp/register`,
    revocation_endpoint: `${origin}/api/mcp/revoke`,
    scopes_supported: [MCP_SCOPE],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: CLIENT_AUTH,
    revocation_endpoint_auth_methods_supported: CLIENT_AUTH,
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  });
}
