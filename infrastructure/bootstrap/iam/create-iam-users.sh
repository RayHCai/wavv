#!/usr/bin/env bash
# =============================================================================
# Create IAM Users for CI/CD
# =============================================================================
# Run ONCE from this directory:
#   chmod +x create-iam-users.sh
#   ./create-iam-users.sh
#
# Prerequisites:
#   - AWS CLI configured with admin credentials
#   - Region: us-east-2
#
# Users created:
#   deploy-staging    → Service repo GitHub env "staging"  (ECR push + ECS deploy)
#   deploy-production → Service repo GitHub env "production" (ECR push + ECS deploy)
#   infra-deploy      → Infra repo (Terraform plan/apply)
# =============================================================================

set -euo pipefail

ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
REGION="us-east-2"

echo "AWS Account: $ACCOUNT_ID"
echo "Region: $REGION"
echo ""

# -----------------------------------------------------------------------------
# 1. deploy-staging
# -----------------------------------------------------------------------------
echo "=== Creating deploy-staging ==="

aws iam create-user --user-name deploy-staging --tags \
  Key=Project,Value=wavv Key=Purpose,Value=ci-cd-staging

POLICY_ARN=$(aws iam create-policy \
  --policy-name deploy-staging-policy \
  --policy-document file://deploy-staging-policy.json \
  --query 'Policy.Arn' --output text)

aws iam attach-user-policy --user-name deploy-staging --policy-arn "$POLICY_ARN"

echo "Creating access key for deploy-staging..."
aws iam create-access-key --user-name deploy-staging \
  --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output table

echo ""

# -----------------------------------------------------------------------------
# 2. deploy-production
# -----------------------------------------------------------------------------
echo "=== Creating deploy-production ==="

aws iam create-user --user-name deploy-production --tags \
  Key=Project,Value=wavv Key=Purpose,Value=ci-cd-production

POLICY_ARN=$(aws iam create-policy \
  --policy-name deploy-production-policy \
  --policy-document file://deploy-production-policy.json \
  --query 'Policy.Arn' --output text)

aws iam attach-user-policy --user-name deploy-production --policy-arn "$POLICY_ARN"

echo "Creating access key for deploy-production..."
aws iam create-access-key --user-name deploy-production \
  --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output table

echo ""

# -----------------------------------------------------------------------------
# 3. infra-deploy (split into 3 managed policies to stay under 6144B limit)
# -----------------------------------------------------------------------------
echo "=== Creating infra-deploy ==="

aws iam create-user --user-name infra-deploy --tags \
  Key=Project,Value=wavv Key=Purpose,Value=terraform

for POLICY_SUFFIX in infra services ops; do
  POLICY_ARN=$(aws iam create-policy \
    --policy-name "infra-deploy-${POLICY_SUFFIX}" \
    --policy-document "file://github-actions-policy-${POLICY_SUFFIX}.json" \
    --query 'Policy.Arn' --output text)

  aws iam attach-user-policy --user-name infra-deploy --policy-arn "$POLICY_ARN"
  echo "  Attached infra-deploy-${POLICY_SUFFIX}"
done

echo "Creating access key for infra-deploy..."
aws iam create-access-key --user-name infra-deploy \
  --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output table

echo ""

# -----------------------------------------------------------------------------
# Summary
# -----------------------------------------------------------------------------
echo "=== Done ==="
echo ""
echo "Store the access keys in GitHub Secrets:"
echo ""
echo "  orchestrator-service repo (& other service repos):"
echo "    Environment 'staging':    AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY → deploy-staging keys"
echo "    Environment 'production': AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY → deploy-production keys"
echo ""
echo "  wavv-infra repo:"
echo "    Repository secrets:       AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY → infra-deploy keys"
echo ""
echo "IMPORTANT: The secret access keys are shown ONLY ONCE above. Save them now."
