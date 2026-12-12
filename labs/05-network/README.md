# Stage 5: a network of our own

Course page: **Lab: build the Thendral Tasks network** (`s05-lab`).

```bash
./lab start 5      # shows your variant card (the IPv4 range to use)
# build tt-vpc in the console or with the AWS CLI, as the lesson shows
./lab verify 5     # read-only checks
./lab report 5     # a report to share with a mentor
./lab cleanup 5    # deletes the VPC you built by hand (if nothing else is inside it)
```

Skipped this stage? `./lab checkpoint 05` builds its result from
[`checkpoints/after-stage-05.yaml`](../../checkpoints/after-stage-05.yaml).

Cost class: **free**. A VPC, subnets, route tables and an internet gateway cost
nothing. (A NAT gateway would cost money by the hour: this course shows it in
stage 11 instead of building it.)
