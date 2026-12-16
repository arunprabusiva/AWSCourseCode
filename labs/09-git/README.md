# Stage 9: Git and GitHub

`lab verify 9` makes no AWS calls. It reads your **public** fork through GitHub's public API, without
signing in. Tell the tool which fork once: `./lab init --github <your GitHub name>` (not needed when you
run it from a clone of your fork). GitHub allows 60 such requests an hour from one network.

Not checked: that your direct push to main was refused. The rule that refuses it is.
