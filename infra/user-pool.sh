#!/usr/bin/env bash
# The sign-in service for hosted mode (server/auth.js): an Amazon Cognito user pool set up as Cognito's guide for MCP
# clients describes, so an MCP client can register itself, sign the user in and get a token bound to the MCP server.
#
#   infra/user-pool.sh create    make the pool, its resource server and its sign-in domain; write infra/.env.user-pool
#   infra/user-pool.sh status    the pool's registration settings, discovery document and registered clients
#   infra/user-pool.sh sweep     delete the clients that MCP clients registered (they register one per connection)
#   infra/user-pool.sh delete    delete the domain and the pool (every user and client with them)
#
# create reads MCP_URL (the public URL of /mcp, exactly as users enter it; default the local test's), POOL_NAME and
# AWS_REGION. It needs AWS CLI 2.40 or later (older ones don't know --dcr-configuration) and credentials that may
# manage Cognito user pools. The pool it makes is a test pool: anyone may sign up, anyone may register a client
# (authorization-code grant only), there is no rate limit on the registration endpoint (an AWS WAF web ACL, which
# costs money, is how to add one) and deletion protection is off. At test scale it costs nothing (the Essentials
# plan's first 10,000 monthly users are free).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
state="$here/.env.user-pool"
[ -f "$state" ] && { set -a; . "$state"; set +a; }
AWS_REGION="${AWS_REGION:-us-east-1}"
cognito() { aws cognito-idp --region "$AWS_REGION" "$@"; }
need_pool() { [ -n "${USER_POOL_ID:-}" ] || { echo "No pool on record ($state): run create first." >&2; exit 1; }; }

case "${1:-}" in
  create)
    [ -z "${USER_POOL_ID:-}" ] || { echo "A pool is already on record ($USER_POOL_ID): delete it first, or remove $state." >&2; exit 1; }
    MCP_URL="${MCP_URL:-http://localhost:3102/mcp}"
    scope="$MCP_URL/tools"
    # Email sign-up; open registration of clients for the authorization-code grant, which may ask for the tools scope
    pool=$(cognito create-user-pool --pool-name "${POOL_NAME:-heat-sink-designer-test}" --user-pool-tier ESSENTIALS \
      --username-attributes email --auto-verified-attributes email \
      --admin-create-user-config AllowAdminCreateUserOnly=false --deletion-protection INACTIVE \
      --account-recovery-setting 'RecoveryMechanisms=[{Priority=1,Name=verified_email}]' \
      --dcr-configuration "EnableStatus=Enabled,OpenDcrEnabled=true,OpenDcrGrantTypes=code,AuthenticatedGrantTypes=code,AllowedScopes=$scope" \
      --user-pool-tags purpose=mcp-auth,project=heat-sink-designer --query UserPool.Id --output text)
    # The MCP server as a resource: its identifier is its URL, so a token asked for with resource=<that URL> is bound to it
    cognito create-resource-server --user-pool-id "$pool" --identifier "$MCP_URL" --name "Heat sink designer MCP" \
      --scopes ScopeName=tools,ScopeDescription="Use the design tools" > /dev/null
    # Managed login (version 2) on every domain is what client registration and resource binding need
    domain="hsd-$(openssl rand -hex 4)"
    cognito create-user-pool-domain --user-pool-id "$pool" --domain "$domain" --managed-login-version 2 > /dev/null
    printf 'AWS_REGION=%s\nUSER_POOL_ID=%s\nUSER_POOL_DOMAIN=%s\nMCP_URL=%s\nAUTH_ISSUER=https://cognito-idp.%s.amazonaws.com/%s\nAUTH_SCOPE=%s\n' \
      "$AWS_REGION" "$pool" "$domain" "$MCP_URL" "$AWS_REGION" "$pool" "$scope" > "$state"
    echo "Created $pool. Its settings are in $state: start the server with them (AUTH_ISSUER, MCP_URL, AUTH_SCOPE)."
    ;;
  status)
    need_pool
    cognito describe-user-pool --user-pool-id "$USER_POOL_ID" --query 'UserPool.{name:Name,tier:UserPoolTier,users:EstimatedNumberOfUsers,registration:DcrConfiguration}' --output json
    curl -fsS "$AUTH_ISSUER/.well-known/openid-configuration" | python3 -c 'import sys, json; d = json.load(sys.stdin); print(json.dumps({k: d.get(k) for k in ("issuer", "registration_endpoint", "code_challenge_methods_supported", "token_endpoint_auth_methods_supported", "scopes_supported")}, indent=2))'
    echo "Registered clients:"
    cognito list-user-pool-clients --user-pool-id "$USER_POOL_ID" --client-type DCR --max-results 60 --query 'UserPoolClients[].[ClientId,ClientName]' --output text
    ;;
  sweep)
    need_pool
    for id in $(cognito list-user-pool-clients --user-pool-id "$USER_POOL_ID" --client-type DCR --max-results 60 --query 'UserPoolClients[].ClientId' --output text); do
      cognito delete-user-pool-client --user-pool-id "$USER_POOL_ID" --client-id "$id" && echo "deleted $id"
    done
    ;;
  delete)
    need_pool
    cognito delete-user-pool-domain --user-pool-id "$USER_POOL_ID" --domain "$USER_POOL_DOMAIN"
    cognito delete-user-pool --user-pool-id "$USER_POOL_ID"
    rm -f "$state"
    echo "Deleted $USER_POOL_ID and its domain."
    ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
