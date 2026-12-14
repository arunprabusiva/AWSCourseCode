# EKS Auto Mode extras (stage 25)

Apply these once per cluster, before `kubectl apply -f k8s/`:

| File | What it is |
| --- | --- |
| `storage.yaml` | StorageClass `auto-ebs` (default): encrypted gp3 EBS volumes for the PostgreSQL claim |
| `ingress-class.yaml` | IngressClass `alb`, handled by EKS Auto Mode's built-in load balancer controller |
| `ingress.yaml` | Ingress `tt-api`: an internet-facing ALB with IP targets, health check `/api/health` |

```bash
kubectl apply -f k8s/eks/storage.yaml -f k8s/eks/ingress-class.yaml
kubectl apply -f k8s/
kubectl apply -f k8s/eks/ingress.yaml
```

Before applying `k8s/`, set `image:` in `k8s/api.yaml` to your ECR image
(`<account>.dkr.ecr.<region>.amazonaws.com/tt-api:<tag>`). The cluster costs money every
hour it exists: delete the Ingress first (so the ALB goes), then the cluster.
