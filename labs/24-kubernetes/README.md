# Stage 24: Kubernetes basics

`lab verify 24` makes no AWS calls. Run it **on the computer with the kind cluster, before
`kind delete cluster --name tt`**. It only uses `kubectl get`, always with the context `kind-tt`, so it
cannot reach another cluster. It also reads `k8s/api.yaml` in your fork (`./lab init --github <you>`).

Clean up with `kind delete cluster --name tt`; nothing exists in AWS.
