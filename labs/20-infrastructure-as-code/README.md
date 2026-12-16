# Stage 20: Infrastructure as code

`lab verify 20` (read-only). **Run it after the rebuild, before the final `delete-stack`.** It reads the
last drift result and compares the subnets and routes with the template. `lab cleanup 20` deletes the stack.

Not checked: the Terraform lab. It ends with `terraform destroy` in a second Region, so nothing is left to
look at. `terraform state list` printing nothing is your proof.
