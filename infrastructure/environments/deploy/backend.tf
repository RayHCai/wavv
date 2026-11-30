# Backend is configured via partial config files:
#   terraform init -backend-config=backend-staging.hcl
#   terraform init -backend-config=backend-production.hcl
terraform {
  backend "s3" {}
}
