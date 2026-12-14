# CloudFormation (stage 20)

`network.yaml` builds one environment's network: a VPC, two public and two private
subnets in two Availability Zones, an internet gateway, route tables and an S3
gateway endpoint. Nothing in it is billed by the hour.

```bash
aws cloudformation deploy --stack-name tt-test-network \
  --template-file infra/cloudformation/network.yaml \
  --parameter-overrides EnvName=test VpcCidr=10.30.0.0/16
aws cloudformation describe-stacks --stack-name tt-test-network --query 'Stacks[0].Outputs'
aws cloudformation delete-stack --stack-name tt-test-network     # clean up
```

The same network in Terraform is in [`../terraform/network`](../terraform/network).
