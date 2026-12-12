# Terraform (stage 20)

`network/` builds the same Thendral Tasks network as stage 5: tt-vpc, two
public and two private subnets, tt-igw, route tables and a free S3 gateway
endpoint. Everything in it is free.

## Install Terraform in AWS CloudShell

CloudShell does not include Terraform. Install it into your home folder (kept
between sessions) from HashiCorp's official releases page,
https://releases.hashicorp.com/terraform/ — pick the newest `linux_amd64` zip:

```bash
TF=1.9.8   # replace with the newest version on the releases page
curl -fsSLO "https://releases.hashicorp.com/terraform/${TF}/terraform_${TF}_linux_amd64.zip"
unzip -o "terraform_${TF}_linux_amd64.zip" -d ~/bin && rm "terraform_${TF}_linux_amd64.zip"
terraform -version
```

## Run it

```bash
cd infra/terraform/network
terraform init
terraform plan  -var region=<your-region> -var vpc_cidr=<your card's range>
terraform apply -var region=<your-region> -var vpc_cidr=<your card's range>
terraform destroy -var region=<your-region> -var vpc_cidr=<your card's range>   # when you finish
```

Do not run this in the same Region as a tt-vpc you built by hand: you would
have two networks with the same names. Clean up stage 5 first, or use another
range and Region.

State stays in this folder (`terraform.tfstate`, ignored by Git). Teams keep it
in a versioned, encrypted S3 bucket with locking instead.
