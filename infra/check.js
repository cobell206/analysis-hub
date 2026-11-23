// The CDK app's templates, checked without deploying: `npm run check` (in infra/). Synthesizes the three stacks for an
// example domain and checks the server's sign-in settings and size, billing's environment, a protected Aurora DSQL
// cluster with access scoped to it, deleting users from the sign-in's pool alone, private buckets, and CloudFront
// forwarding the server's paths uncached with every method. Billing is given placeholders, and the shell's own STRIPE_*
// and BILLING_TOKENS_* are kept from the synth, so no real key is written into cdk.out.check.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), out = path.join(here, 'cdk.out.check');
const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_EXAMPLE';
const BILLING = { stripeSecretKey: 'placeholder-secret-key', stripeWebhookSecret: 'placeholder-webhook-secret',
  stripePriceMonthly: 'placeholder-price-monthly', stripePriceAnnual: 'placeholder-price-annual', billingTokensMonth: '1234' };
const shell = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(STRIPE_|BILLING_TOKENS_)/.test(name)));
execFileSync('npx', ['cdk', 'synth', '-q', '-o', out, '-c', 'domain=app.example.com', '-c', `authIssuer=${ISSUER}`, '-c', 'certificateArn=arn:aws:acm:us-east-1:111122223333:certificate/example',
  ...Object.entries(BILLING).flatMap(([key, value]) => ['-c', `${key}=${value}`])], { cwd: here, env: shell, stdio: ['ignore', 'ignore', 'inherit'] });
const stack = (name) => JSON.parse(fs.readFileSync(path.join(out, `HeatSinkDesigner${name}.template.json`), 'utf8'));
const of = (resources, type) => Object.values(resources).filter((r) => r.Type === type);
const one = (resources, type) => { const all = of(resources, type); assert.equal(all.length, 1, `${type}: ${all.length}`); return all[0]; };
const { Resources: data, Outputs: outputs } = stack('Data');
const { Resources: api } = stack('Api'), { Resources: site } = stack('Site');

// the data: deletion protection, retention on deletion and replacement, and private buckets
const cluster = one(data, 'AWS::DSQL::Cluster');
assert.equal(cluster.Properties.DeletionProtectionEnabled, true);
assert.equal(cluster.DeletionPolicy, 'Retain'); assert.equal(cluster.UpdateReplacePolicy, 'Retain');
for (const resources of [data, api, site]) assert.ok(Object.values(resources).every((r) => !r.Type.startsWith('AWS::DynamoDB::')));
for (const b of [...of(data, 'AWS::S3::Bucket'), ...of(site, 'AWS::S3::Bucket')]) assert.deepEqual(b.Properties.PublicAccessBlockConfiguration, { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });

const clusterId = Object.keys(data).find((id) => data[id] === cluster);
const clusterImport = (attribute) => {
  const output = Object.values(outputs).find(({ Value }) => {
    const [id, attr] = Value['Fn::GetAtt'] ?? [];
    return id === clusterId && attr === attribute;
  });
  assert.ok(output?.Export?.Name, `cluster ${attribute} export`);
  return { 'Fn::ImportValue': output.Export.Name };
};

// the server: hosted mode's settings, its size, a public function URL (the server checks tokens itself)
const fn = of(api, 'AWS::Lambda::Function').find((f) => f.Properties.PackageType === 'Image');
assert.deepEqual([fn.Properties.MemorySize, fn.Properties.Timeout, fn.Properties.Architectures[0]], [3538, 55, 'arm64']);
const env = fn.Properties.Environment.Variables;
assert.deepEqual([env.AUTH_ISSUER, env.MCP_URL, env.AUTH_SCOPE, env.SOLVER_THREADS], [ISSUER, 'https://app.example.com/mcp', 'https://app.example.com/mcp/tools', '2']);
assert.deepEqual(env.DSQL_ENDPOINT, clusterImport('Endpoint'));
assert.ok(env.FILES_BUCKET); assert.ok(!Object.hasOwn(env, 'TABLE_NAME'));
// billing: the four STRIPE_* as given, and only the tokens given (the server has defaults for the rest)
assert.deepEqual([env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET, env.STRIPE_PRICE_MONTHLY, env.STRIPE_PRICE_ANNUAL, env.BILLING_TOKENS_MONTH],
  ['placeholder-secret-key', 'placeholder-webhook-secret', 'placeholder-price-monthly', 'placeholder-price-annual', '1234']);
assert.ok(!Object.hasOwn(env, 'BILLING_TOKENS_FREE') && !Object.hasOwn(env, 'BILLING_TOKENS_YEAR'));
assert.equal(one(api, 'AWS::Lambda::Url').Properties.AuthType, 'NONE');

// the Lambda role: the AWS logging policy and one DSQL grant scoped to the cluster
const [role] = fn.Properties.Role['Fn::GetAtt'], roleProps = api[role].Properties;
assert.deepEqual(roleProps.ManagedPolicyArns, [{
  'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':iam::aws:policy/service-role/AWSLambdaBasicExecutionRole']],
}]);
const attached = Object.values(api).map((r) => r.Properties).filter((p) =>
  p?.PolicyDocument && (p.Roles?.some((r) => r.Ref === role) || p.RoleName?.Ref === role));
const statements = [...(roleProps.Policies ?? []), ...attached].flatMap((p) => p.PolicyDocument.Statement);
const dsql = statements.filter((s) => s.NotAction || [s.Action].flat().some((a) => /^(dsql:|[^:]*[?*])/i.test(a)));
assert.deepEqual(dsql, [{ Action: 'dsql:DbConnectAdmin', Effect: 'Allow', Resource: clusterImport('ResourceArn') }]);
// and one Cognito grant: deleting a user, from the issuer's pool only (the partition and account are the deploy's)
const arn = (v) => (typeof v === 'string' ? v : v['Fn::Join'] ? v['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : '*')).join('') : '*');
const cognito = statements.filter((s) => [s.Action].flat().some((a) => /^cognito-idp:/i.test(a)));
assert.deepEqual(cognito.map((s) => [s.Action, s.Effect, arn(s.Resource)]),
  [['cognito-idp:AdminDeleteUser', 'Allow', 'arn:*:cognito-idp:us-east-1:*:userpool/us-east-1_EXAMPLE']]);

// the address: the server's paths go to it uncached with every method and the caller's headers; pages get index.html
// from a function, and no error page replaces an answer
const d = one(site, 'AWS::CloudFront::Distribution').Properties.DistributionConfig;
assert.deepEqual(d.Aliases, ['app.example.com']);
assert.deepEqual(d.CacheBehaviors.map((b) => b.PathPattern).sort(), ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*', '/api/*', '/mcp']);
for (const b of d.CacheBehaviors) { assert.ok(b.AllowedMethods.includes('POST'), b.PathPattern); assert.equal(b.ViewerProtocolPolicy, 'https-only'); assert.ok(b.OriginRequestPolicyId && b.CachePolicyId); }
assert.equal(new Set(d.CacheBehaviors.map((b) => b.TargetOriginId)).size, 1);
assert.notEqual(d.CacheBehaviors[0].TargetOriginId, d.DefaultCacheBehavior.TargetOriginId);
assert.equal(d.CustomErrorResponses, undefined);
assert.equal(d.DefaultCacheBehavior.FunctionAssociations[0].EventType, 'viewer-request');
// the function itself: a page's address becomes the document, a file's stays
const code = one(site, 'AWS::CloudFront::Function').Properties.FunctionCode;
const rewrite = new Function(`${code}; return handler;`)(), uri = (u) => rewrite({ request: { uri: u } }).uri;
assert.deepEqual(['/', '/beam', '/assets/index-abc123.js', '/favicon.svg', '/beam/'].map(uri), ['/index.html', '/index.html', '/assets/index-abc123.js', '/favicon.svg', '/index.html']);

fs.rmSync(out, { recursive: true, force: true });
console.log('The templates hold.');
