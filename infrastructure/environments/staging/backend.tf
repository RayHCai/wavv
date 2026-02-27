terraform {
  backend "s3" {
    bucket         = "wavv-terraform-state"
    key            = "staging/terraform.tfstate"
    region         = "us-east-2"
    dynamodb_table = "wavv-terraform-locks"
    encrypt        = true
  }
}
