// The page and the one public address: the Vite build (../dist) in a private S3 bucket behind CloudFront, which
// serves it and sends /mcp, /api/* and the sign-in metadata on to the server (the Api stack's function URL), uncached.
// A page address with no file extension (/beam) gets index.html from a CloudFront function, not from an error page:
// the server's own 401, 403 and 404 answers must reach the client as they are (an MCP client reads the 401).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cdk from 'aws-cdk-lib';
import s3 from 'aws-cdk-lib/aws-s3';
import s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import cloudfront from 'aws-cdk-lib/aws-cloudfront';
import origins from 'aws-cdk-lib/aws-cloudfront-origins';
import acm from 'aws-cdk-lib/aws-certificatemanager';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
// the paths the server answers
const SERVER_PATHS = ['/mcp', '/api/*', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*'];
const REWRITE = `function handler(event) {
  var request = event.request;
  // a page's address, not a file's: the app's one document
  if (!/\\.[a-zA-Z0-9]+$/.test(request.uri)) request.uri = '/index.html';
  return request;
}`;

export class SiteStack extends cdk.Stack {
  constructor(scope, id, { apiUrl, domain, certificateArn, ...props }) {
    super(scope, id, props);
    const bucket = new s3.Bucket(this, 'Site', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const server = {
      origin: new origins.FunctionUrlOrigin(apiUrl, { readTimeout: cdk.Duration.seconds(60) }),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      // everything the client sent but the Host (the function URL needs its own), so the Authorization header arrives
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
    };
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [{ eventType: cloudfront.FunctionEventType.VIEWER_REQUEST, function: new cloudfront.Function(this, 'Pages', { code: cloudfront.FunctionCode.fromInline(REWRITE), runtime: cloudfront.FunctionRuntime.JS_2_0 }) }],
      },
      additionalBehaviors: Object.fromEntries(SERVER_PATHS.map((p) => [p, server])),
      ...(certificateArn ? { domainNames: [domain], certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', certificateArn), minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021 } : {}),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
    });
    // the build, when there is one (npm run build): without it the stack still synthesizes, with an empty bucket
    if (fs.existsSync(path.join(dist, 'index.html'))) new s3deploy.BucketDeployment(this, 'Deploy', { sources: [s3deploy.Source.asset(dist)], destinationBucket: bucket, distribution });
    else cdk.Annotations.of(this).addWarning('No build in dist/: run npm run build at the repository root before deploying the site.');
    new cdk.CfnOutput(this, 'Address', { value: `https://${certificateArn ? domain : distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, 'DistributionDomain', { value: distribution.distributionDomainName });
  }
}
