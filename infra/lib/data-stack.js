// What the hosted service keeps: one DynamoDB table for every user's records (their designs, the design on their
// page, proposals, jobs), keyed by user then record, billed per request so it costs nothing idle; and a private
// bucket for files (CFD cases, reports). Both stay when the stack is deleted: they hold users' data.
import cdk from 'aws-cdk-lib';
import dynamodb from 'aws-cdk-lib/aws-dynamodb';
import s3 from 'aws-cdk-lib/aws-s3';

export class DataStack extends cdk.Stack {
  constructor(scope, id, props) {
    super(scope, id, props);
    // pk: the user (their token's sub); sk: the record (design#<name>, job#<id>, …); expires: when a record may go
    this.table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: 'expires',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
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
