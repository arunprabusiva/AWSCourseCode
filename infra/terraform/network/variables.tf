variable "region" {
  description = "The AWS Region you chose for the course, for example ap-south-1."
  type        = string
}

variable "environment" {
  description = "dev, test or prod."
  type        = string
  default     = "test"
}

variable "vpc_cidr" {
  description = "tt-vpc's range. Use the one on your stage 5 variant card."
  type        = string
  default     = "10.20.0.0/16"
}
