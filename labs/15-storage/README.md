# Stage 15: Storage

`lab verify 15` (read-only). **Run it before you clean up**, with both labs done: keep the S3 lab's bucket
(a few tiny files) until the EFS lab is finished. Then `lab cleanup 15` deletes both labs' resources.

Cleanup finds the bucket by `storage-lab` in its name, and deletes it only if it holds nothing but
`notes.txt`. Anything else is reported and left for you.

Not checked: the contents of `hello.txt` on the shared folder, which only the servers can see.
