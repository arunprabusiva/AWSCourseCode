# Kubernetes (stages 24 and 25)

| File | What it is |
| --- | --- |
| `config.yaml` | ConfigMap `tt-api-config` and Secret `tt-db` (local password only) |
| `api.yaml` | Deployment `tt-api` (2 replicas, probes, resources) and Service `tt-api` (port 80 → 3000) |
| `postgres.yaml` | PostgreSQL for the local cluster: a volume claim, a Deployment and a Service. Production uses RDS |
| [`eks/`](eks) | Stage 25 only: a default StorageClass, the `alb` IngressClass, and the Ingress |

Local cluster (stage 24), from the repository root:

```bash
docker build -t tt-api:local .
kind create cluster --name tt
kind load docker-image tt-api:local --name tt
kubectl create namespace thendral
kubectl config set-context --current --namespace=thendral
kubectl apply -f k8s/
kubectl port-forward svc/tt-api 8080:80      # then http://localhost:8080
kind delete cluster --name tt                # clean up
```

`kubectl apply -f k8s/` does not read the `eks` folder: `-f` on a folder is not recursive.
