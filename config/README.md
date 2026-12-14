# Configuration as code (stage 12)

| File | What it does |
| --- | --- |
| `web.yml` | The playbook: Nginx installed, the site configured, running at boot |
| `templates/thendral.conf.j2` | The Nginx site, with `upload_limit` and `api_address` filled in |
| `inventory.ini` | Which servers are in the group `web`; here, the server you run it on |

On the server (Session Manager), from this folder:

```bash
sudo /usr/local/bin/ansible-playbook -i inventory.ini web.yml --check --diff   # what would change
sudo /usr/local/bin/ansible-playbook -i inventory.ini web.yml                  # apply
```

A second run reports `changed=0`: the server already matches.
