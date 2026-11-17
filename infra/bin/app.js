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
import cdk from 'aws-cdk-lib';
import { DataStack } from '../lib/data-stack.js';
import { ApiStack } from '../lib/api-stack.js';
import { SiteStack } from '../lib/site-stack.js';

const app = new cdk.App();
const need = (name) => { const v = app.node.tryGetContext(name); if (!v) throw new Error(`Give -c ${name}=… (see infra/bin/app.js).`); return v; };
const domain = need('domain'), authIssuer = need('authIssuer');
const mcpUrl = `https://${domain}/mcp`, authScope = app.node.tryGetContext('authScope') || `${mcpUrl}/tools`;
// CloudFront's certificate must be in us-east-1, so everything is
const env = { region: 'us-east-1' }, prefix = 'HeatSinkDesigner';

const data = new DataStack(app, `${prefix}Data`, { env });
const api = new ApiStack(app, `${prefix}Api`, {
  env, clusterArn: data.clusterArn, clusterEndpoint: data.clusterEndpoint, files: data.files, mcpUrl, authIssuer, authScope,
});
new SiteStack(app, `${prefix}Site`, { env, apiUrl: api.url, domain, certificateArn: app.node.tryGetContext('certificateArn') });
cdk.Tags.of(app).add('project', 'heat-sink-designer');
