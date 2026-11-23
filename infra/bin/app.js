#!/usr/bin/env node
// The hosted service on AWS, as three stacks:
//   Data  the Aurora DSQL cluster and the files bucket (kept when the stack is deleted)
//   Api   the server (../server.js in hosted mode) as one Lambda function behind a function URL
//   Site  the built page in S3 behind CloudFront, which also routes /mcp, /api and the sign-in metadata to the Api
// The sign-in service itself (the Cognito user pool) is made by infra/user-pool.sh: CloudFormation can't yet turn on
// the client registration it needs.
//
// Context (cdk synth -c name=value):
//   domain          the service's host name (app.example.com). The MCP URL, https://<domain>/mcp, is what every
//                   token is issued for, so it must be the name users will type.
//   authIssuer      the user pool's issuer (infra/.env.user-pool AUTH_ISSUER)
//   authScope       the scope a token must carry; default <MCP URL>/tools
//   certificateArn  an ACM certificate for the domain, in us-east-1; without it the distribution has only its
//                   cloudfront.net name (enough to look at the page, not to sign in)
//   stripeSecretKey, stripeWebhookSecret, stripePriceMonthly, stripePriceAnnual
//                   paid plans (server/billing.js): all four or none, each from context or else the deploying shell's
//                   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_MONTHLY, STRIPE_PRICE_ANNUAL. Without them
//                   billing is off. They reach the function as environment variables, so the two secrets are in its
//                   configuration and the synthesized template in plain text. Those taken from the shell are named
//                   on stderr (never their values), so a key left in the shell is not deployed unnoticed.
//   billingTokensFree, billingTokensMonth, billingTokensYear
//                   the plans' tokens, each from context or else BILLING_TOKENS_FREE, _MONTH, _YEAR; any left out is
//                   the server's default (server/billing.js)
import cdk from 'aws-cdk-lib';
import { DataStack } from '../lib/data-stack.js';
import { ApiStack } from '../lib/api-stack.js';
import { SiteStack } from '../lib/site-stack.js';

const app = new cdk.App();
const need = (name) => { const v = app.node.tryGetContext(name); if (!v) throw new Error(`Give -c ${name}=… (see infra/bin/app.js).`); return v; };
const domain = need('domain'), authIssuer = need('authIssuer');
const mcpUrl = `https://${domain}/mcp`, authScope = app.node.tryGetContext('authScope') || `${mcpUrl}/tools`;
// The function's environment named by `names` ({ context key: variable }), each from context or else the shell:
// → { env: the variables set, fromShell: the names taken from the shell }
const deployEnv = (names) => {
  const env = {}, fromShell = [];
  for (const [key, name] of Object.entries(names)) {
    const given = app.node.tryGetContext(key);
    if (given) env[name] = String(given);
    else if (process.env[name]) { env[name] = process.env[name]; fromShell.push(name); }
  }
  return { env, fromShell };
};
const STRIPE = { stripeSecretKey: 'STRIPE_SECRET_KEY', stripeWebhookSecret: 'STRIPE_WEBHOOK_SECRET', stripePriceMonthly: 'STRIPE_PRICE_MONTHLY', stripePriceAnnual: 'STRIPE_PRICE_ANNUAL' };
const TOKENS = { billingTokensFree: 'BILLING_TOKENS_FREE', billingTokensMonth: 'BILLING_TOKENS_MONTH', billingTokensYear: 'BILLING_TOKENS_YEAR' };
const stripe = deployEnv(STRIPE), tokens = deployEnv(TOKENS);
const stripeSet = Object.keys(stripe.env).length;
if (stripeSet && stripeSet < 4) throw new Error(`Billing needs all four of ${Object.keys(STRIPE).join(', ')} (or ${Object.values(STRIPE).join(', ')}), or none.`);
// (stderr, so it never mixes with a template written to stdout)
if (stripe.fromShell.length) console.warn(`Billing: ${stripe.fromShell.join(', ')} taken from the shell's environment, not from context.`);
// CloudFront's certificate must be in us-east-1, so everything is
const env = { region: 'us-east-1' }, prefix = 'HeatSinkDesigner';

const data = new DataStack(app, `${prefix}Data`, { env });
const api = new ApiStack(app, `${prefix}Api`, {
  env, clusterArn: data.clusterArn, clusterEndpoint: data.clusterEndpoint, files: data.files, mcpUrl, authIssuer, authScope,
  billing: stripeSet ? { ...stripe.env, ...tokens.env } : {},
});
new SiteStack(app, `${prefix}Site`, { env, apiUrl: api.url, domain, certificateArn: app.node.tryGetContext('certificateArn') });
cdk.Tags.of(app).add('project', 'heat-sink-designer');
