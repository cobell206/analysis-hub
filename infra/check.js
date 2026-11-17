// The CDK app's templates, checked without deploying: `npm run check` (in infra/). Synthesizes the three stacks for an
// example domain and holds them to what the service depends on: the server's sign-in settings and size, a table billed
// per request that survives the stack, a private site bucket, and CloudFront sending the server's paths on uncached
// with every method, with no error page standing in for the server's own 401.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), out = path.join(here, 'cdk.out.check');
const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE';
execFileSync('npx', ['cdk', 'synth', '-q', '-o', out, '-c', 'domain=app.example.com', '-c', `authIssuer=${ISSUER}`, '-c', 'certificateArn=arn:aws:acm:us-east-1:111122223333:certificate/example'], { cwd: here, stdio: ['ignore', 'ignore', 'inherit'] });
const stack = (name) => JSON.parse(fs.readFileSync(path.join(out, `HeatSinkDesigner${name}.template.json`), 'utf8')).Resources;
const of = (resources, type) => Object.values(resources).filter((r) => r.Type === type);
const one = (resources, type) => { const all = of(resources, type); assert.equal(all.length, 1, `${type}: ${all.length}`); return all[0]; };

// the server: hosted mode's settings, its size, a public function URL (the server checks tokens itself)
const api = stack('Api'), fn = of(api, 'AWS::Lambda::Function').find((f) => f.Properties.PackageType === 'Image');
assert.deepEqual([fn.Properties.MemorySize, fn.Properties.Timeout, fn.Properties.Architectures[0]], [3538, 55, 'arm64']);
const env = fn.Properties.Environment.Variables;
assert.deepEqual([env.AUTH_ISSUER, env.MCP_URL, env.AUTH_SCOPE, env.SOLVER_THREADS], [ISSUER, 'https://app.example.com/mcp', 'https://app.example.com/mcp/tools', '2']);
assert.ok(env.TABLE_NAME && env.FILES_BUCKET);
assert.equal(one(api, 'AWS::Lambda::Url').Properties.AuthType, 'NONE');

// the data: per-request billing, recovery on, kept when the stack goes; nothing public
const data = stack('Data'), table = one(data, 'AWS::DynamoDB::GlobalTable');
assert.equal(table.Properties.BillingMode, 'PAY_PER_REQUEST'); assert.equal(table.DeletionPolicy, 'Retain');
assert.deepEqual(table.Properties.KeySchema.map((k) => k.AttributeName), ['pk', 'sk']);
assert.equal(table.Properties.Replicas[0].PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled, true);
for (const b of [...of(data, 'AWS::S3::Bucket'), ...of(stack('Site'), 'AWS::S3::Bucket')]) assert.deepEqual(b.Properties.PublicAccessBlockConfiguration, { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });

// the address: the server's paths go to it uncached with every method and the caller's headers; pages get index.html
// from a function, and no error page replaces an answer
const d = one(stack('Site'), 'AWS::CloudFront::Distribution').Properties.DistributionConfig;
assert.deepEqual(d.Aliases, ['app.example.com']);
assert.deepEqual(d.CacheBehaviors.map((b) => b.PathPattern).sort(), ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*', '/api/*', '/mcp']);
for (const b of d.CacheBehaviors) { assert.ok(b.AllowedMethods.includes('POST'), b.PathPattern); assert.equal(b.ViewerProtocolPolicy, 'https-only'); assert.ok(b.OriginRequestPolicyId && b.CachePolicyId); }
assert.equal(new Set(d.CacheBehaviors.map((b) => b.TargetOriginId)).size, 1);
assert.notEqual(d.CacheBehaviors[0].TargetOriginId, d.DefaultCacheBehavior.TargetOriginId);
assert.equal(d.CustomErrorResponses, undefined);
assert.equal(d.DefaultCacheBehavior.FunctionAssociations[0].EventType, 'viewer-request');
// the function itself: a page's address becomes the document, a file's stays
const code = one(stack('Site'), 'AWS::CloudFront::Function').Properties.FunctionCode;
const rewrite = new Function(`${code}; return handler;`)(), uri = (u) => rewrite({ request: { uri: u } }).uri;
assert.deepEqual(['/', '/beam', '/assets/index-abc123.js', '/favicon.svg', '/beam/'].map(uri), ['/index.html', '/index.html', '/assets/index-abc123.js', '/favicon.svg', '/index.html']);

fs.rmSync(out, { recursive: true, force: true });
console.log('The templates hold.');
