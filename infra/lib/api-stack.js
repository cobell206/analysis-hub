// The server as one Lambda function: the container image of infra/lambda.Dockerfile (built from the repository root
// and pushed on deploy), which runs server.js in hosted mode behind the Lambda Web Adapter. It answers /mcp for
// signed-in callers, the sign-in metadata and /api, and it costs nothing while no one calls.
//
// Size: memory sets the CPU a function gets (about one vCPU per 1.8 GB, six at the 10 GB most). 3.5 GB gives two,
// which SOLVER_THREADS hands to the solver pool: a single solve takes 0.05–0.3 s, a batch of 64 a few seconds.
// The timeout is under CloudFront's 60 s wait for an origin; anything longer has to be a job.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cdk from 'aws-cdk-lib';
import lambda from 'aws-cdk-lib/aws-lambda';
import ecrAssets from 'aws-cdk-lib/aws-ecr-assets';
import iam from 'aws-cdk-lib/aws-iam';
import logs from 'aws-cdk-lib/aws-logs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export class ApiStack extends cdk.Stack {
  // billing: the environment for paid plans (server/billing.js), the four STRIPE_* and any BILLING_TOKENS_*, or empty
  // for none (bin/app.js)
  constructor(scope, id, { clusterArn, clusterEndpoint, files, mcpUrl, authIssuer, authScope, billing = {}, ...props }) {
    super(scope, id, props);
    const fn = new lambda.DockerImageFunction(this, 'Server', {
      code: lambda.DockerImageCode.fromImageAsset(root, { file: 'infra/lambda.Dockerfile', platform: ecrAssets.Platform.LINUX_ARM64 }),
      architecture: lambda.Architecture.ARM_64,
      memorySize: 3538,
      timeout: cdk.Duration.seconds(55),
      environment: {
        AUTH_ISSUER: authIssuer, MCP_URL: mcpUrl, AUTH_SCOPE: authScope,
        SOLVER_THREADS: '2',
        DSQL_ENDPOINT: clusterEndpoint, FILES_BUCKET: files.bucketName,
        ...billing,
      },
      logGroup: new logs.LogGroup(this, 'Logs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    // The server signs in as the database admin because it creates its own tables.
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['dsql:DbConnectAdmin'], resources: [clusterArn] }));
    // Deleting an account deletes its sign-in (server/cognito.js), from the pool the issuer names and no other.
    const [, poolRegion, poolId] = /^https:\/\/cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([\w-]+)$/.exec(authIssuer) ?? [];
    if (poolId) {
      fn.addToRolePolicy(new iam.PolicyStatement({
        actions: ['cognito-idp:AdminDeleteUser'],
        resources: [this.formatArn({ service: 'cognito-idp', region: poolRegion, resource: 'userpool', resourceName: poolId })],
      }));
    }
    files.grantReadWrite(fn);
    // No IAM in front: the server checks every caller's token itself (server/auth.js). The URL also answers directly,
    // past CloudFront; nothing there is open that CloudFront's path isn't.
    this.url = fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });
    this.fn = fn;
    new cdk.CfnOutput(this, 'FunctionUrl', { value: this.url.url });
  }
}
