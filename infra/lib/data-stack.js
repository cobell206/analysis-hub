// What the hosted service keeps: an Aurora DSQL cluster for users' records and a private bucket for files (CFD
// cases, reports). Both stay when the stack is deleted because they hold users' data.
import cdk from 'aws-cdk-lib';
import dsql from 'aws-cdk-lib/aws-dsql';
import s3 from 'aws-cdk-lib/aws-s3';

export class DataStack extends cdk.Stack {
  constructor(scope, id, props) {
    super(scope, id, props);
    const cluster = new dsql.CfnCluster(this, 'Cluster', { deletionProtectionEnabled: true });
    cluster.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    this.clusterArn = cluster.attrResourceArn;
    this.clusterEndpoint = cluster.attrEndpoint;
    this.files = new s3.Bucket(this, 'Files', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // a run's files are of no use after a month
      lifecycleRules: [{ prefix: 'runs/', expiration: cdk.Duration.days(30) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
  }
}
