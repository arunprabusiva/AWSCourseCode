# Stage 12: Configuration management

`lab verify 12` (read-only). It reads the output of the Run Command **you** ran in the lab; the tool runs
nothing on a server. It also reads `config/web.yml` in your fork (`./lab init --github <you>`).

Not checked, because only the server knows: `changed=0` on the second playbook run. Keep the PLAY RECAP
lines for your review. A server you launched just for this lab has no fixed name, so terminate it yourself.
